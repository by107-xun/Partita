import { isRelKind, type RelKind } from "./chatCard";
import { noteGuess } from "./chatCardRun";
import type { JudgeChat } from "./judge/JudgeChat";
import { peopleDb } from "./people";
import { CIRCLE_QUOTE_PREFIX, circleWords, circlesOf, type Circle } from "./peopleCircles";
import { privacyOn } from "./privacy";

const FROM_GROUPS: readonly RelKind[] = ["同学/同门", "同事", "合作方", "朋友"];
const TEACHER_NAME = /老师|导师|教授|主任/;
const GUESS_PER_RUN = 8;

export const CIRCLE_GUESS_SYSTEM = `你在帮主人整理微信联系人。下面是一个人的备注名、微信标签，和他跟主人共同所在的微信群（小群在前，括号里是人数）。
判断他跟主人大概是什么关系，只能选：${FROM_GROUPS.join(" / ")} / 上级/导师 / 其他。
· 课程群、班级群、作业小组、同一届的群 → 同学/同门；公司、部门的群 → 同事；项目对接、跟外单位一起的群 → 合作方；开黑、约饭、纯玩的小群 → 朋友。
· 大群说明不了多少，主要看小群和名字写得明白的群。
· 同一个群里老师和学生都有，群名看不出辈分：只有备注名里明写了老师 / 导师 / 教授 / 主任才选 上级/导师。
· 看不出来就选 其他，别硬猜。
quote 照抄最能说明问题的那个群名（不带人数）；选 其他 时写空。
只输出 JSON：{"kind":"<上面之一>","quote":"<群名>"}`;

export function parseCircleGuess(raw: string, label: string, circles: readonly Circle[]): { kind: RelKind; quote: string } | null {
  let j: { kind?: unknown; quote?: unknown };
  try { j = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)); } catch { return null; }
  if (!isRelKind(j.kind) || j.kind === "其他") return null;
  if (!FROM_GROUPS.includes(j.kind) && !(j.kind === "上级/导师" && TEACHER_NAME.test(label))) return null;
  const quote = typeof j.quote === "string" ? j.quote.trim() : "";
  if (!circles.some((c) => c.name === quote)) return null;
  return { kind: j.kind, quote: `${CIRCLE_QUOTE_PREFIX}${quote}` };
}

function dueList(limit: number): { id: number; label: string; sig: string; circles: Circle[] }[] {
  const db = peopleDb();
  if (!db) return [];
  const rows = db.prepare(`select p.id, p.label, g.sig from people p
    left join person_relation r on r.person_id = p.id
    left join circle_guess g on g.person_id = p.id
    where p.is_owner = 0 and r.person_id is null and exists (select 1 from person_circles c where c.person_id = p.id)
    order by p.id`).all() as { id: number; label: string; sig: string | null }[];
  const out: { id: number; label: string; sig: string; circles: Circle[] }[] = [];
  for (const r of rows) {
    const circles = circlesOf(r.id), sig = circles.map((c) => c.name).join("|");
    if (r.sig !== sig) out.push({ id: r.id, label: r.label, sig, circles });
    if (out.length >= limit) break;
  }
  return out;
}

export async function guessFromCircles(chat: JudgeChat, now = Date.now(), limit = GUESS_PER_RUN): Promise<number> {
  const db = peopleDb();
  if (!db || privacyOn()) return 0;
  let noted = 0;
  for (const p of dueList(limit)) {
    const tags = (db.prepare("select tag from person_tags where person_id = ? and confirmed = 1").all(p.id) as { tag: string }[]).map((t) => t.tag);
    let raw: string;
    try {
      raw = await chat({ system: CIRCLE_GUESS_SYSTEM, user: `备注名：${p.label}\n微信标签：${tags.join("、") || "无"}\n共同的群：${circleWords(p.circles, 12)}`, maxTokens: 120, temperature: 0, json: true });
    } catch (e) { console.log(`[人物库] 凭共同群猜关系没跑成（下次再来）：${e instanceof Error ? e.message : e}`); return noted; }
    const g = parseCircleGuess(raw, p.label, p.circles);
    if (g) { noteGuess(p.id, g); noted++; console.log(`[人物库] 猜：「${p.label}」是${g.kind}（凭${g.quote}）`); }
    db.prepare("insert into circle_guess (person_id, sig, at) values (?, ?, ?) on conflict(person_id) do update set sig = excluded.sig, at = excluded.at").run(p.id, p.sig, new Date(now).toISOString());
  }
  return noted;
}
