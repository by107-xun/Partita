import { WX_TYPE, type WxMessage } from "./pullClient";

const ENTRY_RE = /^\s*\d{1,3}\s*[.．、]\s*\S/;

export function solitaireTitle(xp: Record<string, unknown>, raw: string): string {
  const t = typeof xp.title === "string" ? xp.title : (/<appmsg[\s\S]*?<title>([\s\S]*?)<\/title>/.exec(raw)?.[1] ?? "");
  return t.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&")
    .trim().slice(0, 3000);
}

export function splitSolitaire(content: string): { head: string; entries: string[] } {
  const lines = String(content).replace(/^\s*\[接龙\]\s*/, "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const first = lines.findIndex((l) => ENTRY_RE.test(l));
  const headLines = (first < 0 ? lines : lines.slice(0, first)).filter((l) => !/^#?接龙$/.test(l));
  const head = headLines.join(" ").replace(/^#接龙\s*/, "").replace(/\s+/g, " ").trim();
  const entries = first < 0 ? [] : lines.slice(first).filter((l) => ENTRY_RE.test(l)).map((l) => l.replace(/\s+/g, " "));
  return { head, entries };
}

export function solitairePoint(m: WxMessage, who: string, selfLabel: string): string {
  const { head, entries } = splitSolitaire(m.content);
  const h = head.slice(0, 160) || "（没写说明）";
  if (m.self) {
    const mine = entries[entries.length - 1];
    return `${selfLabel} 接龙了：${mine ? `${mine}（接龙「${h}」）` : `接龙「${h}」`}`;
  }
  const list = entries.length ? `，已接 ${entries.length} 人：${entries.join("；")}` : "";
  return `接龙「${h}」${who ? `（最新一条是 ${who} 发的）` : ""}${list}`.slice(0, 600);
}

export function collapseSolitaire(msgs: readonly WxMessage[]): WxMessage[] {
  const latest = new Map<string, number>();
  msgs.forEach((m, i) => {
    if (m.type !== WX_TYPE.SOLITAIRE || m.self) return;
    latest.set(splitSolitaire(m.content).head, i);
  });
  return msgs.filter((m, i) => m.type !== WX_TYPE.SOLITAIRE || m.self || latest.get(splitSolitaire(m.content).head) === i);
}
