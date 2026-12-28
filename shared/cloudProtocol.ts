import type { CameraAmbientScene, CameraAmbientTriggerKind } from "./cameraAmbientLogic";

export type CloudTodoState = "open" | "done" | "dropped";

export interface CloudTodoRecord {
  id: string;
  externalKey?: string;
  what: string;
  dueAt: string;
  discharge: "at_time" | "anytime";
  leadMin: number;
  state: CloudTodoState;
  source: string;
  remindedAt?: number;
  createdAt: number;
  updatedAt: number;
  origin: "cloud" | "pc";
}

export type CloudMemoryKind = "profile" | "episode" | "person_card" | "notification";

export interface CloudMemoryRecord {
  id: string;
  kind: CloudMemoryKind;
  title: string;
  content: string;
  importance: number;
  atMs: number;
  source: string;
}

export interface CloudTurnRecord {
  id: number;
  role: "user" | "assistant";
  text: string;
  channel: "phone_text" | "phone_voice" | "pc";
  atMs: number;
}

export type CloudWorkJobStatus = "queued" | "claimed" | "done" | "failed";

export interface CloudWorkJobRecord {
  id: string;
  title: string;
  instruction: string;
  status: CloudWorkJobStatus;
  createdAt: number;
  claimedAt?: number;
  finishedAt?: number;
  resultSummary?: string;
}

export interface CloudAskRecord {
  id: string;
  kind: "gmail" | "shot" | "watch" | "standing";
  title: string;
  detail: string;
  dueAt?: string;
  source: string;
  status: "open" | "accepted" | "dismissed";
  createdAt: number;
}

export interface CloudParcelRecord {
  id: string;
  trackingNo?: string;
  carrier?: string;
  itemSummary?: string;
  pickupCode?: string;
  station?: string;
  status: "waiting_arrival" | "ready_for_pickup" | "picked_up";
  lastTrace?: string;
  createdAt: number;
  updatedAt: number;
  arrivedAt?: number;
  pickedUpAt?: number;
}

export interface CloudParcelStationSpot {
  station: string;
  lat: number;
  lon: number;
  radiusM: number;
  learnedFrom: "pickup_notify" | "poi_search" | "regeo_poi" | "manual";
  samples: number;
  updatedAt: number;
}

export type EdgeRole = "primary" | "standby";

export interface OnlineEdgePeer {
  pcId: string;
  pcName: string;
  role: EdgeRole;
  capabilities: string[];
  priority: number;
  connectedAt: number;
  lastSeenAt: number;
}

export interface CloudHealthMetrics {
  uptimeSec: number;
  rssMb: number;
  heapUsedMb: number;
  phoneOnlineCount: number;
  edgeOnline: boolean;
  edgeOnlineCount?: number;
  primaryPcId?: string;
  openTodos: number;
  queuedWorkJobs: number;
  openAsks: number;
  privacyOn: boolean;
  capabilities: string[];
  now: number;
}

export interface EdgeSyncPushPayload {
  todos?: (Omit<CloudTodoRecord, "origin"> & { holdUntil?: number })[];
  memories?: CloudMemoryRecord[];
  persona?: string;
  timetable?: unknown[];
  privacy?: boolean;
  cloudImageEnabled?: boolean;
  cameraAutoMode?: "off" | "ask" | "auto";
  gmailGrantJson?: string;
  effectiveTz?: string;
  tzMode?: "auto" | "manual";
  parcels?: CloudParcelRecord[];
  parcelStations?: CloudParcelStationSpot[];
}

export interface CloudSyncStatePayload {
  todos: CloudTodoRecord[];
  workJobs: CloudWorkJobRecord[];
  asks: CloudAskRecord[];
  privacy: boolean;
  health: CloudHealthMetrics;
  syncedAt: number;
}

export type EdgeToCloudMsg =
  | { t: "edge_hello"; version: string; capabilities: string[]; at: number; pcId?: string; pcName?: string; priority?: number }
  | { t: "edge_sync_push"; payload: EdgeSyncPushPayload; at: number }
  | { t: "edge_sync_pull"; sinceMs?: number }
  | { t: "edge_work_claim"; jobId: string }
  | { t: "edge_work_result"; jobId: string; ok: boolean; summary: string }
  | { t: "edge_phone_reply"; phoneId: string; text: string }
  | { t: "edge_phone_camera_req"; phoneId?: string; id: string; goal: string; prompt?: string; auto: boolean }
  | { t: "edge_phone_ambient_pull"; phoneId?: string; id: string; scene: CameraAmbientScene; cueText: string; trigger: CameraAmbientTriggerKind }
  | {
      t: "edge_phone_ambient_note";
      phoneId: string;
      note: {
        id: number;
        at: number;
        title: string;
        summary: string;
        text?: string;
        scene: CameraAmbientScene;
        trigger: CameraAmbientTriggerKind;
        mandatory: boolean;
      };
    }
  | { t: "edge_privacy"; on: boolean }
  | { t: "edge_rana_get"; id: string; path: string; query: Record<string, string> };

export interface CloudPhoneOnlineItem {
  id: string;
  name: string;
  kind?: "phone" | "watch";
  tz?: string;
  tzOffsetMin?: number;
  calendarReadable?: boolean;
  calendarWritable?: boolean;
  caps?: string[];
  lastSeenAt: number;
}

export type CloudToEdgeMsg =
  | { t: "cloud_hello"; version: string; capabilities: string[]; health: CloudHealthMetrics; edgeRole?: EdgeRole; primaryPcId?: string; peers?: OnlineEdgePeer[] }
  | { t: "cloud_edge_role"; role: EdgeRole; primaryPcId: string; peers: OnlineEdgePeer[] }
  | { t: "cloud_sync_state"; payload: CloudSyncStatePayload }
  | { t: "cloud_work_new"; job: CloudWorkJobRecord }
  | { t: "cloud_privacy"; on: boolean }
  | { t: "cloud_phone_online"; phones: CloudPhoneOnlineItem[] }
  | { t: "cloud_phone_event"; phoneId: string; phoneName: string; msg: Record<string, unknown> }
  | { t: "cloud_rana_result"; id: string; ok: boolean; status: number; body?: unknown; error?: string };

export interface RuntimeCloudSplitStatus {
  enabled: boolean;
  mode: "local_only" | "edge_connected" | "edge_offline";
  cloudUrl: string;
  cloudCapabilities: string[];
  pcId?: string;
  edgeRole?: EdgeRole;
  onlineEdgePeers?: OnlineEdgePeer[];
  lastSyncAt: number;
  cloudRssMb: number | null;
  cloudOpenTodos: number;
  pendingWorkJobs: number;
  recentWorkJobs: {
    id: string;
    title: string;
    status: CloudWorkJobStatus;
    createdAt: number;
    resultSummary?: string;
  }[];
}
