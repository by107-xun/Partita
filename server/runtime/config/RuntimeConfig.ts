const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export interface RuntimeConfig {
  conversationCloseAfterMs: number;
  locationStaleAfterMs: number;
  identityHintInitialCount: number;
  audioEphemeralRetentionMs: number;
  familiarityLightDecayAfterMs: number;
  familiarityStrongDecayAfterMs: number;
  reminderOffsetsMinutes: readonly number[];
}

export const DEFAULT_RUNTIME_CONFIG: Readonly<RuntimeConfig> = Object.freeze({
  conversationCloseAfterMs: 10 * MINUTE_MS,
  locationStaleAfterMs: 20 * MINUTE_MS,
  identityHintInitialCount: 3,
  audioEphemeralRetentionMs: 72 * HOUR_MS,
  familiarityLightDecayAfterMs: 30 * DAY_MS,
  familiarityStrongDecayAfterMs: 365 * DAY_MS,
  reminderOffsetsMinutes: Object.freeze([-1_440, -60]),
});

function parseNumber(value: string | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function parseReminderOffsets(value: string | undefined): readonly number[] {
  if (!value) return DEFAULT_RUNTIME_CONFIG.reminderOffsetsMinutes;
  const offsets = [...new Set(
    value.split(",")
      .map((item) => Number(item.trim()))
      .filter((item) => Number.isFinite(item) && Number.isInteger(item) && item <= 0),
  )].sort((a, b) => a - b);
  return offsets.length > 0 ? Object.freeze(offsets) : DEFAULT_RUNTIME_CONFIG.reminderOffsetsMinutes;
}

export function loadRuntimeConfig(env: NodeJS.ProcessEnv = process.env): Readonly<RuntimeConfig> {
  const conversationCloseMinutes = parseNumber(env.PARTITA_CONVERSATION_CLOSE_MINUTES, 10, 1, 1_440);
  const locationStaleMinutes = parseNumber(env.PARTITA_LOCATION_STALE_MINUTES, 20, 1, 10_080);
  const identityHintInitialCount = Math.round(parseNumber(env.PARTITA_IDENTITY_HINT_INITIAL_COUNT, 3, 0, 100));
  const audioRetentionHours = parseNumber(env.PARTITA_AUDIO_EPHEMERAL_RETENTION_HOURS, 72, 1, 8_760);
  const familiarityLightDays = parseNumber(env.PARTITA_FAMILIARITY_LIGHT_DECAY_DAYS, 30, 1, 3_650);
  const familiarityStrongDays = Math.max(
    familiarityLightDays,
    parseNumber(env.PARTITA_FAMILIARITY_STRONG_DECAY_DAYS, 365, 1, 7_300),
  );

  return Object.freeze({
    conversationCloseAfterMs: conversationCloseMinutes * MINUTE_MS,
    locationStaleAfterMs: locationStaleMinutes * MINUTE_MS,
    identityHintInitialCount,
    audioEphemeralRetentionMs: audioRetentionHours * HOUR_MS,
    familiarityLightDecayAfterMs: familiarityLightDays * DAY_MS,
    familiarityStrongDecayAfterMs: familiarityStrongDays * DAY_MS,
    reminderOffsetsMinutes: parseReminderOffsets(env.PARTITA_REMINDER_OFFSETS_MINUTES),
  });
}
