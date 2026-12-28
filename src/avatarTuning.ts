export interface SwayCfg {
  gain: number;
  speed: number;
  headPitch: number;
  bodyPitch: number;
  source: string;
}
export const SWAY_DEFAULT: SwayCfg = { gain: 1, speed: 0.4, headPitch: 0, bodyPitch: 0, source: "" };
export const SWAY_SOURCE_PROCEDURAL = "__procedural__";

export interface FrameCfg {
  zoom: number;
  offsetX: number;
  offsetY: number;
}
export const FRAME_DEFAULT: FrameCfg = { zoom: 1, offsetX: 0, offsetY: 0 };

export interface CardCfg { w: number; h: number; }
export const CARD_DEFAULT: CardCfg = { w: 340, h: 580 };

export type PostureCfg = Record<string, Record<string, number>>;
export const POSTURE_PARAMS = [
  "ParamAngleX",
  "ParamAngleY",
  "ParamAngleZ",
  "ParamBodyAngleX",
  "ParamBodyAngleY",
  "ParamBodyAngleZ",
] as const;

export interface TuningConfig {
  sway?: Partial<SwayCfg>;
  frame?: Partial<FrameCfg>;
  card?: Partial<CardCfg>;
  posture?: PostureCfg;
  three?: Partial<ThreeCfg>;
}

import { tuningOf, pushTuning, pushFrame, pushCard, pushPosture, pushThree } from "./avatarSettings";

export interface ThreeCfg {
  zoom: number;
  offsetX: number;
  offsetY: number;
  rotationY: number;
  pitchDeg: number;
  swayGain: number;
  swaySpeed: number;
  light: number;
  exposure: number;
}
export const THREE_DEFAULT: ThreeCfg = { zoom: 1, offsetX: 0, offsetY: 0, rotationY: 0, pitchDeg: 0, swayGain: 1, swaySpeed: 1, light: 1, exposure: 1.05 };

export function getThree(modelUrl: string): ThreeCfg {
  return { ...THREE_DEFAULT, ...(tuningOf(modelUrl)?.three ?? {}) };
}
export function saveThree(modelUrl: string, cfg: ThreeCfg): void { pushThree(modelUrl, cfg); }
export function clearThree(modelUrl: string): void { pushThree(modelUrl, null); }

export function getSway(modelUrl: string): SwayCfg {
  const saved = tuningOf(modelUrl)?.sway ?? {};
  return { ...SWAY_DEFAULT, ...saved };
}

export function saveSway(modelUrl: string, cfg: SwayCfg): void {
  pushTuning(modelUrl, cfg);
}

export function clearSway(modelUrl: string): void {
  pushTuning(modelUrl, null);
}

export function getFrame(modelUrl: string): FrameCfg {
  const saved = tuningOf(modelUrl)?.frame ?? {};
  return { ...FRAME_DEFAULT, ...saved };
}
export function saveFrame(modelUrl: string, cfg: FrameCfg): void {
  pushFrame(modelUrl, cfg);
}
export function clearFrame(modelUrl: string): void {
  pushFrame(modelUrl, null);
}

export function getCard(modelUrl: string): CardCfg | null {
  const c = tuningOf(modelUrl)?.card;
  return (c && c.w && c.h) ? { w: c.w, h: c.h } : null;
}
export function saveCard(modelUrl: string, cfg: CardCfg): void {
  pushCard(modelUrl, cfg);
}
export function clearCard(modelUrl: string): void {
  pushCard(modelUrl, null);
}

export function getPosture(modelUrl: string): PostureCfg {
  return tuningOf(modelUrl)?.posture ?? {};
}
export function savePosture(modelUrl: string, cfg: PostureCfg): void {
  const clean: PostureCfg = {};
  for (const [emo, params] of Object.entries(cfg)) {
    const row: Record<string, number> = {};
    for (const id of POSTURE_PARAMS) {
      const v = params?.[id];
      if (Number.isFinite(v) && Math.abs(v) > 0.001) row[id] = v;
    }
    if (Object.keys(row).length) clean[emo] = row;
  }
  pushPosture(modelUrl, Object.keys(clean).length ? clean : null);
}
export function clearPosture(modelUrl: string): void {
  pushPosture(modelUrl, null);
}
