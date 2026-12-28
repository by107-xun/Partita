import type { PhoneBluetoothDevice, PhoneBluetoothKind } from "../../shared/protocol";
import { reportEvidence } from "../attention/situation";
import { privacyOn } from "../privacy";

export const BLUETOOTH_FRESH_MS = 15 * 60_000;

const VALID_KINDS = new Set<PhoneBluetoothKind>(["audio_headset", "audio_speaker", "car", "wearable", "other"]);
const MAC_RE = /\b(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b/gi;
const MAX_DEVICES = 12;
const PHONE_MODEL_CODE_RE =
  /^(?:V\d{4}[A-Z0-9]?|PD\d{4}[A-Z]?|SM-[A-Z]\d{3}[A-Z0-9]{0,3}|2\d{4}[A-Z0-9]{4,6}|M\d{4}[A-Z0-9]{2,6}|P[A-Z]{2}\d{3}|CPH\d{4}|RMX\d{4}|[A-Z]{3}-(?:AL|AN|TL|TN|BD|NX|LX)\d{2}[A-Z]?)$/i;
const WEARABLE_LABEL_RE = /\b(?:watch|band|fit|ring|glasses)\b|手表|手环|智能眼镜/i;
const CAR_LABEL_RE = /\b(?:car|auto|carplay|carlife|hicar|mycar)\b|车载|车机/i;
const SPEAKER_LABEL_RE = /\b(?:speaker|soundbar|soundlink|homepod|jbl|marshall)\b|音箱|音响|喇叭|小爱音箱|小度|天猫精灵/i;

export interface BluetoothState {
  devices: PhoneBluetoothDevice[];
  audioPrivate: boolean;
  routeVerified: boolean;
  carConnected: boolean;
  wearableConnected: boolean;
  at: number;
}

export interface BluetoothView {
  fresh: boolean;
  audioPrivate: boolean;
  routeVerified: boolean;
  carConnected: boolean;
  wearableConnected: boolean;
  devices: PhoneBluetoothDevice[];
  at: number;
}

const emptyState = (): BluetoothState => ({
  devices: [],
  audioPrivate: false,
  routeVerified: false,
  carConnected: false,
  wearableConnected: false,
  at: 0,
});

let state: BluetoothState = emptyState();

export function isPhantomPhoneModelLabel(label: string, phoneModel?: unknown): boolean {
  const clean = label.trim();
  if (!clean) return false;
  const model = typeof phoneModel === "string" ? phoneModel.trim() : "";
  if (model && clean.toLowerCase() === model.toLowerCase()) return true;
  return !/\s/.test(clean) && PHONE_MODEL_CODE_RE.test(clean);
}

export function reclassifyBluetoothKind(rawKind: PhoneBluetoothKind, label: string): PhoneBluetoothKind {
  if (WEARABLE_LABEL_RE.test(label)) return "wearable";
  if (CAR_LABEL_RE.test(label)) return "car";
  if (SPEAKER_LABEL_RE.test(label)) return "audio_speaker";
  return rawKind;
}

export function sanitizeBluetoothLabel(raw: unknown, kind: PhoneBluetoothKind): string {
  const s = String(raw ?? "")
    .replace(MAC_RE, "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 32);
  if (s) return s;
  const fallback: Record<PhoneBluetoothKind, string> = {
    audio_headset: "蓝牙耳机",
    audio_speaker: "蓝牙音响",
    car: "车载蓝牙",
    wearable: "手表/手环",
    other: "蓝牙外设",
  };
  return fallback[kind];
}

export function normalizeBluetoothReport(
  input: {
    connected?: unknown;
    audioPrivate?: unknown;
    at?: unknown;
    phoneModel?: unknown;
    audioRouteVerified?: unknown;
    wiredHeadset?: unknown;
  },
  now = Date.now(),
): BluetoothState {
  const rawList = Array.isArray(input.connected) ? input.connected : [];
  const seen = new Set<string>();
  const devices: PhoneBluetoothDevice[] = [];
  let droppedOrDemotedHeadset = false;
  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    const rawKind = (item as { kind?: unknown }).kind;
    const parsedKind: PhoneBluetoothKind = typeof rawKind === "string" && VALID_KINDS.has(rawKind as PhoneBluetoothKind)
      ? (rawKind as PhoneBluetoothKind)
      : "other";
    const label = sanitizeBluetoothLabel((item as { label?: unknown }).label, parsedKind);
    if (parsedKind === "audio_headset" && isPhantomPhoneModelLabel(label, input.phoneModel)) {
      droppedOrDemotedHeadset = true;
      continue;
    }
    const kind = reclassifyBluetoothKind(parsedKind, label);
    if (parsedKind === "audio_headset" && kind !== "audio_headset") {
      droppedOrDemotedHeadset = true;
    }
    const key = `${kind}:${label.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    devices.push({ kind, label });
    if (devices.length >= MAX_DEVICES) break;
  }
  const atRaw = Number(input.at);
  const at = Number.isFinite(atRaw) && atRaw > 0 && atRaw <= now + 5 * 60_000 ? atRaw : now;
  const hasHeadset = devices.some((d) => d.kind === "audio_headset");
  const routeVerified = input.audioRouteVerified === true;
  const wiredHeadset = input.wiredHeadset === true;
  const audioPrivate = routeVerified
    ? input.audioPrivate === true && (hasHeadset || wiredHeadset)
    : hasHeadset || (!droppedOrDemotedHeadset && input.audioPrivate === true);
  const carConnected = devices.some((d) => d.kind === "car");
  const wearableConnected = devices.some((d) => d.kind === "wearable");
  return { devices, audioPrivate, routeVerified, carConnected, wearableConnected, at };
}

export function handlePhoneBluetooth(
  input: {
    connected?: PhoneBluetoothDevice[];
    audioPrivate?: boolean;
    at?: number;
    phoneModel?: string;
    audioRouteVerified?: boolean;
    wiredHeadset?: boolean;
  },
  now = Date.now(),
): BluetoothState | null {
  if (privacyOn()) return null;
  const next = normalizeBluetoothReport(input, now);
  const prevSig = JSON.stringify([state.audioPrivate, state.carConnected, state.wearableConnected, state.devices.map((d) => d.kind)]);
  const nextSig = JSON.stringify([next.audioPrivate, next.carConnected, next.wearableConnected, next.devices.map((d) => d.kind)]);
  state = next;

  if (nextSig !== prevSig) {
    const tags = [
      next.audioPrivate ? "蓝牙耳机" : "",
      next.carConnected ? "车机蓝牙" : "",
      next.wearableConnected ? "手表/手环" : "",
    ].filter(Boolean);
    console.log(`[设备·蓝牙] ${tags.length ? `已连：${tags.join("、")}` : `当前已连 ${next.devices.length} 台蓝牙外设`}`);
  }

  if (next.carConnected) {
    reportEvidence({
      source: "蓝牙外设",
      device: "手机",
      claim: "连着车机蓝牙",
      at: next.at,
      note: "多半在开车或乘车，先别出声打扰",
    }, BLUETOOTH_FRESH_MS);
  } else if (next.audioPrivate) {
    reportEvidence({
      source: "蓝牙外设",
      device: "手机",
      claim: "戴着蓝牙耳机",
      at: next.at,
      note: "蓝牙音频私密，不外放",
    }, BLUETOOTH_FRESH_MS);
  } else if (next.wearableConnected) {
    reportEvidence({
      source: "蓝牙外设",
      device: "手机",
      claim: "连着手环/手表蓝牙",
      at: next.at,
    }, BLUETOOTH_FRESH_MS);
  }

  return next;
}

export function phoneBluetoothView(now = Date.now(), privacyEnabled = privacyOn()): BluetoothView {
  if (privacyEnabled || !state.at) {
    return { fresh: false, audioPrivate: false, routeVerified: false, carConnected: false, wearableConnected: false, devices: [], at: 0 };
  }
  const fresh = now - state.at <= BLUETOOTH_FRESH_MS;
  if (!fresh) {
    return { fresh: false, audioPrivate: false, routeVerified: false, carConnected: false, wearableConnected: false, devices: [], at: state.at };
  }
  return {
    fresh: true,
    audioPrivate: state.audioPrivate,
    routeVerified: state.routeVerified,
    carConnected: state.carConnected,
    wearableConnected: state.wearableConnected,
    devices: state.devices.map((d) => ({ ...d })),
    at: state.at,
  };
}

export function isPrivateAudioConnected(now = Date.now()): boolean {
  return phoneBluetoothView(now).audioPrivate;
}

export function isPrivateAudioRouteVerified(now = Date.now()): boolean {
  const v = phoneBluetoothView(now);
  return v.fresh && v.audioPrivate && v.routeVerified;
}

export function _resetBluetoothForTest(): void {
  state = emptyState();
}
