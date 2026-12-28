export interface HideRule {
  parts: string[];
  params: { id: string; value: number }[];
}

export interface AvatarOverride {
  hide?: HideRule;
}

const SEED: Record<string, AvatarOverride> = {};

import { overrideOf, pushOverride } from "./avatarSettings";

export function overrideFor(modelUrl: string): AvatarOverride {
  const user = overrideOf(modelUrl);
  if (user) return user;
  for (const frag in SEED) if (modelUrl.includes(frag)) return SEED[frag];
  return {};
}

export function saveOverride(modelUrl: string, ov: AvatarOverride): void {
  pushOverride(modelUrl, ov.hide ?? null);
}

export function clearOverride(modelUrl: string): void {
  pushOverride(modelUrl, null);
}
