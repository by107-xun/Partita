import { pinyin } from "pinyin-pro";

export interface Alias { alias: string; strict?: boolean; to?: string }

const NUM: Record<string, string> = {
  零: "0", 〇: "0", 一: "1", 幺: "1", 二: "2", 两: "2", 三: "3", 四: "4", 五: "5", 六: "6", 七: "7", 八: "8", 九: "9",
};

function soundOf(ch: string, asNumber = true): string | null {
  if (/\s/.test(ch)) return null;
  if (/[0-9]/.test(ch)) return ch;
  if (asNumber && NUM[ch]) return NUM[ch];
  if (/[A-Za-z]/.test(ch)) return ch.toLowerCase();
  if (/[一-龥]/.test(ch)) return pinyin(ch, { toneType: "none" });
  return ch;
}

function sounds(s: string, asNumber = true): { snd: string[]; pos: number[] } {
  const snd: string[] = [], pos: number[] = [];
  [...s].forEach((ch, i) => { const x = soundOf(ch, asNumber); if (x !== null) { snd.push(x); pos.push(i); } });
  return { snd, pos };
}

function isNumericAlias(alias: string): boolean {
  const a = alias.replace(/\s/g, "");
  return /[0-9]/.test(a) || /^[零〇一幺二两三四五六七八九]+$/.test(a);
}

export function needsContext(alias: string): boolean {
  const a = alias.replace(/\s/g, "");
  if (/^[0-9零〇一幺二两三四五六七八九]+$/.test(a)) return true;
  return /^[一-龥]{1,2}$/.test(a);
}

export function validAlias(alias: string): boolean {
  const a = alias.trim();
  return a.replace(/\s/g, "").length >= 2 && a.length <= 12 && /^[一-龥A-Za-z0-9 ]+$/.test(a);
}

const BEFORE = /(和|跟|与|、|让|叫|请|给|找|问|由|帮|替|向|交)$/;
const BEFORE_WEAK = /(是)$/;
const PRONOUN_BEFORE = /(你|他|她|它|我|咱|们)$/;
const AFTER = /^(师弟|师妹|师兄|师姐|同学|老师|同志|这边|那边|那儿|那个|这块|负责|交代|发的|发来|的活|的事|和|跟)/;
const AFTER_WEAK = /^(你|他|她|来做|去做)/;
const AFTER_NOT_PERSON = /^(部门|部|组|小组|处|室|科|队|中心|单位|公司|学院|系|机构|服务|工作|计划|项目|物资|人员|者|团|会)/;

export interface NameHit {
  at: number; from: string; to: string;
  sure: boolean;
}

export function unifyNames(text: string, aliases: readonly (Alias | string)[]): { text: string; hits: NameHit[] } {
  const table = aliases
    .map((a) => (typeof a === "string" ? { alias: a } : a))
    .filter((a) => validAlias(a.alias))
    .map((a) => {
      const alias = a.alias.trim();
      const numeric = isNumericAlias(alias);
      return { alias, to: (a.to ?? a.alias).trim(), strict: a.strict ?? needsContext(alias), numeric, key: sounds(alias, numeric).snd };
    })
    .filter((a, i, arr) => arr.findIndex((b) => b.alias === a.alias) === i)
    .sort((a, b) => b.key.length - a.key.length);
  if (!table.length || !text) return { text, hits: [] };
  const written = new Set(table.map((a) => a.to));
  const chars = [...text];
  const sNum = sounds(text, true);
  const sZh = sounds(text, false);
  const taken = new Array<boolean>(chars.length).fill(false);
  const found: { start: number; end: number; to: string; sure: boolean; from: string }[] = [];
  for (const a of table) {
    const { snd, pos } = a.numeric ? sNum : sZh;
    const L = a.key.length;
    for (let i = 0; i + L <= snd.length; i++) {
      let same = true;
      for (let k = 0; k < L; k++) if (snd[i + k] !== a.key[k]) { same = false; break; }
      if (!same) continue;
      if (/^\d$/.test(a.key[0]) && i > 0 && /^\d$/.test(snd[i - 1])) continue;
      if (/^\d$/.test(a.key[L - 1]) && i + L < snd.length && /^\d$/.test(snd[i + L])) continue;
      const start = pos[i], end = pos[i + L - 1] + 1;
      if (taken.slice(start, end).some(Boolean)) continue;
      const seg = chars.slice(start, end).join("");
      if (written.has(seg) && seg !== a.to) continue;
      let sure = true;
      if (a.strict && seg !== a.to) {
        const before = chars.slice(Math.max(0, start - 2), start).join("");
        const after = chars.slice(end, end + 2).join("");
        if (AFTER_NOT_PERSON.test(chars.slice(end, end + 2).join(""))) continue;
        const strong = BEFORE.test(before) || AFTER.test(after);
        const weak = BEFORE_WEAK.test(before) || AFTER_WEAK.test(after);
        if (!strong && !weak) continue;
        if (!strong && PRONOUN_BEFORE.test(before)) continue;
        sure = strong;
      }
      for (let k = start; k < end; k++) taken[k] = true;
      if (seg !== a.to) found.push({ start, end, to: a.to, sure, from: seg });
    }
  }
  const hits = found.map((f) => ({ at: f.start, from: f.from, to: f.to, sure: f.sure })).sort((a, b) => a.at - b.at);
  for (const f of [...found].sort((x, y) => y.start - x.start)) chars.splice(f.start, f.end - f.start, ...[...f.to]);
  return { text: chars.join(""), hits };
}
