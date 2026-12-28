import { newRuntimeEventId } from "./EventId";
import {
  RUNTIME_EVENT_SOURCE_KINDS,
  type RuntimeEventCorrection,
  type RuntimeEventInput,
  type RuntimeEventNormalizationResult,
  type RuntimeEventSourceKind,
} from "./RuntimeEvent";

const DEFAULT_MAX_FUTURE_SKEW_MS = 5_000;

export interface EventNormalizerOptions {
  now?: () => number;
  receivedAt?: number;
  defaultSourceKind?: RuntimeEventSourceKind;
  defaultDeviceId?: string;
  maxFutureSkewMs?: number;
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function correction(
  code: RuntimeEventCorrection["code"],
  field: string,
  message: string,
): RuntimeEventCorrection {
  return { code, field, message };
}

export function normalizeRuntimeEvent<TPayload>(
  input: RuntimeEventInput<TPayload>,
  options: EventNormalizerOptions = {},
): RuntimeEventNormalizationResult<TPayload> {
  const corrections: RuntimeEventCorrection[] = [];
  const receivedAt = options.receivedAt ?? (options.now ?? Date.now)();
  if (!Number.isFinite(receivedAt)) throw new TypeError("receivedAt must be a finite timestamp");

  const rawType = nonEmptyString(input.type);
  if (!rawType) throw new TypeError("runtime event type must be a non-empty string");
  if (rawType !== input.type) {
    corrections.push(correction("type_trimmed", "type", "Event type whitespace was trimmed."));
  }

  let id = nonEmptyString(input.id);
  if (!id) {
    id = newRuntimeEventId();
    corrections.push(correction("id_generated", "id", "A runtime event id was generated."));
  }

  const requestedSourceKind = input.source?.kind;
  const sourceKind = RUNTIME_EVENT_SOURCE_KINDS.includes(requestedSourceKind as RuntimeEventSourceKind)
    ? requestedSourceKind as RuntimeEventSourceKind
    : options.defaultSourceKind ?? "system";
  if (sourceKind !== requestedSourceKind) {
    corrections.push(correction("source_defaulted", "source.kind", "An unknown source kind was replaced."));
  }

  const rawDeviceId = input.source?.deviceId;
  const deviceId = nonEmptyString(rawDeviceId) ?? nonEmptyString(options.defaultDeviceId);
  if (typeof rawDeviceId === "string" && deviceId && rawDeviceId !== deviceId) {
    corrections.push(correction("source_device_id_trimmed", "source.deviceId", "Device id whitespace was trimmed."));
  }

  const maxFutureSkewMs = options.maxFutureSkewMs ?? DEFAULT_MAX_FUTURE_SKEW_MS;
  if (!Number.isFinite(maxFutureSkewMs) || maxFutureSkewMs < 0) {
    throw new RangeError("maxFutureSkewMs must be a non-negative finite number");
  }

  let capturedAt: number;
  if (typeof input.capturedAt !== "number" || !Number.isFinite(input.capturedAt)) {
    capturedAt = receivedAt;
    corrections.push(correction("captured_at_defaulted", "capturedAt", "Capture time defaulted to receive time."));
  } else if (input.capturedAt > receivedAt + maxFutureSkewMs) {
    capturedAt = receivedAt;
    corrections.push(correction("captured_at_future_clamped", "capturedAt", "A future capture time was clamped."));
  } else {
    capturedAt = input.capturedAt;
  }

  let sequence: number | undefined;
  if (input.sequence !== undefined) {
    if (typeof input.sequence === "number" && Number.isInteger(input.sequence) && input.sequence >= 0) {
      sequence = input.sequence;
    } else {
      corrections.push(correction("sequence_omitted", "sequence", "An invalid sequence was omitted."));
    }
  }

  let confidence: number | undefined;
  if (input.confidence !== undefined) {
    if (typeof input.confidence !== "number" || !Number.isFinite(input.confidence)) {
      corrections.push(correction("confidence_omitted", "confidence", "An invalid confidence was omitted."));
    } else {
      confidence = Math.min(1, Math.max(0, input.confidence));
      if (confidence !== input.confidence) {
        corrections.push(correction("confidence_clamped", "confidence", "Confidence was clamped to 0..1."));
      }
    }
  }

  return {
    event: {
      id,
      type: rawType,
      source: { kind: sourceKind, ...(deviceId ? { deviceId } : {}) },
      capturedAt,
      receivedAt,
      ...(sequence === undefined ? {} : { sequence }),
      ...(confidence === undefined ? {} : { confidence }),
      payload: input.payload as TPayload,
    },
    corrections,
  };
}
