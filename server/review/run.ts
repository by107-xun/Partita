import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { dataPath } from "../paths";
import { readDecisions } from "../ownerDecisions";
import { linesOf, reviewLogs, withinDays, type LogLine } from "./logReview";
import { attentionStats } from "./attentionStats";
import { computeWeeklyHealthKpis, formatWeeklyKpiLines } from "./kpiWeekly";

const args = process.argv.slice(2);
const weekly = args.includes("--weekly");
const asJson = args.includes("--json");
const days = Math.max(1, Number(args.find((a) => /^\d+$/.test(a)) ?? (weekly ? 7 : 3)));
const all = args.includes("--all");
const kpiReport = computeWeeklyHealthKpis({ days });
if (asJson) {
  console.log(JSON.stringify(kpiReport, null, 2));
  process.exit(0);
}
const today = new Date().toLocaleDateString("sv", { timeZone: "Asia/Shanghai" });
const sinceIso = new Date(Date.parse(`${today}T00:00:00+08:00`) - (days - 1) * 86_400_000).toISOString();
const logDir = dataPath("logs");
const bjTime = (iso: string) => new Date(iso).toLocaleString("sv", { timeZone: "Asia/Shanghai" }).slice(5, 16);

const list = (xs: readonly string[], indent = "    ") => {
  const shown = all ? xs : xs.slice(0, 8);
  for (const x of shown) console.log(`${indent}· ${x.replace(/\s+/g, " ").slice(0, 120)}`);
  if (xs.length > shown.length) console.log(`${indent}  …还有 ${xs.length - shown.length} 条（加 --all 全列）`);
};
const head = (s: string) => console.log(`\n■ ${s}`);

let files: string[] = [];
try { files = fs.readdirSync(logDir).filter((f) => /^brain-\d{4}-\d{2}-\d{2}\.log$/.test(f)).sort(); } catch {  }
const lines: LogLine[] = [];
const daysSeen: string[] = [];
for (const f of files) {
  const day = f.slice("brain-".length, -".log".length);
  if (!withinDays(day, today, days)) continue;
  daysSeen.push(day);
  try { lines.push(...linesOf(fs.readFileSync(path.join(logDir, f), "utf8"), day)); } catch {  }
}
const r = reviewLogs(lines);
console.log(`🔍 巡检：最近 ${days} 天（${daysSeen.length ? daysSeen.join("、") : "这几天没有日志 —— 大脑没开？"}），日志 ${lines.length} 行`);

head(`核心健康度 5 项 KPI（近 ${days} 天：${kpiReport.sinceDay} ~ ${kpiReport.untilDay}）`);
for (const line of formatWeeklyKpiLines(kpiReport)) console.log(line);

head("提议（它主动问「要我帮你…吗」）");
const dec = readDecisions().filter((d) => d.at >= sinceIso);
const wo = dec.filter((d) => d.kind === "work_offer");
console.log(`  提了 ${r.offers.offered.length} 次；拿不到改成「拟一句问 X 的话」${r.offers.drafted.length} 次、拿不到干脆不提 ${r.offers.dropped.length} 次；拟稿你点头 ${r.offers.draftYes.length} 次`);
const dry = wo.filter((d) => d.choice === "yes" && d.dryRun).length;
console.log(`  你的回答：去办 ${wo.filter((d) => d.choice === "yes" && !d.dryRun).length}${dry ? `（另有 ${dry} 次是清旧提议时只记不办的）` : ""}、不用 ${wo.filter((d) => d.choice === "no").length}  ← 「不用」多的，看看是不是又在提它办不到 / 你用不上的`);
if (r.offers.drafted.length) { console.log("  改成拟稿的（看问的人对不对）："); list(r.offers.drafted); }
if (r.offers.dropped.length) { console.log("  不提了的（看是不是其实它拿得到）："); list(r.offers.dropped); }
const no = wo.filter((d) => d.choice === "no").map((d) => `${bjTime(d.at)} ${d.ask ?? d.task ?? ""}`);
if (no.length) { console.log("  你点了「不用」的："); list(no); }

head("待办（记进来的有没有到点时间）");
try {
  const db = new Database(dataPath("memory.db"), { readonly: true, fileMustExist: true });
  const rows = db.prepare("select id, what, due_at, origin, origin_note, state from todos where created_at >= ? order by id").all(sinceIso) as
    { id: number; what: string; due_at: string; origin: string; origin_note: string; state: string }[];
  db.close();
  const noDue = rows.filter((x) => !x.due_at);
  console.log(`  记了 ${rows.length} 条：有到点时间 ${rows.length - noDue.length}、没有 ${noDue.length}  ← 没时间的，看原话里是不是其实说了时间`);
  const td = dec.filter((d) => d.kind === "todo_offer");
  console.log(`  「要不要记进待办」你的回答：记 ${td.filter((d) => d.choice === "yes").length}、不记 ${td.filter((d) => d.choice === "no").length}`);
  if (noDue.length) list(noDue.map((x) => `#${x.id} ${x.what} ｜原话：${x.origin_note.slice(x.origin_note.indexOf("）：") + 2 || 0)}`));
} catch (e) { console.log(`  （没读到待办表：${e instanceof Error ? e.message : e}）`); }

head("联网搜索");
const s = r.search;
console.log(`  DeepSeek ${s.deepseek} 次、博查 ${s.bocha} 次${s.old ? `（另有 ${s.old} 次是换之前的博查）` : ""}；DeepSeek 没结果转博查 ${s.fallback} 次；一条没搜到 ${s.empty.length} 次`);
if (s.empty.length) { console.log("  一条没搜到的（看搜索词是不是写歪了）："); list(s.empty); }

head("「是不是在跟它说」");
const a = r.addressed;
console.log(`  判断器原判：接 ${a.yes}、不接 ${a.no}、先等等 ${a.wait}；电脑在放东西被改成不接 ${a.mediaFlip} 次；最后真没接 ${a.dropped.length} 句`);
if (a.dropped.length) { console.log("  没接的（看有没有其实是在跟它说的）："); list(a.dropped); }

head("注意力（给那些拍出来的参数攒依据，只数类别）");
const att = attentionStats(lines.map((l) => l.text));
if (att.beats) {
  const hours = att.beats / 120;
  const hold = Object.entries(att.holders).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${Math.round((n / att.beats) * 100)}%`).join("、");
  console.log(`  算了 ${hours.toFixed(1)} 小时：平均每小时换 ${(att.switches / hours).toFixed(1)} 次，一次中位待 ${(att.medianStay / 2).toFixed(1)} 分钟，在位强度中位 ${att.medianStrength.toFixed(2)}`);
  console.log(`  放在谁身上：${hold}`);
  console.log(`  候选里被习惯化压过 ${att.habituatedPct}%、被「刚看过别回头」压过 ${att.iorPct}%`);
} else console.log("  这几天没有注意力记录");

head("干活（交给 dsh 的）");
console.log(`  开始 ${r.work.started} 件：办成 ${r.work.done}、没办成 ${r.work.notDone.length}`);
if (r.work.notDone.length) list(r.work.notDone);
console.log("");
