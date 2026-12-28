export type Origin = "owner" | "guest" | "stranger" | "heard" | "pet" | "inner" | "system";

export const INNER_HEAD = "（……";
export const EARS_HEAD = "（我刚让你听外部声音/视频";
export const GUEST_TAG = "访客";
export const OWNER_TAG = "主人";
export const STRANGER_TAG = "某人";
export const NAMED_STRANGER_TAG = "旁人";
const GUEST_LINE_RE = new RegExp(`^(${GUEST_TAG}(?:（[^）]{1,24}）)?)：`);
const GUEST_TAG_RE = new RegExp(`^${GUEST_TAG}(?:（[^）]{1,24}）)?$`);
const STRANGER_RE = new RegExp(`^(?:${STRANGER_TAG}\\d+|${NAMED_STRANGER_TAG}（[^）]{1,24}）)：`);
const STRANGER_TAG_RE = new RegExp(`^(?:${STRANGER_TAG}\\d+|${NAMED_STRANGER_TAG}（[^）]{1,24}）)$`);
const AUTO_STRANGER_NAME_RE = new RegExp(`^${STRANGER_TAG}\\d+$`);

export function guestSpeakerTag(label?: string): string {
  const clean = String(label ?? "").replace(/[（）()：\r\n]/g, "").trim().slice(0, 20);
  if (!clean || clean === GUEST_TAG || clean === OWNER_TAG || AUTO_STRANGER_NAME_RE.test(clean)) return GUEST_TAG;
  return `${GUEST_TAG}（${clean}）`;
}

export function strangerSpeakerTag(label: string): string {
  const clean = String(label ?? "").replace(/[（）()：\r\n]/g, "").trim().slice(0, 20);
  if (!clean) return `${STRANGER_TAG}0`;
  if (AUTO_STRANGER_NAME_RE.test(clean)) return clean;
  return `${NAMED_STRANGER_TAG}（${clean}）`;
}

export function isGuestSpeakerTag(tag: string): boolean { return GUEST_TAG_RE.test(tag); }
export function isStrangerSpeakerTag(tag: string): boolean { return STRANGER_TAG_RE.test(tag); }

export interface HistoryLine { role: string; content: string }

export function originOf(m: HistoryLine): Origin {
  const c = String(m.content || "");
  if (m.role === "system") return "system";
  if (m.role === "assistant") return c.startsWith(INNER_HEAD) ? "inner" : "pet";
  if (c.startsWith(EARS_HEAD)) return "heard";
  if (GUEST_LINE_RE.test(c)) return "guest";
  if (STRANGER_RE.test(c)) return "stranger";
  return "owner";
}

export function judgeContext(history: readonly HistoryLine[], n = 4): string {
  const lines: string[] = [];
  for (const m of history) {
    const c = String(m.content || "");
    switch (originOf(m)) {
      case "owner": lines.push(`主人：${c.startsWith(`${OWNER_TAG}：`) ? c.slice(OWNER_TAG.length + 1) : c}`); break;
      case "pet": lines.push(`你（桌宠）：${c}`); break;
      case "guest": {
        const match = GUEST_LINE_RE.exec(c);
        const tag = match ? match[1] : GUEST_TAG;
        lines.push(`旁人（${tag}，不是主人）：${c.slice(tag.length + 1)}`);
        break;
      }
      default: break;
    }
  }
  return lines.slice(-n).join("\n");
}
