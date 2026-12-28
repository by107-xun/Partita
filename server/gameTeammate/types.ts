export type TeammateAdapterId = "stardew_smapi" | "minecraft_mineflayer";

export type TeammateSessionState =
  | "idle"
  | "preparing"
  | "connecting"
  | "playing"
  | "paused"
  | "error";

export type TacticalOrderKind =
  | "auto_play"
  | "follow_player"
  | "wait_here"
  | "water_crops"
  | "harvest_crops"
  | "chop_wood"
  | "clear_farm"
  | "fish"
  | "sleep"
  | "mine_support"
  | "gather_resource"
  | "build_craft"
  | "explore"
  | "move_direction"
  | "custom";

export interface TacticalOrder {
  kind: TacticalOrderKind;
  label: string;
  direction?: "up" | "down" | "left" | "right";
  note?: string;
  issuedAt: number;
  issuedBy: "voice" | "ui" | "slow_brain" | "default";
}

export interface GridPoint {
  x: number;
  y: number;
  z?: number;
}

export interface GameObservation {
  at: number;
  gameId: string;
  gameName: string;
  location: string;
  timeText?: string;
  playerPos?: GridPoint;
  teammatePos?: GridPoint;
  playerHp?: number;
  playerMaxHp?: number;
  playerEnergy?: number;
  playerMaxEnergy?: number;
  unwateredCrops?: GridPoint[];
  harvestableCrops?: GridPoint[];
  nearbyTrees?: GridPoint[];
  nearbyDebris?: Array<GridPoint & { kind?: "stone" | "weed" | "twig" }>;
  nearbyMonsters?: Array<GridPoint & { name?: string; hp?: number }>;
  birthdaysToday?: string[];
  foodLevel?: number;
  inventoryBrief?: string;
  nearbyPlayers?: string[];
  connected?: boolean;
  dryRun?: boolean;
}

export type AdapterCommand =
  | { kind: "idle" }
  | { kind: "stardew_move"; target: GridPoint; sprint?: boolean }
  | { kind: "stardew_water"; tile: GridPoint }
  | { kind: "stardew_harvest"; tile: GridPoint }
  | { kind: "stardew_chop"; tile: GridPoint }
  | { kind: "stardew_clear"; tile: GridPoint; debrisKind?: "stone" | "weed" | "twig" }
  | { kind: "stardew_attack"; target: GridPoint }
  | { kind: "stardew_say"; text: string }
  | { kind: "mc_action"; action: string; detail?: string };

export interface DetectedGameInfo {
  id: string;
  name: string;
  englishName: string;
  recommendedAdapter: TeammateAdapterId;
  supportedAdapters: TeammateAdapterId[];
  installed: boolean;
  aiReady: boolean;
  autoInstallable: boolean;
  installPath?: string;
  smapiInstalled?: boolean;
  smapiBridgeInstalled?: boolean;
  mcPluginInstalled?: boolean;
  cpuTier: "ultra_low" | "low" | "medium";
  note: string;
}

export interface DiscoveredGameBlueprint {
  gameId: string;
  gameName: string;
  protocol: string;
  repoUrl?: string;
  installHint: string;
  summary: string;
  autoInstallable: boolean;
  discoveredAt: number;
}

export interface TeammateEnvStatus {
  dotnetInstalled: boolean;
  nodeAvailable: boolean;
  npmAvailable: boolean;
  stardewPath: string;
  smapiInstalled: boolean;
  smapiBridgeInstalled: boolean;
  minecraftLauncherPath: string;
  minecraftPluginInstalled: boolean;
  detectedGames: DetectedGameInfo[];
  discoveredGames: DiscoveredGameBlueprint[];
  checkedAt: number;
}

export interface TeammateRuntimeState {
  state: TeammateSessionState;
  adapterId: TeammateAdapterId | null;
  gameId: string;
  gameName: string;
  currentOrder: TacticalOrder | null;
  fastBrainHz: number;
  fastTicks: number;
  slowBrainCalls: number;
  dryRun: boolean;
  connected: boolean;
  prepareStage?: string;
  prepareProgress?: number;
  lastObservation: GameObservation | null;
  lastCommandSummary: string;
  lastVoiceLine: string;
  lastError: string;
  startedAt: number | null;
  updatedAt: number;
}

export interface GameTeammateAdapter {
  readonly id: TeammateAdapterId;
  readonly name: string;
  readonly fastHz: number;
  start(params: {
    gameId: string;
    gameName: string;
    host?: string;
    port?: number;
    username?: string;
    onReady?: (announcement: string) => void;
  }): Promise<{ ok: boolean; detail: string; dryRun?: boolean; connected?: boolean }>;
  stop(): Promise<void>;
  getLatestObservation(): GameObservation | null;
  stepFastBrain(order: TacticalOrder, obs: GameObservation | null): Promise<{ command: AdapterCommand; summary: string; orderCompleted?: boolean }>;
  sayInGame?(text: string): Promise<void>;
}
