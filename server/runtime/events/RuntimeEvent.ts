export const RUNTIME_EVENT_SOURCE_KINDS = [
  "desktop",
  "phone",
  "glasses",
  "voice",
  "ui",
  "avatar",
  "system",
  "capability",
] as const;

export type RuntimeEventSourceKind = (typeof RUNTIME_EVENT_SOURCE_KINDS)[number];

export interface RuntimeEventSource {
  kind: RuntimeEventSourceKind;
  deviceId?: string;
}

export interface RuntimeEvent<TPayload = unknown> {
  id: string;
  type: string;
  source: RuntimeEventSource;
  capturedAt: number;
  receivedAt: number;
  sequence?: number;
  confidence?: number;
  payload: TPayload;
}

export type RuntimeEventCorrectionCode =
  | "id_generated"
  | "type_trimmed"
  | "source_defaulted"
  | "source_device_id_trimmed"
  | "captured_at_defaulted"
  | "captured_at_future_clamped"
  | "sequence_omitted"
  | "confidence_omitted"
  | "confidence_clamped";

export interface RuntimeEventCorrection {
  code: RuntimeEventCorrectionCode;
  field: string;
  message: string;
}

export interface RuntimeEventNormalizationResult<TPayload = unknown> {
  event: RuntimeEvent<TPayload>;
  corrections: RuntimeEventCorrection[];
}

export interface RuntimeEventInput<TPayload = unknown> {
  id?: unknown;
  type?: unknown;
  source?: {
    kind?: unknown;
    deviceId?: unknown;
  } | null;
  capturedAt?: unknown;
  receivedAt?: unknown;
  sequence?: unknown;
  confidence?: unknown;
  payload?: TPayload;
}
