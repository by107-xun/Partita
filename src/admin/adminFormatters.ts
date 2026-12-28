import { EMOTION_LABELS } from "../../shared/embodiment/Emotions";
import { appDateTime, appMdHmCn } from "../utils/time";

export function emotionDisplay(value: string): string {
  return (EMOTION_LABELS as Record<string, string>)[value] ?? value;
}

const EMO_TAG: Record<string, string> = {
  happy: "开心",
  sad: "难过",
  curious: "好奇",
  surprised: "惊讶",
  neutral: "中性",
  excited: "兴奋",
  proud: "得意",
  shy: "害羞",
  sleepy: "困倦",
  worried: "担心",
  angry: "生气",
  annoyed: "烦躁",
  confused: "疑惑",
  relaxed: "放松",
  touched: "感动",
  playful: "俏皮",
  nervous: "紧张",
  bored: "无聊",
  focused: "专注",
};

export function emoIcon(e: string): string {
  return EMO_TAG[e] || "中性";
}

export function fmtTime(iso: string): string {
  return appMdHmCn(iso) || iso?.slice(0, 10) || "";
}

export function fmtDateTime(iso: string): string {
  return appDateTime(iso) || iso || "无";
}
