import crypto from "node:crypto";
import fs from "node:fs";
import { dataPath } from "../paths";
import { privacyOn, setPrivacy } from "../privacy";
import { applyDeskControl } from "../devices/deskControl";
import { adjustWindowsMasterVolume, runPcDeckAction, type PcDeckAction } from "../devices/pcDeck";
import { handleSmartHomeUtterance } from "../devices/smartHome";
import { broadcast } from "../ws/hub";

export type VoiceMacroStepKind =
  | "pc_volume"
  | "pc_media"
  | "desk_mode"
  | "privacy"
  | "pet_say"
  | "pet_emotion"
  | "smart_home_phrase";

export interface VoiceMacroStep {
  kind: VoiceMacroStepKind;
  volume?: number | "mute" | "unmute";
  mediaAction?: "play_pause" | "next" | "prev";
  deskMode?: "normal" | "dim" | "off";
  privacyOn?: boolean;
  text?: string;
  emotion?: string;
  phrase?: string;
}

export interface VoiceMacroRule {
  id: string;
  name: string;
  phrases: string[];
  enabled: boolean;
  steps: VoiceMacroStep[];
  builtin?: boolean;
  createdAt: number;
  lastRunAt?: number;
  runCount: number;
}

interface VoiceMacroStore {
  version: 1;
  macros: VoiceMacroRule[];
}

export interface VoiceMacroRunStepResult {
  step: VoiceMacroStep;
  ok: boolean;
  detail: string;
}

export interface VoiceMacroRunResult {
  ok: boolean;
  macro: VoiceMacroRule;
  summary: string;
  spokenReply: string;
  stepResults: VoiceMacroRunStepResult[];
}

export interface VoiceMacroExecutors {
  setVolume?: (op: number | "mute" | "unmute") => Promise<{ ok: boolean; detail: string }>;
  runMedia?: (action: "play_pause" | "next" | "prev") => Promise<{ ok: boolean; detail: string }>;
  setDeskMode?: (mode: "normal" | "dim" | "off") => Promise<{ ok: boolean; detail: string }>;
  setPrivacyMode?: (on: boolean) => { ok: boolean; detail: string };
  petSay?: (text: string, emotion?: string) => void;
  petEmotion?: (emotion: string) => void;
  smartHomePhrase?: (phrase: string) => Promise<{ ok: boolean; detail: string }>;
}

const DEFAULT_MACROS: VoiceMacroRule[] = [
  {
    id: "macro_focus_study",
    name: "专注学习模式",
    phrases: ["专注模式", "进入学习模式", "准备学习"],
    enabled: true,
    builtin: true,
    steps: [
      { kind: "desk_mode", deskMode: "dim" },
      { kind: "pc_volume", volume: 25 },
      { kind: "pet_emotion", emotion: "content" },
      { kind: "pet_say", text: "已切进专注学习模式，副屏调暗、音量调轻啦，加油~" },
    ],
    createdAt: 0,
    runCount: 0,
  },
  {
    id: "macro_relax_offwork",
    name: "下班放松模式",
    phrases: ["放松模式", "下班放松", "休闲模式"],
    enabled: true,
    builtin: true,
    steps: [
      { kind: "desk_mode", deskMode: "normal" },
      { kind: "pc_volume", volume: 55 },
      { kind: "pet_emotion", emotion: "happy" },
      { kind: "pet_say", text: "辛苦啦！副屏已经点亮、音量恢复啦，歇会儿放松一下吧~" },
    ],
    createdAt: 0,
    runCount: 0,
  },
  {
    id: "macro_quick_dnd",
    name: "一键静音防打扰",
    phrases: ["一键防打扰", "会议静音模式", "一键静音防打扰"],
    enabled: true,
    builtin: true,
    steps: [
      { kind: "pc_volume", volume: "mute" },
      { kind: "desk_mode", deskMode: "off" },
      { kind: "pet_say", text: "已静音并熄灭副屏，安心忙你的事吧~" },
    ],
    createdAt: 0,
    runCount: 0,
  },
];

let customStorePath: string | null = null;
let storeCache: VoiceMacroStore | null = null;

export function _setVoiceMacrosFileForTest(p: string | null): void {
  customStorePath = p;
  storeCache = null;
}

function storePath(): string {
  return customStorePath ?? dataPath("voice-macros.json");
}

function loadStore(): VoiceMacroStore {
  if (storeCache) return storeCache;
  try {
    const raw = JSON.parse(fs.readFileSync(storePath(), "utf8")) as Partial<VoiceMacroStore>;
    if (Array.isArray(raw.macros)) {
      storeCache = { version: 1, macros: raw.macros.filter((m): m is VoiceMacroRule => Boolean(m?.id && m?.name)) };
      return storeCache;
    }
  } catch {  }
  const now = Date.now();
  storeCache = {
    version: 1,
    macros: DEFAULT_MACROS.map((m) => ({
      ...m,
      phrases: [...m.phrases],
      steps: m.steps.map((s) => ({ ...s })),
      createdAt: now,
    })),
  };
  return storeCache;
}

function saveStore(st: VoiceMacroStore): void {
  storeCache = st;
  try {
    const p = storePath();
    const tmp = `${p}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(st, null, 2), "utf8");
    fs.renameSync(tmp, p);
  } catch {  }
}

const VALID_STEP_KINDS = new Set<VoiceMacroStepKind>([
  "pc_volume",
  "pc_media",
  "desk_mode",
  "privacy",
  "pet_say",
  "pet_emotion",
  "smart_home_phrase",
]);

function sanitizeStep(raw: Partial<VoiceMacroStep>): VoiceMacroStep | null {
  if (!raw || !VALID_STEP_KINDS.has(raw.kind as VoiceMacroStepKind)) return null;
  const kind = raw.kind as VoiceMacroStepKind;
  switch (kind) {
    case "pc_volume": {
      if (raw.volume === "mute" || raw.volume === "unmute") return { kind, volume: raw.volume };
      const v = Math.round(Number(raw.volume));
      if (!Number.isFinite(v)) return null;
      return { kind, volume: Math.max(0, Math.min(100, v)) };
    }
    case "pc_media": {
      if (raw.mediaAction !== "play_pause" && raw.mediaAction !== "next" && raw.mediaAction !== "prev") return null;
      return { kind, mediaAction: raw.mediaAction };
    }
    case "desk_mode": {
      if (raw.deskMode !== "normal" && raw.deskMode !== "dim" && raw.deskMode !== "off") return null;
      return { kind, deskMode: raw.deskMode };
    }
    case "privacy":
      return { kind, privacyOn: Boolean(raw.privacyOn) };
    case "pet_say": {
      const text = String(raw.text || "").trim().slice(0, 120);
      return text ? { kind, text } : null;
    }
    case "pet_emotion": {
      const emotion = String(raw.emotion || "happy").trim().slice(0, 24);
      return { kind, emotion };
    }
    case "smart_home_phrase": {
      const phrase = String(raw.phrase || "").trim().slice(0, 60);
      return phrase ? { kind, phrase } : null;
    }
  }
}

export function listVoiceMacros(): VoiceMacroRule[] {
  return loadStore().macros.map((m) => ({
    ...m,
    phrases: [...m.phrases],
    steps: m.steps.map((s) => ({ ...s })),
  }));
}

export function upsertVoiceMacro(input: {
  id?: string;
  name: string;
  phrases: readonly string[];
  enabled?: boolean;
  steps: readonly Partial<VoiceMacroStep>[];
}): VoiceMacroRule {
  const st = loadStore();
  const name = String(input.name || "").trim().slice(0, 32);
  if (!name) throw new Error("口令宏名称不能为空");
  const phrases = [...new Set(
    input.phrases
      .map((p) => normalizeMacroPhrase(p))
      .filter((p) => p.length >= 2 && p.length <= 24),
  )].slice(0, 8);
  if (!phrases.length) throw new Error("至少需要一个 2~24 字的触发口令");
  const steps = input.steps
    .map((s) => sanitizeStep(s))
    .filter((s): s is VoiceMacroStep => s !== null)
    .slice(0, 8);
  if (!steps.length) throw new Error("至少需要配置 1 个有效执行步骤");

  const now = Date.now();
  const id = input.id?.trim() || `macro_${crypto.randomBytes(4).toString("hex")}`;
  const idx = st.macros.findIndex((m) => m.id === id);
  const existing = idx >= 0 ? st.macros[idx] : null;
  const next: VoiceMacroRule = {
    id,
    name,
    phrases,
    enabled: input.enabled ?? existing?.enabled ?? true,
    steps,
    builtin: existing?.builtin,
    createdAt: existing?.createdAt ?? now,
    lastRunAt: existing?.lastRunAt,
    runCount: existing?.runCount ?? 0,
  };
  if (idx >= 0) st.macros[idx] = next;
  else st.macros.unshift(next);
  saveStore(st);
  return { ...next, phrases: [...next.phrases], steps: next.steps.map((s) => ({ ...s })) };
}

export function toggleVoiceMacro(id: string, enabled: boolean): VoiceMacroRule | null {
  const st = loadStore();
  const item = st.macros.find((m) => m.id === id);
  if (!item) return null;
  item.enabled = enabled;
  saveStore(st);
  return { ...item, phrases: [...item.phrases], steps: item.steps.map((s) => ({ ...s })) };
}

export function deleteVoiceMacro(id: string): boolean {
  const st = loadStore();
  const before = st.macros.length;
  st.macros = st.macros.filter((m) => m.id !== id);
  if (st.macros.length === before) return false;
  saveStore(st);
  return true;
}

export function normalizeMacroPhrase(raw: string): string {
  return String(raw || "")
    .trim()
    .replace(/[。！!？?，,、~～\s]+/g, "")
    .replace(/^(?:请|麻烦|帮我|帮忙|现在|立刻|马上|给我|替我|执行|运行|启动|开启|打开|进入|切换到?)+/, "")
    .replace(/(?:一下|吧|呗|哦|呀|啊|啦|模式)+$/, (m) => (m === "模式" ? "模式" : ""))
    .toLowerCase();
}

export function matchVoiceMacro(utterance: string, macros = listVoiceMacros()): VoiceMacroRule | null {
  const raw = String(utterance || "").trim();
  if (!raw || raw.length > 28) return null;
  if (/[吗呢？?]|什么意思|是什么|怎么|为什么|新建口令宏|创建口令宏|添加口令宏/.test(raw)) return null;
  const normRaw = raw.replace(/[。！!？?，,、~～\s]+/g, "").toLowerCase();
  const stripped = normalizeMacroPhrase(raw);
  if (!stripped || stripped.length < 2) return null;

  for (const m of macros) {
    if (!m.enabled) continue;
    for (const p of m.phrases) {
      const pClean = p.replace(/[。！!？?，,、~～\s]+/g, "").toLowerCase();
      const pNorm = normalizeMacroPhrase(p);
      if (normRaw === pClean || stripped === pClean || stripped === pNorm) {
        return m;
      }
      if (pClean.endsWith("模式") && stripped === pClean.slice(0, -2) && stripped.length >= 2) {
        return m;
      }
      if (stripped.endsWith("模式") && stripped.slice(0, -2) === pClean && pClean.length >= 2) {
        return m;
      }
    }
  }
  return null;
}

export function parseCreateVoiceMacroUtterance(utterance: string): {
  name: string;
  phrases: string[];
  steps: VoiceMacroStep[];
} | null {
  const raw = String(utterance || "").trim();
  const m = /^(?:新建|创建|添加|设置|定制)(?:一个)?(?:自定义)?(?:口令宏|快捷宏|语音宏)\s*[「『“"《]?([^」』”"》：:]{2,18})[」』”"》]?\s*[：:，,]\s*(.+)$/.exec(raw);
  if (!m) return null;
  const name = m[1].trim();
  const body = m[2].trim();
  const clauses = body.split(/[，,；;、\n]|然后|并且|再|接着/).map((s) => s.trim()).filter(Boolean);
  const steps: VoiceMacroStep[] = [];

  for (const c of clauses) {
    const volNum = /(?:音量|声音).{0,4}?(\d{1,3})/.exec(c);
    if (volNum) {
      steps.push({ kind: "pc_volume", volume: Math.max(0, Math.min(100, Number(volNum[1]))) });
      continue;
    }
    if (/取消静音|恢复声音/.test(c)) {
      steps.push({ kind: "pc_volume", volume: "unmute" });
      continue;
    }
    if (/静音/.test(c)) {
      steps.push({ kind: "pc_volume", volume: "mute" });
      continue;
    }
    if (/副屏.{0,4}(?:熄屏|息屏|关掉|关闭)|(?:熄灭|关闭)副屏/.test(c)) {
      steps.push({ kind: "desk_mode", deskMode: "off" });
      continue;
    }
    if (/副屏.{0,4}(?:暗屏|调暗|省电)|(?:调暗)副屏/.test(c)) {
      steps.push({ kind: "desk_mode", deskMode: "dim" });
      continue;
    }
    if (/副屏.{0,4}(?:亮屏|点亮|常亮|正常)|(?:点亮|打开)副屏/.test(c)) {
      steps.push({ kind: "desk_mode", deskMode: "normal" });
      continue;
    }
    if (/(?:开启|打开)隐私/.test(c)) {
      steps.push({ kind: "privacy", privacyOn: true });
      continue;
    }
    if (/(?:关闭|退出)隐私/.test(c)) {
      steps.push({ kind: "privacy", privacyOn: false });
      continue;
    }
    if (/下一首|切歌/.test(c)) {
      steps.push({ kind: "pc_media", mediaAction: "next" });
      continue;
    }
    if (/上一首/.test(c)) {
      steps.push({ kind: "pc_media", mediaAction: "prev" });
      continue;
    }
    if (/播放|暂停音乐|暂停歌/.test(c)) {
      steps.push({ kind: "pc_media", mediaAction: "play_pause" });
      continue;
    }
    const sayMatch = /^(?:说一句|播报|提示|说)\s*[「『“"]?(.+?)[」』”"]?$/.exec(c);
    if (sayMatch && sayMatch[1].trim()) {
      steps.push({ kind: "pet_say", text: sayMatch[1].trim().slice(0, 120) });
      continue;
    }
    if (/(?:打开|关闭|开一下|关一下|调亮|调暗).{1,12}(?:灯|空调|风扇|插座|屏幕|充电站)/.test(c)) {
      steps.push({ kind: "smart_home_phrase", phrase: c.slice(0, 60) });
    }
  }

  if (!steps.length) return null;
  return { name, phrases: [name], steps };
}

export async function executeVoiceMacro(
  macro: VoiceMacroRule,
  executors: VoiceMacroExecutors = {},
): Promise<VoiceMacroRunResult> {
  const results: VoiceMacroRunStepResult[] = [];
  let customSpoken = "";

  const runVol = executors.setVolume ?? (async (op) => {
    if (op === "mute") {
      const r = await adjustWindowsMasterVolume({ op: "mute" });
      return { ok: r.ok, detail: r.ok ? "已静音" : r.detail };
    }
    if (op === "unmute") {
      const r = await adjustWindowsMasterVolume({ op: "unmute" });
      return { ok: r.ok, detail: r.ok ? "已恢复声音" : r.detail };
    }
    const r = await adjustWindowsMasterVolume({ op: "set", value: op });
    return { ok: r.ok, detail: r.ok ? `音量调至 ${op}%` : r.detail };
  });

  const runMedia = executors.runMedia ?? (async (action) => {
    const map: Record<"play_pause" | "next" | "prev", PcDeckAction> = {
      play_pause: "media_play_pause",
      next: "media_next",
      prev: "media_prev",
    };
    const r = await runPcDeckAction(map[action]);
    return { ok: r.ok, detail: r.message || (r.ok ? "媒体操作完成" : "媒体操作失败") };
  });

  const runDesk = executors.setDeskMode ?? (async (mode) => {
    const deskMode = mode === "off" ? "blackout" : mode;
    const r = await applyDeskControl({ mode: deskMode, fromAutoScene: true });
    const label = mode === "off" ? "副屏已熄屏" : mode === "dim" ? "副屏已切暗屏" : "副屏已切亮屏";
    return { ok: r.ok, detail: r.ok ? label : r.message };
  });

  const runPrivacy = executors.setPrivacyMode ?? ((on) => {
    setPrivacy(on);
    return { ok: true, detail: on ? "已开启隐私模式" : "已关闭隐私模式" };
  });

  const runPetSay = executors.petSay ?? ((text, emotion) => {
    broadcast({ type: "idle_thought", payload: { text, emotion: emotion || "happy" } });
  });

  const runPetEmo = executors.petEmotion ?? ((emotion) => {
    broadcast({ type: "emotion", payload: { emotion, intensity: 0.85 } });
  });

  const runSmartHome = executors.smartHomePhrase ?? (async (phrase) => {
    if (privacyOn()) return { ok: false, detail: "隐私模式开启中，已跳过智能家居步骤" };
    const reply = await handleSmartHomeUtterance(phrase);
    return { ok: Boolean(reply), detail: reply || `未命中对应智能家居设备：${phrase}` };
  });

  for (const step of macro.steps) {
    try {
      if (step.kind === "pc_volume" && step.volume !== undefined) {
        const r = await runVol(step.volume);
        results.push({ step, ok: r.ok, detail: r.detail });
      } else if (step.kind === "pc_media" && step.mediaAction) {
        const r = await runMedia(step.mediaAction);
        results.push({ step, ok: r.ok, detail: r.detail });
      } else if (step.kind === "desk_mode" && step.deskMode) {
        const r = await runDesk(step.deskMode);
        results.push({ step, ok: r.ok, detail: r.detail });
      } else if (step.kind === "privacy") {
        const r = runPrivacy(Boolean(step.privacyOn));
        results.push({ step, ok: r.ok, detail: r.detail });
      } else if (step.kind === "pet_emotion" && step.emotion) {
        runPetEmo(step.emotion);
        results.push({ step, ok: true, detail: `表情→${step.emotion}` });
      } else if (step.kind === "pet_say" && step.text) {
        customSpoken = step.text;
        runPetSay(step.text);
        results.push({ step, ok: true, detail: step.text });
      } else if (step.kind === "smart_home_phrase" && step.phrase) {
        const r = await runSmartHome(step.phrase);
        results.push({ step, ok: r.ok, detail: r.detail });
      }
    } catch (e) {
      results.push({ step, ok: false, detail: e instanceof Error ? e.message : String(e) });
    }
  }

  const st = loadStore();
  const stored = st.macros.find((m) => m.id === macro.id);
  const now = Date.now();
  if (stored) {
    stored.lastRunAt = now;
    stored.runCount = (stored.runCount || 0) + 1;
    saveStore(st);
  }

  const okSteps = results.filter((r) => r.ok && r.step.kind !== "pet_say" && r.step.kind !== "pet_emotion");
  const summary = okSteps.length
    ? `已执行口令宏「${macro.name}」：${okSteps.map((r) => r.detail).join("、")}`
    : `已执行口令宏「${macro.name}」`;
  const spokenReply = customSpoken || `${summary}。`;

  return {
    ok: results.some((r) => r.ok),
    macro: stored ? { ...stored } : { ...macro, lastRunAt: now, runCount: macro.runCount + 1 },
    summary,
    spokenReply,
    stepResults: results,
  };
}
