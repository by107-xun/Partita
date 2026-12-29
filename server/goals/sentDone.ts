import { dirTail, findReadyFiles, sharedClue, withoutNames } from "../readyFiles";
import { chatLabelOf } from "./ownDone";
import { isGroupChatSource } from "../channels/protocol";
import { logProof } from "../tickets/proofs";
import { appHm } from "../timezone";
import { extractPrimaryDivisionSlots } from "./taskDivision";

const SELF_LABEL = "我（主人自己）";

export interface SentDone {
  name: string;
  from: string;
  at: number;
  local: string;
}

const FILE_LINE = new RegExp(`^${SELF_LABEL}[：:]?\\s*发来文件[：:]\\s*(.+?)(?:，正文：「.*|（已读取.*|\\(已读取.*)?$`);
const PEER_FILE_LINE = /^([^：:\n]{1,24}?)[：:]?\s*发来文件[：:]\s*(.+?)(?:，正文：「.*|（已读取.*|\(已读取.*)?$/;

export function ownSentFiles(points: readonly string[]): string[] {
  return [...new Set(points.map((p) => FILE_LINE.exec(p.trim())?.[1]?.trim() ?? "").filter(Boolean))];
}

export function peerSentFiles(points: readonly string[]): { sender: string; fileName: string; line: string }[] {
  const out: { sender: string; fileName: string; line: string }[] = [];
  const seen = new Set<string>();
  for (const raw of points) {
    const line = raw.trim();
    if (!line || line.startsWith(SELF_LABEL)) continue;
    const m = PEER_FILE_LINE.exec(line);
    if (!m) continue;
    const sender = m[1].trim();
    const fileName = m[2].trim();
    if (!sender || !fileName || !DELIVERABLE_EXT.test(fileName)) continue;
    const key = `${sender}:${fileName.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ sender, fileName, line });
  }
  return out;
}

export const DRAFT_FILENAME_RE = /草稿|初版|半成品|待改|待补|未完|暂定|试看|参考|模板|template|draft|wip/i;

export const DELIVERABLE_EXT = /\.(xlsx|xls|xlsm|docx|doc|pptx|ppt|pdf|zip|rar|7z|csv|md|txt|py|ts|js)$/i;
const GENERIC_GROUP_WORDS = new Set([
  "工作", "讨论", "交流", "通知", "文件", "资料", "东西", "今天", "明天", "下午", "上午", "晚上",
  "大家", "一起", "一下", "我们", "你们", "他们", "学生", "老师", "同学", "群聊", "小组", "项目",
  "ppt", "pptx", "doc", "docx", "pdf", "xls", "xlsx", "word", "excel",
  "卫生", "医学", "医药", "管理", "政策", "系统", "分析", "技术", "课程", "汇报", "报告", "作业",
  "任务", "模板", "部分", "第一", "第二", "第三", "第四", "第五",
]);
const PENDING_TTL_MS = 48 * 3600_000;
const GENERIC_ACRONYMS = new Set([
  "excel", "word", "powerpoint", "xlsx", "xls", "xlsm", "docx", "doc", "pptx", "ppt", "pdf", "csv", "zip", "rar", "txt",
  "png", "jpg", "jpeg", "gif", "mp3", "mp4", "m4a", "wav", "json", "html", "http", "https", "www", "com",
  "the", "and", "for", "with", "from", "new", "copy", "final", "draft", "data", "file", "ddl", "vs", "ai", "ok",
]);
const DISTINCT_DELIVERABLE_KINDS = [
  "分布", "提取", "大纲", "模板", "清单", "基线", "代码", "脚本", "花名册", "签到",
  "非锚定", "安全性", "检索", "三期", "临床", "汇报", "合同", "简历", "论文", "总结", "纪要", "表格", "报告",
];
function stripFileTail(stem: string): string {
  return stem
    .replace(/[（(]\s*\d+\s*[）)]$/g, "")
    .replace(/(?:[-_\s]?(?:20\d\d)?[._-]?\d{1,2}[._-]\d{1,2}|[-_\s]?v\d+(?:\.\d+)?|[-_\s]?(?:终版|最终版|定稿|提交版|发送版|自查版|简版|修改版|初稿|终稿|final))+$/gi, "")
    .trim();
}
export function distinctiveAcronyms(text: string): string[] {
  const words = text.toLowerCase().match(/[a-z][a-z0-9]{2,}/g) ?? [];
  return [...new Set(words.filter((w) => !GENERIC_ACRONYMS.has(w)))];
}
function deliverableSegments(stem: string): string[] {
  const clean = stripFileTail(stem);
  const parts = clean.split(/[_—\-：:]+/).map((p) => p.trim()).filter((p) => /[\u4e00-\u9fff]{3,}/.test(p));
  return parts.length >= 2 ? parts.slice(1) : [];
}
const GENERIC_DIST_BI = new Set([
  "师姐", "师兄", "老师", "同学", "一下", "这个", "那个", "两个", "产品", "发给", "麻烦", "直接", "继续", "修改",
  "哪里", "方面", "这里", "表格", "文件", "文档", "数据", "结果", "内容", "主要", "可以", "需要", "已经", "如果",
  "或者", "遗漏", "不对", "打扰", "中国", "人群", "我们", "你们", "他们", "今天", "明天", "周三", "周四", "周五",
]);
export function distinctiveTokens(text: string): Set<string> {
  const out = new Set<string>();
  const low = text.toLowerCase();
  for (const w of distinctiveAcronyms(low)) out.add(w);
  for (const run of text.match(/[\u4e00-\u9fff]{2,}/g) ?? []) {
    for (let i = 0; i + 2 <= run.length; i++) {
      const bi = run.slice(i, i + 2);
      if (!GENERIC_DIST_BI.has(bi)) out.add(bi);
    }
  }
  return out;
}

export function deliverableMismatch(todoWhat: string, fileName: string, companionText = ""): boolean {
  const stem = fileName.replace(/\.[^.]+$/, "");
  const cleanStem = stripFileTail(stem);
  const todoLow = todoWhat.toLowerCase();
  const evLow = `${stem} ${companionText}`.toLowerCase();
  const segs = deliverableSegments(stem);

  const todoParts = extractPrimaryDivisionSlots(todoWhat);
  const fileParts = extractPrimaryDivisionSlots(stem);
  if (todoParts.size > 0 && fileParts.size > 0 && ![...fileParts].some((p) => todoParts.has(p))) {
    return true;
  }

  const ext = fileName.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";
  const wantsSlidesOnly = /(?:ppt|pptx|幻灯片|课件)/i.test(todoWhat)
    && !/(?:word|docx?|文档|手册|报告|论文|表格|excel|xlsx?|pdf)/i.test(todoWhat);
  if (wantsSlidesOnly && /^(?:docx?|xlsx?|xls|xlsm|csv|txt)$/.test(ext) && !sharedClue(todoWhat, cleanStem)) {
    return true;
  }
  const wantsSheetOnly = /(?:excel|xlsx?|汇总表|统计表|数据表|表格)/i.test(todoWhat)
    && !/(?:ppt|pptx|幻灯片|课件|word|docx?|文档|报告)/i.test(todoWhat);
  if (wantsSheetOnly && /^(?:pptx?)$/.test(ext) && !sharedClue(todoWhat, cleanStem)) {
    return true;
  }

  const missingAcronyms = distinctiveAcronyms(todoLow).filter((w) => !evLow.includes(w));
  if (missingAcronyms.length > 0) {
    const stemInTodo = cleanStem.length >= 3 && todoLow.includes(cleanStem.toLowerCase());
    const unmatchedSeg = segs.some((seg) => !todoLow.includes(seg.toLowerCase()));
    if (!stemInTodo && (unmatchedSeg || segs.length > 0 || !sharedClue(todoWhat, cleanStem))) {
      return true;
    }
  }

  if (segs.length > 0) {
    const segJoined = segs.join(" ");
    const fileHasForeignKind = DISTINCT_DELIVERABLE_KINDS.some((k) => segJoined.includes(k) && !todoWhat.includes(k));
    const todoMissingKind = DISTINCT_DELIVERABLE_KINDS.some((k) => todoWhat.includes(k) && !evLow.includes(k.toLowerCase()));
    if (fileHasForeignKind && todoMissingKind) return true;
  }
  return false;
}

export function groupTopicMatches(what: string, groupName: string): boolean {
  const g = groupName.trim();
  const w = what.trim();
  if (g.length < 2 || w.length < 2) return false;
  const tokens = new Set<string>();
  const cnRuns = g.match(/[\u4e00-\u9fff]{2,}/g) ?? [];
  for (const run of cnRuns) {
    for (let i = 0; i + 2 <= run.length; i++) {
      const bi = run.slice(i, i + 2);
      if (!GENERIC_GROUP_WORDS.has(bi) && w.includes(bi)) tokens.add(bi);
    }
  }
  const enRuns = g.toLowerCase().match(/[a-z]{3,}/g) ?? [];
  const wl = w.toLowerCase();
  for (const en of enRuns) {
    if (!GENERIC_GROUP_WORDS.has(en) && wl.includes(en)) tokens.add(en);
  }
  const spans: [number, number][] = [];
  for (const t of tokens) {
    let pos = 0;
    while ((pos = wl.indexOf(t.toLowerCase(), pos)) >= 0) {
      spans.push([pos, pos + t.length]);
      pos += t.length;
    }
  }
  if (!spans.length) return false;
  spans.sort((a, b) => a[0] - b[0]);
  let distinct = 0;
  let covered = 0;
  let curS = -1, curE = -1;
  for (const [s, e] of spans) {
    if (s > curE) {
      if (curE > curS) { distinct++; covered += curE - curS; }
      curS = s; curE = e;
    } else if (e > curE) {
      curE = e;
    }
  }
  if (curE > curS) { distinct++; covered += curE - curS; }
  return distinct >= 2 || covered >= 4;
}

export function sentFor(
  what: string,
  from: string,
  names: readonly string[],
  opts?: { crossChat?: boolean; companionText?: string },
): string {
  const label = chatLabelOf(from);
  const comp = opts?.companionText ?? "";
  if (opts?.crossChat) {
    const deliverables = names.filter((n) => DELIVERABLE_EXT.test(n));
    if (!deliverables.length) return "";
    const byFile = deliverables.find((n) => sharedClue(what, n.replace(/\.[^.]+$/, "")) && !deliverableMismatch(what, n, comp));
    if (byFile) return byFile;
    if (isGroupChatSource(from) && label && groupTopicMatches(what, label)) {
      return deliverables.find((n) => !deliverableMismatch(what, n, comp)) ?? "";
    }
    return "";
  }
  const topic = label ? withoutNames(what, [label]) : what;
  return names.find((n) => sharedClue(topic, n.replace(/\.[^.]+$/, "")) && !deliverableMismatch(topic, n, comp)) ?? "";
}

export function scoreTodoForFile(
  todoWhat: string,
  siblingWhats: readonly string[],
  fileName: string,
  from: string,
  companionText = "",
): number {
  const label = chatLabelOf(from);
  const clean = (s: string) => (label ? withoutNames(s, [label]) : s);
  const myTopic = clean(todoWhat);
  const stem = fileName.replace(/\.[^.]+$/, "");
  const cleanStem = stripFileTail(stem);
  const myToks = distinctiveTokens(myTopic);
  const sibUnion = new Set<string>();
  for (const sw of siblingWhats) for (const tk of distinctiveTokens(clean(sw))) sibUnion.add(tk);
  const compToks = distinctiveTokens(companionText);
  const stemToks = distinctiveTokens(cleanStem);
  const segs = deliverableSegments(stem);

  let score = sharedClue(myTopic, stem).length;
  for (const seg of segs) {
    const hit = sharedClue(myTopic, seg);
    if (hit) score += hit.length * 4;
    if (myTopic.toLowerCase().includes(seg.toLowerCase())) score += 10;
  }
  for (const tk of myToks) {
    const unique = !sibUnion.has(tk);
    if (compToks.has(tk)) score += unique ? 6 : 1;
    if (stemToks.has(tk)) score += unique ? 3 : 1;
  }
  const evLow = `${stem} ${companionText}`.toLowerCase();
  for (const ac of distinctiveAcronyms(myTopic)) {
    if (!evLow.includes(ac)) score -= 8;
  }
  return score;
}

function ownCompanionText(points: readonly string[]): string {
  return points
    .map((p) => p.trim())
    .filter((p) => p.startsWith(SELF_LABEL) && !FILE_LINE.test(p) && !new RegExp(`^${SELF_LABEL}\\s*(?:发了图片|转发了聊天记录)[：:]`).test(p))
    .map((p) => p.replace(new RegExp(`^${SELF_LABEL}[：:]?\\s*`), ""))
    .join(" ");
}

const pending = new Map<number, SentDone>();

export function noteSentFiles(
  points: readonly string[],
  from: string,
  todos: readonly { id: number; what: string; createdAt?: number }[],
  now = Date.now(),
  opts?: {
    crossChat?: boolean;
    excludeNames?: readonly string[];
    refereePicks?: ReadonlyMap<string, number | null>;
  },
): number {
  const excluded = new Set((opts?.excludeNames ?? []).map((n) => n.toLowerCase()));
  const names = ownSentFiles(points).filter((n) => !excluded.has(n.toLowerCase()));
  if (!names.length) return 0;
  for (const [id, item] of pending) if (now - item.at > PENDING_TTL_MS) pending.delete(id);
  const compText = ownCompanionText(points);
  const label = chatLabelOf(from);
  const claimedTodos = new Set<number>();
  let n = 0;

  for (const name of names) {
    const refKey = name.toLowerCase();
    let winner: { id: number; what: string; createdAt?: number } | undefined;
    if (opts?.refereePicks?.has(refKey)) {
      const pickedId = opts.refereePicks.get(refKey);
      if (pickedId === null) continue;
      const picked = todos.find((t) => t.id === pickedId && !pending.has(t.id) && !claimedTodos.has(t.id));
      if (!picked) continue;
      const topic = label && !opts?.crossChat ? withoutNames(picked.what, [label]) : picked.what;
      if (deliverableMismatch(topic, name, compText)) continue;
      winner = picked;
    } else {
      const candidates = todos.filter(
        (t) => !pending.has(t.id) && !claimedTodos.has(t.id) && sentFor(t.what, from, [name], { ...opts, companionText: compText }) === name,
      );
      if (!candidates.length) continue;

      winner = candidates[0];
      if (candidates.length > 1) {
        const scored = candidates
          .map((t) => {
            const siblings = candidates.filter((x) => x.id !== t.id).map((x) => x.what);
            const localHit = findReadyFiles(label && !opts?.crossChat ? withoutNames(t.what, [label]) : t.what, t.createdAt ?? now, now, 5)
              .some((f) => f.name.toLowerCase() === name.toLowerCase());
            return {
              t,
              score: scoreTodoForFile(t.what, siblings, name, from, compText) + (localHit ? 5 : 0),
            };
          })
          .sort((a, b) => b.score - a.score);
        if (scored[0].score <= scored[1].score) continue;
        winner = scored[0].t;
      }
    }

    const local = findReadyFiles(label && !opts?.crossChat ? withoutNames(winner.what, [label]) : winner.what, winner.createdAt ?? now, now, 5)
      .find((f) => f.name.toLowerCase() === name.toLowerCase());
    pending.set(winner.id, { name, from, at: now, local: local ? dirTail(local.dir) : "" });
    claimedTodos.add(winner.id);
    logProof(`todo:${winner.id}`, { step: "交出去了", at: now, kind: "发出去", line: `他在「${label || from}」发了「${name}」${local ? `（电脑里「${dirTail(local.dir)}」那份）` : ""}`, ref: from });
    console.log(`[待办] #${winner.id}「${winner.what.slice(0, 24)}」：他在「${from}」发了「${name}」${local ? `，就是电脑里「${dirTail(local.dir)}」那份` : ""}${opts?.crossChat ? "（跨会话对上）" : ""} → 等能开口时问一句是不是办完了`);
    n++;
  }
  return n;
}

export function sentDoneFor(id: number): SentDone | undefined { return pending.get(id); }
export function dropSentDone(id: number): void { pending.delete(id); }
export function resetSentDoneForTest(): void { pending.clear(); }

export function sentDoneBrief(what: string, s: SentDone): string {
  const hm = appHm(s.at);
  const chat = chatLabelOf(s.from) || s.from;
  return `【待办·像是办完了】他 ${hm} 前后在「${chat}」自己发了「${s.name}」${s.local ? `，就是他电脑里「${s.local}」那份` : ""}。`
    + `他的待办「${what}」像是已经交出去了。用一句话问他这件是不是办完了，必须直接点出这条待办的具体事项名（不要只笼统说「${chat}那件」），并提一下你看到他发了这个文件，让主人一眼分清你问的是哪一条；他说是，你就会把它从待办里划掉。`
    + `别说你已经划掉了，也别说一定办完了。`;
}
