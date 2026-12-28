import type http from "node:http";
import { setQuestBudget } from "../appTasks/quests";
import { listSmartScenes } from "../devices/smartScenes";
import { memoryDb } from "../memory";
import { privacyOn } from "../privacy";
import { appDayKey } from "../timezone";
import { autoAdvanceStatusView, updateAutoAdvanceConfig } from "./todoAutoAdvance";
import { getLifeAutonomyPrefs } from "../life/lifeAutonomy";

export interface AutonomyRuleItem {
  id: string;
  tier: "auto" | "confirm" | "forbidden";
  title: string;
  detail: string;
  enabled: boolean;
  configurable: boolean;
  badge?: string;
}

export interface AutonomyCostSummary {
  dayKey: string;
  questBudgetYuan: number;
  questSpentYuan: number;
  autoAdvanceUsed: number;
  autoAdvanceCap: number;
  apiCallsToday: number;
  promptTokensToday: number;
  completionTokensToday: number;
  byModel: Array<{ model: string; calls: number; promptTokens: number; completionTokens: number }>;
}

export interface RecentAutonomousAction {
  at: number;
  kind: "auto_advance" | "smart_scene";
  title: string;
  detail: string;
}

export interface AutonomyMatrixView {
  privacyActive: boolean;
  columns: {
    auto: AutonomyRuleItem[];
    confirm: AutonomyRuleItem[];
    forbidden: AutonomyRuleItem[];
  };
  cost: AutonomyCostSummary;
  recentActions: RecentAutonomousAction[];
}

export interface AutonomyMatrixDeps {
  now?: number;
  privacy?: boolean;
}

function readRealCostSummary(dayKey: string, autoAdvanceUsed: number, autoAdvanceCap: number): AutonomyCostSummary {
  const db = memoryDb();
  let questBudgetYuan = 5;
  let questSpentYuan = 0;
  let apiCallsToday = 0;
  let promptTokensToday = 0;
  let completionTokensToday = 0;
  const byModel: AutonomyCostSummary["byModel"] = [];

  if (db) {
    try {
      const bRow = db.prepare("SELECT limit_yuan FROM quest_budget_days WHERE day = ?").get(dayKey) as { limit_yuan?: number } | undefined;
      if (typeof bRow?.limit_yuan === "number" && Number.isFinite(bRow.limit_yuan)) {
        questBudgetYuan = bRow.limit_yuan;
      } else {
        const latest = db.prepare("SELECT limit_yuan FROM quest_budget_days ORDER BY day DESC LIMIT 1").get() as { limit_yuan?: number } | undefined;
        if (typeof latest?.limit_yuan === "number" && Number.isFinite(latest.limit_yuan)) {
          questBudgetYuan = latest.limit_yuan;
        }
      }
    } catch {  }
    try {
      const sRow = db.prepare("SELECT COALESCE(SUM(yuan), 0) AS total FROM quest_spend WHERE day = ?").get(dayKey) as { total?: number } | undefined;
      if (typeof sRow?.total === "number" && Number.isFinite(sRow.total)) {
        questSpentYuan = Number(sRow.total.toFixed(4));
      }
    } catch {  }
    try {
      const rows = db.prepare(
        "SELECT model, calls, prompt_tokens, completion_tokens FROM usage_daily WHERE day = ? ORDER BY calls DESC",
      ).all(dayKey) as Array<{ model: string; calls: number; prompt_tokens: number; completion_tokens: number }>;
      for (const r of rows) {
        apiCallsToday += Number(r.calls) || 0;
        promptTokensToday += Number(r.prompt_tokens) || 0;
        completionTokensToday += Number(r.completion_tokens) || 0;
        byModel.push({
          model: r.model,
          calls: Number(r.calls) || 0,
          promptTokens: Number(r.prompt_tokens) || 0,
          completionTokens: Number(r.completion_tokens) || 0,
        });
      }
    } catch {  }
  }

  return {
    dayKey,
    questBudgetYuan,
    questSpentYuan,
    autoAdvanceUsed,
    autoAdvanceCap,
    apiCallsToday,
    promptTokensToday,
    completionTokensToday,
    byModel,
  };
}

export function buildAutonomyMatrixView(deps: AutonomyMatrixDeps = {}): AutonomyMatrixView {
  const now = deps.now ?? Date.now();
  const dayKey = appDayKey(now);
  const priv = deps.privacy ?? privacyOn();

  let adv: ReturnType<typeof autoAdvanceStatusView> | null = null;
  try { adv = autoAdvanceStatusView(now); } catch {  }
  let scenes: ReturnType<typeof listSmartScenes> = [];
  try { scenes = listSmartScenes(); } catch {  }

  const enabledAutoScenes = scenes.filter((s) => s.enabled && s.triggerMode !== "phrase" && !s.requireConfirm);
  const confirmScenes = scenes.filter((s) => s.enabled && s.requireConfirm);
  const lifePrefs = (() => { try { return getLifeAutonomyPrefs(); } catch { return null; } })();
  const lifeOnDomains = lifePrefs ? Object.values(lifePrefs.domains).filter(Boolean).length : 0;

  const columns: AutonomyMatrixView["columns"] = {
    auto: [
      {
        id: "todo_auto_advance",
        tier: "auto",
        title: "重要待办静默筹备与多页模板拼合",
        detail: "按重要度评分在每日限额内自动整理参考包与模板拼合，绝不外发或修改原件",
        enabled: adv?.config.enabled ?? true,
        configurable: true,
        badge: adv ? `今日 ${adv.todayUsed}/${adv.config.dailyCap} 次` : undefined,
      },
      {
        id: "prep_cards",
        tier: "auto",
        title: "重要日程行动准备卡",
        detail: "考前/会前/出行前自动融合脱敏天气、出门建议、本机文件检查与群补充",
        enabled: true,
        configurable: false,
        badge: "零模型费用",
      },
      {
        id: "cross_source_discharge",
        tier: "auto",
        title: "跨渠道回执与证据交叉销账",
        detail: "物流回执、通知+随身听交叉印证、微信已办回溯自动划掉待办（24h 可一键恢复）",
        enabled: true,
        configurable: false,
        badge: "可撤销",
      },
      {
        id: "safe_scenes",
        tier: "auto",
        title: "安全类智能家居自动联动",
        detail: "灯光/屏幕休眠/副屏切态等无断电风险的自动场景（带边沿防抖与 45s 防乒乓）",
        enabled: enabledAutoScenes.length > 0,
        configurable: false,
        badge: `${enabledAutoScenes.length} 条启用中`,
      },
      {
        id: "life_autonomy",
        tier: "auto",
        title: "生活主动副驾驶（时令饮食 / 天气骤变 / 顺路合单 / 精力护航）",
        detail: "零额外模型费用；按 7 个生活域独立开关与每日触达上限在空闲时段轻声提醒，绝不污染严肃待办",
        enabled: Boolean(lifePrefs?.enabled && lifeOnDomains > 0),
        configurable: false,
        badge: lifePrefs ? `${lifeOnDomains}/7 域 · 上限 ${lifePrefs.dailyNudgeCap}/天` : "零模型费用",
      },
    ],
    confirm: [
      {
        id: "away_home_check",
        tier: "confirm",
        title: "离家忘关智能家居巡检与一键关停",
        detail: "离开家门后只发确认微卡提醒忘关的灯光/空调，等你点击确认才远程关闭，绝不私自断电",
        enabled: Boolean(lifePrefs?.enabled && lifePrefs.domains.homeSafety),
        configurable: false,
        badge: "先问再关",
      },
      {
        id: "new_todo_offers",
        tier: "confirm",
        title: "微信 / 随身听新待办确认",
        detail: "识别到潜在待办先挂待确认卡片，等你点头后才入正式待办并放出帮办",
        enabled: true,
        configurable: false,
        badge: "先问再记",
      },
      {
        id: "power_off_scenes",
        tier: "confirm",
        title: "插座断电与批量关闭控制",
        detail: "涉及供电口断电或多台设备同时关闭时强制二次确认",
        enabled: true,
        configurable: false,
        badge: confirmScenes.length ? `${confirmScenes.length} 条需确认规则` : "硬闸启用",
      },
      {
        id: "quest_deliverables",
        tier: "confirm",
        title: "任务工作台成稿与改稿交付",
        detail: "产出文件只落独立任务文件夹，审阅确认与改稿均由你把关",
        enabled: true,
        configurable: false,
      },
      {
        id: "hardware_profiling",
        tier: "confirm",
        title: "陌生硬件首次接入能力建档",
        detail: "AI 一次性归档 6 类能力原语并汇报给用户核对，未解码私有码诚实标 opaque",
        enabled: true,
        configurable: false,
      },
    ],
    forbidden: [
      {
        id: "external_pay_send",
        tier: "forbidden",
        title: "外部支付、转账与替你发消息",
        detail: "绝不代替用户对外发送微信/邮件、执行支付或提交网申表单",
        enabled: true,
        configurable: false,
        badge: "代码硬地板",
      },
      {
        id: "destructive_fs",
        tier: "forbidden",
        title: "删除、覆盖或清空用户原文件",
        detail: "任何后台推进只写独立筹备目录，绝不破坏电脑已有文档",
        enabled: true,
        configurable: false,
        badge: "代码硬地板",
      },
      {
        id: "privacy_gate",
        tier: "forbidden",
        title: "隐私模式零上云、零后台抓取",
        detail: priv ? "当前隐私模式已开启：所有后台云端抽取与推进已全面静默冻结" : "隐私模式开启时立即全局停用云端识别与后台推进",
        enabled: true,
        configurable: false,
        badge: priv ? "当前冻结中" : "实时守卫",
      },
      {
        id: "non_owner_guard",
        tier: "forbidden",
        title: "非本人来源禁止触发写动作",
        detail: "旁人/访客语音与未核验来源一律硬拒控设备、建规则或改授权",
        enabled: true,
        configurable: false,
        badge: "声纹/来源锁",
      },
    ],
  };

  const cost = readRealCostSummary(
    dayKey,
    adv?.todayUsed ?? 0,
    adv?.config.dailyCap ?? 3,
  );

  const recentActions: RecentAutonomousAction[] = [];
  for (const r of adv?.recent ?? []) {
    if (appDayKey(r.at) !== dayKey) continue;
    recentActions.push({
      at: r.at,
      kind: "auto_advance",
      title: `主动筹备「${r.what.slice(0, 26)}」`,
      detail: r.summary,
    });
  }
  for (const s of scenes) {
    if (!s.lastTriggeredAt || appDayKey(s.lastTriggeredAt) !== dayKey) continue;
    recentActions.push({
      at: s.lastTriggeredAt,
      kind: "smart_scene",
      title: `自动场景「${s.name}」`,
      detail: s.actions.map((a) => `${a.alias}·${a.service}`).join("、"),
    });
  }
  recentActions.sort((a, b) => b.at - a.at);

  return {
    privacyActive: priv,
    columns,
    cost,
    recentActions: recentActions.slice(0, 12),
  };
}

function readJsonBody(req: http.IncomingMessage, maxBytes = 64 * 1024): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (c: Buffer) => {
      total += c.length;
      if (total > maxBytes) { req.destroy(); reject(new Error("body_too_large")); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      try {
        const s = Buffer.concat(chunks).toString("utf8").trim();
        resolve(s ? (JSON.parse(s) as Record<string, unknown>) : {});
      } catch {
        reject(new Error("bad_json"));
      }
    });
    req.on("error", reject);
  });
}

export async function handleAutonomyMatrixHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<boolean> {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  if (url.pathname !== "/api/agent/autonomy-matrix") return false;
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    });
    res.end();
    return true;
  }
  if (req.method === "GET") {
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store",
    });
    res.end(JSON.stringify({ ok: true, ...buildAutonomyMatrixView() }));
    return true;
  }
  if (req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      if (typeof body.autoAdvanceEnabled === "boolean" || body.autoAdvanceCap !== undefined) {
        updateAutoAdvanceConfig({
          ...(typeof body.autoAdvanceEnabled === "boolean" ? { enabled: body.autoAdvanceEnabled } : {}),
          ...(body.autoAdvanceCap !== undefined ? { dailyCap: Number(body.autoAdvanceCap) } : {}),
        });
      }
      if (typeof body.questBudgetYuan === "number" && Number.isFinite(body.questBudgetYuan) && body.questBudgetYuan >= 0 && body.questBudgetYuan <= 200) {
        setQuestBudget(body.questBudgetYuan);
      }
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
      });
      res.end(JSON.stringify({ ok: true, ...buildAutonomyMatrixView() }));
    } catch (e) {
      res.writeHead(400, { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*" });
      res.end(JSON.stringify({ ok: false, error: e instanceof Error ? e.message : "bad_request" }));
    }
    return true;
  }
  return false;
}
