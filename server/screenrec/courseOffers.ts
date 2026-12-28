import { createHash } from "node:crypto";
import { isGroupChatSource } from "../channels/protocol";
import { clockAnswer, timeThread } from "../goals/threadContext";
import { cleanCourseName } from "../observed/materials";
import type { ObservedItem } from "../observed/store";
import type { TimetableEntry } from "../schedule/logic";
import { appAtDayKey, appDayKey, appHm, appParts } from "../timezone";
import type { Offer, OfferItem } from "./offers";

export type ReviewOffer = Offer & { memberIds?: number[] };
type Photo = Pick<ObservedItem, "channel" | "fromMs" | "status" | "doing" | "statement" | "localOnly">;
export interface ReviewContext {
  entries: readonly TimetableEntry[];
  photos: () => readonly Photo[];
  chat: (offer: Offer, from: number, until: number) => string[];
}
const MIN = 60_000;
const LECTURE = /^课堂纪要[·・]\s*/;
const AUDIO = /^(?:手机随身听|随身听|一直听|电脑麦克风|手表麦克风|随身麦克风|随身实时麦)/;
const FINAL = /大作业|(?:期末|结课|最后|最终|课程)(?:的|这个|的这个)?(?:作业|项目|考核|设计|作品|实践|报告|答辩|展示)/;
const CHECK = /展示|演示|验收|检查|答辩|汇报/;
const OPTIONAL = /可以(?:自己|试着)?(?:练习|试试|尝试|做一下)|选做|有兴趣|自愿|可选|不强制/;
const SEPARATE = /另外|另交|另一个|单独|分别|每周|下周[一二三四五六日天]|明天|后天|今晚|截止|第[\d零一二两三四五六七八九十百]+[个份项次]大?作业|(?:取消|不再|不用|不需要)(?:做|交|考核|展示|提交)/;
const full = (i: OfferItem) => [i.title, i.text, i.details].filter(Boolean).join(" ");
const active = (o: Offer) => !o.quiet && !o.immediate && !o.mailSource && o.state === "pending" && o.items.length > 0;
const optional = (i: OfferItem) => OPTIONAL.test(i.text) && !i.dueAt && !i.when && !i.projectDir &&
  !/必须|要求|记得|提交|务必|一定要|要交/.test(full(i));
const assessment = (i: OfferItem) => FINAL.test(full(i)) && !SEPARATE.test(full(i)) && !optional(i);

function sharedTopics(a: string, b: string): boolean {
  const strip = (s: string) => s.toLowerCase().replace(/(?:课程|课堂|实验|完成|考核|作业|期末|提交|展示|要求|项目|步骤|内容|老师|最后|设计|需要|练习|进行|使用|学习|相关|今天|我们|大家|这个|一个|可以|报告|作品|准备|任务)/g, " ");
  const target = strip(b);
  const hits = new Set<string>();
  for (const word of strip(a).match(/[a-z][a-z0-9]{2,}|[\u4e00-\u9fa5]{2,}/g) ?? []) {
    if (/^[a-z]/.test(word)) {
      if (target.match(/[a-z][a-z0-9]*/g)?.includes(word)) hits.add(word);
    } else {
      for (let k = 0; k < word.length - 1; k++) {
        const pair = word.slice(k, k + 2);
        if (target.includes(pair)) { hits.add(pair); k++; }
      }
    }
  }
  return hits.size >= 2;
}

function relatedPhoto(p: Photo, topic: string): string {
  if (p.channel !== "phone" || p.localOnly || p.status !== "active" || p.doing !== "拍照") return "";
  const ocr = /图上的字[：:]\s*「([^」]+)」/.exec(p.statement.split("｜拍摄前后语音")[0])?.[1]?.trim();
  if (!ocr || !sharedTopics(topic, ocr)) return "";
  return ocr.length <= 230 ? ocr : ocr.slice(0, 229) + "…";
}

function chatReview(o: Offer, ctx: ReviewContext): Offer {
  if (!isGroupChatSource(o.source) || o.immediate) return o;
  return { ...o, items: o.items.map(i => {
    if (!clockAnswer(i.text)) return i;
    const lines = ctx.chat(o, i.atMs - 30 * MIN, Math.min(o.toMs, i.atMs + MIN) + 1);
    const match = timeThread(lines, i.text);
    if (!match) return i;
    const due = i.dueAt ? Date.parse(i.dueAt) : NaN;
    const title = !Number.isFinite(due) || appDayKey(due) !== appDayKey(i.atMs) ? match.title :
      match.title.replace(/(?<!上午|下午|晚上|早上|今晚)\b(\d{1,2}):(\d\d)(?=(?:左右)?）$)/, (raw, h, m) => {
        const actual = appParts(due);
        return actual.hour % 12 === Number(h) % 12 && actual.minute === Number(m) ? appHm(due) : raw;
      });
    return { ...i, title, details: match.detail };
  }) };
}

interface Slot { name: string; from: number; to: number }
function slots(entries: readonly TimetableEntry[], at: number): Slot[] {
  const day = appDayKey(at), weekday = appParts(at).weekday || 7;
  return entries.flatMap(e => e.weekday === weekday && e.start && e.end ? [{
    name: cleanCourseName(e.course), from: appAtDayKey(day, e.start), to: appAtDayKey(day, e.end),
  }] : []);
}
const inside = (s: Slot, ms: number) => s.from <= ms && ms < s.to;
const conflict = (s: Slot, text: string, entries: readonly TimetableEntry[]) => entries.some(e => {
  const n = cleanCourseName(e.course);
  return n.length >= 3 && !s.name.includes(n) && text.includes(n);
});

function matchesNotice(o: Offer, slot: Slot, day: Slot[], ctx: ReviewContext): boolean {
  if (!active(o) || !isGroupChatSource(o.source) || o.items.length !== 1) return false;
  const i = o.items[0], t = i.text;
  if (!assessment(i) || !FINAL.test(t) || i.dueAt || i.when || i.projectDir ||
    conflict(slot, full(i), ctx.entries) || !/上课|这.{0,3}节课|本节课|这门课/.test(t) ||
    /单独|文件|交给我|发给|报名|小组|请假|签到|上次|昨天|下次课|还要|顺便|以及|同时|[;；]/.test(t)) return false;
  if (inside(slot, i.atMs)) return true;
  if (i.atMs >= slot.from || slot.from - i.atMs > 90 * MIN) return false;
  const upcoming = day.filter(s => s.from > i.atMs && s.from <= slot.from);
  if (upcoming.length !== 1) return false;
  return t.includes(slot.name) || ctx.chat(o, i.atMs, slot.from).some(l =>
    /^我（主人自己）[：:]/.test(l) && !/不去|不想|不来|没去|不用|引用|回复|请假/.test(l) &&
    /去上课|去听课|待会.{0,5}上课|一会儿?.{0,5}上课|下节课/.test(l));
}

function requirement(i: OfferItem, topic: string, slot: Slot, ctx: ReviewContext): boolean {
  if (!inside(slot, i.atMs) || i.dueAt || i.when || i.projectDir || SEPARATE.test(full(i)) ||
    conflict(slot, full(i), ctx.entries) || /报名|签到|交给|发送|上交|提交|上传|答辩|交付|截止|完成.*(?:作业|项目|作品)/.test(full(i))) return false;
  return /要求|步骤|包含|包括|需要有|必须有|记得加|里面|至少|不得少于|加分项|可选/.test(i.text) &&
    sharedTopics(topic, full(i));
}

function bundle(lecture: Offer, pending: readonly Offer[], ctx: ReviewContext): ReviewOffer | undefined {
  const mains = lecture.items.filter(assessment);
  if (mains.length !== 1) return;
  const main = mains[0];
  const day = slots(ctx.entries, main.atMs);
  const nearby = day.filter(s => inside(s, main.atMs));
  const slot = nearby[0];
  if (nearby.length !== 1 || !slot.name || cleanCourseName(lecture.source.replace(LECTURE, "")) !== slot.name ||
    lecture.items.some(i => !inside(slot, i.atMs) || conflict(slot, full(i), ctx.entries))) return;
  const sameSlot = pending.filter(o => active(o) && o.items.some(i => inside(slot, i.atMs) && assessment(i)));
  if (sameSlot.filter(o => LECTURE.test(o.source)).length !== 1) return;
  const voices = sameSlot.filter(o => AUDIO.test(o.source));
  if (voices.length !== 1) return;
  const voice = voices[0], tasks = voice.items.filter(assessment);
  if (tasks.length !== 1) return;
  const task = tasks[0];
  if (voice.items.some(i => !inside(slot, i.atMs) || conflict(slot, full(i), ctx.entries)) || !FINAL.test(task.text + task.title) ||
    (main.dueAt && task.dueAt && main.dueAt !== task.dueAt) ||
    (main.when && task.when && main.when !== task.when) ||
    (main.projectDir && task.projectDir && main.projectDir !== task.projectDir)) return;
  const similar = sharedTopics(full(main), full(task));
  const genericCheck = CHECK.test(main.text) && /作业|作品|项目/.test(main.text + main.title) &&
    !/论文|报告|海报|视频|演讲稿|幻灯片|PPT|表格|试卷|小组|个人/i.test(full(main) + full(task));
  if (!similar && !genericCheck) return;
  const topic = full(task);
  const extras = [...lecture.items, ...voice.items].filter(i => i !== main && i !== task && !optional(i));
  if (extras.some(i => !requirement(i, topic, slot, ctx))) return;
  const steps = pending.filter(o => o !== voice && o !== lecture && active(o) &&
    (AUDIO.test(o.source) || o.source === "手机拍的照片" || o.source === lecture.source) &&
    o.items.every(i => requirement(i, topic, slot, ctx)));
  const notices = pending.filter(o => matchesNotice(o, slot, day, ctx));
  const notice = notices.length === 1 ? notices[0] : undefined;
  const members = [lecture, voice, ...(notice ? [notice] : []), ...steps.sort((a, b) => a.id - b.id)];
  const memberIds = members.map(o => o.id);
  const photos = new Set(ctx.photos().filter(p => inside(slot, p.fromMs)).map(p => relatedPhoto(p, full(task))).filter(Boolean));
  const supplements = [...extras, ...steps.flatMap(o => o.items)];
  const details = [
    "随身听 · " + task.title + (task.details ? "，" + task.details : ""),
    "课堂要求 · " + (main.when && !main.details?.includes(main.when) ? main.when + "，" : "") + (main.details || main.title),
    ...supplements.filter(i => !optional(i)).map(i => "要求补充 · " + i.title + (i.details ? "，" + i.details : "")),
    ...(notice ? ["群聊提醒 · " + notice.source + " " + notice.items[0].text.replace(/@\S+\s*/g, "").trim()] : []),
    ...members.flatMap(o => o.items.filter(optional)).map(i => "可选练习 · " + i.title),
    ...[...photos].slice(0, 2).map(text => "课件参考 · " + text.replace(/\s*\/\s*(?=第.{1,3}阶段)/g, "\n")),
  ].join("\n");
  const title = main.title.includes(slot.name) ? main.title : slot.name + " · " + main.title;
  const item: OfferItem = { ...main, title, details, when: main.when ?? task.when, dueAt: main.dueAt ?? task.dueAt,
    projectDir: main.projectDir ?? task.projectDir, unsure: main.unsure || task.unsure };
  const digest = createHash("sha256").update(JSON.stringify(members.map(m => [m.id, m.items]))).digest("hex");
  const id = 10_000_000_000_000 + Number.parseInt(digest.slice(0, 12), 16);
  return { ...lecture, id, memberIds, items: [item],
    fromMs: Math.min(...members.map(m => m.fromMs)), toMs: Math.max(...members.map(m => m.toMs)),
    present: [...new Set(members.flatMap(m => m.present ?? []))] };
}

export function reviewList(raw: readonly Offer[], ctx: ReviewContext): ReviewOffer[] {
  const pending = raw.map(o => chatReview(o, ctx));
  const used = new Set<number>(), merged = new Map<number, ReviewOffer>();
  for (const o of pending) {
    if (!active(o) || !LECTURE.test(o.source)) continue;
    const result = bundle(o, pending, ctx);
    if (!result?.memberIds || result.memberIds.some(id => used.has(id))) continue;
    result.memberIds.forEach(id => used.add(id));
    merged.set(o.id, result);
  }
  return pending.flatMap(o => merged.get(o.id) ?? (used.has(o.id) ? [] : [o]));
}
