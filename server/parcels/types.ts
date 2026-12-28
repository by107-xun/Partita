export type ParcelStatus = "waiting_arrival" | "ready_for_pickup" | "picked_up";

export type ParcelOrigin = "screenshot" | "screen_sync" | "notify" | "audio" | "manual";

export interface ParcelRecord {
  id: string;
  trackingNo?: string;
  carrier?: string;
  itemSummary?: string;
  pickupCode?: string;
  station?: string;
  status: ParcelStatus;
  origins: ParcelOrigin[];
  lastNote: string;
  lastTrace?: string;
  lastTraceTime?: string;
  lastCheckedAt?: number;
  createdAt: number;
  updatedAt: number;
  arrivedAt?: number;
  pickedUpAt?: number;
  lastFocusedAt?: number;
}

export type TrackingProviderId = "none" | "kuaidi100" | "kdniao" | "alicloud" | "alapi";

export interface TrackingConfig {
  provider: TrackingProviderId;
  apiKey?: string;
  customerId?: string;
  phoneLast4?: string;
}

export interface TrackingTraceItem {
  time: string;
  text: string;
}

export interface TrackingQueryResult {
  ok: boolean;
  provider: TrackingProviderId;
  carrier?: string;
  state: ParcelStatus;
  traces: TrackingTraceItem[];
  latestText?: string;
  latestTime?: string;
  station?: string;
  pickupCode?: string;
  error?: string;
}

export interface ParsedParcelSignal {
  action: ParcelStatus;
  trackingNos: string[];
  tail4?: string;
  carrier?: string;
  pickupCode?: string;
  station?: string;
  itemSummary?: string;
  pickedUpCount?: number;
  note: string;
}

export interface ParcelStationSpot {
  station: string;
  lat: number;
  lon: number;
  radiusM: number;
  learnedFrom: "pickup_notify" | "poi_search" | "regeo_poi" | "manual";
  samples: number;
  updatedAt: number;
}
