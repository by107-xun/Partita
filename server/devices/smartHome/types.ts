import type { JudgeChat } from "../../judge/JudgeChat";
import type { DecodedTelemetryItem, DeviceControlItem } from "../deviceDecoders";
import type { ChildProcess } from "node:child_process";

export type SmartDomain = "light" | "switch" | "sensor" | "binary_sensor" | "climate" | "fan" | "select" | "number" | "camera" | "media_player";

export interface HaEntityState {
  entity_id: string;
  state: string;
  attributes: Record<string, unknown>;
  last_changed?: string;
  last_updated?: string;
}

export interface DiscoveredDeviceGroup {
  deviceKey: string;
  suggestedName: string;
  domains: SmartDomain[];
  entities: Array<{
    entityId: string;
    domain: SmartDomain;
    friendlyName: string;
    state: string;
    deviceClass?: string;
    unit?: string;
    attributes: Record<string, unknown>;
  }>;
  capabilitiesSummary: string;
}

export interface AdoptedSmartDevice {
  deviceKey: string;
  alias: string;
  aliases: string[];
  domains: SmartDomain[];
  entityIds: string[];
  capabilitiesSummary: string;
  riskTier: "normal" | "power_switch";
  purpose?: string;
  area?: string;
  faceRecognitionEnabled?: boolean;
  adoptedAt: number;
}

export interface PendingDiscoveryOffer {
  deviceKey: string;
  suggestedName: string;
  capabilitiesSummary: string;
  domains: SmartDomain[];
  entityIds: string[];
  offeredAt: number;
}

export interface PendingControlConfirm {
  deviceKey: string;
  alias: string;
  entityId: string;
  domain: SmartDomain;
  service: string;
  serviceData: Record<string, unknown>;
  actionLabel: string;
  expectedDesc: string;
  askedAt: number;
}

export interface SmartDevicesStoreFile {
  version: 1;
  hubUrl?: string;
  hubToken?: string;
  adopted: AdoptedSmartDevice[];
  ignored: string[];
}

export interface SmartHomeClient {
  listStates: () => Promise<HaEntityState[]>;
  getState: (entityId: string) => Promise<HaEntityState | null>;
  callService: (domain: string, service: string, data: Record<string, unknown>) => Promise<boolean>;
  getCameraSnapshot?: (entityId: string) => Promise<string | null>;
  listRegistry?: () => Promise<{
    entityToDevice: Record<string, string>;
    devices: Record<string, { name: string; manufacturer?: string; model?: string }>;
  }>;
}
export interface CameraFaceProbeDiag {
  at: number;
  area: string;
  verdict: string;
  faceCount: number;
  matchedPersonName?: string;
  reason: string;
  trigger: "event" | "manual";
}

export interface AdoptedDeviceLiveView {
  online: boolean;
  powerState?: string;
  brightnessPct?: number;
  colorTempKelvin?: number;
  minKelvin?: number;
  maxKelvin?: number;
  supportsBrightness?: boolean;
  supportsColorTemp?: boolean;
  supportsRgb?: boolean;
  summary: string;
  decoderName?: string;
  decodedReadings?: DecodedTelemetryItem[];
  controls?: DeviceControlItem[];
  opaqueCount?: number;
  opaqueLabels?: string[];
}

export interface SmartHomeUtteranceOptions {
  fuzzyJudge?: JudgeChat;
  phoneBatteryPct?: number | null;
  timeLabel?: string;
  recentContext?: string;
}

export type HubRuntimeState = "idle" | "starting" | "running" | "stopped" | "not_installed";

export interface HubSupervisorDeps {
  probe?: (url: string) => Promise<boolean>;
  hasWslHa?: () => Promise<boolean>;
  isWslHaRunning?: () => Promise<boolean>;
  spawnHub?: () => ChildProcess | null;
  waitStepMs?: number;
}

export type WslHaCheck = "installed" | "missing" | "busy";

export interface LocalHubEnvView {
  supported: boolean;
  wslAvailable: boolean;
  wslDistro: string;
  haInstalled: boolean;
  haRunning: boolean;
  xiaomiComponentInstalled: boolean;
}

export type HubInstallStage =
  | "idle"
  | "checking"
  | "installing_wsl"
  | "installing_ha"
  | "installing_xiaomi"
  | "starting_hub"
  | "bootstrapping"
  | "done"
  | "needs_reboot"
  | "error";

export interface HubInstallState {
  running: boolean;
  stage: HubInstallStage;
  percent: number;
  message: string;
  logs: string[];
  needsReboot?: boolean;
  error?: string;
}

export interface HubInstallerDeps {
  detectEnv?: (url: string) => Promise<LocalHubEnvView>;
  installWsl?: (log: (line: string) => void) => Promise<{ ok: boolean; error?: string }>;
  installHaInWsl?: (distro: string, opts: { installHa: boolean; installXiaomi: boolean }, log: (line: string) => void) => Promise<{ ok: boolean; error?: string }>;
  startHub?: () => Promise<{ ok: boolean; state: HubRuntimeState }>;
  bootstrapHub?: () => Promise<{ ok: boolean; message: string }>;
}
