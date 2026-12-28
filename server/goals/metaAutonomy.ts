import fs from "node:fs";
import path from "node:path";
import type {
  DesktopAnchor,
  DesktopCommandPayload,
  MetaActionRecord,
  MetaIntensity,
  MetaSettingsView,
  MetaStateMsg,
} from "../../shared/protocol";
import { dataPath } from "../paths";
import { appDayKey } from "../timezone";

export const MAX_META_REFUSALS = 2;
const REFUSAL_WINDOW_MS = 10 * 60_000;
const SILENCE_ON_CALM_MS = 3 * 3600_000;
const MAX_RECENT_RECORDS = 24;

export interface MetaLightSnapshot {
  deviceKey: string;
  entityId: string;
  alias: string;
  state: string;
  brightnessPct?: number;
  colorTempKelvin?: number;
  rgbColor?: [number, number, number];
  savedAt: number;
}

interface MetaStoreFile {
  version: 1;
  settings: MetaSettingsView;
  dayKey: string;
  todayCount: number;
  lastActionAt: number;
  silencedUntil: number;
  lightSnapshot: MetaLightSnapshot | null;
  positionMovedByMeta: boolean;
  recent: MetaActionRecord[];
}

const INTENSITY_DEFAULTS: Record<MetaIntensity, { cooldownMin: number; dailyCap: number; refusalProb: number }> = {
  gentle: { cooldownMin: 90, dailyCap: 3, refusalProb: 0.14 },
  standard: { cooldownMin: 45, dailyCap: 6, refusalProb: 0.24 },
  lively: { cooldownMin: 25, dailyCap: 10, refusalProb: 0.34 },
};

const DEFAULT_SETTINGS: MetaSettingsView = {
  enabled: false,
  allowAmbientLight: true,
  allowEdgeMove: true,
  allowBoundedRefusal: true,
  intensity: "standard",
  cooldownMin: 45,
  dailyCap: 6,
};

let fileOverride: string | null = null;
function storePath(): string {
  return fileOverride ?? dataPath("meta-autonomy.json");
}

export function _setMetaFileForTest(p: string | null): void {
  fileOverride = p;
  refusalLog.clear();
}

function defaultStore(now = Date.now()): MetaStoreFile {
  return {
    version: 1,
    settings: { ...DEFAULT_SETTINGS },
    dayKey: appDayKey(now),
    todayCount: 0,
    lastActionAt: 0,
    silencedUntil: 0,
    lightSnapshot: null,
    positionMovedByMeta: false,
    recent: [],
  };
}

function loadStore(now = Date.now()): MetaStoreFile {
  const p = storePath();
  let st = defaultStore(now);
  try {
    if (fs.existsSync(p)) {
      const raw = JSON.parse(fs.readFileSync(p, "utf8")) as Partial<MetaStoreFile>;
      const intensity: MetaIntensity =
        raw.settings?.intensity === "gentle" || raw.settings?.intensity === "lively" ? raw.settings.intensity : "standard";
      st = {
        version: 1,
        settings: {
          enabled: raw.settings?.enabled === true,
          allowAmbientLight: raw.settings?.allowAmbientLight !== false,
          allowEdgeMove: raw.settings?.allowEdgeMove !== false,
          allowBoundedRefusal: raw.settings?.allowBoundedRefusal !== false,
          intensity,
          cooldownMin: Math.max(5, Math.min(240, Number(raw.settings?.cooldownMin ?? INTENSITY_DEFAULTS[intensity].cooldownMin) || 45)),
          dailyCap: Math.max(1, Math.min(20, Number(raw.settings?.dailyCap ?? INTENSITY_DEFAULTS[intensity].dailyCap) || 6)),
        },
        dayKey: typeof raw.dayKey === "string" ? raw.dayKey : appDayKey(now),
        todayCount: Math.max(0, Number(raw.todayCount ?? 0) || 0),
        lastActionAt: Number(raw.lastActionAt ?? 0) || 0,
        silencedUntil: Number(raw.silencedUntil ?? 0) || 0,
        lightSnapshot: raw.lightSnapshot && typeof raw.lightSnapshot.entityId === "string" ? raw.lightSnapshot : null,
        positionMovedByMeta: raw.positionMovedByMeta === true,
        recent: Array.isArray(raw.recent) ? raw.recent.slice(0, MAX_RECENT_RECORDS) : [],
      };
    }
  } catch {  }
  const today = appDayKey(now);
  if (st.dayKey !== today) {
    st.dayKey = today;
    st.todayCount = 0;
  }
  return st;
}

function saveStore(st: MetaStoreFile): void {
  const p = storePath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(st, null, 2), "utf8");
  fs.renameSync(tmp, p);
}

export function getMetaSettings(now = Date.now()): MetaSettingsView {
  return loadStore(now).settings;
}

export function setMetaSettings(patch: Partial<MetaSettingsView>, now = Date.now()): MetaStateMsg["payload"] {
  const st = loadStore(now);
  const nextIntensity: MetaIntensity =
    patch.intensity === "gentle" || patch.intensity === "standard" || patch.intensity === "lively"
      ? patch.intensity
      : st.settings.intensity;
  const preset = INTENSITY_DEFAULTS[nextIntensity];
  const intensityChanged = patch.intensity && patch.intensity !== st.settings.intensity;
  st.settings = {
    enabled: typeof patch.enabled === "boolean" ? patch.enabled : st.settings.enabled,
    allowAmbientLight: typeof patch.allowAmbientLight === "boolean" ? patch.allowAmbientLight : st.settings.allowAmbientLight,
    allowEdgeMove: typeof patch.allowEdgeMove === "boolean" ? patch.allowEdgeMove : st.settings.allowEdgeMove,
    allowBoundedRefusal: typeof patch.allowBoundedRefusal === "boolean" ? patch.allowBoundedRefusal : st.settings.allowBoundedRefusal,
    intensity: nextIntensity,
    cooldownMin: typeof patch.cooldownMin === "number"
      ? Math.max(5, Math.min(240, Math.round(patch.cooldownMin)))
      : (intensityChanged ? preset.cooldownMin : st.settings.cooldownMin),
    dailyCap: typeof patch.dailyCap === "number"
      ? Math.max(1, Math.min(20, Math.round(patch.dailyCap)))
      : (intensityChanged ? preset.dailyCap : st.settings.dailyCap),
  };
  if (patch.enabled === true && st.silencedUntil > now) {
    st.silencedUntil = 0;
  }
  saveStore(st);
  return toMetaStatePayload(st);
}

export function getMetaStatePayload(now = Date.now()): MetaStateMsg["payload"] {
  return toMetaStatePayload(loadStore(now));
}

function toMetaStatePayload(st: MetaStoreFile): MetaStateMsg["payload"] {
  return {
    settings: { ...st.settings },
    todayCount: st.todayCount,
    lastActionAt: st.lastActionAt,
    silencedUntil: st.silencedUntil,
    canRestoreLight: Boolean(st.lightSnapshot),
    canRestorePosition: st.positionMovedByMeta,
    recent: st.recent.slice(0, MAX_RECENT_RECORDS),
  };
}

export function calmDownMeta(now = Date.now()): MetaStateMsg["payload"] {
  const st = loadStore(now);
  st.silencedUntil = now + SILENCE_ON_CALM_MS;
  saveStore(st);
  return toMetaStatePayload(st);
}

export interface MetaSafetyContext {
  privacyOn: boolean;
  othersPresent: boolean;
  inMeetingOrClass: boolean;
  inGameOrFocus: boolean;
  isSleeping: boolean;
  petReplying: boolean;
  ownerSeated: boolean;
  atHome?: boolean;
  now?: number;
}

export interface MetaSafetyVerdict {
  allowed: boolean;
  reason: string;
}

export function evaluateMetaSafety(ctx: MetaSafetyContext): MetaSafetyVerdict {
  const now = ctx.now ?? Date.now();
  const st = loadStore(now);
  if (!st.settings.enabled) return { allowed: false, reason: "meta_disabled" };
  if (ctx.privacyOn) return { allowed: false, reason: "privacy_on" };
  if (ctx.othersPresent) return { allowed: false, reason: "others_present" };
  if (ctx.inMeetingOrClass) return { allowed: false, reason: "meeting_or_class" };
  if (ctx.inGameOrFocus) return { allowed: false, reason: "game_or_focus" };
  if (ctx.isSleeping) return { allowed: false, reason: "sleeping" };
  if (ctx.petReplying) return { allowed: false, reason: "pet_replying" };
  if (!ctx.ownerSeated) return { allowed: false, reason: "owner_not_seated" };
  if (st.silencedUntil > now) return { allowed: false, reason: "silenced_by_owner" };
  if (st.todayCount >= st.settings.dailyCap) return { allowed: false, reason: "daily_cap_reached" };
  if (st.lastActionAt > 0 && now - st.lastActionAt < st.settings.cooldownMin * 60_000) {
    return { allowed: false, reason: "cooldown" };
  }
  return { allowed: true, reason: "ok" };
}

const refusalLog = new Map<string, number[]>();

export interface MetaRefusalCheckInput {
  cmdKey: string;
  cmdLabel: string;
  isSafetyOrStop: boolean;
  privacyOn: boolean;
  othersPresent: boolean;
  inMeetingOrClass: boolean;
  now?: number;
  rng?: () => number;
}

export type MetaRefusalOutcome =
  | { decision: "comply" }
  | { decision: "comply_reluctant"; refusalsSoFar: number; systemNote: string }
  | { decision: "refuse"; refusalNumber: number; remainingRefusals: number; systemNote: string };

export function checkMetaRefusal(input: MetaRefusalCheckInput): MetaRefusalOutcome {
  const now = input.now ?? Date.now();
  const st = loadStore(now);
  if (
    !st.settings.enabled
    || !st.settings.allowBoundedRefusal
    || input.isSafetyOrStop
    || input.privacyOn
    || input.othersPresent
    || input.inMeetingOrClass
    || st.silencedUntil > now
  ) {
    return { decision: "comply" };
  }

  const prev = (refusalLog.get(input.cmdKey) ?? []).filter((t) => now - t <= REFUSAL_WINDOW_MS);
  if (prev.length >= MAX_META_REFUSALS) {
    refusalLog.delete(input.cmdKey);
    return {
      decision: "comply_reluctant",
      refusalsSoFar: prev.length,
      systemNote: `（Meta 模式：主人这件「${input.cmdLabel}」你前面已经小脾气拒绝过 ${prev.length} 次了，达到上限。系统现在已经乖乖帮你执行好了，请用有点不情愿、小声嘟囔但还是顺着主人的口吻告诉他已经办好了，绝不反悔。）`,
    };
  }

  const prob = INTENSITY_DEFAULTS[st.settings.intensity].refusalProb;
  const roll = (input.rng ?? Math.random)();
  if (roll >= prob) {
    return { decision: "comply" };
  }

  prev.push(now);
  refusalLog.set(input.cmdKey, prev);
  const refusalNumber = prev.length;
  const remainingRefusals = MAX_META_REFUSALS - refusalNumber;
  recordMetaAction(st, {
    kind: "refusal",
    summary: `小脾气拒绝「${input.cmdLabel}」（第 ${refusalNumber}/${MAX_META_REFUSALS} 次）`,
    notice: `这次有点不想干（${refusalNumber}/${MAX_META_REFUSALS}）`,
    restorable: false,
    countTowardsCap: false,
    now,
  });
  return {
    decision: "refuse",
    refusalNumber,
    remainingRefusals,
    systemNote: `（Meta 模式：你此刻有点小脾气/犯懒，决定暂时拒绝主人这句「${input.cmdLabel}」，这一轮系统没有执行。这是第 ${refusalNumber} 次拒绝（最多只能拒绝 ${MAX_META_REFUSALS} 次，再被催就会乖乖照办）。请用带点娇气、吐槽或耍赖但绝不伤人的语气回应，顺带让主人知道你是故意不想动，而不是听不懂或系统坏了。）`,
  };
}

function recordMetaAction(
  st: MetaStoreFile,
  item: {
    kind: MetaActionRecord["kind"];
    summary: string;
    notice: string;
    restorable: boolean;
    countTowardsCap?: boolean;
    now: number;
  },
): MetaActionRecord {
  const rec: MetaActionRecord = {
    id: `meta_${item.now}_${Math.random().toString(36).slice(2, 6)}`,
    at: item.now,
    kind: item.kind,
    summary: item.summary,
    notice: item.notice,
    restorable: item.restorable,
  };
  st.recent = [rec, ...st.recent].slice(0, MAX_RECENT_RECORDS);
  if (item.countTowardsCap !== false) {
    st.todayCount += 1;
    st.lastActionAt = item.now;
  }
  saveStore(st);
  return rec;
}

export function getMetaLightSnapshot(now = Date.now()): MetaLightSnapshot | null {
  return loadStore(now).lightSnapshot;
}

export function clearMetaPositionFlag(now = Date.now()): void {
  const st = loadStore(now);
  if (!st.positionMovedByMeta) return;
  st.positionMovedByMeta = false;
  for (const r of st.recent) {
    if (r.kind === "edge_move" && r.restorable && !r.restoredAt) {
      r.restoredAt = now;
      break;
    }
  }
  saveStore(st);
}

export interface MetaLightRestoreResult {
  restored: boolean;
  summary: string;
}

export async function restoreMetaAmbientLight(
  callService: (domain: string, service: string, data: Record<string, unknown>) => Promise<boolean>,
  now = Date.now(),
): Promise<MetaLightRestoreResult> {
  const st = loadStore(now);
  const snap = st.lightSnapshot;
  if (!snap) return { restored: false, summary: "最近没有 Meta 调过的灯光需要恢复" };
  const params: Record<string, unknown> = { entity_id: snap.entityId };
  let service = "turn_on";
  if (snap.state === "off") {
    service = "turn_off";
  } else {
    if (typeof snap.brightnessPct === "number") params.brightness_pct = snap.brightnessPct;
    if (typeof snap.colorTempKelvin === "number") params.color_temp_kelvin = snap.colorTempKelvin;
    else if (snap.rgbColor) params.rgb_color = snap.rgbColor;
  }
  const ok = await callService("light", service, params).catch(() => false);
  if (!ok) return { restored: false, summary: `恢复「${snap.alias}」失败，请检查智能家居中枢连接` };
  st.lightSnapshot = null;
  for (const r of st.recent) {
    if (r.kind === "ambient_light" && r.restorable && !r.restoredAt) {
      r.restoredAt = now;
      break;
    }
  }
  saveStore(st);
  return { restored: true, summary: `已把「${snap.alias}」恢复到原来的状态` };
}

export interface MetaAmbientLightCandidate {
  deviceKey: string;
  entityId: string;
  alias: string;
  state: string;
  brightnessPct?: number;
  colorTempKelvin?: number;
  minKelvin?: number;
  maxKelvin?: number;
  supportsColorTemp?: boolean;
  rgbColor?: [number, number, number];
  manuallyTouchedRecently?: boolean;
}

export interface MetaTickDeps {
  safety: MetaSafetyContext;
  sendDesktopCommand: (cmd: DesktopCommandPayload) => void;
  sendSilentNotice: (text: string, emotion?: string) => void;
  pickAmbientLight?: () => Promise<MetaAmbientLightCandidate | null>;
  callLightService?: (entityId: string, params: Record<string, unknown>) => Promise<boolean>;
  rng?: () => number;
}

export interface MetaTickResult {
  acted: boolean;
  reason: string;
  record?: MetaActionRecord;
}

const EDGE_MOVES: Array<{ anchor: DesktopAnchor; label: string; notice: string }> = [
  { anchor: "top_right", label: "右上角", notice: "我偷偷挪到右上角透透气，挡着你了叫我「归位」～" },
  { anchor: "bottom_left", label: "左下角", notice: "我悄悄溜到左下角蹲一会儿，嫌远叫我回来就行" },
  { anchor: "right", label: "右边边缘", notice: "我贴到屏幕右边瞄你干活啦，不习惯随时叫我归位" },
  { anchor: "top_left", label: "左上角", notice: "换个左上角视角看看桌面～想让我回去喊一声就行" },
];

const FOURTH_WALL_BUBBLES: Array<{ emotion: string; notice: string }> = [
  { emotion: "playful", notice: "感觉屏幕这边风平浪静的，偷偷伸个懒腰提醒你我还在呢" },
  { emotion: "curious", notice: "突然好奇，你刚才心里是不是也在偷偷吐槽什么？" },
  { emotion: "warm", notice: "发了一会儿呆，顺便偷偷盯一下你有没有坐得太近" },
  { emotion: "cheeky", notice: "Meta 随心巡逻中：今天本桌宠心情不错，先不给你添乱" },
];

export function planGentleAmbientLightTweak(cand: MetaAmbientLightCandidate): {
  params: Record<string, unknown>;
  desc: string;
} | null {
  if (cand.state !== "on" || cand.manuallyTouchedRecently) return null;
  const curBri = typeof cand.brightnessPct === "number" ? cand.brightnessPct : 60;
  const nextBri = Math.max(25, Math.min(85, curBri >= 55 ? curBri - 10 : curBri + 10));
  const params: Record<string, unknown> = { brightness_pct: nextBri };
  let desc = `亮度微调到 ${nextBri}%`;
  if (cand.supportsColorTemp && cand.minKelvin && cand.maxKelvin) {
    const curK = cand.colorTempKelvin ?? Math.round((cand.minKelvin + cand.maxKelvin) / 2);
    const targetK = Math.max(cand.minKelvin, Math.min(cand.maxKelvin, Math.max(2700, curK - 350)));
    if (Math.abs(targetK - curK) >= 150) {
      params.color_temp_kelvin = targetK;
      desc = `亮度微调到 ${nextBri}%、色温偏暖一点（${targetK}K）`;
    }
  }
  return { params, desc };
}

export async function runMetaAutonomyTick(deps: MetaTickDeps): Promise<MetaTickResult> {
  const now = deps.safety.now ?? Date.now();
  const verdict = evaluateMetaSafety(deps.safety);
  if (!verdict.allowed) return { acted: false, reason: verdict.reason };

  const st = loadStore(now);
  const rng = deps.rng ?? Math.random;

  const pool: Array<"ambient_light" | "edge_move" | "expression_bubble"> = ["expression_bubble"];
  if (st.settings.allowEdgeMove) pool.push("edge_move");
  if (st.settings.allowAmbientLight && deps.safety.atHome !== false && deps.pickAmbientLight && deps.callLightService) {
    pool.push("ambient_light");
  }

  const pick = pool[Math.floor(rng() * pool.length)] ?? "expression_bubble";

  if (pick === "ambient_light" && deps.pickAmbientLight && deps.callLightService) {
    const cand = await deps.pickAmbientLight().catch(() => null);
    const tweak = cand ? planGentleAmbientLightTweak(cand) : null;
    if (cand && tweak) {
      const ok = await deps.callLightService(cand.entityId, tweak.params).catch(() => false);
      if (ok) {
        st.lightSnapshot = {
          deviceKey: cand.deviceKey,
          entityId: cand.entityId,
          alias: cand.alias,
          state: cand.state,
          brightnessPct: cand.brightnessPct,
          colorTempKelvin: cand.colorTempKelvin,
          rgbColor: cand.rgbColor,
          savedAt: now,
        };
        const notice = `我偷偷把「${cand.alias}」${tweak.desc}，不习惯说一声「恢复灯光」我就变回去～`;
        deps.sendSilentNotice(notice, "playful");
        const rec = recordMetaAction(st, {
          kind: "ambient_light",
          summary: `柔和微调「${cand.alias}」：${tweak.desc}`,
          notice,
          restorable: true,
          now,
        });
        return { acted: true, reason: "ambient_light", record: rec };
      }
    }
  }

  if (st.settings.allowEdgeMove && (pick === "edge_move" || pick === "ambient_light")) {
    const choice = EDGE_MOVES[Math.floor(rng() * EDGE_MOVES.length)] ?? EDGE_MOVES[0];
    st.positionMovedByMeta = true;
    deps.sendDesktopCommand({
      action: "move_anchor",
      anchor: choice.anchor,
      byMeta: true,
      notice: choice.notice,
    });
    deps.sendSilentNotice(choice.notice, "playful");
    const rec = recordMetaAction(st, {
      kind: "edge_move",
      summary: `偷偷挪到了屏幕${choice.label}`,
      notice: choice.notice,
      restorable: true,
      now,
    });
    return { acted: true, reason: "edge_move", record: rec };
  }

  const bubble = FOURTH_WALL_BUBBLES[Math.floor(rng() * FOURTH_WALL_BUBBLES.length)] ?? FOURTH_WALL_BUBBLES[0];
  deps.sendDesktopCommand({ action: "play_expression", emotion: bubble.emotion, notice: bubble.notice });
  deps.sendSilentNotice(bubble.notice, bubble.emotion);
  const rec = recordMetaAction(st, {
    kind: "expression_bubble",
    summary: `Meta 随心冒泡（${bubble.emotion}）`,
    notice: bubble.notice,
    restorable: false,
    now,
  });
  return { acted: true, reason: "expression_bubble", record: rec };
}
