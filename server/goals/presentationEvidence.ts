import type { TimetableEntry } from "../schedule/logic";
import type { Segment } from "../observed/segments";
import type { TodoRow } from "../todos";
import { appHm, appMdHm, appParts } from "../timezone";
import { cleanCourseName } from "../observed/materials";
import { sharedClue } from "../readyFiles";
import { deliverableMismatch, groupTopicMatches } from "./sentDone";

const MIN_MS = 60_000;
const HOUR_MS = 3_600_000;

export const TURN_OBLIGATION_RE = /汇报|答辩|展示|演讲|上台|宣讲|路演|试讲|说课|开题|评审|轮流/;
const TURN_SLOT_RE = /(?:第\s*)?([0-9]{1,3}|[一二两三四五六七八九十百]{1,4})\s*(组|号|位|批|轮)/g;
const REACHED_PROGRESS_RE = /(?:今天|今日|本节|这次|目前|现在|刚才|最后)?(?:只|仅|才)?(?:讲|汇报|答辩|展|展示|排|轮|进行)?到\s*(?:第\s*)?([0-9]{1,3}|[一二两三四五六七八九十百]{1,4})\s*(组|号|位|批)/;
const NEXT_START_RE = /(?:下周|下次|下节)(?:从|开始)?\s*(?:第\s*)?([0-9]{1,3}|[一二两三四五六七八九十百]{1,4})\s*(组|号|位|批)/;
const EXPLICIT_DEFER_RE = /(?:这周|本周|今天|今日|本节|这次)(?:应该|可能|大概率)?(?:轮不到|没轮到|还没轮到|未轮到|排不到)|(?:下周|下次|下节)(?:再|继续)?(?:汇报|讲|答辩|展示)/;

export interface TurnSlot {
  slot: number;
  unit: string;
  label: string;
}

export interface TurnProgressCue {
  reached?: number;
  unit?: string;
  deferred: boolean;
  quote: string;
}

export interface LivePresentationProof {
  reason: string;
  firstAt: number;
  lastAt: number;
  segmentCount: number;
  matchedTerms: string[];
  topicLabel: string;
  postCue?: string;
}

const ZH_DIGIT: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

export function parseZhOrNum(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^\d{1,3}$/.test(s)) {
    const n = Number(s);
    return n >= 1 && n <= 200 ? n : null;
  }
  if (/^[一二两三四五六七八九十百]+$/.test(s)) {
    let total = 0;
    let cur = 0;
    for (const ch of s) {
      if (ch === "百") {
        total += (cur || 1) * 100;
        cur = 0;
      } else if (ch === "十") {
        total += (cur || 1) * 10;
        cur = 0;
      } else {
        const d = ZH_DIGIT[ch];
        if (d === undefined) return null;
        cur = d;
      }
    }
    total += cur;
    return total >= 1 && total <= 200 ? total : null;
  }
  return null;
}

export function extractTurnSlot(what: string): TurnSlot | null {
  if (!TURN_OBLIGATION_RE.test(what)) return null;
  const cleaned = what
    .replace(/\d{1,2}\s*月\s*\d{1,2}\s*[日号]/g, " ")
    .replace(/\d{1,2}\.\d{1,2}/g, " ")
    .replace(/\d{1,2}\s*[:：]\s*\d{2}/g, " ")
    .replace(/[A-Za-z]\d{2,4}/g, " ");
  TURN_SLOT_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TURN_SLOT_RE.exec(cleaned)) !== null) {
    const unit = m[2];
    if (unit === "轮") continue;
    const slot = parseZhOrNum(m[1]);
    if (slot === null) continue;
    const tail = cleaned.slice(m.index + m[0].length, m.index + m[0].length + 3);
    if (unit === "号" && /^(?:楼|厅|室|教室|座位|考场|门)/.test(tail)) continue;
    return { slot, unit, label: `第${slot}${unit}` };
  }
  return null;
}

export function extractTurnProgress(lines: readonly string[]): TurnProgressCue | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const raw = lines[i].trim();
    if (!raw) continue;
    const body = raw.replace(/^[^：:\n]{1,20}[：:]\s*/, "").trim();
    const mReached = REACHED_PROGRESS_RE.exec(body);
    if (mReached) {
      const n = parseZhOrNum(mReached[1]);
      if (n !== null) return { reached: n, unit: mReached[2], deferred: true, quote: body.slice(0, 80) };
    }
    const mNext = NEXT_START_RE.exec(body);
    if (mNext) {
      const n = parseZhOrNum(mNext[1]);
      if (n !== null && n > 1) return { reached: n - 1, unit: mNext[2], deferred: true, quote: body.slice(0, 80) };
    }
    if (EXPLICIT_DEFER_RE.test(body)) {
      return { deferred: true, quote: body.slice(0, 80) };
    }
  }
  return null;
}

function normCourse(s: string): string {
  return s.replace(/[\s·・\-—_()（）【】\[\]「」"'，,。、:：]/g, "").toLowerCase();
}

export function matchPresentationTimetable(
  what: string,
  originNote: string,
  currentDueMs: number,
  entries: readonly TimetableEntry[],
): TimetableEntry | null {
  if (!entries.length) return null;
  const hay = normCourse(`${what} ${originNote}`);
  let best: { e: TimetableEntry; score: number } | null = null;
  const curParts = Number.isFinite(currentDueMs) ? appParts(currentDueMs) : null;
  const curWeekday = curParts ? (curParts.weekday === 0 ? 7 : curParts.weekday) : 0;
  const curMin = curParts ? curParts.hour * 60 + curParts.minute : -1;

  for (const e of entries) {
    const cn = normCourse(e.course);
    if (cn.length < 2) continue;
    let score = 0;
    if (hay.includes(cn)) {
      score += 10 + cn.length;
    } else {
      let overlapChars = 0;
      for (let i = 0; i <= cn.length - 2; i++) {
        if (hay.includes(cn.slice(i, i + 2))) overlapChars++;
      }
      if (overlapChars >= 2) score += 4 + overlapChars;
    }
    if (curWeekday && e.weekday === curWeekday) score += 3;
    if (curMin >= 0 && e.start) {
      const [sh, sm] = e.start.split(":").map(Number);
      if (Number.isFinite(sh) && Number.isFinite(sm)) {
        const diff = Math.abs(sh * 60 + sm - curMin);
        if (diff <= 45) score += 3;
      }
    }
    if (score >= 7 && (!best || score > best.score)) best = { e, score };
  }
  return best?.e ?? null;
}

const OWNER_FILE_IN_GIST_RE = /我（主人自己）[：:]?\s*发来文件[：:]\s*([^/\n，,（(]+?\.(?:pptx?|docx?|pdf))/gi;
const OWNER_MIC_UTTERANCE_RE = /(?:^|[\/\n])\s*(?:用户(?:（疑似）)?|像是用户|主人|我（主人自己）)说?[：:]/;
const PRESENT_CONTEXT_WORD_RE = /汇报|上台|展示|答辩|讲稿|主讲|讲解/;
const POST_PRESENT_DONE_RE = /(?:汇报|答辩|演讲|展示|上台).{0,6}(?:完|结束|搞定|(?:熬|挺|扛|度)过去)|(?:讲|汇报|答辩|展示)完[了啦]|下台[了啦]|(?:今年|今天|这周|近期)?(?:该干的事|正事|大事|任务)(?:都|已|已经)?(?:干|做|办)完|终于(?:可以)?(?:放松|解脱|解放|结束了|搞定了)/;

const TOPIC_STOP_BI = new Set([
  "本人", "负责", "上台", "汇报", "答辩", "展示", "演讲", "第二", "第一", "第三", "第四", "第五",
  "章节", "部分", "组员", "学号", "姓名", "名单", "小组", "成员", "历史", "现状", "趋势", "背景",
  "简介", "目录", "内容", "主要", "方法", "问题", "总结", "分析", "研究", "中国", "国家", "世界",
  "模板", "课程", "作业", "任务", "今天", "明天", "下周", "本周", "时间", "同学", "老师", "大家",
  "我们", "你们", "他们", "进行", "开展", "完成", "提交", "准备", "讨论", "会议", "讨论", "相关",
  "以及", "关于", "基于", "结合", "通过", "可以", "需要", "已经", "没有", "一个", "这个", "那个",
]);

function extractTopicBigrams(text: string): string[] {
  const out: string[] = [];
  const cleaned = text
    .replace(/第\s*[0-9一二两三四五六七八九十百]+\s*(?:组|章|节|部分|版|页)/g, " ")
    .replace(/[0-9a-zA-Z._\-]+/g, " ");
  for (const run of cleaned.match(/[\u4e00-\u9fff]{2,}/g) ?? []) {
    for (let i = 0; i + 2 <= run.length; i++) {
      const bi = run.slice(i, i + 2);
      if (!TOPIC_STOP_BI.has(bi)) out.push(bi);
    }
  }
  return out;
}

function splitGistLines(gist: string): string[] {
  return String(gist || "")
    .split(/\s+\/\s+|\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean);
}

function isRecordingSegment(seg: Segment): boolean {
  return seg.channel === "recording" || seg.id.startsWith("phone-mic:");
}

function parseHmMin(hm?: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec((hm ?? "").trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

export function detectLivePresentationCompletion(
  todo: Pick<TodoRow, "what" | "dueAt" | "originNote">,
  segments: readonly Segment[],
  now: number,
  entries: readonly TimetableEntry[] = [],
): LivePresentationProof | null {
  if (!todo.dueAt || !TURN_OBLIGATION_RE.test(todo.what)) return null;
  const dueMs = Date.parse(todo.dueAt);
  if (!Number.isFinite(dueMs)) return null;
  if (now < dueMs + 25 * MIN_MS) return null;

  const matchedEntry = matchPresentationTimetable(todo.what, todo.originNote ?? "", dueMs, entries);
  const startMin = parseHmMin(matchedEntry?.start);
  const endMin = parseHmMin(matchedEntry?.end);
  const sessionDurationMs =
    startMin !== null && endMin !== null && endMin > startMin && endMin - startMin <= 240
      ? (endMin - startMin) * MIN_MS
      : 150 * MIN_MS;
  const sessionEndMs = dueMs + sessionDurationMs;
  const slot = extractTurnSlot(todo.what);
  const courseClean = matchedEntry?.course ? cleanCourseName(matchedEntry.course) : "";

  // 1. Hard deferral veto from in-session recordings or topic-matching chats
  for (const s of segments) {
    if (s.at < dueMs - 30 * MIN_MS || s.at > now) continue;
    const isRecInWindow = isRecordingSegment(s) && s.at >= dueMs - 10 * MIN_MS && s.at <= sessionEndMs + 45 * MIN_MS;
    const isRelatedChat =
      s.channel === "chat"
      && (
        groupTopicMatches(todo.what, s.label)
        || (slot ? s.gist.includes(`${slot.slot}${slot.unit}`) || s.label.includes(`${slot.slot}${slot.unit}`) : false)
        || (courseClean.length >= 2 && (s.label.includes(courseClean) || s.gist.includes(courseClean)))
      );
    if (!isRecInWindow && !isRelatedChat) continue;
    const progress = extractTurnProgress(splitGistLines(s.gist));
    if (!progress) continue;
    if (progress.reached !== undefined && slot) {
      if (progress.reached < slot.slot) return null;
    } else if (progress.deferred) {
      return null;
    }
  }

  // 2. Build presentation topic vocabulary from title, course, and recently linked owner PPT/docs
  const topicTerms = new Set<string>();
  const coPresenters = new Set<string>();
  let topicLabel = courseClean || todo.what.slice(0, 18);

  for (const bi of extractTopicBigrams(todo.what)) topicTerms.add(bi);
  if (courseClean.length >= 2) {
    for (const bi of extractTopicBigrams(courseClean)) topicTerms.add(bi);
  }

  const slotToken = slot ? `${slot.slot}${slot.unit}` : "";
  for (const s of segments) {
    if (s.channel !== "chat") continue;
    if (s.at < dueMs - 48 * HOUR_MS || s.at > dueMs + 60 * MIN_MS) continue;
    OWNER_FILE_IN_GIST_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = OWNER_FILE_IN_GIST_RE.exec(s.gist)) !== null) {
      const fileName = m[1].trim();
      const stem = fileName.replace(/\.[^.]+$/, "");
      const slotHit = Boolean(slotToken && stem.includes(slotToken));
      const topicHit =
        (groupTopicMatches(todo.what, s.label) || Boolean(sharedClue(todo.what, stem)))
        && !deliverableMismatch(todo.what, fileName, "");
      if (!slotHit && !topicHit) continue;

      const cleanStemTitle = stem
        .replace(/第?\s*\d{1,3}\s*[组号位批]/g, "")
        .replace(/[_—\-]+/g, " ")
        .trim();
      if (cleanStemTitle.length >= 4 && cleanStemTitle.length <= 24) {
        topicLabel = cleanStemTitle;
      }
      for (const bi of extractTopicBigrams(stem)) topicTerms.add(bi);

      // Extract slide 1 headline & co-presenter names if parsed preview exists
      const bodyIdx = s.gist.indexOf("正文：「");
      if (bodyIdx >= 0) {
        const preview = s.gist.slice(bodyIdx + 4, bodyIdx + 260);
        const headPart = preview.split(/小组成员|成员[：:]|汇报人[：:]/)[0] ?? "";
        for (const bi of extractTopicBigrams(headPart)) topicTerms.add(bi);
        const presM = /(?:汇报人|主讲人|演讲人)[：:]\s*([^/\n」]+)/.exec(preview);
        if (presM) {
          for (const name of presM[1].match(/[\u4e00-\u9fff]{2,4}/g) ?? []) {
            if (!/汇报|主讲|小组成员/.test(name)) coPresenters.add(name);
          }
        }
      }
    }
  }

  if (topicTerms.size === 0) return null;

  // 3. Scan in-session recording segments for sustained OWNER presentation speech
  const ownerHits: { at: number; terms: string[]; doing: string }[] = [];
  const allMatchedTerms = new Set<string>();
  for (const s of segments) {
    if (!isRecordingSegment(s)) continue;
    if (s.at < dueMs - 10 * MIN_MS || s.at > sessionEndMs + 20 * MIN_MS) continue;
    if (!OWNER_MIC_UTTERANCE_RE.test(s.gist)) continue;

    const segText = `${s.doing ?? ""} ${s.gist ?? ""}`;
    const matched: string[] = [];
    for (const term of topicTerms) {
      if (segText.includes(term)) matched.push(term);
    }
    const coHit = [...coPresenters].some((name) => segText.includes(name));
    const presentWordHit = PRESENT_CONTEXT_WORD_RE.test(segText);
    if (matched.length >= 2 || (matched.length >= 1 && (coHit || presentWordHit))) {
      ownerHits.push({ at: s.at, terms: matched, doing: s.doing ?? "" });
      for (const term of matched) allMatchedTerms.add(term);
    }
  }

  if (ownerHits.length < 2) return null;
  ownerHits.sort((a, b) => a.at - b.at);
  const firstAt = ownerHits[0].at;
  const lastAt = ownerHits[ownerHits.length - 1].at;
  if (lastAt - firstAt < 4 * MIN_MS) return null;

  // 4. Optional post-presentation owner completion/relief statement
  let postCue: string | undefined;
  for (const s of segments) {
    if (s.at < firstAt + 5 * MIN_MS || s.at > Math.min(now, sessionEndMs + 120 * MIN_MS)) continue;
    const lines = splitGistLines(s.gist);
    for (const ln of lines) {
      const isOwnerLine = isRecordingSegment(s)
        ? OWNER_MIC_UTTERANCE_RE.test(ln)
        : ln.trim().startsWith("我（主人自己）");
      if (!isOwnerLine) continue;
      if (POST_PRESENT_DONE_RE.test(ln)) {
        postCue = ln.replace(/^[^：:]{1,16}[：:]\s*/, "").trim().slice(0, 36);
      }
    }
  }

  // Must wait until presentation has clearly finished (20 min after last presentation segment, session end, or post-presentation relief cue)
  const readyToClose = now >= lastAt + 20 * MIN_MS || now >= sessionEndMs || Boolean(postCue);
  if (!readyToClose) return null;

  const spanStr = `${appMdHm(firstAt)}–${appHm(lastAt)}`;
  const reason = `随身听证实已在课堂完成汇报（${spanStr} 现场讲述「${topicLabel}」${postCue ? `，随后「${postCue}」` : ""}）`;
  return {
    reason,
    firstAt,
    lastAt,
    segmentCount: ownerHits.length,
    matchedTerms: [...allMatchedTerms].slice(0, 8),
    topicLabel,
    ...(postCue ? { postCue } : {}),
  };
}
