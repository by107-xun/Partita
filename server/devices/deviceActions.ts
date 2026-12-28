import fs from "node:fs";
import { recordFact } from "../factLedger";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import {
  listStandingRules,
  proposeStandingRule,
  updateStandingRule,
  type StandingRule,
  type TicketActor,
} from "../tickets/longrun";
import { canWriteActionAuto, type ReadbackSpec } from "../workGrants";
import { HARD_FLOOR_DEVICE_RE, type DeviceCard } from "./deviceCards";
import { appDayKey, appParts } from "../timezone";

export type DeviceActionDecision =
  | { decision: "allow_auto"; reason: string; readback?: ReadbackSpec }
  | { decision: "ask"; reason: string }
  | { decision: "floor"; reason: string }
  | { decision: "deny"; reason: string };

export function evaluateDeviceAction(
  card: Pick<DeviceCard, "id" | "name" | "reachability" | "actions">,
  actionId: string,
  opts: {
    allowAutoWrite?: boolean;
    ownerGrantedDevice?: boolean;
    privacyEnabled?: boolean;
  } = {},
): DeviceActionDecision {
  const action = card.actions.find((a) => a.id === actionId);
  if (!action) {
    return { decision: "deny", reason: `设备「${card.name}」未声明动作「${actionId}」` };
  }
  const priv = opts.privacyEnabled ?? privacyOn();
  if (priv && card.reachability === "vendor_cloud") {
    return { decision: "deny", reason: "隐私模式已开启，禁止走厂家云控制或读取设备" };
  }
  if (action.kind === "read") {
    return { decision: "allow_auto", reason: "只读设备状态，无需打扰用户" };
  }
  if (action.safety === "hard_floor" || HARD_FLOOR_DEVICE_RE.test(`${card.name} ${action.id} ${action.name}`)) {
    return { decision: "floor", reason: `硬地板：${card.name} 的「${action.name}」涉及安全/外发，每次必须用户点头` };
  }
  const rb = canWriteActionAuto(action.readbackAction ?? "");
  if (!rb.allowed) {
    return { decision: "ask", reason: rb.reason };
  }
  if (opts.allowAutoWrite && opts.ownerGrantedDevice) {
    return { decision: "allow_auto", reason: `已获设备授权且登记读回（${rb.readback.label}）`, readback: rb.readback };
  }
  return { decision: "ask", reason: `写动作「${action.name}」默认需用户确认` };
}

export interface DeviceActionExecResult {
  ok: boolean;
  executed: boolean;
  verified: boolean;
  detail: string;
  observedState?: string;
}

export async function executeDeviceActionWithReadback(params: {
  card: Pick<DeviceCard, "id" | "name">;
  actionName: string;
  expectedDesc: string;
  execute: () => Promise<{ ok: boolean; detail?: string }>;
  readback: () => Promise<{ matched: boolean; observed: string }>;
  logFact?: (kind: "device_act", what: string, ok: boolean) => void;
}): Promise<DeviceActionExecResult> {
  const factFn = params.logFact ?? ((kind, what, ok) => recordFact(kind, what, ok));
  let execRes: { ok: boolean; detail?: string };
  try {
    execRes = await params.execute();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    factFn("device_act", `${params.card.name}·${params.actionName}（下发异常：${msg}）`, false);
    return { ok: false, executed: false, verified: false, detail: `指令下发失败：${msg}` };
  }
  if (!execRes.ok) {
    const why = execRes.detail || "设备返回失败";
    factFn("device_act", `${params.card.name}·${params.actionName}（${why}）`, false);
    return { ok: false, executed: false, verified: false, detail: `执行未成功：${why}` };
  }

  let rbRes: { matched: boolean; observed: string };
  try {
    rbRes = await params.readback();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    factFn("device_act", `${params.card.name}·${params.actionName}（读回校验异常：${msg}）`, false);
    return { ok: false, executed: true, verified: false, detail: `已发指令但读回校验失败：${msg}` };
  }
  if (!rbRes.matched) {
    factFn("device_act", `${params.card.name}·${params.actionName}（期望 ${params.expectedDesc}，读回 ${rbRes.observed}）`, false);
    return {
      ok: false,
      executed: true,
      verified: false,
      observedState: rbRes.observed,
      detail: `读回对不上：期望「${params.expectedDesc}」，实际读回「${rbRes.observed}」`,
    };
  }

  factFn("device_act", `${params.card.name}·${params.actionName}（读回确认：${rbRes.observed}）`, true);
  return {
    ok: true,
    executed: true,
    verified: true,
    observedState: rbRes.observed,
    detail: `已生效并读回确认：${rbRes.observed}`,
  };
}

export interface DeviceOnboardingStep {
  step: number;
  title: string;
  owner: "它" | "我";
  gate: "none" | "hard_floor_login" | "capability_gate" | "readback_check";
  note: string;
}

export interface DeviceOnboardingTemplate {
  deviceName: string;
  brand: string;
  reachability: "local_pc" | "lan_or_relay" | "vendor_cloud" | "home_hub";
  criteria: string[];
  steps: DeviceOnboardingStep[];
}

export function buildDeviceOnboardingTemplate(input: {
  deviceName: string;
  brand?: string;
  reachability?: DeviceOnboardingTemplate["reachability"];
}): DeviceOnboardingTemplate {
  const name = input.deviceName.trim() || "新设备";
  const brand = (input.brand ?? "").trim() || "待识别品牌";
  const reachability = input.reachability ?? "home_hub";
  const isHardFloor = HARD_FLOOR_DEVICE_RE.test(name);
  return {
    deviceName: name,
    brand,
    reachability,
    criteria: [
      `能只读获取到「${name}」的当前真实状态`,
      `发出一次写动作后，能再读回状态并与期望一致`,
      `用户说一句语音/文字指令，能触发动作并读回确认生效`,
    ],
    steps: [
      { step: 1, title: `认出设备型号与联网方式（${brand}）`, owner: "它", gate: "none", note: "确定走本机、局域网/小盒子还是厂家云" },
      { step: 2, title: `查「${brand}」接入协议与连接器（MCP / Home Assistant）`, owner: "它", gate: "none", note: "优先开放本地协议，确认从哪够得着" },
      { step: 3, title: "登录厂家账号 / 扫码配对授权", owner: "我", gate: "hard_floor_login", note: "硬地板：账号密码与配对由用户亲自完成" },
      { step: 4, title: "安装并启用设备连接器", owner: "我", gate: "capability_gate", note: "过能力增长人工闸门，用户点头才装" },
      { step: 5, title: "只读试采一次并挂进来源卡", owner: "它", gate: "none", note: "验证断了说不知道、不说没有" },
      { step: 6, title: "用户在场时试一次写动作 + 读回校验", owner: "我", gate: "readback_check", note: "读回对得上才算通过，结果记进事实账" },
      {
        step: 7,
        title: "登记设备卡并划定读写与安全档位",
        owner: "我",
        gate: "capability_gate",
        note: isHardFloor ? "检测到高危安全类设备，写动作强制永久硬地板（每次必问）" : "读免问；写动作登记读回后可按需开启授权",
      },
    ],
  };
}

export type DeviceControlActor = "owner" | "rule" | "external";

export interface DeviceControlEvent {
  deviceId: string;
  deviceName: string;
  metric: string;
  value: string;
  actor: DeviceControlActor;
  at: number;
}

interface DeviceHabitsFile {
  events: DeviceControlEvent[];
}

let habitsFileOverride: string | null = null;
let habitsCache: DeviceHabitsFile | null = null;

export function _setDeviceHabitsFileForTest(p: string | null): void {
  habitsFileOverride = p;
  habitsCache = null;
}

const habitsPath = () => habitsFileOverride ?? dataPath("device-habits.json");

function loadHabits(): DeviceHabitsFile {
  if (habitsCache) return habitsCache;
  try {
    const j = JSON.parse(fs.readFileSync(habitsPath(), "utf8")) as Partial<DeviceHabitsFile>;
    habitsCache = { events: Array.isArray(j?.events) ? j.events.slice(-400) : [] };
  } catch {
    habitsCache = { events: [] };
  }
  return habitsCache;
}

function saveHabits(data: DeviceHabitsFile): void {
  habitsCache = data;
  const p = habitsPath();
  try {
    const tmp = `${p}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
    try { fs.renameSync(tmp, p); } catch { fs.copyFileSync(tmp, p); fs.rmSync(tmp, { force: true }); }
  } catch {  }
}

export function recordDeviceControlEvent(ev: DeviceControlEvent): { recorded: boolean; countsForHabit: boolean } {
  if (privacyOn()) return { recorded: false, countsForHabit: false };
  const data = loadHabits();
  data.events.push({
    deviceId: ev.deviceId.trim().slice(0, 60),
    deviceName: ev.deviceName.trim().slice(0, 40),
    metric: ev.metric.trim().slice(0, 32),
    value: ev.value.trim().slice(0, 40),
    actor: ev.actor,
    at: Number(ev.at) || Date.now(),
  });
  if (data.events.length > 400) data.events = data.events.slice(-400);
  saveHabits(data);
  return { recorded: true, countsForHabit: ev.actor === "owner" };
}

export interface DeviceHabitCandidate {
  id: string;
  deviceId: string;
  deviceName: string;
  hour: number;
  metric: string;
  value: string;
  days: number;
  condition: string;
  action: string;
  origin: string;
}

const beijingDayAndHour = (ms: number): { day: string; hour: number } => {
  return { day: appDayKey(ms), hour: appParts(ms).hour };
};

export function detectDeviceHabitCandidates(
  events: readonly DeviceControlEvent[],
  opts: { minDays?: number } = {},
): DeviceHabitCandidate[] {
  const minDays = opts.minDays ?? 4;
  const groups = new Map<string, { sample: DeviceControlEvent; hour: number; days: Set<string> }>();
  for (const ev of events) {
    if (ev.actor !== "owner") continue;
    const { day, hour } = beijingDayAndHour(ev.at);
    const key = `${ev.deviceId}|${ev.metric}|${ev.value}|${hour}`;
    const g = groups.get(key) ?? { sample: ev, hour, days: new Set<string>() };
    g.days.add(day);
    groups.set(key, g);
  }
  const out: DeviceHabitCandidate[] = [];
  for (const [, g] of groups) {
    if (g.days.size < minDays) continue;
    const hh = `${String(g.hour).padStart(2, "0")}:00`;
    out.push({
      id: `device-habit:${g.sample.deviceId}:${g.sample.metric}:${g.hour}`,
      deviceId: g.sample.deviceId,
      deviceName: g.sample.deviceName,
      hour: g.hour,
      metric: g.sample.metric,
      value: g.sample.value,
      days: g.days.size,
      condition: `每天约 ${hh} 且你在家时`,
      action: `将${g.sample.deviceName}的${g.sample.metric}设为${g.sample.value}`,
      origin: `观察到你最近 ${g.days.size} 天在 ${hh} 前后亲手把${g.sample.deviceName}调到${g.sample.value}`,
    });
  }
  return out;
}

export function proposeDetectedDeviceHabits(now = Date.now(), minDays = 4): StandingRule[] {
  const candidates = detectDeviceHabitCandidates(loadHabits().events, { minDays });
  const existingIds = new Set(listStandingRules().map((r) => r.id));
  const created: StandingRule[] = [];
  for (const c of candidates) {
    if (existingIds.has(c.id)) continue;
    created.push(proposeStandingRule({
      id: c.id,
      title: `${c.deviceName}·${c.value}`,
      condition: c.condition,
      action: c.action,
      origin: c.origin,
      authTier: "ask",
    }, now));
  }
  return created;
}

export interface ParsedRuleEdit {
  ruleId: string;
  ruleTitle: string;
  patch: Partial<Pick<StandingRule, "condition" | "action">> & { status?: "active" | "paused" };
  confirmation: string;
}

export function parseStandingRuleVoiceEdit(
  text: string,
  rules: readonly StandingRule[],
): ParsedRuleEdit | null {
  const s = String(text || "").trim();
  if (!s || !rules.length) return null;
  if (!/(以后|规则|常驻|定时|每天|每晚|早上|晚上|停用|关闭|取消|暂停|恢复|重新开启|改成|调到|调成|设为)/.test(s)) {
    return null;
  }

  const wantPause = /(停用|暂停|先关掉|别自动|取消.*规则)/.test(s);
  const wantResume = /(恢复|重新开启|重新启用)/.test(s);

  let matched: StandingRule | null = null;
  let bestScore = 0;
  for (const r of rules) {
    const tokens = `${r.title} ${r.action}`.split(/[·\s，,。、：:()（）]+/).filter((t) => t.length >= 2);
    let score = 0;
    for (const tok of tokens) {
      if (s.includes(tok)) score += tok.length;
    }
    if (score === 0) continue;
    const stateBonus = wantPause
      ? (r.status === "active" ? 2 : 0)
      : wantResume
        ? (r.status === "paused" ? 2 : 0)
        : (r.status === "active" ? 2 : r.status === "paused" ? 1 : 0);
    const total = score * 10 + stateBonus;
    if (total > bestScore) {
      bestScore = total;
      matched = r;
    }
  }
  if (!matched && rules.length === 1 && /(规则|这条|那个)/.test(s)) {
    matched = rules[0];
  }
  if (!matched) return null;

  if (wantPause) {
    return {
      ruleId: matched.id,
      ruleTitle: matched.title,
      patch: { status: "paused" },
      confirmation: `好，已停用常驻规则「${matched.title}」。`,
    };
  }

  if (wantResume) {
    return {
      ruleId: matched.id,
      ruleTitle: matched.title,
      patch: { status: "active" },
      confirmation: `好，已恢复常驻规则「${matched.title}」（${matched.condition} → ${matched.action}）。`,
    };
  }

  const patch: Partial<Pick<StandingRule, "condition" | "action">> = {};
  const valMatch = s.match(/(?:调到|调成|改成|设为|开到)\s*([0-9]+(?:\.[0-9]+)?\s*(?:度|℃|%|档|分钟|小时)?|[^\s，,。！!？?]{1,16})/);
  if (valMatch?.[1]) {
    const newVal = valMatch[1].trim();
    const replaced = matched.action.replace(/[0-9]+(?:\.[0-9]+)?\s*(?:度|℃|%|档)/, newVal);
    patch.action = replaced !== matched.action ? replaced : `${matched.action}（改为 ${newVal}）`;
  }

  const timeMatch = s.match(/(?:改到|改成|每天|每晚|晚上|早上|上午|下午)\s*(\d{1,2})(?::|点)(\d{2})?(?:点)?/);
  if (timeMatch) {
    let h = Number(timeMatch[1]);
    const m = timeMatch[2] ? Number(timeMatch[2]) : 0;
    if (/晚上|每晚/.test(timeMatch[0]) && h >= 1 && h <= 11) h += 12;
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
      const hhmm = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
      const replaced = matched.condition.replace(/\d{1,2}:\d{2}/, hhmm);
      patch.condition = replaced !== matched.condition ? replaced : `每天约 ${hhmm}（${matched.condition}）`;
    }
  }

  if (!patch.action && !patch.condition) return null;
  const nextCond = patch.condition ?? matched.condition;
  const nextAct = patch.action ?? matched.action;
  return {
    ruleId: matched.id,
    ruleTitle: matched.title,
    patch,
    confirmation: `好，已把规则「${matched.title}」更新为：${nextCond} → ${nextAct}。`,
  };
}

export function applyStandingRuleVoiceEdit(
  text: string,
  actor: TicketActor,
  now = Date.now(),
): { ok: true; rule: StandingRule; confirmation: string } | { ok: false; reason: string } {
  if (actor !== "owner") return { ok: false, reason: "非本人来源不能语音修改常驻规则" };
  const parsed = parseStandingRuleVoiceEdit(text, listStandingRules());
  if (!parsed) return { ok: false, reason: "没听出要改哪条常驻规则或具体改法" };
  const res = updateStandingRule(parsed.ruleId, parsed.patch, actor, now);
  if (!res.ok) return res;
  return { ok: true, rule: res.rule, confirmation: parsed.confirmation };
}
