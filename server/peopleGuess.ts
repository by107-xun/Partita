import fs from "node:fs";
import type { JudgeChat } from "./judge/JudgeChat";
import { dataPath } from "./paths";
import { privacyOn } from "./privacy";
import { peopleDb } from "./people";
import { personForWechat } from "./peopleGraph";
import { noteLink, parseLinks, personByExactName } from "./personLinks";
import type { WxMessage, WxSession } from "./wechat/pullClient";

export type GuessMode = "off" | "local" | "cloud";
const FILE = () => dataPath("people-guess.json");
let mode: GuessMode = (() => {
  try { const m = (JSON.parse(fs.readFileSync(FILE(), "utf8")) as { mode?: string }).mode; return m === "local" || m === "cloud" ? m : "off"; }
  catch { return "off"; }
})();
export function peopleGuessMode(): GuessMode { return mode; }
export function setPeopleGuessMode(m: GuessMode): void {
  mode = m === "local" || m === "cloud" ? m : "off";
  try { fs.writeFileSync(FILE(), JSON.stringify({ mode }, null, 2), "utf8"); } catch {  }
  console.log(`[人物库] 从聊天里认角色：${mode === "off" ? "关" : mode === "local" ? "本机模型" : "云端"}`);
}

export const GUESS_GAP_MS = 6 * 3600_000;
export const GUESS_MIN_LINES = 5;
export const GUESS_WINDOW_DAYS = 7;
const lastGuessAt = new Map<string, number>();

export function guessDue(sessionId: string, now = Date.now()): boolean {
  return now - (lastGuessAt.get(sessionId) ?? 0) >= GUESS_GAP_MS;
}

export function enoughToGuess(msgs: readonly WxMessage[]): boolean {
  return msgs.filter((m) => !m.self && m.sender && m.name && m.content).length >= GUESS_MIN_LINES;
}

export const GUESS_SYSTEM = `你在帮主人整理他微信群里的人。下面是一段群聊（每行「名字：话」）。
只找【聊天里明说了的】身份 / 角色：别人这么叫他（「李老师」「组长你看下」）、他自己说（「我是这次的负责人」）、通知里写明（「材料交给小王」→ 小王：收材料的人）。
★ 看不出来就不写；不许凭语气、内容去猜；主人自己（「我（主人自己）」）不用写。
另外找【群里两个人之间】明说了的关系（「我导师」「我室友小王」「王老师带的学生」「我们组的小李」）：写成「a 是 b 的 rel」，rel 2 到 8 个字。主人自己不算。
只输出 JSON：{"roles":[{"name":"<聊天里那个名字，照抄>","role":"<角色，2到6个字，如 老师 / 组长 / 负责人 / 收材料的>","quote":"<能看出这一点的原话，照抄>"}],"links":[{"a":"<名字>","b":"<名字>","rel":"<a 是 b 的什么>","quote":"<原话>"}]}，没有就空数组。各最多 5 条。`;

export function parseRoles(raw: string, lines: readonly string[], names: ReadonlySet<string>): { name: string; role: string; quote: string }[] {
  let j: { roles?: unknown };
  try { j = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)) as { roles?: unknown }; } catch { return []; }
  if (!Array.isArray(j.roles)) return [];
  const all = lines.join("\n").replace(/\s+/g, "");
  const out: { name: string; role: string; quote: string }[] = [];
  for (const r of j.roles.slice(0, 5)) {
    const o = (r ?? {}) as Record<string, unknown>;
    const name = String(o.name ?? "").trim(), role = String(o.role ?? "").trim().slice(0, 8), quote = String(o.quote ?? "").trim();
    if (!name || !role || role.length < 2 || !quote || !names.has(name)) continue;
    if (!all.includes(quote.replace(/\s+/g, ""))) continue;
    out.push({ name, role, quote: quote.slice(0, 120) });
  }
  return out;
}

export async function guessRolesFrom(session: WxSession, msgs: readonly WxMessage[], chat: JudgeChat, now = Date.now()): Promise<number> {
  const db = peopleDb();
  if (!db || privacyOn() || !session.isGroup) return 0;
  const others = msgs.filter((m) => !m.self && m.sender && m.name && m.content);
  if (others.length < GUESS_MIN_LINES) return 0;
  if (!guessDue(session.id, now)) return 0;
  lastGuessAt.set(session.id, now);
  const lines = msgs.filter((m) => m.content).slice(-60).map((m) => `${m.self ? "我（主人自己）" : m.name}：${m.content.replace(/\s+/g, " ").slice(0, 160)}`);
  const byName = new Map(others.map((m) => [m.name, m.sender]));
  let raw: string;
  try { raw = await chat({ system: GUESS_SYSTEM, user: `群「${session.name}」：\n${lines.join("\n")}`, maxTokens: 500, temperature: 0, json: true }); }
  catch (e) { console.log(`[人物库] 认角色没跑成（这次算了）：${e instanceof Error ? e.message : e}`); return 0; }
  let added = 0;
  for (const r of parseRoles(raw, lines, new Set(byName.keys()))) {
    const id = personForWechat(byName.get(r.name)!, r.name, "chat");
    if (!id) continue;
    const res = db.prepare("insert or ignore into person_tags (person_id, tag, source, confirmed, added_at) values (?, ?, 'guess', 0, ?)")
      .run(id, r.role, new Date(now).toISOString());
    if (res.changes) { added++; console.log(`[人物库] 猜：「${r.name}」是${r.role}（凭「${r.quote.slice(0, 30)}」）`); }
  }
  let links: unknown = [];
  try { links = (JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)) as { links?: unknown }).links; } catch {  }
  const resolve = (name: string) => { const n = name.trim(); return byName.has(n) ? personForWechat(byName.get(n)!, n, "chat") : personByExactName(n); };
  for (const l of parseLinks(links, lines.join("\n"), resolve)) {
    if (noteLink(l.a, l.b, l.rel, l.quote, now)) console.log(`[人物库] 猜：#${l.a} 是 #${l.b} 的${l.rel}（凭「${l.quote.slice(0, 20)}」）`);
  }
  return added;
}
