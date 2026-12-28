import { reactive } from "vue";
import type { AvatarSettings, AvatarSettingsPatch, AvatarTuningEntry, AvatarHideEntry, ImportedAvatar, AvatarAssetMapEntry, ActionPolicy, ProactiveSpeechPolicy, InnerThoughtPolicy, NudgePolicy } from "../shared/protocol";

export const DEFAULT_ACTION_POLICY: ActionPolicy = { mode: "normal", cooldownSec: 30 };
export const DEFAULT_PROACTIVE_SPEECH: ProactiveSpeechPolicy = { enabled: true, intervalMin: 20, maxMisses: 2 };
export const DEFAULT_INNER_THOUGHT: InnerThoughtPolicy = { enabled: true, intervalMin: 90, maxPerIdle: 3 };
export const DEFAULT_NUDGES: NudgePolicy = { enabled: true, breakMin: 60 };
export const avatarSettings = reactive<AvatarSettings>({ tuning: {}, overrides: {}, motionExclude: {}, emotionMap: {}, assetMap: {}, emotionTags: {}, customEmotions: {}, imported: [], current: "", actionPolicy: { ...DEFAULT_ACTION_POLICY }, proactiveSpeech: { ...DEFAULT_PROACTIVE_SPEECH }, innerThought: { ...DEFAULT_INNER_THOUGHT }, nudges: { ...DEFAULT_NUDGES } });

let transport: ((p: AvatarSettingsPatch) => void) | null = null;
export function setAvatarTransport(fn: ((p: AvatarSettingsPatch) => void) | null): void { transport = fn; }

export function applyServerSettings(s: AvatarSettings): void {
  avatarSettings.tuning = s.tuning || {};
  avatarSettings.overrides = s.overrides || {};
  avatarSettings.motionExclude = s.motionExclude || {};
  avatarSettings.emotionMap = s.emotionMap || {};
  avatarSettings.assetMap = s.assetMap || {};
  avatarSettings.emotionTags = s.emotionTags || {};
  avatarSettings.customEmotions = s.customEmotions || {};
  avatarSettings.imported = s.imported || [];
  avatarSettings.current = s.current || "";
  avatarSettings.actionPolicy = { ...DEFAULT_ACTION_POLICY, ...(s.actionPolicy || {}) };
  avatarSettings.proactiveSpeech = { ...DEFAULT_PROACTIVE_SPEECH, ...(s.proactiveSpeech || {}) };
  avatarSettings.innerThought = { ...DEFAULT_INNER_THOUGHT, ...(s.innerThought || {}) };
  avatarSettings.nudges = { ...DEFAULT_NUDGES, ...(s.nudges || {}) };
}

export function tuningOf(url: string): AvatarTuningEntry | undefined { return avatarSettings.tuning[url]; }
export function overrideOf(url: string): { hide?: AvatarHideEntry } | undefined { return avatarSettings.overrides[url]; }
export function motionExcludeOf(url: string): string[] { return avatarSettings.motionExclude[url] ?? []; }
export function emotionMapOf(url: string): Record<string, string> { return avatarSettings.emotionMap[url] ?? {}; }
export function assetMapOf(url: string): Record<string, AvatarAssetMapEntry> { return avatarSettings.assetMap[url] ?? {}; }
export function emotionTagsOf(url: string): string[] | undefined { return avatarSettings.emotionTags[url]; }
export function customEmotionsOf(url: string): string[] { return avatarSettings.customEmotions[url] ?? []; }
export function importedAvatars(): ImportedAvatar[] { return avatarSettings.imported; }
export function currentAvatar(): string { return avatarSettings.current; }
export function actionPolicy(): ActionPolicy { return { ...DEFAULT_ACTION_POLICY, ...(avatarSettings.actionPolicy || {}) }; }
export function proactiveSpeechPolicy(): ProactiveSpeechPolicy { return { ...DEFAULT_PROACTIVE_SPEECH, ...(avatarSettings.proactiveSpeech || {}) }; }
export function innerThoughtPolicy(): InnerThoughtPolicy { return { ...DEFAULT_INNER_THOUGHT, ...(avatarSettings.innerThought || {}) }; }

function push(p: AvatarSettingsPatch): void { transport?.(p); }
export function pushTuning(url: string, sway: AvatarTuningEntry["sway"] | null): void {
  const cur = { ...(avatarSettings.tuning[url] ?? {}) };
  if (sway == null) delete cur.sway; else cur.sway = sway;
  if (Object.keys(cur).length === 0) delete avatarSettings.tuning[url]; else avatarSettings.tuning[url] = cur;
  push({ tuning: { url, sway } });
}
export function pushFrame(url: string, frame: AvatarTuningEntry["frame"] | null): void {
  const cur = { ...(avatarSettings.tuning[url] ?? {}) };
  if (frame == null) delete cur.frame; else cur.frame = frame;
  if (Object.keys(cur).length === 0) delete avatarSettings.tuning[url]; else avatarSettings.tuning[url] = cur;
  push({ tuning: { url, frame } });
}
export function pushCard(url: string, card: AvatarTuningEntry["card"] | null): void {
  const cur = { ...(avatarSettings.tuning[url] ?? {}) };
  if (card == null) delete cur.card; else cur.card = card;
  if (Object.keys(cur).length === 0) delete avatarSettings.tuning[url]; else avatarSettings.tuning[url] = cur;
  push({ tuning: { url, card } });
}
export function pushPosture(url: string, posture: AvatarTuningEntry["posture"] | null): void {
  const cur = { ...(avatarSettings.tuning[url] ?? {}) };
  if (posture == null) delete cur.posture; else cur.posture = posture;
  if (Object.keys(cur).length === 0) delete avatarSettings.tuning[url]; else avatarSettings.tuning[url] = cur;
  push({ tuning: { url, posture } });
}
export function pushThree(url: string, three: AvatarTuningEntry["three"] | null): void {
  const cur = { ...(avatarSettings.tuning[url] ?? {}) };
  if (three == null) delete cur.three; else cur.three = three;
  if (Object.keys(cur).length === 0) delete avatarSettings.tuning[url]; else avatarSettings.tuning[url] = cur;
  push({ tuning: { url, three } });
}
export function pushOverride(url: string, hide: AvatarHideEntry | null): void {
  if (hide == null) delete avatarSettings.overrides[url]; else avatarSettings.overrides[url] = { hide };
  push({ override: { url, hide } });
}
export function pushMotionExclude(url: string, names: string[]): void {
  if (!names.length) delete avatarSettings.motionExclude[url]; else avatarSettings.motionExclude[url] = names;
  push({ motionExclude: { url, names } });
}
export function pushEmotionMap(url: string, map: Record<string, string>): void {
  if (!Object.keys(map).length) delete avatarSettings.emotionMap[url]; else avatarSettings.emotionMap[url] = map;
  push({ emotionMap: { url, map } });
}
export function pushAssetMap(url: string, map: Record<string, AvatarAssetMapEntry>): void {
  if (!Object.keys(map).length) delete avatarSettings.assetMap[url]; else avatarSettings.assetMap[url] = map;
  push({ assetMap: { url, map } });
}
export function pushCustomEmotions(url: string, labels: string[]): void {
  const clean = [...new Set(labels.map((x) => x.trim()).filter(Boolean))];
  if (!clean.length) delete avatarSettings.customEmotions[url]; else avatarSettings.customEmotions[url] = clean;
  push({ customEmotions: { url, labels: clean } });
}
export function pushEmotionTags(url: string, labels: string[]): void {
  const clean = [...new Set(labels.map((x) => x.trim()).filter(Boolean))];
  avatarSettings.emotionTags[url] = clean;
  push({ emotionTags: { url, labels: clean } });
}
export function pushImported(list: ImportedAvatar[]): void { avatarSettings.imported = list; push({ imported: list }); }
export function pushCurrent(url: string): void { avatarSettings.current = url; push({ current: url }); }
export function pushActionPolicy(policy: Partial<ActionPolicy>): void {
  avatarSettings.actionPolicy = { ...DEFAULT_ACTION_POLICY, ...avatarSettings.actionPolicy, ...policy };
  push({ actionPolicy: avatarSettings.actionPolicy });
}
export function pushProactiveSpeech(policy: Partial<ProactiveSpeechPolicy>): void {
  avatarSettings.proactiveSpeech = { ...DEFAULT_PROACTIVE_SPEECH, ...avatarSettings.proactiveSpeech, ...policy };
  push({ proactiveSpeech: avatarSettings.proactiveSpeech });
}
export function pushInnerThought(policy: Partial<InnerThoughtPolicy>): void {
  avatarSettings.innerThought = { ...DEFAULT_INNER_THOUGHT, ...avatarSettings.innerThought, ...policy };
  push({ innerThought: avatarSettings.innerThought });
}

export function pushNudges(policy: Partial<NudgePolicy>): void {
  avatarSettings.nudges = { ...DEFAULT_NUDGES, ...avatarSettings.nudges, ...policy };
  push({ nudges: avatarSettings.nudges });
}
