export const EMOTION_KEYS = [
  "neutral", "happy", "excited", "proud", "content", "tender", "shy",
  "curious", "surprised", "nervous", "afraid", "angry", "speechless", "aggrieved", "sad", "sleepy",
  "wry", "delighted", "coy",
] as const;

export type EmotionName = (typeof EMOTION_KEYS)[number];

export const EMOTION_LABELS: Record<EmotionName, string> = {
  neutral: "平静", happy: "开心", excited: "兴奋", proud: "得意", content: "满足", tender: "温柔",
  shy: "害羞", curious: "疑惑/好奇", surprised: "惊讶", nervous: "紧张", afraid: "害怕",
  angry: "生气", speechless: "无语", aggrieved: "委屈", sad: "难过", sleepy: "困倦",
  wry: "苦笑(笑中带苦)", delighted: "惊喜(又惊又喜)", coy: "撒娇(讨好卖萌)",
};

const KNOWN = new Set<string>(EMOTION_KEYS);
export function isKnownEmotion(name: string): name is EmotionName { return KNOWN.has(name); }
