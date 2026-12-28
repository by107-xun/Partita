import fs from "node:fs";
import path from "node:path";
import { dataPath } from "./paths";
import type { AvatarSettings, AvatarSettingsPatch } from "../shared/protocol";
import { normalizeAvatarUrl, normalizeAvatarUrlKeys } from "../shared/protocol";

const FILE = dataPath("avatar-settings.json");

const EMPTY: AvatarSettings = { tuning: {}, overrides: {}, motionExclude: {}, emotionMap: {}, assetMap: {}, emotionTags: {}, customEmotions: {}, imported: [], current: "", actionPolicy: { mode: "normal", cooldownSec: 30 }, proactiveSpeech: { enabled: true, intervalMin: 20, maxMisses: 2 }, innerThought: { enabled: true, intervalMin: 90, maxPerIdle: 3 }, nudges: { enabled: true, breakMin: 60 } };
let settings: AvatarSettings = { ...EMPTY };
function mergeLoaded(loaded: Record<string, unknown> & Partial<AvatarSettings>): AvatarSettings {
  const merged: AvatarSettings = { ...EMPTY, ...loaded, actionPolicy: { ...EMPTY.actionPolicy, ...(loaded.actionPolicy || {}) }, proactiveSpeech: { ...EMPTY.proactiveSpeech, ...(loaded.proactiveSpeech || {}) }, innerThought: { ...EMPTY.innerThought, ...(loaded.innerThought || {}) }, nudges: { ...EMPTY.nudges, ...(loaded.nudges || {}) } };
  merged.tuning = normalizeAvatarUrlKeys(merged.tuning);
  merged.overrides = normalizeAvatarUrlKeys(merged.overrides);
  merged.motionExclude = normalizeAvatarUrlKeys(merged.motionExclude);
  merged.emotionMap = normalizeAvatarUrlKeys(merged.emotionMap);
  merged.assetMap = normalizeAvatarUrlKeys(merged.assetMap);
  merged.emotionTags = normalizeAvatarUrlKeys(merged.emotionTags);
  merged.customEmotions = normalizeAvatarUrlKeys(merged.customEmotions);
  merged.current = normalizeAvatarUrl(merged.current);
  return merged;
}
try {
  settings = mergeLoaded(JSON.parse(fs.readFileSync(FILE, "utf8")));
  try { fs.copyFileSync(FILE, FILE + ".bak"); } catch {  }
} catch {
  if (fs.existsSync(FILE)) {
    const wreck = `${FILE}.corrupt-${Date.now()}`;
    try { fs.copyFileSync(FILE, wreck); } catch {  }
    console.error(`[形象设置] ⚠️ avatar-settings.json 解析失败，原文件已备份为 ${path.basename(wreck)}，尝试从 .bak 恢复…`);
    try {
      settings = mergeLoaded(JSON.parse(fs.readFileSync(FILE + ".bak", "utf8")));
      save();
      console.error("[形象设置] ✅ 已从 .bak 恢复上次的完好设置");
    } catch {
      console.error("[形象设置] ❌ .bak 也读不出来，只能空配置起步（导入的模型文件本体仍在磁盘上，可去控制台重新登记）");
    }
  }
}

function save(): void {
  try {
    const tmp = FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(settings, null, 2));
    fs.renameSync(tmp, FILE);
  } catch {  }
}

const avatarStoreListeners = new Set<(s: AvatarSettings) => void>();

export function onAvatarStoreChange(fn: (s: AvatarSettings) => void): () => void {
  avatarStoreListeners.add(fn);
  return () => { avatarStoreListeners.delete(fn); };
}

export function getAvatarSettings(): AvatarSettings { return settings; }

export function patchAvatarSettings(p: AvatarSettingsPatch): AvatarSettings {
  const prevCurrent = settings.current;
  let avatarIdentityChanged = false;
  if (p.tuning) {
    const cur = { ...(settings.tuning[p.tuning.url] ?? {}) };
    if ("sway" in p.tuning) { if (p.tuning.sway == null) delete cur.sway; else cur.sway = p.tuning.sway; }
    if ("frame" in p.tuning) { if (p.tuning.frame == null) delete cur.frame; else cur.frame = p.tuning.frame; }
    if ("card" in p.tuning) { if (p.tuning.card == null) delete cur.card; else cur.card = p.tuning.card; }
    if ("posture" in p.tuning) { if (p.tuning.posture == null) delete cur.posture; else cur.posture = p.tuning.posture; }
    if ("three" in p.tuning) { if (p.tuning.three == null) delete cur.three; else cur.three = p.tuning.three; }
    if (Object.keys(cur).length === 0) delete settings.tuning[p.tuning.url];
    else settings.tuning[p.tuning.url] = cur;
  }
  if (p.override) {
    if (p.override.hide == null) delete settings.overrides[p.override.url];
    else settings.overrides[p.override.url] = { hide: p.override.hide };
  }
  if (p.motionExclude) {
    if (!p.motionExclude.names.length) delete settings.motionExclude[p.motionExclude.url];
    else settings.motionExclude[p.motionExclude.url] = p.motionExclude.names;
  }
  if (p.emotionMap) {
    if (!Object.keys(p.emotionMap.map).length) delete settings.emotionMap[p.emotionMap.url];
    else settings.emotionMap[p.emotionMap.url] = p.emotionMap.map;
  }
  if (p.assetMap) {
    if (!Object.keys(p.assetMap.map).length) delete settings.assetMap[p.assetMap.url];
    else settings.assetMap[p.assetMap.url] = p.assetMap.map;
  }
  if (p.customEmotions) {
    const labels = [...new Set(p.customEmotions.labels.map((x) => x.trim()).filter(Boolean))];
    if (!labels.length) delete settings.customEmotions[p.customEmotions.url];
    else settings.customEmotions[p.customEmotions.url] = labels;
  }
  if (p.emotionTags) {
    settings.emotionTags[p.emotionTags.url] = [...new Set(p.emotionTags.labels.map((x) => x.trim()).filter(Boolean))];
  }
  if (p.imported) {
    settings.imported = p.imported;
    avatarIdentityChanged = true;
  }
  if (typeof p.current === "string") {
    const nextCurrent = normalizeAvatarUrl(p.current);
    if (nextCurrent !== prevCurrent) avatarIdentityChanged = true;
    settings.current = nextCurrent;
  }
  if (p.actionPolicy) {
    const mode = p.actionPolicy.mode ?? settings.actionPolicy.mode;
    const raw = Number(p.actionPolicy.cooldownSec ?? settings.actionPolicy.cooldownSec);
    settings.actionPolicy = {
      mode: mode === "calm" || mode === "normal" || mode === "active" || mode === "custom" ? mode : "normal",
      cooldownSec: Number.isFinite(raw) ? Math.max(0, Math.min(600, Math.round(raw))) : 30,
    };
  }
  if (p.proactiveSpeech) {
    const rawInterval = Number(p.proactiveSpeech.intervalMin ?? settings.proactiveSpeech.intervalMin);
    const rawMisses = Number(p.proactiveSpeech.maxMisses ?? settings.proactiveSpeech.maxMisses);
    settings.proactiveSpeech = {
      enabled: typeof p.proactiveSpeech.enabled === "boolean" ? p.proactiveSpeech.enabled : settings.proactiveSpeech.enabled,
      intervalMin: Number.isFinite(rawInterval) ? Math.max(1, Math.min(180, Math.round(rawInterval))) : 20,
      maxMisses: Number.isFinite(rawMisses) ? Math.max(1, Math.min(20, Math.round(rawMisses))) : 2,
    };
  }
  if (p.innerThought) {
    const rawInterval = Number(p.innerThought.intervalMin ?? settings.innerThought.intervalMin);
    const rawMax = Number(p.innerThought.maxPerIdle ?? settings.innerThought.maxPerIdle);
    settings.innerThought = {
      enabled: typeof p.innerThought.enabled === "boolean" ? p.innerThought.enabled : settings.innerThought.enabled,
      intervalMin: Number.isFinite(rawInterval) ? Math.max(10, Math.min(240, Math.round(rawInterval))) : 90,
      maxPerIdle: Number.isFinite(rawMax) ? Math.max(1, Math.min(20, Math.round(rawMax))) : 3,
    };
  }
  if (p.nudges) {
    const raw = Number(p.nudges.breakMin ?? settings.nudges.breakMin);
    settings.nudges = {
      enabled: typeof p.nudges.enabled === "boolean" ? p.nudges.enabled : settings.nudges.enabled,
      breakMin: Number.isFinite(raw) ? Math.max(15, Math.min(240, Math.round(raw))) : 60,
    };
  }
  save();
  if (avatarIdentityChanged) {
    for (const fn of avatarStoreListeners) {
      try { fn(settings); } catch {  }
    }
  }
  return settings;
}
