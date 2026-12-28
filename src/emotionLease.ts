export type EmoSource = "speech" | "thought" | "idle_vibe";

export const EMO_HOLD_MIN_MS = 2600;
export const SPEECH_CAP_MS = 45000;
export const EMO_TAIL_MS = 1200;
export const IDLE_THOUGHT_MS = 5000;
export const IDLE_VIBE_MS = 4 * 60000;
export const SPEECH_CHAR_MS = 180;

export function estimateSpeechMs(text: string): number {
  return Math.min(SPEECH_CAP_MS, Math.max(EMO_HOLD_MIN_MS, text.trim().length * SPEECH_CHAR_MS));
}

export class EmotionLease {
  private source: EmoSource | undefined;
  private ownsMix = false;
  private endsAt = 0;
  private capAt = 0;
  private awaitingVoice = false;

  get active(): boolean { return this.source !== undefined; }
  get kind(): EmoSource | undefined { return this.source; }
  get blocksIdleVibe(): boolean { return this.source !== undefined && this.source !== "idle_vibe"; }

  take(source: EmoSource, now: number, holdMs: number, opts: { ownsMix: boolean; speaking?: boolean }): void {
    this.source = source;
    this.ownsMix = opts.ownsMix;
    const hold = Math.max(EMO_HOLD_MIN_MS, holdMs);
    this.capAt = now + (source === "speech" ? SPEECH_CAP_MS : hold);
    this.endsAt = Math.min(this.capAt, now + hold);
    this.awaitingVoice = source === "speech";
    if (source === "speech" && opts.speaking) this.followVoice();
  }

  voice(on: boolean, now: number): void {
    if (this.source !== "speech") return;
    if (on) this.followVoice();
    else if (!this.awaitingVoice) this.endsAt = Math.min(this.capAt, now + EMO_TAIL_MS);
  }

  private followVoice(): void {
    this.awaitingVoice = false;
    this.endsAt = this.capAt;
  }

  expire(now: number): { ownsMix: boolean } | undefined {
    if (this.source === undefined || now < this.endsAt) return undefined;
    const ownsMix = this.ownsMix;
    this.clear();
    return { ownsMix };
  }

  clear(): void {
    this.source = undefined;
    this.ownsMix = false;
    this.endsAt = 0;
    this.capAt = 0;
    this.awaitingVoice = false;
  }
}
