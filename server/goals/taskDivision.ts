import { isUnclaimedDivisionPlaceholderTodo } from "../todoLogic";
import { currentReply, forwardedChat, isOwnLine, lineSpeakerAndBody, ownLineClaims } from "./ownLine";

const CIRCLED_NUMS = "①②③④⑤⑥⑦⑧⑨";
const FANCY_LIST_ITEM_MARKER_RE = /([①-⑨]|([1-9])\uFE0F?\u20E3)/g;
const PLAIN_LIST_ITEM_MARKER_RE = /(?:^|[\s：:；;，,。！？!])([1-9])(?:\.(?!\d)|[、)）])\s*(?=\S)/g;
const OWNER_NUMBERED_CLAIM_RE = /^我（主人自己）：\s*(?:(?:那|就|那我|我就|我)?(?:来|选|要|领|进|去|挑|报|抽|做)?\s*)?([1-9①-⑨])\s*(?:\uFE0F?\u20E3)?\s*(?:号|组|个|项|吧|呗|咯|呀|啊|哈|哦|呢|行|好|啦|了)*\s*[。！!~～]*$/;
const LOTTERY_WIN_CUE_RE = /(?:我抽中该项|已抽中|中签|抽中了?(?:选项|编号|第)?\s*[：:]?\s*[1-9①-⑨]|我抽中\s*[：:]\s*[1-9①-⑨])/;
const SCREENSHOT_EVIDENCE_RE = /^(?:截图[：:]|画面[：:])|图上的字[：:]「/;
const CHAT_GIST_TURN_SPLIT_RE = /\s+\/\s+(?=(?:我（主人自己）|[^\/\n：:]{1,22}[：:]))/;

export interface ParsedNumberedClaim {
  num: number;
  rawMark: string;
  claimedItem: string;
  unclaimedItems: string[];
  via?: "reply" | "lottery";
  listLineIdx?: number;
  claimLineIdx?: number;
}

export function expandChatEvidenceLines(lines: readonly string[]): string[] {
  const out: string[] = [];
  for (const rawLine of lines) {
    const line = String(rawLine || "").trim();
    if (!line) continue;
    const quoteIdx = line.indexOf("｜原话：");
    const core = quoteIdx >= 0
      ? line.slice(quoteIdx + "｜原话：".length).trim()
      : line.replace(/^原话：/, "").trim();
    if (!core) continue;
    if (SCREENSHOT_EVIDENCE_RE.test(core)) {
      out.push(core);
      continue;
    }
    const parts = core.split(CHAT_GIST_TURN_SPLIT_RE).map((s) => s.trim()).filter(Boolean);
    if (parts.length > 1) {
      out.push(...parts);
    } else {
      out.push(core);
    }
  }
  return out;
}

function extractNumberedListItems(text: string): { idx: number; num: number }[] {
  const fancy = [...text.matchAll(FANCY_LIST_ITEM_MARKER_RE)].map((hit) => ({
    idx: hit.index ?? 0,
    num: hit[2] ? Number(hit[2]) : CIRCLED_NUMS.indexOf(hit[1]) + 1,
  }));
  if (fancy.length >= 2 && new Set(fancy.map((x) => x.num)).size >= 2) {
    return fancy;
  }
  const plain: { idx: number; num: number }[] = [];
  for (const hit of text.matchAll(PLAIN_LIST_ITEM_MARKER_RE)) {
    const fullIdx = hit.index ?? 0;
    const digitOffset = hit[0].indexOf(hit[1]);
    plain.push({
      idx: fullIdx + Math.max(0, digitOffset),
      num: Number(hit[1]),
    });
  }
  if (plain.length < 2) return [];
  const uniqNums = new Set(plain.map((x) => x.num));
  if (uniqNums.size < 2) return [];
  const ascending = plain.every((item, idx) => idx === 0 || item.num > plain[idx - 1].num);
  if (!ascending && !(uniqNums.has(1) && uniqNums.has(2))) return [];
  const validCount = plain.filter((item, pos) => {
    const end = pos + 1 < plain.length ? plain[pos + 1].idx : text.length;
    return text.slice(item.idx, end).trim().length >= 4;
  }).length;
  return validCount >= 2 ? plain : [];
}

function detectLotteryClaimNum(line: string): number {
  if (!LOTTERY_WIN_CUE_RE.test(line)) return 0;
  for (const m of line.matchAll(/(.{0,36})(?:我抽中该项|已抽中|中签)/g)) {
    const beforeRaw = m[1] ?? "";
    const stripped = beforeRaw
      .replace(/已抽\s*\d+\s*\/\s*\d+/g, " ")
      .replace(/[×xX*]\s*\d+/g, " ")
      .replace(/\d+\s*\/\s*\d+/g, " ");
    const hits = [...stripped.matchAll(/(?<![A-Za-z0-9第])(?:选项\s*)?([1-9①-⑨])(?![0-9部分])/g)];
    if (hits.length) {
      const tok = hits[hits.length - 1][1];
      const n = /[1-9]/.test(tok) ? Number(tok) : CIRCLED_NUMS.indexOf(tok) + 1;
      if (n >= 1 && n <= 9) return n;
    }
  }
  const explicit = /(?:抽中了?|我抽中|中签)(?:选项|编号|第)?\s*[：:]?\s*([1-9①-⑨])(?![0-9部分])/.exec(line);
  if (explicit) {
    const tok = explicit[1];
    const n = /[1-9]/.test(tok) ? Number(tok) : CIRCLED_NUMS.indexOf(tok) + 1;
    if (n >= 1 && n <= 9) return n;
  }
  return 0;
}

export function parseNumberedClaims(rawLines: readonly string[]): ParsedNumberedClaim[] {
  const lines = expandChatEvidenceLines(rawLines);
  const out: ParsedNumberedClaim[] = [];
  lines.forEach((line, i) => {
    let num = 0;
    let rawMark = "";
    let via: "reply" | "lottery" = "reply";

    const replyM = OWNER_NUMBERED_CLAIM_RE.exec(line.trim());
    if (replyM) {
      num = /[1-9]/.test(replyM[1]) ? Number(replyM[1]) : CIRCLED_NUMS.indexOf(replyM[1]) + 1;
      const body = line.trim().replace(/^我（主人自己）：\s*/, "").trim();
      rawMark = body.length <= 8 ? body : replyM[1];
      via = "reply";
    } else {
      const lotNum = detectLotteryClaimNum(line);
      if (lotNum >= 1 && lotNum <= 9) {
        num = lotNum;
        rawMark = `抽签选项${lotNum}`;
        via = "lottery";
      }
    }
    if (num < 1 || num > 9) return;

    for (let k = i - 1; k >= 0 && k >= i - 24; k--) {
      const text = lines[k];
      const matches = extractNumberedListItems(text);
      if (matches.length < 2) continue;
      const targetPos = matches.findIndex((x) => x.num === num);
      if (targetPos < 0) continue;
      const sliceItem = (pos: number) => {
        const start = matches[pos].idx;
        const end = pos + 1 < matches.length ? matches[pos + 1].idx : text.length;
        return text.slice(start, end).trim().slice(0, 72);
      };
      const claimedItem = sliceItem(targetPos);
      const unclaimedItems = matches
        .map((_, pos) => (pos === targetPos ? "" : sliceItem(pos)))
        .filter(Boolean);
      out.push({ num, rawMark, claimedItem, unclaimedItems, via, listLineIdx: k, claimLineIdx: i });
      break;
    }
  });
  return out;
}

export interface DivisionLedger {
  ownerSlots: Set<string>;
  peerSlots: Map<string, string>;
}

const ZH_PART_NUM: Record<string, string> = {
  "1": "1", "一": "1", "①": "1",
  "2": "2", "二": "2", "两": "2", "②": "2",
  "3": "3", "三": "3", "③": "3",
  "4": "4", "四": "4", "④": "4",
  "5": "5", "五": "5", "⑤": "5",
  "6": "6", "六": "6", "⑥": "6",
  "7": "7", "七": "7", "⑦": "7",
  "8": "8", "八": "8", "⑧": "8",
  "9": "9", "九": "9", "⑨": "9",
};

interface RoleSpec {
  slot: string;
  label: string;
  re: RegExp;
}

const ROLE_SPECS: readonly RoleSpec[] = [
  {
    slot: "role:format",
    label: "格式整合",
    re: /(?:待?整合格式|格式(?:整理|整合|统一|排版|校对|调整)|排版(?:整理|整合|校对|统一)|统稿|汇总整合|汇总排版|合并整合|合并文档|(?:整合|汇总|排版|合在一起|拼起来)(?:文档|全文|终稿|内容|格式|起来|成一份|到一起|好|完))/,
  },
  {
    slot: "role:abstract",
    label: "摘要",
    re: /(?:摘要|\babstract\b)/i,
  },
  {
    slot: "role:ppt",
    label: "PPT制作",
    re: /(?:(?:做|制作|负责|整理|美化|写|改).{0,4}(?:ppt|幻灯片|演示文稿|课件)|(?:ppt|幻灯片)(?:组|制作|组员|部分|环节|分工))/i,
  },
  {
    slot: "role:present",
    label: "汇报主讲",
    re: /(?:(?:上台|负责|主讲|代表|本人).{0,6}(?:上台|汇报|演讲|展示|讲演|答辩|pre\b)|(?:负责|担任|当|做|作为).{0,4}(?:主讲人?|汇报人|发言人)|上台(?:讲|展示|汇报|答辩))/i,
  },
  {
    slot: "role:literature",
    label: "文献资料",
    re: /(?:文献(?:检索|资料|综述|组|查找)|查(?:找)?(?:文献|资料)|资料(?:收集|检索|整理组))/,
  },
  {
    slot: "role:data",
    label: "数据分析",
    re: /(?:数据(?:分析|处理|统计|建模|清洗)|统计分析|跑数据|做图表|画图制表)/,
  },
  {
    slot: "role:code",
    label: "代码实现",
    re: /(?:写代码|代码(?:实现|编写|开发|部分)|程序(?:编写|开发|实现)|脚本编写)/,
  },
  {
    slot: "role:exercise",
    label: "练习题",
    re: /(?:课后题|练习题|习题部分|写习题|\bexercises?\b)/i,
  },
  {
    slot: "role:submit",
    label: "统一提交",
    re: /(?:统一提交|最终提交|负责提交|上传(?:平台|系统|作业|终稿)|交到(?:系统|平台|雨课堂|学习通))/,
  },
];

const LABEL_TO_ROLE = new Map<string, string>(ROLE_SPECS.map((r) => [r.label, r.slot]));
const ROLE_TO_LABEL = new Map<string, string>(ROLE_SPECS.map((r) => [r.slot, r.label]));

export const ALL_HANDS_DIVISION_RE = /@(?:所有人|全体成员)|全体(?:同学|成员)|所有人(?:都要|都需|都得|一起)|每[个位]人都|各自都要/;

export function emptyDivisionLedger(): DivisionLedger {
  return { ownerSlots: new Set<string>(), peerSlots: new Map<string, string>() };
}

export function extractNumberedDivisionSlots(text: string): Set<string> {
  const out = new Set<string>();
  const s = String(text || "");
  if (!s) return out;
  for (const m of s.matchAll(/(?<![A-Za-z])part\s*([1-9])(?![0-9])/gi)) {
    if (m[1]) out.add(`part:${m[1]}`);
  }
  for (const m of s.matchAll(/第\s*([1-9一二三四五六七八九①-⑨])\s*(?:部分|板块|模块|块|环节|分工)/g)) {
    const d = ZH_PART_NUM[m[1]];
    if (d) out.add(`part:${d}`);
  }
  for (const m of s.matchAll(/(?:第\s*)?([1-9])\s*[-–~～至到]\s*([1-9])\s*(?:部分|板块|模块|块|环节)/g)) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a >= 1 && b > a && b - a <= 5) {
      for (let k = a; k <= b; k++) out.add(`part:${k}`);
    }
  }
  for (const m of s.matchAll(/(?:第\s*|负责\s*)?([1-9](?:\s*[、,，和及与]\s*[1-9]){1,4})\s*(?:部分|板块|模块|块|环节)/g)) {
    for (const d of m[1].matchAll(/[1-9]/g)) out.add(`part:${d[0]}`);
  }
  for (const m of s.matchAll(/(?:板块|模块|分工)\s*([1-9一二三四五六七八九A-Fa-f])(?![0-9A-Za-z])/g)) {
    const raw = m[1];
    const norm = ZH_PART_NUM[raw] ?? raw.toLowerCase();
    out.add(/^[1-9]$/.test(norm) ? `part:${norm}` : `mod:${norm}`);
  }
  return out;
}

export function extractPrimaryDivisionSlots(text: string): Set<string> {
  const s = String(text || "");
  if (!s) return new Set<string>();
  const rangeSlots = new Set<string>();
  for (const m of s.matchAll(/(?:第\s*)?([1-9])\s*[-–~～至到]\s*([1-9])\s*(?:部分|板块|模块|块|环节)/g)) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a >= 1 && b > a && b - a <= 5) {
      for (let k = a; k <= b; k++) rangeSlots.add(`part:${k}`);
    }
  }
  for (const m of s.matchAll(/(?:第\s*|负责\s*)?([1-9](?:\s*[、,，和及与]\s*[1-9]){1,4})\s*(?:部分|板块|模块|块|环节)/g)) {
    for (const d of m[1].matchAll(/[1-9]/g)) rangeSlots.add(`part:${d[0]}`);
  }
  if (rangeSlots.size > 0) {
    // Keep explicit additive joins like "第1部分和7-9部分", drop outer chunk prefixes like "第三部分_7-9部分"
    const additiveJoin = /第\s*[1-9一二三四五六七八九①-⑨]\s*(?:部分|板块|模块|块|环节)\s*[和及与、,，]\s*(?:第\s*)?[1-9]\s*[-–~～至到]\s*[1-9]/.test(s);
    if (!additiveJoin) return rangeSlots;
  }
  return extractNumberedDivisionSlots(s);
}

export function extractRoleDivisionSlots(text: string): Set<string> {
  const out = new Set<string>();
  const s = String(text || "");
  if (!s) return out;
  for (const spec of ROLE_SPECS) {
    if (spec.re.test(s)) out.add(spec.slot);
  }
  return out;
}

export function extractAllDivisionSlots(text: string): Set<string> {
  const out = extractNumberedDivisionSlots(text);
  for (const r of extractRoleDivisionSlots(text)) out.add(r);
  return out;
}

export function slotDisplayLabel(slot: string): string {
  if (slot.startsWith("part:")) return `Part${slot.slice(5)}`;
  if (slot.startsWith("mod:")) return `模块${slot.slice(4).toUpperCase()}`;
  return ROLE_TO_LABEL.get(slot) ?? slot;
}

function parseSlotToken(raw: string): string {
  const t = raw.trim();
  if (!t) return "";
  if (t.startsWith("part:") || t.startsWith("mod:") || t.startsWith("role:")) return t;
  const byLabel = LABEL_TO_ROLE.get(t);
  if (byLabel) return byLabel;
  const all = [...extractAllDivisionSlots(t)];
  return all[0] ?? "";
}

export function formatDivisionLedger(ledger: DivisionLedger): string {
  const owner = [...ledger.ownerSlots].map(slotDisplayLabel);
  const peers = [...ledger.peerSlots.entries()]
    .filter(([slot]) => !ledger.ownerSlots.has(slot))
    .map(([slot, who]) => (who ? `${slotDisplayLabel(slot)}=${who.slice(0, 12)}` : slotDisplayLabel(slot)));
  if (!owner.length && !peers.length) return "";
  const parts = ["分工归属"];
  if (owner.length) parts.push(`本人:${owner.join(",")}`);
  if (peers.length) parts.push(`他人:${peers.join(",")}`);
  return `[${parts.join("|")}]`;
}

export function formatDivisionForPrompt(ledger: DivisionLedger): string {
  const owner = [...ledger.ownerSlots].map(slotDisplayLabel);
  const peers = [...ledger.peerSlots.entries()]
    .filter(([slot]) => !ledger.ownerSlots.has(slot))
    .map(([slot, who]) => (who ? `${slotDisplayLabel(slot)}(${who})` : slotDisplayLabel(slot)));
  if (!owner.length && !peers.length) return "";
  const segs: string[] = [];
  if (owner.length) segs.push(`本人负责：${owner.join("、")}`);
  if (peers.length) segs.push(`他人负责：${peers.join("、")}`);
  return segs.join("；");
}

export function mergeDivisionLedgers(...ledgers: readonly (DivisionLedger | undefined | null)[]): DivisionLedger {
  const out = emptyDivisionLedger();
  for (const l of ledgers) {
    if (!l) continue;
    for (const s of l.ownerSlots) {
      out.ownerSlots.add(s);
    }
    for (const [s, who] of l.peerSlots.entries()) {
      if (out.ownerSlots.has(s)) continue;
      if (!out.peerSlots.has(s) || (!out.peerSlots.get(s) && who)) {
        out.peerSlots.set(s, who);
      }
    }
  }
  for (const s of out.ownerSlots) out.peerSlots.delete(s);
  return out;
}

const NAMED_PRESENTER_RE = /(?:(?:汇报人|主讲人|发言人|主讲)[：:]\s*([\u4e00-\u9fff]{2,4})|由\s*([\u4e00-\u9fff]{2,4})\s*(?:上台|主讲|负责汇报|汇报|演讲|答辩))/g;
const SELF_ROLE_WORD_RE = /^(?:本人|自己|我|主人|我方)$/;
const NON_PERSON_ROLE_WORD_RE = /^(?:待定|未定|暂无|抽签|随机|全体|全员|大家|同学|老师|组长|每组|小组|各组|代表|勇士|壮士|一人|两人|两名)$/;

function isOwnerNameMatch(name: string, aliases: readonly string[]): boolean {
  const clean = name.trim();
  if (!clean) return false;
  if (SELF_ROLE_WORD_RE.test(clean)) return true;
  return aliases.some((a) => {
    const t = a.trim();
    return t.length >= 2 && (clean === t || clean.includes(t) || t.includes(clean));
  });
}

export function parseDivisionLedger(text: string, ownerAliases: readonly string[] = []): DivisionLedger {
  const out = emptyDivisionLedger();
  const s = String(text || "");
  if (!s) return out;

  for (const m of s.matchAll(/\[分工归属\|([^\]]+)\]/g)) {
    const body = m[1] ?? "";
    for (const seg of body.split("|")) {
      const ownM = /^本人[：:]\s*(.+)$/.exec(seg.trim());
      if (ownM) {
        for (const tok of ownM[1].split(/[,，、;；]+/)) {
          const slot = parseSlotToken(tok);
          if (slot) out.ownerSlots.add(slot);
        }
        continue;
      }
      const peerM = /^他人[：:]\s*(.+)$/.exec(seg.trim());
      if (peerM) {
        for (const tok of peerM[1].split(/[,，、;；]+/)) {
          const [rawSlot, rawWho] = tok.split("=");
          const slot = parseSlotToken(rawSlot ?? "");
          const who = (rawWho ?? "").trim().replace(/[()（）]/g, "");
          if (slot && !out.ownerSlots.has(slot)) out.peerSlots.set(slot, who);
        }
      }
    }
  }

  for (const m of s.matchAll(/(?:本人|用户|我方?)(?:负责|认领|抽中)[：:]\s*([^；;\n|｜\]）)]+)/g)) {
    for (const slot of extractAllDivisionSlots(m[1])) out.ownerSlots.add(slot);
  }
  for (const m of s.matchAll(/(?:他人|其他人|队友|同学|群友)(?:负责|认领|处理)[：:]\s*([^；;\n|｜\]）)]+)/g)) {
    for (const slot of extractAllDivisionSlots(m[1])) {
      if (!out.ownerSlots.has(slot) && !out.peerSlots.has(slot)) out.peerSlots.set(slot, "");
    }
  }

  // 解析显式具名汇报人/主讲人（如「汇报人：周某」「由周某主讲」）：非主人别名则归为他人分工
  NAMED_PRESENTER_RE.lastIndex = 0;
  for (const m of s.matchAll(NAMED_PRESENTER_RE)) {
    const name = (m[1] || m[2] || "").trim();
    if (!name || NON_PERSON_ROLE_WORD_RE.test(name)) continue;
    if (isOwnerNameMatch(name, ownerAliases)) {
      out.ownerSlots.add("role:present");
    } else if (!out.ownerSlots.has("role:present")) {
      out.peerSlots.set("role:present", name);
    }
  }

  for (const slot of out.ownerSlots) out.peerSlots.delete(slot);
  return out;
}

export function ledgerFromTodo(what: string, originNote = "", ownerAliases: readonly string[] = []): DivisionLedger {
  const fromNote = parseDivisionLedger(`${what}\n${originNote}`, ownerAliases);
  const out = mergeDivisionLedgers(fromNote);
  if (!isUnclaimedDivisionPlaceholderTodo(what)) {
    const whatNumbered = extractNumberedDivisionSlots(what);
    const whatRoles = extractRoleDivisionSlots(what);
    for (const s of whatNumbered) {
      if (!fromNote.peerSlots.has(s)) out.ownerSlots.add(s);
    }
    for (const s of whatRoles) {
      if (!fromNote.peerSlots.has(s) && !/待整合/.test(what)) {
        out.ownerSlots.add(s);
      }
    }
  }
  for (const s of out.ownerSlots) out.peerSlots.delete(s);
  return out;
}

const DIRECTING_OWNER_RE = /(?<!(?:不是|不用|无需|不必|别|没让|不让|非))(?:你|您)(?:来|做|写|负责|整理|整合|汇总|排版|统稿|交|发|改|提交|上传|弄|接手)|麻烦(?:你|您)|请(?:你|您)|交给(?:你|您)|换(?:你|您)|改由(?:你|您)/;
const PEER_SELF_CLAIM_NEG_RE = /(?:做不了|弄不了|干不了|写不了|不会做|没空|没时间|做不完|来不及|别让我|我不|不是我|我只做|[？?]|吗[。！!~～]*$|行吗|可以吗|要不要我)/;
const PLURAL_GROUP_ANNOUNCEMENT_RE = /(?:我们|咱们)(?:这组|小组|团队|这边)?(?:分工|分组|任务|安排|进度|汇报|PPT)?(?:如下|是|分[成为作]|按|一共|共有|先分)/i;
const MULTI_ITEM_DIVISION_LIST_RE = /(?:^|[\s：:；;，,])1(?:\.(?!\d)|[、)）])[\s\S]{2,60}[\s：:；;，,]2(?:\.(?!\d)|[、)）])|①[\s\S]{2,60}②|1\uFE0F?\u20E3[\s\S]{2,60}2\uFE0F?\u20E3|大家(?:记得)?(?:领一下|领取|认领|选一下|抽一下).{0,10}(?:分工|负责|部分|任务)/;
const PEER_FIRST_PERSON_WORK_RE = /(?:^|[，,。；;！!\s])(?:那)?我(?!们)(?:这边|来|负责|去|把|明天|后天|今晚|今天|明早|下午|上午|晚上|回头|待会|等会|等下|稍后|一会|周[一二三四五六日天]|这两天|先|再|顺手|一并|帮大家)?.{0,16}(?:整合|汇总|整理|排版|统稿|合并|拼起来|统一格式|合在一起|加进去|放进去|发在?群里|发群里|发出来|交上去|统一提交|上传|做摘要|写摘要|做\s*ppt|制作\s*ppt|做\s*part\s*[1-9]|写\s*part\s*[1-9]|负责)/i;
const PEER_ROLE_TO_SELF_RE = /(?:格式(?:整理|整合|排版)?|整合|汇总|排版|统稿|摘要|\babstract\b|part\s*[1-9]|第[1-9一二三四五六七八九]部分|ppt|文献|汇报|代码|数据|练习题).{0,10}(?:我来|我做|我写|我负责|我整理|我整合|我汇总|我排版|交给我|归我|由我)/i;
const PEER_SENT_FILE_LINE_RE = /^([^：:\n]{1,28})\s*发来文件[：:]\s*([^\r\n]+)/;
const OWNER_SELF_CLAIM_WORK_RE = /(?:我(?:来|做|写|负责|认领|抽中|选|整理|整合|汇总|排版|接手)|交给我|归我|换我来)/;
const OWNER_REFUSE_RE = /(?:没空|做不了|弄不了|干不了|不方便|来不及|不是我|我只做|我负责的是|我没时间|我不|不行|算了|别找我|我有事|改天)/;

export function isPeerFirstPersonCommitment(line: string): boolean {
  const raw = String(line || "").trim();
  if (!raw || isOwnLine(raw) || forwardedChat(raw)) return false;
  const body = lineSpeakerAndBody(raw).body || currentReply(raw);
  if (!body || DIRECTING_OWNER_RE.test(body) || PEER_SELF_CLAIM_NEG_RE.test(body)) return false;
  if (PLURAL_GROUP_ANNOUNCEMENT_RE.test(body) || MULTI_ITEM_DIVISION_LIST_RE.test(body)) return false;
  return PEER_FIRST_PERSON_WORK_RE.test(body) || PEER_ROLE_TO_SELF_RE.test(body);
}

const HANDOFF_ACK_RE = /(?:^|[，,。；;！!\s])(?:收到(?:收到|啦|了|咯|哦|呀)?|已收到?|拿到了?|好[的嘞哒呀]?[，,\s]*收到|辛苦(?:了|啦)?|谢谢(?:啦|了)?|感谢|多谢|ok(?:[，,\s]*收到)?)/i;
const HANDOFF_DOWNSTREAM_RE = /我.{0,20}(?:整合|汇总|整理|排版|统稿|合并|拼起来|合在一起|统一格式|加进去|放进去|发在?群里|发群里|发出来|交上去|统一提交|提交|上传)/;
const HANDOFF_REJECT_RE = /(?:改一下|修改|重发|重做|不对|有(?:点|些)?问题|缺少|少了|漏了|打不开|乱码|不行|错别字|补一下|补充|再发|发错|没看到|还没发|麻烦改|[？?]|吗[。！!~～]*$)/;

export function isPeerAckDownstreamHandoff(line: string): boolean {
  const raw = String(line || "").trim();
  if (!raw || isOwnLine(raw) || forwardedChat(raw)) return false;
  const body = lineSpeakerAndBody(raw).body || currentReply(raw);
  if (!body || HANDOFF_REJECT_RE.test(body) || DIRECTING_OWNER_RE.test(body)) return false;
  return HANDOFF_ACK_RE.test(body) && HANDOFF_DOWNSTREAM_RE.test(body);
}

export function stripPeerDownstreamClauseForNotYet(line: string): string {
  if (!isPeerAckDownstreamHandoff(line)) return line;
  const { speaker, body } = lineSpeakerAndBody(line);
  const idx = body.search(/我.{0,20}(?:整合|汇总|整理|排版|统稿|合并|拼起来|合在一起|统一格式|加进去|放进去|发在?群里|发群里|发出来|交上去|统一提交|提交|上传)/);
  if (idx <= 0) return line;
  const ackPart = body.slice(0, idx).trim();
  return speaker ? `${speaker}：${ackPart}` : ackPart;
}

const SOLITAIRE_ROW_RE = /^\s*(\d{1,2})[.、)）]\s*(\S.{1,90})$/;

function extractSolitaireEntries(
  text: string,
  aliases: readonly string[],
): Array<{ isOwner: boolean; participant: string; slots: Set<string> }> {
  const cleanAliases = aliases.map((a) => a.trim()).filter((a) => a.length >= 2);
  const out: Array<{ isOwner: boolean; participant: string; slots: Set<string> }> = [];
  const subLines = String(text || "").split(/\r?\n+/);
  for (const sub of subLines) {
    const m = SOLITAIRE_ROW_RE.exec(sub);
    if (!m) continue;
    const rowBody = m[2].trim();
    const slots = extractAllDivisionSlots(rowBody);
    if (!slots.size) continue;
    if (/^(?:负责|完成|制作|整理|撰写|提交|第\s*[1-9一二三四五六七八九]|part\s*[1-9])/i.test(rowBody)) continue;
    const isOwner = cleanAliases.some((a) => rowBody.includes(a));
    const participant = rowBody.split(/[\s，,、:：]+/)[0]?.slice(0, 16) || "";
    out.push({ isOwner, participant, slots });
  }
  return out;
}

export function inferDivisionLedgerFromChat(
  lines: readonly string[],
  aliases: readonly string[] = [],
  ownerWhat = "",
): DivisionLedger {
  const out = emptyDivisionLedger();
  if (ownerWhat && !isUnclaimedDivisionPlaceholderTodo(ownerWhat)) {
    for (const s of extractNumberedDivisionSlots(ownerWhat)) out.ownerSlots.add(s);
    for (const s of extractRoleDivisionSlots(ownerWhat)) {
      if (!/待整合/.test(ownerWhat)) out.ownerSlots.add(s);
    }
  }

  const expanded = expandChatEvidenceLines(lines);

  for (const raw of expanded) {
    const trimmed = String(raw || "").trim();
    if (!trimmed || forwardedChat(trimmed)) continue;

    const solitaireRows = extractSolitaireEntries(trimmed, aliases);
    if (solitaireRows.length) {
      for (const row of solitaireRows) {
        if (row.isOwner) {
          for (const s of row.slots) {
            out.ownerSlots.add(s);
            out.peerSlots.delete(s);
          }
        } else {
          for (const s of row.slots) {
            if (!out.ownerSlots.has(s) && !out.peerSlots.has(s)) {
              out.peerSlots.set(s, row.participant);
            }
          }
        }
      }
      if (solitaireRows.some((r) => r.isOwner)) continue;
    }

    if (/(?:我抽中该项|已抽中|中签|已认领)/.test(trimmed)) {
      const allSlots = extractAllDivisionSlots(trimmed);
      const claimedNow = new Set<string>();
      for (const m of trimmed.matchAll(/(.{0,28})(?:我抽中该项|已抽中|中签|已认领)(.{0,16})/g)) {
        const beforeSlots = [...extractAllDivisionSlots(m[1] ?? "")];
        const afterSlots = [...extractAllDivisionSlots(m[2] ?? "")];
        if (beforeSlots.length) claimedNow.add(beforeSlots[beforeSlots.length - 1]);
        else if (afterSlots.length) claimedNow.add(afterSlots[0]);
      }
      for (const s of claimedNow) {
        out.ownerSlots.add(s);
        out.peerSlots.delete(s);
      }
      for (const s of allSlots) {
        if (!out.ownerSlots.has(s) && !out.peerSlots.has(s)) {
          out.peerSlots.set(s, "");
        }
      }
    }

    if (!isOwnLine(trimmed)) {
      const fm = PEER_SENT_FILE_LINE_RE.exec(trimmed);
      if (fm) {
        const spk = fm[1].trim();
        for (const s of extractNumberedDivisionSlots(fm[2])) {
          if (!out.ownerSlots.has(s)) out.peerSlots.set(s, spk);
        }
        continue;
      }
    }

    if (isOwnLine(trimmed)) {
      const body = lineSpeakerAndBody(trimmed).body || currentReply(trimmed);
      if (body && !OWNER_REFUSE_RE.test(body) && !/[？?]|吗[。！!~～]*$/.test(body) && OWNER_SELF_CLAIM_WORK_RE.test(body)) {
        for (const s of extractAllDivisionSlots(body)) {
          out.ownerSlots.add(s);
          out.peerSlots.delete(s);
        }
      }
      continue;
    }

    if (isPeerFirstPersonCommitment(trimmed)) {
      const { speaker, body } = lineSpeakerAndBody(trimmed);
      const slots = extractAllDivisionSlots(body);
      if (HANDOFF_DOWNSTREAM_RE.test(body)) slots.add("role:format");
      for (const s of slots) {
        if (!out.ownerSlots.has(s)) {
          out.peerSlots.set(s, speaker || out.peerSlots.get(s) || "");
        }
      }
    }

    const { body } = lineSpeakerAndBody(trimmed);
    const namesOwner = aliases.some((a) => a.trim().length >= 2 && body.includes(a.trim()));
    if (!namesOwner && !ALL_HANDS_DIVISION_RE.test(body)) {
      const assignOther = /@([^\s@，,。！？!?：:]{1,16})\s*([^，,。！？!]{2,28})/.exec(body);
      if (assignOther) {
        const targetWho = assignOther[1].trim();
        if (!/^(?:所有人|全体成员)$/.test(targetWho)) {
          for (const s of extractAllDivisionSlots(assignOther[2])) {
            if (!out.ownerSlots.has(s)) out.peerSlots.set(s, targetWho);
          }
        }
      }
    }
  }

  const parsedClaims = parseNumberedClaims(expanded);
  if (parsedClaims.length) {
    const latestByList = new Map<number, ParsedNumberedClaim>();
    const earlierByList = new Map<number, ParsedNumberedClaim[]>();
    for (const c of parsedClaims) {
      const key = c.listLineIdx ?? -1;
      const prev = latestByList.get(key);
      if (prev) {
        const arr = earlierByList.get(key) ?? [];
        arr.push(prev);
        earlierByList.set(key, arr);
      }
      latestByList.set(key, c);
    }
    for (const [key, latest] of latestByList.entries()) {
      const wonSlots = extractAllDivisionSlots(latest.claimedItem);
      for (const prev of earlierByList.get(key) ?? []) {
        if (prev.num === latest.num) continue;
        for (const s of extractNumberedDivisionSlots(prev.claimedItem)) {
          if (!wonSlots.has(s)) out.ownerSlots.delete(s);
        }
      }
      for (const s of wonSlots) {
        out.ownerSlots.add(s);
        out.peerSlots.delete(s);
      }
      for (const u of latest.unclaimedItems) {
        for (const s of extractNumberedDivisionSlots(u)) {
          if (!out.ownerSlots.has(s) && !out.peerSlots.has(s)) {
            out.peerSlots.set(s, "");
          }
        }
      }
    }
  }

  for (const s of out.ownerSlots) out.peerSlots.delete(s);
  return out;
}

const REASSIGN_TO_OWNER_RE = /(?:改由|换|交给|转给|拜托|麻烦|请)?(?:你|您)(?:来|帮着|顺手|一起)?(?:负责|做|写|整理|整合|汇总|排版|统稿|接手|弄|处理|提交)|(?:你|您)来做|(?:你|您)负责|换(?:你|您)来/;
const OWNER_ACCEPT_RE = /^(?:好[的嘞哒呀啊]?|行[啊呀吧]?|可以[呀啊]?|没问题|ok+|okay|收到|我来|交给我|没啥问题|行吧|好呀|好滴)(?:[，,。\s！!~～]*(?:我来|我做|我写|我负责|我整理|我整合|我汇总|我排版|交给我|发我吧?|没问题|可以|行))*[啦了呀啊哈呢吧!！。.~～\s]*$/i;

export function hasOwnerAcceptedReassignment(
  targetSlots: ReadonlySet<string>,
  lines: readonly string[],
  aliases: readonly string[] = [],
): boolean {
  if (!targetSlots.size || !lines.length) return false;
  const expanded = expandChatEvidenceLines(lines);
  const cleanAliases = aliases.map((a) => a.trim()).filter((a) => a.length >= 2);
  const hitsTarget = (text: string): boolean => {
    const slots = extractAllDivisionSlots(text);
    for (const s of targetSlots) {
      if (slots.has(s)) return true;
    }
    return false;
  };

  const parsedClaims = parseNumberedClaims(expanded);
  if (parsedClaims.length) {
    const latestByList = new Map<number, ParsedNumberedClaim>();
    for (const c of parsedClaims) latestByList.set(c.listLineIdx ?? -1, c);
    for (const latest of latestByList.values()) {
      const claimSlots = extractAllDivisionSlots(latest.claimedItem);
      if ([...targetSlots].every((s) => claimSlots.has(s))) {
        return true;
      }
    }
  }
  const directLotterySlots = new Set<string>();
  for (const raw of expanded) {
    if (!/(?:我抽中该项|已抽中|中签)/.test(raw)) continue;
    for (const m of raw.matchAll(/(.{0,28})(?:我抽中该项|已抽中|中签)(.{0,16})/g)) {
      const beforeSlots = [...extractAllDivisionSlots(m[1] ?? "")];
      const afterSlots = [...extractAllDivisionSlots(m[2] ?? "")];
      if (beforeSlots.length) directLotterySlots.add(beforeSlots[beforeSlots.length - 1]);
      else if (afterSlots.length) directLotterySlots.add(afterSlots[0]);
    }
  }
  if (directLotterySlots.size && [...targetSlots].every((s) => directLotterySlots.has(s))) {
    return true;
  }
  const solitaireOwnerSlots = new Set<string>();
  for (const raw of expanded) {
    for (const row of extractSolitaireEntries(raw, aliases)) {
      if (row.isOwner) {
        for (const s of row.slots) solitaireOwnerSlots.add(s);
      }
    }
  }
  if (solitaireOwnerSlots.size && [...targetSlots].every((s) => solitaireOwnerSlots.has(s))) {
    return true;
  }

  let reassignAskedAt = -1;
  for (let i = 0; i < expanded.length; i++) {
    const raw = String(expanded[i] || "").trim();
    if (!raw || forwardedChat(raw)) continue;
    const { body } = lineSpeakerAndBody(raw);
    if (!body) continue;

    if (isOwnLine(raw)) {
      if (OWNER_REFUSE_RE.test(body) || /[？?]|吗[。！!~～]*$/.test(body)) continue;
      if (hitsTarget(body) && (OWNER_SELF_CLAIM_WORK_RE.test(body) || ownLineClaims(raw))) {
        return true;
      }
      if (reassignAskedAt >= 0 && i > reassignAskedAt && i - reassignAskedAt <= 6) {
        if (ownLineClaims(raw) || OWNER_ACCEPT_RE.test(body) || /(?:我来|我做|交给我|没问题|我整理|我整合|发我)/.test(body)) {
          return true;
        }
      }
      continue;
    }

    if (isPeerFirstPersonCommitment(raw)) continue;
    const namedOwner = cleanAliases.some((a) => body.includes(a));
    const asksOwner = REASSIGN_TO_OWNER_RE.test(body) || (namedOwner && /(?:来|做|写|负责|整理|整合|汇总|排版|接手|弄|处理|提交)/.test(body));
    if (asksOwner && (hitsTarget(body) || (i > 0 && hitsTarget(expanded[i - 1])))) {
      reassignAskedAt = i;
    }
  }
  return false;
}

export function forbiddenPeerDivisionMutation(params: {
  oldWhat: string;
  newWhat?: string;
  quote: string;
  evidenceText?: string;
  ledger: DivisionLedger;
  contextLines: readonly string[];
  aliases?: readonly string[];
}): string {
  const { oldWhat, newWhat = "", quote, evidenceText = "", ledger, contextLines, aliases = [] } = params;
  const allLines = [...contextLines, ...(quote ? [quote] : [])];
  const merged = mergeDivisionLedgers(ledger, inferDivisionLedgerFromChat(allLines, aliases, oldWhat));
  const oldAll = extractAllDivisionSlots(oldWhat);
  const oldNumbered = extractNumberedDivisionSlots(oldWhat);
  const newAll = newWhat ? extractAllDivisionSlots(newWhat) : new Set<string>();

  if (quote && isPeerFirstPersonCommitment(quote)) {
    const qSlots = extractAllDivisionSlots(quote);
    if (HANDOFF_DOWNSTREAM_RE.test(quote)) qSlots.add("role:format");
    const checkSlots = qSlots.size ? qSlots : new Set(["role:format"]);
    if (!hasOwnerAcceptedReassignment(checkSlots, allLines, aliases)) {
      return `引用句为群友第一人称安排（${[...checkSlots].map(slotDisplayLabel).join("/")}），未经主人同意接受禁止改派或改期`;
    }
  }

  if (newWhat) {
    const forbiddenAdded = new Set<string>();
    for (const s of newAll) {
      if (oldAll.has(s)) continue;
      if (merged.peerSlots.has(s)) {
        forbiddenAdded.add(s);
      } else if (oldNumbered.size > 0 && (s.startsWith("part:") || s.startsWith("mod:")) && !oldNumbered.has(s)) {
        forbiddenAdded.add(s);
      }
    }
    if (/(?:待整合格式|整合格式|待汇总排版|格式整理)/.test(newWhat) && !/(?:整合格式|格式整理|排版)/.test(oldWhat)) {
      if (merged.peerSlots.has("role:format") || (quote && !isOwnLine(quote) && isPeerFirstPersonCommitment(quote))) {
        forbiddenAdded.add("role:format");
      }
    }
    if (forbiddenAdded.size && !hasOwnerAcceptedReassignment(forbiddenAdded, allLines, aliases)) {
      return `新标题企图混入他人分工（${[...forbiddenAdded].map(slotDisplayLabel).join("/")}），未经主人同意接受禁止改派`;
    }
  }

  const ownerNumbered = new Set([...merged.ownerSlots].filter((s) => s.startsWith("part:") || s.startsWith("mod:")));
  if (ownerNumbered.size > 0) {
    const evBlob = `${evidenceText} ${quote}`;
    if (!ALL_HANDS_DIVISION_RE.test(evBlob)) {
      const evNumbered = extractNumberedDivisionSlots(evBlob);
      const foreignParts = new Set([...evNumbered].filter((s) => !ownerNumbered.has(s)));
      const mentionsOwnerPart = [...evNumbered].some((s) => ownerNumbered.has(s));
      if (foreignParts.size > 0 && !mentionsOwnerPart && !hasOwnerAcceptedReassignment(foreignParts, allLines, aliases)) {
        return `证据属于他人负责的 ${[...foreignParts].map(slotDisplayLabel).join("/")}（主人负责 ${[...ownerNumbered].map(slotDisplayLabel).join("/")}），禁止跨部分混改`;
      }
    }
  }

  return "";
}
