import type { JudgeChat } from "../../judge/JudgeChat";
import { verifyOwnerFace } from "../../ownerFace";
import type { FuzzyPlannedAction } from "../smartHomeFuzzy";
import type { ChildProcess } from "node:child_process";
import type { CameraFaceProbeDiag, HubRuntimeState, PendingControlConfirm, PendingDiscoveryOffer, SmartDevicesStoreFile, SmartDomain, SmartHomeClient } from "./types";

export const SUPPORTED_DOMAINS = new Set<SmartDomain>(["light", "switch", "sensor", "binary_sensor", "climate", "fan", "select", "number", "camera"]);
export const CAMERA_TEXT_CUE_RE = /摄像[头机]|监控|ipc|camera|webcam/i;
export const AREA_CAMERA_PROBE_COOLDOWN_MS = 8_000;
export const CAMERA_SNAPSHOT_MAX_BYTES = 4 * 1024 * 1024;
export const NOISE_ENTITY_RE = /^(?:sun|zone|person|update|weather|backup|conversation|event|todo|tts)\.|^(?:sensor|binary_sensor)\.(?:sun_|backup_|home_assistant_|hass_|date_time|time_utc|last_boot)|_(?:rssi|linkquality|signal_strength|uptime|ip_address|mac_address|ssid|bssid|wifi|firmware|software|ota|alexa|delta|step|flicker)(?:$|_)/i;
export const COLOR_NAME_MAP: ReadonlyArray<[RegExp, string, [number, number, number]]> = [
  [/红|赤/, "红色", [255, 68, 68]],
  [/橙|橘/, "橙色", [255, 145, 48]],
  [/黄|金/, "黄色", [255, 220, 70]],
  [/绿|青绿|翠/, "绿色", [72, 220, 120]],
  [/青|蓝绿/, "青色", [64, 224, 208]],
  [/蓝|冰蓝|海蓝/, "蓝色", [68, 136, 255]],
  [/紫|薰衣草/, "紫色", [176, 96, 255]],
  [/粉|桃红|樱花/, "粉色", [255, 120, 185]],
];

export const MULTI_TURN_TTL_MS = 10 * 60_000;
export const PENDING_TTL_MS = 5 * 60_000;
export const READBACK_DELAY_MS = 350;
export const MAX_HTTP_BODY_BYTES = 128 * 1024;
export const lastAreaCameraProbeAt = new Map<string, number>();
export const inFlightAreaCameraProbes = new Map<string, Promise<unknown>>();
export const lastCameraDeviceProbeDiag = new Map<string, CameraFaceProbeDiag>();

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface SmartHomeSharedState {
  customStoreFile: string | null;
  storeCache: SmartDevicesStoreFile | null;
  pendingDiscovery: PendingDiscoveryOffer | null;
  pendingConfirm: PendingControlConfirm | null;
  pendingConfirmBatch: { actions: FuzzyPlannedAction[]; reason: string; askedAt: number } | null;
  lastControlled: { deviceKey: string; at: number } | null;
  lastLightPrev: Record<string, { brightnessPct?: number; colorTempK?: number; at: number }>;
  customClient: SmartHomeClient | null;
  customDelayMs: number | null;
  customFaceVerifier: typeof verifyOwnerFace | null;
  watcherJudge: JudgeChat | null;
  lastProbeDiag: {
  at: number;
  luma: number;
  verdict: string;
  faceCount: number;
  score?: number;
  reason: string;
  diag?: Record<string, unknown>;
} | null;
  activeXiaomiFlow: { flowId: string; authUrl: string; createdAt: number } | null;
  managedHubChild: ChildProcess | null;
  hubRuntimeState: HubRuntimeState;
}

export const sh: SmartHomeSharedState = {
  customStoreFile: null,
  storeCache: null,
  pendingDiscovery: null,
  pendingConfirm: null,
  pendingConfirmBatch: null,
  lastControlled: null,
  lastLightPrev: {},
  customClient: null,
  customDelayMs: null,
  customFaceVerifier: null,
  watcherJudge: null,
  lastProbeDiag: null,
  activeXiaomiFlow: null,
  managedHubChild: null,
  hubRuntimeState: "idle",
};
