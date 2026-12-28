import { getMood } from "./mood";
import type { EmotionKey } from "./tts";

export function ttsEmotionHint(): EmotionKey {
  const m = getMood();
  if (m > 0.25) return "happy";
  if (m < -0.25) return "sad";
  return "neutral";
}

export function stripForTTS(text: string): string {
  return text
    .replace(/（[^）]*）/g, "")
    .replace(/\([^)]*\)/g, "")
    .replace(/【[^】]*】/g, "")
    .replace(/\*[^*]*\*/g, "")
    .replace(/[（(【][^）)】]*$/, "")
    .replace(/^[^（(【]*[）)】]/, "")
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}\u{20E3}\u{2190}-\u{21FF}\u{2B00}-\u{2BFF}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function interjectionFor(raw: string): string {
  if (/笑|哈|嘻|🤭|😄|😆|😁|😊|😂|🤣/u.test(raw)) return "嘿嘿";
  if (/✨|🌟|💫|⭐|🎉|闪|耀|星|兴奋/u.test(raw)) return "哇～";
  if (/❤|🧡|💛|💚|💙|💜|🥰|😍|💕|💗|😘|爱你|心动|抱抱/u.test(raw)) return "嘿嘿～";
  if (/😮|😲|😯|😳|‼|⁉|🤯|惊|哇塞|居然|竟然/u.test(raw)) return "诶？";
  if (/😢|😭|🥺|😔|😞|哭|泪|叹气|失落/u.test(raw)) return "唉…";
  if (/🤔|🤨|歪头|思考|疑惑|挠头|纠结/u.test(raw)) return "唔…";
  if (/👋|🙋|挥手|招手|打招呼/u.test(raw)) return "嗨～";
  if (/脸红|害羞|☺|😶|\/\//u.test(raw)) return "唔…";
  if (/👍|点头|赞同|没问题|嗯嗯/u.test(raw)) return "嗯嗯";
  return "嗯～";
}

export function splitSentences(text: string): { sentences: string[]; rest: string } {
  const sentences: string[] = [];
  const re = /[^。！？!?\n]*[。！？!?\n]/g;
  let m: RegExpExecArray | null;
  let lastIndex = 0;
  while ((m = re.exec(text)) !== null) {
    const s = m[0].trim();
    if (/[\p{L}\p{N}]/u.test(s)) sentences.push(s);
    lastIndex = re.lastIndex;
  }
  return { sentences, rest: text.slice(lastIndex) };
}

function hasUnclosedMarkup(prefix: string): boolean {
  const unbalanced = (open: string, close: string) =>
    (prefix.split(open).length - 1) > (prefix.split(close).length - 1);
  if (unbalanced("（", "）") || unbalanced("(", ")") || unbalanced("【", "】")) return true;
  if (((prefix.match(/\*/g) || []).length % 2) === 1) return true;
  return false;
}

export function splitFirstClause(text: string, minSpokenChars = 6): { clause: string; rest: string } | null {
  if (!text || text.length < minSpokenChars + 1) return null;
  const re = /[，、；：…—～,;:]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const idx = m.index;
    const ch = m[0];
    if ((ch === "," || ch === ":") && idx > 0 && /\d/.test(text[idx - 1]) && /\d/.test(text[idx + 1] ?? "")) {
      continue;
    }
    const end = idx + ch.length;
    const candidate = text.slice(0, end);
    if (hasUnclosedMarkup(candidate)) continue;
    const spoken = stripForTTS(candidate);
    const spokenCount = (spoken.match(/[\p{L}\p{N}]/gu) || []).length;
    if (spokenCount >= minSpokenChars) {
      return { clause: candidate.trim(), rest: text.slice(end) };
    }
  }
  return null;
}
