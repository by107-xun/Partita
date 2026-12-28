import fs from "node:fs";
import { dataPath } from "./paths";
import { DEFAULT_LEAD_MIN, groundedLead } from "./todoLogic";

const COMMON_LEADS: readonly [RegExp, string, number][] = [
  [/航班|飞机|登机|值机/, "航班", 180],
  [/高铁|动车|火车|赶车/, "火车", 90],
  [/考试|笔试|机试|期末考|期中考/, "考试", 60],
  [/面试/, "面试", 60],
  [/答辩|路演|演讲|汇报|述职/, "汇报", 45],
  [/看病|复查|复诊|体检|挂号|看牙|医院/, "看病", 60],
  [/提交|上交|截止|ddl|deadline|报名|缴费|交(?:作业|报告|论文|表|材料|稿|钱)/i, "截止", 60],
  [/开会|会议|组会|例会|周会|碰头会/, "开会", 25],
  [/接孩子|送孩子|接娃|送娃|接人|送人/, "接送", 30],
  [/聚餐|约饭|吃饭|见面|碰面|约了/, "见面", 30],
  [/上课|听课|讲座|培训/, "上课", 15],
  [/健身|跑步|游泳|瑜伽|打球/, "运动", 15],
  [/吃药|服药|打针/, "吃药", 10],
  [/打电话|回电话|回消息|发消息|回复|发邮件|回邮件|通知/, "联系", 5],
  [/取快递|拿快递|取外卖|拿外卖|收衣服|关火|关煤气|充电/, "小事", 5],
];

const kindOf = (what: string) => COMMON_LEADS.find(([re]) => re.test(what));

export function commonLead(what: string): number | null {
  return kindOf(what)?.[2] ?? null;
}

const CN_DIGIT: Record<string, number> = { 零: 0, 一: 1, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
function numberOf(raw: string): number {
  if (/^\d+$/.test(raw)) return Number(raw);
  if (raw === "十") return 10;
  const m = /^([一二两三四五六七八九])?十([一二三四五六七八九])?$/.exec(raw);
  if (m) return (m[1] ? CN_DIGIT[m[1]] : 1) * 10 + (m[2] ? CN_DIGIT[m[2]] : 0);
  return CN_DIGIT[raw] ?? Number.NaN;
}

const AMOUNT = "半个?小时|半个?钟头|一刻钟|三刻钟|[\\d一二两三四五六七八九十]+个半(?:小时|钟头)|[\\d一二两三四五六七八九十]+个?(?:小时|钟头)|[\\d一二两三四五六七八九十]+\\s*分钟?";
const VERB = "提醒|叫|喊|告诉|说一声|通知";
const SAID_BEFORE = new RegExp(`提前\\s*(${AMOUNT})[^，。！？]{0,6}?(?:${VERB})`);
const SAID_AFTER = new RegExp(`(?:${VERB})我?\\s*(?:要)?提前\\s*(${AMOUNT})`);
const ON_TIME = new RegExp(`(?:到点|准点|到时候)(?:再)?(?:${VERB})`);

function minutesOfAmount(a: string): number {
  if (/^半/.test(a)) return 30;
  if (a === "一刻钟") return 15;
  if (a === "三刻钟") return 45;
  const half = /^(.+?)个半/.exec(a);
  if (half) return numberOf(half[1]) * 60 + 30;
  const hours = /^(.+?)个?(?:小时|钟头)$/.exec(a);
  if (hours) return numberOf(hours[1]) * 60;
  return numberOf(a.replace(/\s*分钟?$/, ""));
}

export function explicitLead(text: string): number | null {
  const t = String(text || "");
  const a = SAID_BEFORE.exec(t)?.[1] ?? SAID_AFTER.exec(t)?.[1];
  if (a) {
    const n = minutesOfAmount(a);
    return Number.isFinite(n) ? groundedLead(n) : null;
  }
  return ON_TIME.test(t) ? 0 : null;
}

const KEEP_PER_KIND = 5;
type HabitFile = Record<string, number[]>;
let cache: HabitFile | null = null;
let fileOverride = "";
const file = () => fileOverride || dataPath("todo-lead-habits.json");
function load(): HabitFile {
  if (cache) return cache;
  try { cache = JSON.parse(fs.readFileSync(file(), "utf8")) as HabitFile; } catch { cache = {}; }
  return cache!;
}
export function resetLeadHabitsForTest(path: string): void { cache = null; fileOverride = path; }

const habitKey = (what: string) => kindOf(what)?.[1] ?? what.replace(/\s+/g, "").slice(0, 24);

export function noteLeadHabit(what: string, lead: number): void {
  const all = load();
  const key = habitKey(what);
  all[key] = [...(all[key] ?? []), groundedLead(lead)].slice(-KEEP_PER_KIND);
  try { fs.writeFileSync(`${file()}.tmp`, JSON.stringify(all), "utf8"); fs.renameSync(`${file()}.tmp`, file()); }
  catch (e) { console.warn("[待办] 提前量习惯没存成（不影响别的）：", e instanceof Error ? e.message : e); }
}

export function habitLead(what: string): number | null {
  const rows = load()[habitKey(what)];
  if (!Array.isArray(rows) || !rows.length) return null;
  return [...rows].sort((a, b) => a - b)[Math.floor(rows.length / 2)];
}

export type LeadFrom = "他说的" | "习惯" | "模型" | "常规" | "固定值";

export function chooseLead(p: { what: string; note?: string; given?: number; byOwner?: boolean }): { lead: number; from: LeadFrom } {
  if (p.byOwner && p.given !== undefined) return { lead: groundedLead(p.given), from: "他说的" };
  const said = explicitLead(`${p.what} ${p.note ?? ""}`);
  if (said !== null) return { lead: said, from: "他说的" };
  const habit = habitLead(p.what);
  if (habit !== null) return { lead: habit, from: "习惯" };
  if (p.given !== undefined) return { lead: groundedLead(p.given), from: "模型" };
  const common = commonLead(p.what);
  if (common !== null) return { lead: common, from: "常规" };
  return { lead: DEFAULT_LEAD_MIN, from: "固定值" };
}
