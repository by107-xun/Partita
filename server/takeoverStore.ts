import fs from "node:fs";
import { dataPath } from "./paths";
import {
  TAKEOVER_CHANNELS,
  TAKEOVER_MODES,
  TAKEOVER_RENDERERS,
  type BehaviorTakeoverPolicy,
  type ModelTakeoverModes,
  type TakeoverChannel,
  type TakeoverMode,
  type TakeoverRenderer,
} from "../shared/behavior/RealTakeover";
import { normalizeAvatarUrl } from "../shared/protocol";

const FILE = dataPath("takeover-policy.json");

interface PersistedTakeover {
  defaultMode?: TakeoverMode;
  rendererModes?: Partial<Record<TakeoverRenderer, Partial<Record<TakeoverChannel, TakeoverMode>>>>;
  modelModes?: Record<string, ModelTakeoverModes>;
}

const isMode = (v: unknown): v is TakeoverMode => TAKEOVER_MODES.includes(v as TakeoverMode);
const isRenderer = (v: unknown): v is TakeoverRenderer => TAKEOVER_RENDERERS.includes(v as TakeoverRenderer);
const isChannel = (v: unknown): v is TakeoverChannel => TAKEOVER_CHANNELS.includes(v as TakeoverChannel);

function sanitize(raw: unknown): PersistedTakeover {
  const out: PersistedTakeover = {};
  if (!raw || typeof raw !== "object") return out;
  const data = raw as PersistedTakeover;
  if (isMode(data.defaultMode)) out.defaultMode = data.defaultMode;

  if (data.rendererModes && typeof data.rendererModes === "object") {
    const modes: PersistedTakeover["rendererModes"] = {};
    for (const [renderer, channels] of Object.entries(data.rendererModes)) {
      if (!isRenderer(renderer) || !channels || typeof channels !== "object") continue;
      const kept: Partial<Record<TakeoverChannel, TakeoverMode>> = {};
      for (const [channel, mode] of Object.entries(channels)) {
        if (isChannel(channel) && isMode(mode)) kept[channel] = mode;
      }
      if (Object.keys(kept).length) modes[renderer] = kept;
    }
    if (Object.keys(modes).length) out.rendererModes = modes;
  }

  if (data.modelModes && typeof data.modelModes === "object") {
    const models: Record<string, ModelTakeoverModes> = {};
    for (const [modelId, entry] of Object.entries(data.modelModes)) {
      if (!modelId || !entry || typeof entry !== "object" || !isRenderer(entry.renderer)) continue;
      const kept: Partial<Record<TakeoverChannel, TakeoverMode>> = {};
      for (const [channel, mode] of Object.entries(entry.channels ?? {})) {
        if (isChannel(channel) && isMode(mode)) kept[channel] = mode;
      }
      if (Object.keys(kept).length) models[normalizeAvatarUrl(modelId)] = { renderer: entry.renderer, channels: kept };
    }
    if (Object.keys(models).length) out.modelModes = models;
  }
  return out;
}

let persisted: PersistedTakeover = {};
try {
  persisted = sanitize(JSON.parse(fs.readFileSync(FILE, "utf8")));
} catch {
}

export function applyPersistedTakeover(base: BehaviorTakeoverPolicy): BehaviorTakeoverPolicy {
  const next: BehaviorTakeoverPolicy = {
    ...base,
    rendererModes: { ...base.rendererModes },
    modelModes: { ...base.modelModes },
  };
  if (persisted.defaultMode) next.defaultMode = persisted.defaultMode;
  for (const [renderer, channels] of Object.entries(persisted.rendererModes ?? {})) {
    if (!isRenderer(renderer)) continue;
    next.rendererModes[renderer] = { ...next.rendererModes[renderer], ...channels };
  }
  for (const [modelId, entry] of Object.entries(persisted.modelModes ?? {})) {
    const existing = next.modelModes[modelId];
    next.modelModes[modelId] = existing
      ? { renderer: entry.renderer, channels: { ...existing.channels, ...entry.channels } }
      : entry;
  }
  return next;
}

export function saveTakeoverPolicy(policy: BehaviorTakeoverPolicy): void {
  const rendererModes: PersistedTakeover["rendererModes"] = {};
  for (const renderer of TAKEOVER_RENDERERS) {
    const channels = policy.rendererModes[renderer];
    if (channels && Object.keys(channels).length) rendererModes[renderer] = { ...channels };
  }
  persisted = {
    defaultMode: policy.defaultMode,
    ...(Object.keys(rendererModes).length ? { rendererModes } : {}),
    ...(Object.keys(policy.modelModes).length ? { modelModes: policy.modelModes } : {}),
  };
  try {
    const tmp = FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(persisted, null, 2));
    fs.renameSync(tmp, FILE);
  } catch (error) {
    console.warn("[表现接管] 策略落盘失败，本次改动只在内存里：", error);
  }
}
