import { getAvatarSettings, patchAvatarSettings } from "./avatarStore";
import { broadcast } from "./ws/hub";

export type ProactiveLevel = "关" | "少" | "正常" | "多";
export type ProactiveIntent = ProactiveLevel | "问";

const OFF = /(?:别|不要|不用|不必)(?:再)?主动(?:找我|跟我说话|开口|说话|搭话|聊天)?|(?:别|不要|不用)(?:再)?没事找我|关掉?主动|主动(?:发言|开口|说话)?关掉/;
const LOW = /少(?:点|些)?(?:主动|找我|搭话)|(?:主动|找我|搭话)(?:少|低)一?[点些]|(?:别|不要)(?:老|总|总是|老是)(?:找我|主动)|调低.{0,4}主动|主动.{0,4}调低/;
const NORMAL = /(?:恢复|回到|调回)(?:正常|默认)?.{0,4}主动|主动.{0,6}(?:恢复|回到|调回)(?:正常|默认)?|可以主动找我了/;
const HIGH = /多(?:点|些)?(?:主动|找我|跟我说话|跟我聊|陪我聊)|主动(?:一点|点|些)|调高.{0,4}主动|主动.{0,4}调高/;
const ASK = /主动(?:程度|档位?).{0,6}(?:多少|什么|哪|怎么样)|现在.{0,4}主动(?:程度|档)/;
const ABOUT_OTHER = /(?:他|她|它们|他们|老师|同学|别人)[^，。！？]{0,6}主动|主动[^，。！？]{0,4}(?:找他|找她|联系他|联系她|跟他|跟她)/;

export function proactiveIntent(text: string): ProactiveIntent | null {
  const t = String(text || "");
  if (ABOUT_OTHER.test(t)) return null;
  if (ASK.test(t)) return "问";
  if (NORMAL.test(t)) return "正常";
  if (OFF.test(t)) return "关";
  if (LOW.test(t)) return "少";
  if (HIGH.test(t)) return "多";
  return null;
}

export function levelPatch(level: ProactiveLevel): { proactiveSpeech: { enabled: boolean; intervalMin?: number; maxMisses?: number }; innerThought: { enabled: boolean }; nudges: { enabled: boolean } } {
  if (level === "关") return { proactiveSpeech: { enabled: false }, innerThought: { enabled: false }, nudges: { enabled: false } };
  const [intervalMin, maxMisses] = level === "少" ? [60, 1] : level === "多" ? [10, 3] : [20, 2];
  return { proactiveSpeech: { enabled: true, intervalMin, maxMisses }, innerThought: { enabled: true }, nudges: { enabled: true } };
}

export function levelOf(p: { enabled?: boolean; intervalMin?: number } | undefined): ProactiveLevel {
  if (p?.enabled === false) return "关";
  const m = Number(p?.intervalMin ?? 20);
  return m >= 40 ? "少" : m <= 12 ? "多" : "正常";
}

const SAID: Record<ProactiveLevel, string> = {
  关: "不主动找他说话了，无声念头不冒了，饭点、歇歇、太晚了也不推；待办、带伞、固定安排、盯着的事这些提醒照常",
  少: "主动程度调低了，一小时左右才找他一次；各种事项的提醒照常",
  正常: "主动程度回到平常那样了",
  多: "主动程度调高了，十分钟左右会找他一次",
};

export function applyProactiveLine(text: string): string {
  const intent = proactiveIntent(text);
  if (!intent) return "";
  if (intent === "问") return `（系统：现在的主动程度是「${levelOf(getAvatarSettings().proactiveSpeech)}」，照这个说，他可以说「少找我」「多找我」「别主动找我」来调。）`;
  const actionPolicy = intent === "多"
    ? { mode: "active" as const, cooldownSec: 10 }
    : intent === "正常"
      ? { mode: "normal" as const, cooldownSec: 30 }
      : { mode: "calm" as const, cooldownSec: 90 };
  const settings = patchAvatarSettings({ ...levelPatch(intent), actionPolicy });
  broadcast({ type: "avatar_settings", payload: settings });
  console.log(`[主动] 他说调成「${intent}」`);
  return `（系统：已经改好了：${SAID[intent]}。这件事办完了，告诉他一声就行，别说「这就去」。）`;
}
