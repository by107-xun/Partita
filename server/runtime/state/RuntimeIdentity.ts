import { randomUUID } from "node:crypto";

export type RuntimeClientRole = "pet" | "admin" | "unknown";

export interface RuntimeIdentity {
  userId: string;
  companionId: string;
  conversationId: string;
  sessionId: string;
  deviceId: string;
  encounterId?: string;
}

export interface RuntimeIdentityInput {
  userId?: unknown;
  companionId?: unknown;
  conversationId?: unknown;
  sessionId?: unknown;
  deviceId?: unknown;
  encounterId?: unknown;
}

export interface RuntimeIdentityCorrection {
  field: keyof RuntimeIdentity;
  message: string;
}

export interface ResolveRuntimeIdentityOptions {
  createSessionId?: () => string;
  acceptSessionId?: boolean;
}

const ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

function validId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return ID_PATTERN.test(trimmed) ? trimmed : undefined;
}

export function resolveRuntimeIdentity(
  input: RuntimeIdentityInput = {},
  role: RuntimeClientRole = "unknown",
  options: ResolveRuntimeIdentityOptions = {},
): { identity: RuntimeIdentity; corrections: RuntimeIdentityCorrection[] } {
  const corrections: RuntimeIdentityCorrection[] = [];
  const pick = (field: keyof RuntimeIdentity, fallback: string): string => {
    const resolved = validId(input[field]);
    if (resolved) return resolved;
    if (input[field] !== undefined) corrections.push({ field, message: `Invalid ${field} was replaced.` });
    return fallback;
  };

  const generatedSessionId = (options.createSessionId ?? randomUUID)();
  const sessionId = options.acceptSessionId
    ? pick("sessionId", generatedSessionId)
    : generatedSessionId;
  if (!options.acceptSessionId && input.sessionId !== undefined) {
    corrections.push({ field: "sessionId", message: "Client sessionId was replaced for this connection." });
  }

  const encounterId = validId(input.encounterId);
  if (input.encounterId !== undefined && !encounterId && input.encounterId !== "") {
    corrections.push({ field: "encounterId", message: "Invalid encounterId was omitted." });
  }

  return {
    identity: {
      userId: pick("userId", "local-user"),
      companionId: pick("companionId", "partita"),
      conversationId: pick("conversationId", "default"),
      sessionId,
      deviceId: pick("deviceId", role === "admin" ? "desktop-admin" : "desktop-pet"),
      ...(encounterId ? { encounterId } : {}),
    },
    corrections,
  };
}
