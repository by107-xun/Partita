import crypto from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import { isLoopback } from "../access";
import { addSmartWatcher, parseTicketSaleWatchRequest, type SmartWatcher } from "../goals/smartWatchers";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import { filterSecrets } from "../secretFilter";
import { writeFileAtomic } from "../system/atomicWrite";
import { appDayKey, appParts } from "../timezone";

export type GoalPlanCategory = "travel" | "fitness" | "study_exam" | "project_prep" | "life_event" | "custom";
export type GoalStepStatus = "pending" | "active" | "done" | "skipped";
export type GoalPlanState = "active" | "completed" | "paused" | "archived";

export interface GoalPlanStep {
  id: string;
  order: number;
  title: string;
  phaseLabel: string;
  dueAtMs?: number;
  status: GoalStepStatus;
  doneAt?: number;
  doneReason?: string;
  keywords: string[];
  linkedWatchId?: string;
}

export interface LifeGoalPlan {
  id: string;
  title: string;
  category: GoalPlanCategory;
  rawGoal: string;
  targetDateIso?: string;
  targetDateMs?: number;
  state: GoalPlanState;
  steps: GoalPlanStep[];
  createdAt: number;
  updatedAt: number;
  lastCheckInAt?: number;
}

interface GoalPlanStoreFile {
  version: 1;
  plans: LifeGoalPlan[];
}

export interface GoalPlanNextStepHint {
  planId: string;
  planTitle: string;
  stepId: string;
  stepTitle: string;
  phaseLabel: string;
  progressText: string;
  doneCount: number;
  totalCount: number;
  urgent: boolean;
  dueHint: string;
}

const MAX_PLANS = 40;
let fileOverride: string | null = null;
let cache: GoalPlanStoreFile | null = null;

export function _setGoalPlansFileForTest(p: string | null): void {
  fileOverride = p;
  cache = null;
}

function storePath(): string {
  return fileOverride ?? dataPath("life-goal-plans.json");
}

function loadStore(): GoalPlanStoreFile {
  if (cache) return cache;
  try {
    const raw = JSON.parse(fs.readFileSync(storePath(), "utf8")) as Partial<GoalPlanStoreFile>;
    cache = { version: 1, plans: Array.isArray(raw.plans) ? raw.plans : [] };
  } catch {
    cache = { version: 1, plans: [] };
  }
  return cache;
}

function saveStore(): void {
  if (!cache) return;
  if (cache.plans.length > MAX_PLANS) cache.plans = cache.plans.slice(-MAX_PLANS);
  try {
    writeFileAtomic(storePath(), JSON.stringify(cache, null, 2));
  } catch (e) {
    console.warn("[目标编排] 落盘失败：", e instanceof Error ? e.message : e);
  }
}

export function listLifeGoalPlans(opts?: { state?: GoalPlanState | "all" }): LifeGoalPlan[] {
  const all = loadStore().plans;
  if (!opts?.state || opts.state === "all") return [...all].reverse();
  return all.filter((p) => p.state === opts.state).reverse();
}

export function activeLifeGoalPlans(): LifeGoalPlan[] {
  return loadStore().plans.filter((p) => p.state === "active");
}

export function resolveGoalTargetDate(text: string, nowMs = Date.now()): { ms: number; isoDay: string } | null {
  const p = appParts(nowMs, "Asia/Shanghai");
  const isoM = /(20\d\d)[-/.](\d{1,2})[-/.](\d{1,2})/.exec(text);
  if (isoM) {
    const y = Number(isoM[1]), m = Number(isoM[2]), d = Number(isoM[3]);
    const ms = Date.UTC(y, m - 1, d, 10, 0, 0);
    return { ms, isoDay: `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` };
  }
  const mdM = /(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/.exec(text);
  if (mdM) {
    let y = p.year;
    const m = Number(mdM[1]), d = Number(mdM[2]);
    let ms = Date.UTC(y, m - 1, d, 10, 0, 0);
    if (ms < nowMs - 3 * 86_400_000) {
      y += 1;
      ms = Date.UTC(y, m - 1, d, 10, 0, 0);
    }
    return { ms, isoDay: `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` };
  }
  if (/本?月底|这个月底/.test(text)) {
    const lastDay = new Date(Date.UTC(p.year, p.month, 0)).getUTCDate();
    const ms = Date.UTC(p.year, p.month - 1, lastDay, 10, 0, 0);
    return { ms, isoDay: `${p.year}-${String(p.month).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}` };
  }
  if (/下个?月底/.test(text)) {
    const nextM = p.month === 12 ? 1 : p.month + 1;
    const nextY = p.month === 12 ? p.year + 1 : p.year;
    const lastDay = new Date(Date.UTC(nextY, nextM, 0)).getUTCDate();
    const ms = Date.UTC(nextY, nextM - 1, lastDay, 10, 0, 0);
    return { ms, isoDay: `${nextY}-${String(nextM).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}` };
  }
  const weeksM = /(\d{1,2})\s*周(?:内|左右|计划)?/.exec(text);
  if (weeksM) {
    const ms = nowMs + Number(weeksM[1]) * 7 * 86_400_000;
    return { ms, isoDay: appDayKey(ms) };
  }
  const daysM = /(\d{1,2})\s*天(?:内|左右|计划)?/.exec(text);
  if (daysM) {
    const ms = nowMs + Number(daysM[1]) * 86_400_000;
    return { ms, isoDay: appDayKey(ms) };
  }
  return null;
}

export function classifyGoalCategory(text: string): GoalPlanCategory {
  if (/(?:旅行|旅游|出游|出行|回家|返乡|度假|去.{1,6}(?:玩|逛))/.test(text)) return "travel";
  if (/(?:健身|跑步|减脂|锻炼|运动|体能|增肌|减肥|早睡|作息)/.test(text)) return "fitness";
  if (/(?:考试|备考|答辩|论文|考研|考证|雅思|托福|六级|四级|复习)/.test(text)) return "study_exam";
  if (/(?:项目|汇报|作品集|求职|面试|简历|上线|发布|搬家|租房)/.test(text)) return "project_prep";
  if (/(?:生日|派对|聚会|送礼|周年|婚礼|体检|看牙)/.test(text)) return "life_event";
  return "custom";
}

function buildStepId(idx: number): string {
  return `step_${idx + 1}_${crypto.randomBytes(2).toString("hex")}`;
}

export function buildPhasedGoalSteps(
  category: GoalPlanCategory,
  title: string,
  nowMs: number,
  targetMs?: number,
): GoalPlanStep[] {
  const spanMs = targetMs && targetMs > nowMs + 3 * 86_400_000 ? targetMs - nowMs : 14 * 86_400_000;
  const atFrac = (f: number) => Math.round(nowMs + spanMs * f);

  const templates: Record<GoalPlanCategory, Array<{ title: string; phaseLabel: string; frac: number; keywords: string[] }>> = {
    travel: [
      { title: "定好出行日期并搞定往返车票/机票", phaseLabel: "第 1 步 · 交通锁定", frac: 0.2, keywords: ["车票", "高铁", "机票", "订票", "买票", "出票"] },
      { title: "预订住宿并列好想去的地方与预算", phaseLabel: "第 2 步 · 住宿路线", frac: 0.5, keywords: ["酒店", "民宿", "住宿", "攻略", "路线", "预算"] },
      { title: "出发前查目的地天气并打包证件与衣物", phaseLabel: "第 3 步 · 打包清点", frac: 0.85, keywords: ["打包", "行李", "充电宝", "身份证", "天气"] },
      { title: "临行前确认门窗与家中电器已关闭", phaseLabel: "第 4 步 · 临行快检", frac: 0.98, keywords: ["出发", "关灯", "门窗", "到站"] },
    ],
    fitness: [
      { title: "排定每周固定 3 次训练时段并避开课表冲突", phaseLabel: "第 1 周 · 定节律", frac: 0.15, keywords: ["训练计划", "健身时段", "跑步计划", "课表"] },
      { title: "完成首周轻负荷适应期热身与体能基线记录", phaseLabel: "第 1–2 周 · 适应期", frac: 0.4, keywords: ["跑步", "健身", "锻炼", "打卡", "运动"] },
      { title: "稳步提升训练时长，并配合手表看心率与睡眠恢复", phaseLabel: "第 2–3 周 · 巩固期", frac: 0.72, keywords: ["体能", "心率", "睡眠", "力量训练", "有氧"] },
      { title: "阶段复盘体重/精力变化并定下一阶段目标", phaseLabel: "收官 · 复盘升级", frac: 0.95, keywords: ["复盘", "体重", "体脂", "总结"] },
    ],
    study_exam: [
      { title: "梳理核心考点/提纲，归拢资料目录与 Rana 收藏", phaseLabel: "第 1 步 · 资料框架", frac: 0.2, keywords: ["提纲", "大纲", "资料", "考点", "文献"] },
      { title: "分模块推进主体初稿或核心题型刷题", phaseLabel: "第 2 步 · 主体推进", frac: 0.55, keywords: ["初稿", "刷题", "真题", "完成", "正文"] },
      { title: "截止前做查漏补缺、格式核对或模拟演练", phaseLabel: "第 3 步 · 查漏演练", frac: 0.82, keywords: ["模拟", "修改", "查重", "演练", "格式"] },
      { title: "最终备份定稿并核对提交/考场时间与证件", phaseLabel: "第 4 步 · 临门收口", frac: 0.96, keywords: ["提交", "定稿", "准考证", "答辩"] },
    ],
    project_prep: [
      { title: "明确交付范围、里程碑与关键前置依赖", phaseLabel: "第 1 步 · 明确边界", frac: 0.2, keywords: ["方案", "范围", "里程碑", "分工"] },
      { title: "产出核心内容/原型初版并完成自检", phaseLabel: "第 2 步 · 核心产出", frac: 0.55, keywords: ["初版", "原型", "完成", "代码", "PPT"] },
      { title: "收集反馈并集中打磨关键细节", phaseLabel: "第 3 步 · 打磨修订", frac: 0.82, keywords: ["反馈", "修改", "优化", "评审"] },
      { title: "最终交付归档并留存版本备份", phaseLabel: "第 4 步 · 交付收尾", frac: 0.96, keywords: ["交付", "上线", "发布", "发送"] },
    ],
    life_event: [
      { title: "敲定时间、参与人和大致预算", phaseLabel: "第 1 步 · 定人定时", frac: 0.25, keywords: ["时间", "邀约", "预算", "名单"] },
      { title: "预订场地或提前采购礼物/必备物品", phaseLabel: "第 2 步 · 预订采购", frac: 0.6, keywords: ["预订", "礼物", "下单", "餐厅", "采购"] },
      { title: "提前 1 天二次确认细节与出行路线", phaseLabel: "第 3 步 · 临前确认", frac: 0.92, keywords: ["确认", "路线", "到位", "准备好了"] },
    ],
    custom: [
      { title: `拆清「${title.slice(0, 18)}」第一步最容易动手的起点`, phaseLabel: "第 1 步 · 起步", frac: 0.2, keywords: [title.slice(0, 8), "起步", "准备"] },
      { title: `推进「${title.slice(0, 18)}」核心主体部分`, phaseLabel: "第 2 步 · 主体推进", frac: 0.6, keywords: [title.slice(0, 8), "推进", "完成"] },
      { title: `收尾核对并完成「${title.slice(0, 18)}」`, phaseLabel: "第 3 步 · 收尾复盘", frac: 0.95, keywords: [title.slice(0, 8), "收尾", "搞定"] },
    ],
  };

  return templates[category].map((tpl, idx) => ({
    id: buildStepId(idx),
    order: idx + 1,
    title: tpl.title,
    phaseLabel: tpl.phaseLabel,
    dueAtMs: atFrac(tpl.frac),
    status: idx === 0 ? "active" : "pending",
    keywords: tpl.keywords,
  }));
}

export function createLifeGoalPlan(input: {
  rawGoal: string;
  title?: string;
  category?: GoalPlanCategory;
  customSteps?: Array<{ title: string; phaseLabel?: string; keywords?: string[] }>;
  nowMs?: number;
}): { plan: LifeGoalPlan; linkedTicketWatchId?: string } {
  const now = input.nowMs ?? Date.now();
  const rawGoal = filterSecrets(String(input.rawGoal || "").trim()).slice(0, 180);
  const cleanTitle = (input.title || rawGoal)
    .replace(/^(?:帮我|替我|给我)?(?:规划|安排|制定|立一个?|建一个?|准备)(?:一下|一个?)?/, "")
    .replace(/(?:的)?(?:多步)?(?:生活)?(?:目标|计划|方案)[：:]?\s*/g, "")
    .replace(/[。！!~～]+$/, "")
    .trim()
    .slice(0, 48) || "生活阶段目标";

  const category = input.category ?? classifyGoalCategory(rawGoal);
  const target = resolveGoalTargetDate(rawGoal, now);
  const steps: GoalPlanStep[] = input.customSteps?.length
    ? input.customSteps.slice(0, 8).map((s, idx) => ({
        id: buildStepId(idx),
        order: idx + 1,
        title: filterSecrets(s.title).slice(0, 90),
        phaseLabel: s.phaseLabel || `第 ${idx + 1} 步`,
        status: idx === 0 ? "active" : "pending",
        keywords: s.keywords?.length ? s.keywords : [s.title.slice(0, 8)],
      }))
    : buildPhasedGoalSteps(category, cleanTitle, now, target?.ms);

  let linkedTicketWatchId: string | undefined;
  if (category === "travel" && target && target.ms > now + 86_400_000 && target.ms <= now + 45 * 86_400_000) {
    const parsed = parseTicketSaleWatchRequest(`${target.isoDay} 车票 ${cleanTitle}`, now);
    if (parsed) {
      const { watcher } = addSmartWatcher({
        kind: "ticket_sale",
        title: `${cleanTitle.slice(0, 20)} 车票`,
        rawText: `目标联动：${rawGoal}`,
        ticket: { ...parsed.rule, autoCreated: true },
        now,
      });
      linkedTicketWatchId = watcher.id;
      if (steps[0]) steps[0].linkedWatchId = watcher.id;
    }
  }

  const plan: LifeGoalPlan = {
    id: `gp_${crypto.randomBytes(5).toString("hex")}`,
    title: cleanTitle,
    category,
    rawGoal,
    ...(target ? { targetDateIso: target.isoDay, targetDateMs: target.ms } : {}),
    state: "active",
    steps,
    createdAt: now,
    updatedAt: now,
  };

  const store = loadStore();
  store.plans.push(plan);
  saveStore();
  return { plan, linkedTicketWatchId };
}

function advanceActiveStep(plan: LifeGoalPlan, now: number): void {
  const hasActive = plan.steps.some((s) => s.status === "active");
  if (!hasActive) {
    const next = plan.steps.find((s) => s.status === "pending");
    if (next) next.status = "active";
  }
  const allClosed = plan.steps.every((s) => s.status === "done" || s.status === "skipped");
  if (allClosed && plan.state === "active") {
    plan.state = "completed";
  }
  plan.updatedAt = now;
}

export function setGoalPlanStepStatus(
  planId: string,
  stepId: string,
  status: GoalStepStatus,
  reason?: string,
  now = Date.now(),
): LifeGoalPlan | null {
  const store = loadStore();
  const plan = store.plans.find((p) => p.id === planId);
  if (!plan) return null;
  const step = plan.steps.find((s) => s.id === stepId);
  if (!step) return null;
  step.status = status;
  if (status === "done") {
    step.doneAt = now;
    if (reason) step.doneReason = reason.slice(0, 80);
  }
  advanceActiveStep(plan, now);
  saveStore();
  return plan;
}

export function archiveLifeGoalPlan(planId: string, now = Date.now()): LifeGoalPlan | null {
  const store = loadStore();
  const plan = store.plans.find((p) => p.id === planId);
  if (!plan) return null;
  plan.state = "archived";
  plan.updatedAt = now;
  saveStore();
  return plan;
}

const STEP_DONE_CUE_RE = /(?:搞定了|完成了|订好了|买好了|出票成功|购票成功|已预订|打包好了|交完了|做完了|安排好了|打卡完成)/;

export function reconcileGoalPlansWithSignals(opts: {
  smartWatchers?: readonly SmartWatcher[];
  recentDoneTodos?: readonly { what: string; doneAt?: number }[];
  observedLines?: readonly { at: number; text: string; source: string }[];
  now?: number;
}): Array<{ planTitle: string; stepTitle: string; planCompleted: boolean; reason: string }> {
  const now = opts.now ?? Date.now();
  const plans = activeLifeGoalPlans();
  if (!plans.length) return [];

  const watchersById = new Map((opts.smartWatchers ?? []).map((w) => [w.id, w]));
  const fulfilledTicketWatchers = (opts.smartWatchers ?? []).filter((w) => w.kind === "ticket_sale" && w.state === "fulfilled");
  const advanced: Array<{ planTitle: string; stepTitle: string; planCompleted: boolean; reason: string }> = [];
  let dirty = false;

  for (const plan of plans) {
    for (const step of plan.steps) {
      if (step.status !== "active" && step.status !== "pending") continue;
      let hitReason = "";

      if (step.linkedWatchId) {
        const w = watchersById.get(step.linkedWatchId);
        if (w && w.state === "fulfilled") {
          hitReason = `关联盯守已履约（${w.ticket?.confirmedTrip?.carrierCode || "已购票"}）`;
        }
      } else if (plan.category === "travel" && step.order === 1 && plan.targetDateMs) {
        const matched = fulfilledTicketWatchers.find(
          (w) => w.ticket?.travelDateMs && Math.abs(w.ticket.travelDateMs - plan.targetDateMs!) <= 3 * 86_400_000,
        );
        if (matched) hitReason = `已检测到出票行程（${matched.ticket?.confirmedTrip?.carrierCode || "已购票"}）`;
      }

      if (!hitReason && opts.recentDoneTodos?.length) {
        const todoHit = opts.recentDoneTodos.find((t) =>
          step.keywords.some((k) => k.length >= 2 && t.what.includes(k))
          && (t.what.includes(plan.title.slice(0, 4)) || step.keywords.filter((k) => t.what.includes(k)).length >= 2),
        );
        if (todoHit) hitReason = `对应待办已结项「${todoHit.what.slice(0, 24)}」`;
      }

      if (!hitReason && opts.observedLines?.length) {
        const obsHit = opts.observedLines.find((o) =>
          o.at >= plan.createdAt
          && STEP_DONE_CUE_RE.test(o.text)
          && step.keywords.some((k) => k.length >= 2 && o.text.includes(k)),
        );
        if (obsHit) hitReason = `见闻已确认（${obsHit.source}）`;
      }

      if (hitReason) {
        step.status = "done";
        step.doneAt = now;
        step.doneReason = hitReason;
        advanceActiveStep(plan, now);
        dirty = true;
        advanced.push({
          planTitle: plan.title,
          stepTitle: step.title,
          planCompleted: plan.state === "completed",
          reason: hitReason,
        });
      }
    }
  }

  if (dirty) saveStore();
  return advanced;
}

export function extractGoalPlanNextStepHints(plans: readonly LifeGoalPlan[] = activeLifeGoalPlans(), now = Date.now()): GoalPlanNextStepHint[] {
  const out: GoalPlanNextStepHint[] = [];
  for (const p of plans) {
    if (p.state !== "active") continue;
    const cur = p.steps.find((s) => s.status === "active") ?? p.steps.find((s) => s.status === "pending");
    if (!cur) continue;
    const doneCount = p.steps.filter((s) => s.status === "done" || s.status === "skipped").length;
    const totalCount = p.steps.length;
    const hrsUntilDue = cur.dueAtMs ? (cur.dueAtMs - now) / 3_600_000 : Infinity;
    const staleDays = (now - p.updatedAt) / 86_400_000;
    const urgent = hrsUntilDue <= 48;
    if (hrsUntilDue > 72 && staleDays < 2 && now - p.createdAt > 24 * 3_600_000) continue;

    const dueHint = cur.dueAtMs
      ? hrsUntilDue <= 0
        ? "已到建议推进窗口"
        : hrsUntilDue < 24
          ? `建议 ${Math.max(1, Math.round(hrsUntilDue))} 小时内完成`
          : `建议 ${Math.round(hrsUntilDue / 24)} 天内完成`
      : "按节奏推进即可";

    out.push({
      planId: p.id,
      planTitle: p.title,
      stepId: cur.id,
      stepTitle: cur.title,
      phaseLabel: cur.phaseLabel,
      progressText: `${doneCount}/${totalCount}`,
      doneCount,
      totalCount,
      urgent,
      dueHint,
    });
  }
  return out.sort((a, b) => Number(b.urgent) - Number(a.urgent)).slice(0, 2);
}

const CREATE_GOAL_PLAN_RE = /(?:帮我|替我|给我)?(?:规划|安排|制定|立一个?|建一个?).{0,24}(?:目标|计划|旅行|旅游|健身|备考|方案)|(?:我想|打算|准备).{2,30}(?:帮我拆一下步骤|帮我排个计划|做成多步目标)/;
const QUERY_GOAL_PLAN_RE = /(?:目标|生活计划|阶段计划).{0,6}(?:进度|怎么样|有哪些|到哪一步)|看看我的(?:目标|生活计划)/;

export function tryHandleGoalPlanChat(text: string, now = Date.now()): string | null {
  const t = text.trim();
  if (!t) return null;

  if (QUERY_GOAL_PLAN_RE.test(t)) {
    const active = activeLifeGoalPlans();
    if (!active.length) {
      return "（系统：目前还没有进行中的多步生活目标计划。可以告诉他随时说「帮我规划一个月底前去某地旅行/四周健身计划」就能自动拆步骤跟进。）";
    }
    const lines = active.slice(0, 4).map((p) => {
      const done = p.steps.filter((s) => s.status === "done" || s.status === "skipped").length;
      const cur = p.steps.find((s) => s.status === "active") ?? p.steps.find((s) => s.status === "pending");
      return `「${p.title}」(${done}/${p.steps.length}，下一步：${cur ? cur.title : "已全部完成"})`;
    });
    return `（系统：当前进行中的多步生活目标有：${lines.join("；")}。简短清晰报给他即可。）`;
  }

  if (CREATE_GOAL_PLAN_RE.test(t) && t.length >= 8) {
    const { plan, linkedTicketWatchId } = createLifeGoalPlan({ rawGoal: t, nowMs: now });
    const stepBrief = plan.steps.map((s) => `${s.order}. ${s.title}`).join(" → ");
    const linkNote = linkedTicketWatchId ? "，并已自动联动挂起车票预售盯守" : "";
    return `（系统：已为主人创建多步生活目标「${plan.title}」（共 ${plan.steps.length} 步：${stepBrief}）${linkNote}。后续会在合适节点轻声推下一步，买票或办完某步也会自动核销打勾。简洁自然告诉他。）`;
  }

  if (STEP_DONE_CUE_RE.test(t)) {
    const active = activeLifeGoalPlans();
    for (const p of active) {
      const cur = p.steps.find((s) => s.status === "active");
      if (!cur) continue;
      if (cur.keywords.some((k) => k.length >= 2 && t.includes(k)) || t.includes(p.title.slice(0, 4))) {
        const updated = setGoalPlanStepStatus(p.id, cur.id, "done", "主人对话确认完成", now);
        if (!updated) continue;
        const next = updated.steps.find((s) => s.status === "active");
        return updated.state === "completed"
          ? `（系统：多步目标「${updated.title}」的最后一步「${cur.title}」已打勾，整个目标全部达成！开心祝贺他。）`
          : `（系统：已把目标「${updated.title}」的「${cur.title}」标为完成，下一步是「${next?.title || "收尾"}」。轻快告诉他进度即可。）`;
      }
    }
  }

  return null;
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  let raw = "";
  for await (const chunk of req) {
    raw += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
    if (raw.length > 32_768) break;
  }
  if (!raw.trim()) return {};
  try { return JSON.parse(raw) as Record<string, unknown>; } catch { return {}; }
}

export async function handleLifeGoalPlansHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<boolean> {
  const urlPath = (req.url || "").split("?")[0];
  if (!urlPath.startsWith("/api/life-goals")) return false;

  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };
  if (req.method === "OPTIONS") { res.writeHead(204, cors); res.end(); return true; }
  if (!isLoopback(req.socket?.remoteAddress)) {
    res.writeHead(403, { ...cors, "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: "仅允许本机回环访问" }));
    return true;
  }

  const json = (status: number, body: unknown) => {
    res.writeHead(status, { ...cors, "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(body));
  };

  if (req.method === "GET" && urlPath === "/api/life-goals") {
    if (privacyOn()) { json(200, { ok: true, privacyMasked: true, plans: [] }); return true; }
    json(200, { ok: true, privacyMasked: false, plans: listLifeGoalPlans() });
    return true;
  }

  if (req.method === "POST" && urlPath === "/api/life-goals") {
    if (privacyOn()) { json(423, { ok: false, error: "隐私模式开启中" }); return true; }
    const body = await readJsonBody(req);
    const goal = String(body.goal ?? body.rawGoal ?? body.title ?? "").trim();
    if (goal.length < 3) { json(400, { ok: false, error: "请填写目标描述（至少 3 个字）" }); return true; }
    const created = createLifeGoalPlan({ rawGoal: goal });
    json(200, { ok: true, ...created });
    return true;
  }

  const stepM = /^\/api\/life-goals\/([a-zA-Z0-9_-]+)\/steps\/([a-zA-Z0-9_-]+)\/status$/.exec(urlPath);
  if (req.method === "POST" && stepM) {
    const body = await readJsonBody(req);
    const st = body.status === "done" || body.status === "skipped" || body.status === "active" || body.status === "pending"
      ? body.status
      : "done";
    const updated = setGoalPlanStepStatus(stepM[1], stepM[2], st, typeof body.reason === "string" ? body.reason : "控制台更新");
    json(updated ? 200 : 404, updated ? { ok: true, plan: updated } : { ok: false, error: "未找到该目标或步骤" });
    return true;
  }

  const archM = /^\/api\/life-goals\/([a-zA-Z0-9_-]+)\/archive$/.exec(urlPath);
  if (req.method === "POST" && archM) {
    const updated = archiveLifeGoalPlan(archM[1]);
    json(updated ? 200 : 404, updated ? { ok: true, plan: updated } : { ok: false, error: "未找到该目标" });
    return true;
  }

  return false;
}
