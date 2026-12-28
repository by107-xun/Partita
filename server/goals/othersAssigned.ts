import { findNameCandidates, looksLikeFullName, sameSounding } from "../nameCandidates";

function mentionedNames(text: string): string[] {
  return [...(text || "").matchAll(/@([^\s@ ]{1,20})[\s ]/g)].map((m) => m[1]).filter((n) => n !== "所有人");
}

const COLLECTIVE = /大家|各位|所有人|全体|全员|同学们|每人|每位|每个人|人人|你们|你|您/;
const ROSTER_REF = /名单|值班|值日|排班|轮值|表上|表里|表中|图上|图中|图里|以下|如下|上述|下列|上面这|这几位|这些同学/;
const SEP = /[\s，,、：:；;。/|｜和与及跟\-—（）()【】「」"“”]+/;

function hasOwner(text: string, owner: readonly string[]): boolean {
  const flat = text.replace(/\s+/g, "");
  return owner.some((n) => n && (flat.includes(n) || (n.length >= 3 && [...flat].some((_, i) => i + n.length <= flat.length && sameSounding(flat.slice(i, i + n.length), n)))));
}

function tokens(text: string): string[] {
  return text.split(SEP).map((t) => t.trim()).filter(Boolean);
}

const NOT_LISTED = /^(?:周[一二三四五六日天末]|时间|日期|地点|姓名|名单|值日|值班|班级|学号|备注|安排|负责|同学|老师|下午|上午|晚上|明天|今天|后天|两位|几位|各位|三位)/;

export function listedNames(text: string): string[] {
  const out: string[] = [];
  for (const t of tokens(text)) if (looksLikeFullName(t) && !NOT_LISTED.test(t) && !out.includes(t)) out.push(t);
  return out;
}

function pairedNames(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/([一-龥]{2,3})(?:和|与|及|、)([一-龥]{2,})/g)) {
    const left = m[1], right = m[2];
    const leftName = listedNames(left)[0] ?? (looksLikeFullName(left.slice(-2)) && !NOT_LISTED.test(left.slice(-2)) ? left.slice(-2) : "");
    const head = right.slice(0, 2);
    if (leftName && looksLikeFullName(head) && !NOT_LISTED.test(head)) out.push(leftName, head);
  }
  return out;
}

export function namedOthersOnly(quote: string, owner: readonly string[]): string[] {
  const q = quote.replace(/@所有人/g, " ");
  if (COLLECTIVE.test(q) || hasOwner(q, owner)) return [];
  if (mentionedNames(`${q} `).length) return [];
  const listed = [...new Set([...listedNames(q), ...pairedNames(q)])];
  const names = [...new Set<string>([
    ...findNameCandidates(q).filter((c) => c.strong).map((c) => c.name),
    ...(listed.length >= 2 ? listed : []),
  ])].filter((n) => !owner.some((o) => o && (o.includes(n) || n.includes(o) || sameSounding(o, n))));
  const first = names.map((n) => q.indexOf(n)).filter((i) => i >= 0).sort((a, b) => a - b)[0] ?? -1;
  if (first >= 0 && OBJECT_BEFORE.test(q.slice(0, first))) return [];
  return names;
}
const OBJECT_BEFORE = /(?:问问?|找找?|交给|交到|发给|发到|送给|送到|给|联系|告诉|通知|请教|麻烦|跟|向|和|带给|转给|报给|问一下|问下)[^，,。；;！!？?\s]{0,6}$/;

export function rosterWithoutOwner(quote: string, material: readonly string[], owner: readonly string[]): number {
  if (!ROSTER_REF.test(quote) || /大家|所有人|全体|全员|每人|每位|你们|你|您/.test(quote.replace(/@所有人/g, ""))) return 0;
  if (!owner.length) return 0;
  let best = 0;
  for (const line of [quote, ...material]) {
    const at = line.indexOf("图上的字");
    const body = at >= 0 ? line.slice(at) : /名单|值班|值日|排班/.test(line) ? line : "";
    if (!body) continue;
    const names = listedNames(body);
    if (names.length < 3) continue;
    if (hasOwner(body, owner)) return 0;
    best = Math.max(best, names.length);
  }
  return best;
}

export function assignedToOthers(quote: string, material: readonly string[], owner: readonly string[], inGroup = true): string {
  if (!inGroup) return "";
  const named = namedOthersOnly(quote, owner);
  if (named.length) return `点名的是${named.slice(0, 3).join("、")}${named.length > 3 ? "等人" : ""}，没有他`;
  const n = rosterWithoutOwner(quote, material, owner);
  return n ? `名单上 ${n} 个人，没有他` : "";
}
