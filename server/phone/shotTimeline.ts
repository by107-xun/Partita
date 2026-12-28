import { appAddDays, appAtDayKey, appDayKey, appTimeAt } from "../timezone";

type Source = { text: string; atMs: number; sourceLabel: string };
const SQUARED_CJK_EMOJI: Record<string, string> = {
  "🈵": "满", "🈶": "有", "🈚": "无", "🈲": "禁", "🈴": "合",
  "🈹": "割", "🈸": "申", "🈺": "营", "🉐": "得", "🉑": "可",
  "🈳": "空", "🈯": "指", "🈷": "月", "🆗": "ok",
};
const flat = (s: string) => s
  .replace(/[🈵🈶🈚🈲🈴🈹🈸🈺🉐🉑🈳🈯🈷🆗]/gu, (ch) => SQUARED_CJK_EMOJI[ch] ?? ch)
  .normalize("NFKC")
  .toLowerCase()
  .replace(/[^\p{L}\p{N}]/gu, "");
const divider = /^(今天|昨天|前天|(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日)?\s*(上午|下午|晚上|凌晨|中午)?\s*(?:(\d{1,2})[:：](\d{2}))?$/;

const WECHAT_QR_BOILERPLATE_RE = /重新进入将更新|(?:该二维码|二维码)\s*(?:\d+|[一二三四五六七八九十两])\s*[天日]内.{0,18}有效|^(?:可按住\s*转文字|保存图片|长按识别二维码|扫一扫上面的二维码图案[，,]?加我为朋友|按住说话|发送给朋友)$/;
export function isWechatQrBoilerplate(line: string): boolean {
  const s = String(line || "").trim();
  return !!s && WECHAT_QR_BOILERPLATE_RE.test(s);
}

function bigramOverlap(a: string, b: string): number {
  if (a.length < 4 || b.length < 4) return 0;
  const bGrams = new Set<string>();
  for (let i = 0; i + 2 <= b.length; i++) bGrams.add(b.slice(i, i + 2));
  let hit = 0;
  const total = a.length - 1;
  for (let i = 0; i + 2 <= a.length; i++) {
    if (bGrams.has(a.slice(i, i + 2))) hit++;
  }
  return hit / total;
}

function lineMatchesKnown(key: string, knownKey: string): boolean {
  if (!key || !knownKey) return false;
  if (knownKey.includes(key)) return true;
  if (key.length >= 6 && bigramOverlap(key, knownKey) >= 0.72) return true;
  return false;
}

function messageTime(s: string, captured: number): number | null {
  const m = divider.exec(s);
  if (!m || !(m[1] || m[6])) return null;
  let hour = Number(m[6] ?? 0);
  const min = Number(m[7] ?? 0);
  if (hour > 23 || min > 59) return null;
  if (m[5] && /下午|晚上|中午/.test(m[5]) && hour < 12) hour += 12;
  if (m[5] === "凌晨" && hour === 12) hour = 0;
  let day = appAddDays(captured, m[1] === "昨天" ? -1 : m[1] === "前天" ? -2 : 0);
  if (m[3]) {
    let y = Number(m[2] || appDayKey(captured).slice(0, 4));
    const key = () => y + "-" + m[3].padStart(2, "0") + "-" + m[4].padStart(2, "0");
    if (!m[2] && key() > appDayKey(captured)) y--;
    day = appAtDayKey(key());
    if (!Number.isFinite(day) || appDayKey(day) !== key()) return null;
  }
  const time = appTimeAt(day, hour, min);
  return time <= captured + 60000 ? time : null;
}

const MINI_RESULT_SCREEN_RE = /(?:已抽中|中签|您已完成|群抽签|抽签帮手|接龙管家|腾讯收集表|问卷星|报名详情|任务分工)/;
export function shotTimeline(text: string, desc: string, captured: number, read: (from: number, to: number) => Source[], notes: readonly { text: string; at: number }[] = []) {
  const lines = text.split(/\n+|\s+\/\s+/).map(x => x.trim()).filter(Boolean);
  const hasChatDivider = lines.some(x => /^(昨天|前天|今天)\s*.*\d[:：]\d\d$/.test(x));
  if (!hasChatDivider && MINI_RESULT_SCREEN_RE.test(text)) return null;
  if (!captured || !(/聊天|群聊|微信|对话/.test(desc) || hasChatDivider)) return null;
  const result: { text: string; at: number }[] = [];
  let at = captured;
  for (const line of lines) {
    const stamp = messageTime(line.replace(/^\[|\]$/g,""), captured);
    if (stamp !== null) { at = stamp; continue; }
    if (isWechatQrBoilerplate(line)) continue;
    if (/^(?:<|‹|返回|[\d.]+\s*[KMG]?B\/s\b)/i.test(line) || /^[^：:]{2,40}[（(]\d+[）)]$/.test(line)) continue;
    if (line.length >= 4 && !/^[\d\s:：.\-/%]+$/.test(line)) result.push({ text: line, at });
  }
  const header = lines.slice(0, 4).map(x => flat(x.replace(/[（(]\d+[）)]$/, "")));
  const sources = read(Math.max(captured - 7 * 86400000, Math.min(captured, ...result.map(r => r.at)) - 60000), captured + 60000);
  const known = sources.map(s => ({ ...s, key: flat(s.text), title: flat(s.sourceLabel.replace(/^微信[群·]?/, "")) }));
  const liveHeaderKnown = known.filter(s => s.title.length >= 2 && header.includes(s.title) && Math.abs(captured - s.atMs) <= 10 * 60_000);
  const survivors = result.filter(r => {
    const key = flat(r.text);
    if (key.length < 4) return false;
    const hits = known.filter(s => appDayKey(s.atMs) === appDayKey(r.at) && lineMatchesKnown(key, s.key) &&
      (s.title.length >= 2 && header.includes(s.title) || key.length >= 12 && Math.abs(r.at - s.atMs) < 60000));
    if (hits.length && new Set(hits.map(s => s.sourceLabel)).size === 1) return false;
    if (liveHeaderKnown.length && key.length <= 16 && liveHeaderKnown.some(s => s.key.includes(key))) return false;
    return !(key.length >= 12 && notes.some(n => {
      if (!Number.isFinite(n.at) || Math.abs(n.at - r.at) > 86400000 || !lineMatchesKnown(key, flat(n.text))) return false;
      const title = /微信(?:群|·)?「([^」]+)」/.exec(n.text)?.[1];
      return !!title && header.includes(flat(title)) && appDayKey(n.at) === appDayKey(r.at);
    }));
  }).slice(0, 40);
  return { points: survivors.map(r => r.text), times: survivors.map(r => r.at) };
}
