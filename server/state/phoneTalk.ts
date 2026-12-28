import type { WebSocket } from "ws";
import type { BrainToPhone } from "../../shared/protocol";

export interface PhoneEars {
  feed: (pcm: Int16Array) => void;
  verifyNext: (cb: ((ok: boolean, why: string) => void) | null) => void;
  setSource?: (opts: { deviceKind: "phone" | "watch"; manualPush: boolean }) => void;
  clearWatchVoiceprint?: () => void;
  barge: () => void;
  ownerVoice: (pcm: Int16Array) => { ok: boolean; sim: number | null };
}

export const phoneTalk = {
  ears: new Map<WebSocket, PhoneEars>(),
  sid: "",
  out: null as ((m: BrainToPhone, body?: Buffer) => void) | null,
  until: 0,
  endAfterReply: false,
  silent: false,
  doneAt: 0,
  lastAudioAt: 0,
};

export const TALK_IDLE_MS = 90_000;

export function talkToPhone(now = Date.now()): boolean {
  return !!phoneTalk.out && now < phoneTalk.until;
}
