import type { EvidenceProvenance } from "../cognition/evidence/EvidenceTypes";
import type { FreshnessPolicy } from "../world/state/Freshness";

export const OBSERVED_CHANNELS = ["meeting", "media", "screen", "recording", "ambient", "world", "chat", "phone", "notify", "email", "note"] as const;
export type ObservedChannel = (typeof OBSERVED_CHANNELS)[number];

export interface ChannelSpec {
  label: string;
  provenance: EvidenceProvenance;
  confidence: number;
  importance: number;
  freshness: FreshnessPolicy;
  keepHistory: boolean;
  proactive: boolean;
  phrase: string;
}

const H = 3_600_000, D = 24 * H;

export const CHANNELS: Readonly<Record<ObservedChannel, ChannelSpec>> = Object.freeze({
  email: {
    label: "邮件", provenance: "environment_observation", confidence: 0.7, importance: 3,
    freshness: { staleAfterMs: D, expireAfterMs: 14 * D, historicalAfterMs: 90 * D }, keepHistory: true,
    proactive: false, phrase: "Gmail 邮件的主题和摘要里",
  },
  meeting: {
    label: "会议", provenance: "audio_observation", confidence: 0.6, importance: 3,
    freshness: { staleAfterMs: 3 * D, expireAfterMs: 30 * D, historicalAfterMs: 180 * D }, keepHistory: true,
    proactive: true, phrase: "会上好像提到",
  },
  recording: {
    label: "录音", provenance: "audio_observation", confidence: 0.6, importance: 3,
    freshness: { staleAfterMs: 3 * D, expireAfterMs: 30 * D, historicalAfterMs: 180 * D }, keepHistory: true,
    proactive: true, phrase: "那段录音里",
  },
  chat: {
    label: "聊天", provenance: "environment_observation", confidence: 0.7, importance: 3,
    freshness: { staleAfterMs: 1 * D, expireAfterMs: 14 * D, historicalAfterMs: 90 * D }, keepHistory: true,
    proactive: true, phrase: "微信上",
  },
  screen: {
    label: "屏幕画面", provenance: "visual_observation", confidence: 0.5, importance: 2,
    freshness: { staleAfterMs: 1 * D, expireAfterMs: 7 * D, historicalAfterMs: 30 * D }, keepHistory: true,
    proactive: false, phrase: "你之前在看的那份资料里",
  },
  media: {
    label: "视频", provenance: "audio_observation", confidence: 0.4, importance: 2,
    freshness: { staleAfterMs: 1 * D, expireAfterMs: 14 * D, historicalAfterMs: 14 * D }, keepHistory: false,
    proactive: false, phrase: "你看的视频里",
  },
  ambient: {
    label: "旁人交谈", provenance: "audio_observation", confidence: 0.35, importance: 1,
    freshness: { staleAfterMs: 12 * H, expireAfterMs: 3 * D, historicalAfterMs: 3 * D }, keepHistory: false,
    proactive: false, phrase: "我好像听到旁边有人说",
  },
  phone: {
    label: "手机", provenance: "visual_observation", confidence: 0.6, importance: 3,
    freshness: { staleAfterMs: 1 * D, expireAfterMs: 14 * D, historicalAfterMs: 60 * D }, keepHistory: true,
    proactive: false, phrase: "你手机上那张截图里",
  },
  notify: {
    label: "手机通知", provenance: "environment_observation", confidence: 0.6, importance: 1,
    freshness: { staleAfterMs: 1 * D, expireAfterMs: 7 * D, historicalAfterMs: 30 * D }, keepHistory: false,
    proactive: false, phrase: "你手机上的通知里",
  },
  note: {
    label: "手机便签", provenance: "user_explicit", confidence: 0.85, importance: 3,
    freshness: { staleAfterMs: 3 * D, expireAfterMs: 30 * D, historicalAfterMs: 180 * D }, keepHistory: true,
    proactive: false, phrase: "你手机便签里记过",
  },
  world: {
    label: "世界信息", provenance: "external_metadata", confidence: 0.7, importance: 2,
    freshness: { staleAfterMs: 3 * H, expireAfterMs: 1 * D, historicalAfterMs: 1 * D }, keepHistory: false,
    proactive: true, phrase: "",
  },
});

export function channelOfSound(kind: string | undefined, purpose?: import("../screenrec/callPurpose").CallPurpose): ObservedChannel {
  if (kind === "call") return purpose === "meeting" ? "meeting" : "ambient";
  return kind === "meeting" ? "meeting" : "media";
}
