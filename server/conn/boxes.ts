import type { RuntimeIdentity } from "../runtime/state/RuntimeIdentity";
import type { ConversationRuntime } from "../runtime/state/ConversationRuntime";

export type ClientRole = "unknown" | "pet" | "admin";

export type Guest = { emb: Float32Array; lastActive: number; personId: number; label: string };
export type Stranger = { emb: Float32Array; lastActive: number; personId: number; label: string };

export function makeChatBox() {
  return {
    clientRole: "unknown" as ClientRole,
    clientCanStream: false,
    proactiveTimer: null as ReturnType<typeof setInterval> | null,
    proactiveLooking: false,
    genId: 0,
    mutedGen: -1,
    replyMustFinish: false,
    replying: false,
    audioPlaying: false,
    lastAddedFactId: 0,
    currentName: "Partita",
    recentUserSaid: [] as { norm: string; ts: number }[],
    pendingQuickReplies: [] as { line: string; emotion?: import("../tts").EmotionKey; replace?: boolean }[],
  };
}
export type ChatBox = ReturnType<typeof makeChatBox>;

export function makeVoiceBox() {
  return {
    ttsQueue: Promise.resolve() as Promise<void>,

    ttsPending: 0,

    streamSeq: 0,

    streamAbort: null as AbortController | null,
    ttsCarry: "",

    talking: false,

    audioBuf: [] as Int16Array[],

    pendingInterrupt: false,

    listening: false,

    asrStream: null as any,

    uttBuf: [] as Float32Array[],

    uttLen: 0,

    bargeRem: new Float32Array(0),

    bargeRun: 0,

    replyPeakRms: 0,

    echoFloor: 0.003,

    audioPlayStartAt: 0,

    bargeBaseLen: 0,

    lastOwnerAt: 0,

    othersPresentUntil: 0,
    bargeInStreak: 0,
    lastBargeInAt: 0,

    enrolling: false,

    ownerOnly: true,

    addressedAlways: false,
    gameAnchorAt: 0,

    ownerThreshold: 0.30,

    wakeCheck: null as ((ok: boolean, why: string) => void) | null,

    guests: [] as Guest[],

    strangers: [] as Stranger[],

    groupMode: false,
    recentTurns: [] as { who: string; text: string; at?: number }[],

    lastInterjectAt: 0,
    heldSpeech: null as import("../judge/heldSpeech").HeldSpeech | null,

    openEarsUntil: 0,

    earsBuffer: [] as string[],

    earsIdleTimer: null as ReturnType<typeof setTimeout> | null,
    uttPeak: 0,
    lastSegPeak: 1,
    lastJudgedLen: 0,

    interjectTime: 0,

    interjecting: false,
    ownerEmb: null as Float32Array | null,
    extraOwnerEmbs: [] as Float32Array[],
    trustedOwnerSession: false,
    onTrustedOwnerEmb: null as ((ev: Float32Array) => void) | null,
    lastVoiceEmotion: null as { code: string; label: string; raw: string; atMs: number } | null,
    lastQuietOfficeHintAt: 0,
  };
}
export type VoiceBox = ReturnType<typeof makeVoiceBox>;

export type IdentBox = { runtimeIdentity: RuntimeIdentity };
export type ThreadBox = { conversationRuntime: ConversationRuntime };
