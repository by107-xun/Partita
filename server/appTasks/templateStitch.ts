import { createHash } from "node:crypto";
import { listObserved, observedReady, type ObservedItem } from "../observed/store";
import { sharesWords } from "../judge/listenJudge";
import { privacyOn } from "../privacy";
import { appMdHm } from "../timezone";

export interface TemplateShotInput {
  id?: number | string;
  channel: string;
  statement: string;
  fromMs: number;
  groupId?: string;
  sourceLabel?: string;
  localOnly?: boolean;
}

export interface ParsedTemplateShot {
  id: string;
  channel: string;
  atMs: number;
  desc: string;
  docTitle: string;
  docKey: string;
  pageNum: number | null;
  pageTotal: number | null;
  body: string;
  sourceLabel: string;
  templateScore: number;
}

export interface StitchedTemplatePage {
  order: number;
  pageNum: number | null;
  atMs: number;
  desc: string;
  body: string;
  sourceLabel: string;
}

export interface StitchedTemplatePack {
  id: string;
  title: string;
  docKey: string;
  pageCount: number;
  expectedTotal: number | null;
  missingPages: number[];
  fromMs: number;
  toMs: number;
  channels: string[];
  pages: StitchedTemplatePage[];
  markdown: string;
}

const DEFAULT_LOOKBACK_MS = 72 * 3_600_000;
const SESSION_GAP_MS = 25 * 60_000;
const MAX_PACK_PAGES = 40;
const MAX_PAGE_BODY_CHARS = 1800;

const CHAT_OR_RECEIPT_DESC_RE =
  /微信(?:聊天|群聊|对话)|聊天记录|群聊界面|好友列表|朋友圈|支付成功|账单详情|快递单|物流详情|取件码|外卖订单|银行卡|身份证|密码/;
const TEMPLATE_HINT_RE =
  /模板|范本|样稿|样式|格式要求|版式|PPT|幻灯片|演示文稿|课件|讲义|汇报|答辩|报告|计划书|申请书|论文|文档|Word|WPS|PDF|封面|目录|大纲|提纲|致谢|参考文献|页眉|页脚/i;
const STRUCTURAL_LINE_RE =
  /^(?:[一二三四五六七八九十]+[、.．]|第[一二三四五六七八九十\d]+[章节部分条]|[（(][一二三四五六七八九十\d]+[）)]|\d{1,2}[.、)]\s*\S|•|·|- )/;
const STATUS_BAR_NOISE_RE =
  /^(?:<|‹|«|×|✕|返回|关闭|完成|编辑|分享|保存|更多|收藏|下载|转发|全屏|[\d.]+\s*[KMG]?B\/s|\d{1,2}[:：]\d{2}|[45]G|Wi-?Fi|\d{1,3}%|\d{1,2}月\d{1,2}日)$/i;
const DATE_OR_RATIO_BEFORE_RE = /(?:20\d{2}|19\d{2}|年|月|日|得分|满分|成绩|进度|折扣|折|命中率|正确率|%|百分比)\s*$/;
const DOC_EXT_RE = /([^\n\\/:*?"<>|「」『』]{2,60})\.(pptx?|docx?|pdf|xlsx?)/i;

function normalizeKey(s: string): string {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
}

function stripGenericDocWords(s: string): string {
  return normalizeKey(
    s.replace(
      /模板|范本|样式|样稿|文档|文件|截图|照片|图片|页面|演示文稿|幻灯片|课件|资料|第\d+页|共\d+页|pptx?|docx?|pdf|xlsx?|wps|word/gi,
      "",
    ),
  );
}

function unpackStatement(statement: string): { desc: string; ocrText: string; isImageLike: boolean } {
  const raw = String(statement || "").trim();
  if (!raw) return { desc: "", ocrText: "", isImageLike: false };
  if (/私密内容，图上的字没存/.test(raw)) return { desc: "", ocrText: "", isImageLike: false };

  const withoutVoice = raw.split("｜拍摄前后语音：")[0].trim();
  const imgMatch = /^(?:截图|照片|图片|屏幕截图|发了图片)[：:]\s*([\s\S]+)$/.exec(withoutVoice);
  const textMatch = /图上的字[：:]\s*[「「『"]([\s\S]+?)[」』"]\s*(?:（[^）]{0,40}）)?$/.exec(withoutVoice);
  if (imgMatch || textMatch) {
    const body = imgMatch ? imgMatch[1] : withoutVoice;
    const desc = textMatch
      ? body.slice(0, Math.max(0, body.indexOf("图上的字"))).replace(/[。.\s]+$/, "").trim()
      : body.replace(/[。.\s]+$/, "").trim();
    const ocrText = textMatch ? textMatch[1].trim() : "";
    return { desc, ocrText, isImageLike: true };
  }
  return { desc: "", ocrText: "", isImageLike: false };
}

export function extractPageMarker(text: string): { num: number; total: number | null } | null {
  const lines = text
    .normalize("NFKC")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  const fullHits: { num: number; total: number }[] = [];
  const partialHits: number[] = [];

  for (const line of lines) {
    const explicit =
      /(?:^|[\s|·\-—(（\[【])(?:第\s*|页码\s*[:：]?\s*|page\s*|p\.?\s*)(\d{1,3})\s*(?:页\s*[,，·/]?\s*共\s*|页?\s*\/\s*共?\s*|\s+of\s+)(\d{1,3})\s*页?(?:$|[\s|·\-—)）\]】])/i.exec(
        line,
      );
    if (explicit) {
      const num = Number(explicit[1]);
      const total = Number(explicit[2]);
      if (num >= 1 && num <= total && total >= 2 && total <= MAX_PACK_PAGES) {
        fullHits.push({ num, total });
        continue;
      }
    }

    const bareRe = /(?:^|[\s|·\-—(（\[【])(\d{1,2})\s*\/\s*(\d{1,2})(?:$|[\s|·\-—)）\]】])/g;
    let m: RegExpExecArray | null;
    while ((m = bareRe.exec(line)) !== null) {
      const num = Number(m[1]);
      const total = Number(m[2]);
      if (num < 1 || num > total || total < 2 || total > MAX_PACK_PAGES) continue;
      const before = line.slice(0, m.index);
      if (DATE_OR_RATIO_BEFORE_RE.test(before)) continue;
      const isShort = line.length <= 32;
      const atEdge = m.index <= 2 || m.index + m[0].length >= line.length - 2;
      const looksLikeMonthDay = num <= 12 && total >= 28 && total <= 31 && !/页|slide|ppt|模板|范本|共/i.test(line);
      if ((isShort || atEdge) && !looksLikeMonthDay) {
        fullHits.push({ num, total });
      }
    }

    const single = /^(?:第\s*(\d{1,2})\s*页|page\s*(\d{1,2})|p\.?\s*(\d{1,2}))$/i.exec(line);
    if (single) {
      const num = Number(single[1] || single[2] || single[3]);
      if (num >= 1 && num <= MAX_PACK_PAGES) partialHits.push(num);
    }
  }

  if (fullHits.length) {
    const uniq = [...new Set(fullHits.map((h) => `${h.num}/${h.total}`))];
    if (uniq.length === 1) return fullHits[0];
    return fullHits[fullHits.length - 1];
  }
  if (partialHits.length === 1) return { num: partialHits[0], total: null };
  return null;
}

function extractDocTitle(lines: readonly string[], desc: string): string {
  for (const l of lines.slice(0, 8)) {
    const fm = DOC_EXT_RE.exec(l);
    if (fm?.[1]) return fm[1].trim().slice(0, 48);
  }
  const descFile = DOC_EXT_RE.exec(desc);
  if (descFile?.[1]) return descFile[1].trim().slice(0, 48);

  for (const l of lines.slice(0, 5)) {
    if (l.length >= 4 && l.length <= 44 && /模板|范本|样式|样稿|汇报|答辩|计划书|申请书|报告|论文|课件|讲义|方案/.test(l)) {
      return l.replace(/\s*\d{1,2}\s*\/\s*\d{1,2}\s*$/, "").trim();
    }
  }

  const quoted = /[《「『]([^》」』]{3,40})[》」』]/.exec(desc);
  if (quoted?.[1]) return quoted[1].trim();

  const firstGood = lines.slice(0, 3).find(
    (l) => l.length >= 4 && l.length <= 36 && !/^\d+\s*\/\s*\d+$/.test(l) && !/^第\s*\d+\s*页/.test(l),
  );
  return firstGood ? firstGood.trim() : "";
}

function cleanShotLines(ocrText: string): string[] {
  const rawLines = ocrText
    .normalize("NFKC")
    .split(/\r?\n|\s+\/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const out: string[] = [];
  for (const line of rawLines) {
    if (line.length < 2) continue;
    if (STATUS_BAR_NOISE_RE.test(line)) continue;
    if (/^[\d\s:：.\-%]+$/.test(line)) continue;
    out.push(line);
  }
  return out;
}

export function parseTemplatePageShot(item: TemplateShotInput): ParsedTemplateShot | null {
  if (item.localOnly) return null;
  if (!["phone", "screen", "chat"].includes(item.channel)) return null;

  const { desc, ocrText, isImageLike } = unpackStatement(item.statement);
  if (!isImageLike) return null;
  if (CHAT_OR_RECEIPT_DESC_RE.test(desc)) return null;
  if (CHAT_OR_RECEIPT_DESC_RE.test(ocrText.slice(0, 120))) return null;

  const lines = cleanShotLines(ocrText);
  if (lines.length === 0 && !TEMPLATE_HINT_RE.test(desc)) return null;
  const joined = lines.join("\n");
  const marker = extractPageMarker(joined) ?? extractPageMarker(desc);

  let templateScore = 0;
  if (marker?.total) templateScore += 45;
  else if (marker?.num) templateScore += 25;
  if (TEMPLATE_HINT_RE.test(desc)) templateScore += 30;
  if (TEMPLATE_HINT_RE.test(joined.slice(0, 300))) templateScore += 25;
  if (DOC_EXT_RE.test(`${desc}\n${joined.slice(0, 260)}`)) templateScore += 30;
  const structuralCount = lines.filter((l) => STRUCTURAL_LINE_RE.test(l)).length;
  if (structuralCount >= 2) templateScore += 20;
  else if (structuralCount === 1) templateScore += 10;
  if (lines.length >= 4 && joined.length >= 40) templateScore += 10;

  if (templateScore < 40) return null;

  const docTitle = extractDocTitle(lines, desc);
  const docKey = stripGenericDocWords(docTitle) || normalizeKey(docTitle);

  return {
    id: String(item.id ?? `${item.channel}:${item.fromMs}`),
    channel: item.channel,
    atMs: item.fromMs,
    desc,
    docTitle,
    docKey,
    pageNum: marker?.num ?? null,
    pageTotal: marker?.total ?? null,
    body: joined.slice(0, MAX_PAGE_BODY_CHARS),
    sourceLabel: item.sourceLabel || (item.channel === "phone" ? "手机截图" : "屏幕截图"),
    templateScore,
  };
}

function textSimilarity(a: string, b: string): number {
  const na = normalizeKey(a);
  const nb = normalizeKey(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  if (na.length < 6 || nb.length < 6) return na === nb ? 1 : 0;
  const bigrams = (s: string): Set<string> => {
    const out = new Set<string>();
    for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
    return out;
  };
  const sa = bigrams(na);
  const sb = bigrams(nb);
  let inter = 0;
  for (const g of sa) if (sb.has(g)) inter++;
  return inter / Math.max(1, sa.size + sb.size - inter);
}

interface ShotCluster {
  shots: ParsedTemplateShot[];
  docKey: string;
  docTitle: string;
  expectedTotal: number | null;
  channel: string;
  minAt: number;
  maxAt: number;
}

function titlesCompatible(aKey: string, bKey: string, aTitle: string, bTitle: string): boolean {
  if (!aKey || !bKey) return false;
  if (aKey === bKey) return true;
  if (aKey.length >= 3 && bKey.length >= 3 && (aKey.includes(bKey) || bKey.includes(aKey))) return true;
  return aTitle.length >= 4 && bTitle.length >= 4 && sharesWords(aTitle, bTitle);
}

function canJoinCluster(cluster: ShotCluster, shot: ParsedTemplateShot): boolean {
  if (cluster.expectedTotal && shot.pageTotal && cluster.expectedTotal !== shot.pageTotal) {
    return false;
  }

  if (titlesCompatible(cluster.docKey, shot.docKey, cluster.docTitle, shot.docTitle)) {
    return true;
  }

  const gap = Math.min(Math.abs(shot.atMs - cluster.maxAt), Math.abs(shot.atMs - cluster.minAt));
  if (gap <= SESSION_GAP_MS && cluster.channel === shot.channel) {
    if (cluster.expectedTotal && shot.pageTotal && cluster.expectedTotal === shot.pageTotal) {
      return true;
    }
    const clusterNums = cluster.shots.map((s) => s.pageNum).filter((n): n is number => n !== null);
    if (shot.pageNum !== null && clusterNums.some((n) => Math.abs(n - shot.pageNum!) <= 2)) {
      return true;
    }
    const bothHaveDistinctFilenames =
      DOC_EXT_RE.test(cluster.docTitle) && DOC_EXT_RE.test(shot.docTitle) && cluster.docKey !== shot.docKey;
    if (!bothHaveDistinctFilenames && cluster.shots[0].templateScore >= 50 && shot.templateScore >= 45) {
      return true;
    }
  }

  return false;
}

function pickBestTitle(shots: readonly ParsedTemplateShot[]): string {
  const sorted = [...shots].sort((a, b) => {
    const aIsFirst = a.pageNum === 1 ? 1 : 0;
    const bIsFirst = b.pageNum === 1 ? 1 : 0;
    if (aIsFirst !== bIsFirst) return bIsFirst - aIsFirst;
    const aHasExt = DOC_EXT_RE.test(a.docTitle) ? 1 : 0;
    const bHasExt = DOC_EXT_RE.test(b.docTitle) ? 1 : 0;
    if (aHasExt !== bHasExt) return bHasExt - aHasExt;
    const aHasHint = /模板|范本|样式|样稿|汇报|答辩|报告|论文|计划书|方案/.test(a.docTitle) ? 1 : 0;
    const bHasHint = /模板|范本|样式|样稿|汇报|答辩|报告|论文|计划书|方案/.test(b.docTitle) ? 1 : 0;
    if (aHasHint !== bHasHint) return bHasHint - aHasHint;
    return b.docTitle.length - a.docTitle.length;
  });
  return sorted.find((s) => s.docTitle)?.docTitle || "多页文档模板";
}

function buildPackMarkdown(pack: Omit<StitchedTemplatePack, "markdown">): string {
  const totalPart = pack.expectedTotal ? `（标称共 ${pack.expectedTotal} 页，已拼合 ${pack.pageCount} 页）` : `（已拼合 ${pack.pageCount} 页）`;
  const missingLine = pack.missingPages.length
    ? `- 缺失页码：第 ${pack.missingPages.join("、")} 页（未截取到，请勿自行编造缺失页内容）`
    : pack.expectedTotal
      ? "- 完整性：标称页码已全部收齐"
      : "- 完整性：按截屏顺序拼合（部分页面未识别出总页数）";

  const header = [
    `# 多页模板拼合：${pack.title}`,
    "",
    `- 页数统计：${pack.pageCount} 页 ${totalPart}`,
    missingLine,
    `- 截屏时段：${appMdHm(pack.fromMs)} ～ ${appMdHm(pack.toMs)}`,
    "- 使用规范：以下由多张截屏按页序自动拼合，仅用于参考版式结构、章节顺序、排版节奏与必填字段；严禁照搬模板内的示例数字或无关案例。",
    "",
  ].join("\n");

  const body = pack.pages
    .map((p) => {
      const title = p.pageNum ? `## 第 ${p.pageNum} 页` : `## 第 ${p.order} 张（未标页码）`;
      const descLine = p.desc ? `> 画面版式：${p.desc}` : "";
      const text = p.body || "（此页未提取到正文，仅保留版式描述）";
      return [title, descLine, text].filter(Boolean).join("\n");
    })
    .join("\n\n");

  return `${header}\n${body}\n`;
}

export function stitchTemplatePacks(
  items: readonly TemplateShotInput[],
  opts: { now?: number; lookbackMs?: number; minPages?: number } = {},
): StitchedTemplatePack[] {
  const now = opts.now ?? Date.now();
  const lookbackMs = opts.lookbackMs ?? DEFAULT_LOOKBACK_MS;
  const minPages = opts.minPages ?? 2;

  const parsed = items
    .filter((it) => it.fromMs > 0 && now - it.fromMs <= lookbackMs && it.fromMs <= now + 60_000)
    .map(parseTemplatePageShot)
    .filter((x): x is ParsedTemplateShot => x !== null)
    .sort((a, b) => a.atMs - b.atMs);

  const clusters: ShotCluster[] = [];
  for (const shot of parsed) {
    const target = clusters.find((c) => canJoinCluster(c, shot));
    if (target) {
      target.shots.push(shot);
      target.minAt = Math.min(target.minAt, shot.atMs);
      target.maxAt = Math.max(target.maxAt, shot.atMs);
      if (!target.expectedTotal && shot.pageTotal) target.expectedTotal = shot.pageTotal;
      if (!target.docKey && shot.docKey) {
        target.docKey = shot.docKey;
        target.docTitle = shot.docTitle;
      }
    } else {
      clusters.push({
        shots: [shot],
        docKey: shot.docKey,
        docTitle: shot.docTitle,
        expectedTotal: shot.pageTotal,
        channel: shot.channel,
        minAt: shot.atMs,
        maxAt: shot.atMs,
      });
    }
  }

  const packs: StitchedTemplatePack[] = [];
  for (const c of clusters) {
    const deduped: ParsedTemplateShot[] = [];
    for (const s of c.shots) {
      const dupIdx = deduped.findIndex((existing) => {
        if (s.pageNum !== null && existing.pageNum !== null && s.pageNum === existing.pageNum) return true;
        return textSimilarity(existing.body, s.body) >= 0.85;
      });
      if (dupIdx >= 0) {
        if (s.body.length > deduped[dupIdx].body.length) deduped[dupIdx] = s;
      } else {
        deduped.push(s);
      }
    }

    if (deduped.length < minPages) continue;

    const ordered = [...deduped]
      .sort((a, b) => {
        if (a.pageNum !== null && b.pageNum !== null && a.pageNum !== b.pageNum) {
          return a.pageNum - b.pageNum;
        }
        return a.atMs - b.atMs;
      })
      .slice(0, MAX_PACK_PAGES);

    const title = pickBestTitle(ordered);
    const docKey = stripGenericDocWords(title) || normalizeKey(title) || "template";
    const expectedTotal = c.expectedTotal && c.expectedTotal >= ordered.length ? c.expectedTotal : null;
    const presentNums = new Set(ordered.map((s) => s.pageNum).filter((n): n is number => n !== null));
    const missingPages = expectedTotal
      ? Array.from({ length: expectedTotal }, (_, i) => i + 1).filter((n) => !presentNums.has(n))
      : [];

    const pages: StitchedTemplatePage[] = ordered.map((s, idx) => ({
      order: idx + 1,
      pageNum: s.pageNum,
      atMs: s.atMs,
      desc: s.desc,
      body: s.body,
      sourceLabel: s.sourceLabel,
    }));

    const fromMs = Math.min(...ordered.map((s) => s.atMs));
    const toMs = Math.max(...ordered.map((s) => s.atMs));
    const channels = [...new Set(ordered.map((s) => s.channel))];
    const id = "tpl_" + createHash("sha1").update(`${docKey}:${fromMs}:${pages.length}`).digest("hex").slice(0, 10);

    const base: Omit<StitchedTemplatePack, "markdown"> = {
      id,
      title,
      docKey,
      pageCount: pages.length,
      expectedTotal,
      missingPages,
      fromMs,
      toMs,
      channels,
      pages,
    };
    packs.push({ ...base, markdown: buildPackMarkdown(base) });
  }

  return packs.sort((a, b) => b.toMs - a.toMs);
}

export function recentStitchedTemplatePacks(opts: { now?: number; lookbackMs?: number; limit?: number } = {}): StitchedTemplatePack[] {
  if (privacyOn() || !observedReady()) return [];
  try {
    const raw: ObservedItem[] = [
      ...listObserved({ channel: "phone", limit: 120 }),
      ...listObserved({ channel: "screen", limit: 60 }),
    ];
    const packs = stitchTemplatePacks(
      raw.map((o) => ({
        id: o.id,
        channel: o.channel,
        statement: o.statement,
        fromMs: o.fromMs,
        groupId: o.groupId,
        sourceLabel: o.sourceLabel,
        localOnly: o.localOnly,
      })),
      { now: opts.now, lookbackMs: opts.lookbackMs },
    );
    return packs.slice(0, opts.limit ?? 8);
  } catch {
    return [];
  }
}

const SLIDE_QUERY_RE = /ppt|幻灯片|演示文稿|答辩|汇报|述职|路演|讲稿/i;
const DOC_QUERY_RE = /word|docx|文档|报告|论文|开题|计划书|申请书|方案|总结|表格|作业/i;

export function matchTemplatePacksForTask(
  query: string,
  packs: readonly StitchedTemplatePack[],
  opts: { limit?: number; now?: number } = {},
): StitchedTemplatePack[] {
  const q = String(query || "").trim();
  if (!q || !packs.length) return [];
  const now = opts.now ?? Date.now();
  const qKey = stripGenericDocWords(q);
  const qWantsTemplate = /模板|范本|样式|样稿|格式|版式|照着|参考/.test(q);
  const qSlide = SLIDE_QUERY_RE.test(q);
  const qDoc = DOC_QUERY_RE.test(q);

  const scored: { pack: StitchedTemplatePack; score: number }[] = [];
  for (const pack of packs) {
    let score = 0;
    const packText = `${pack.title} ${pack.pages.slice(0, 3).map((p) => `${p.desc} ${p.body.slice(0, 140)}`).join(" ")}`;

    if (qKey.length >= 2 && pack.docKey.length >= 2 && (qKey.includes(pack.docKey) || pack.docKey.includes(qKey))) {
      score += 50;
    } else if (sharesWords(q, pack.title)) {
      score += 36;
    } else if (sharesWords(q, packText)) {
      score += 22;
    }

    if (qSlide && SLIDE_QUERY_RE.test(packText)) score += 18;
    if (qDoc && DOC_QUERY_RE.test(packText)) score += 14;

    if (qWantsTemplate && now - pack.toMs <= 24 * 3_600_000) score += 16;

    const hasTopic = score >= 22;
    const hasExplicitRecentType = qWantsTemplate && score >= 30;
    if (hasTopic || hasExplicitRecentType) {
      scored.push({ pack, score });
    }
  }

  return scored
    .sort((a, b) => b.score - a.score || b.pack.toMs - a.pack.toMs)
    .slice(0, opts.limit ?? 2)
    .map((x) => x.pack);
}

export function findMatchingTemplatePacks(
  query: string,
  opts: { limit?: number; now?: number; lookbackMs?: number } = {},
): StitchedTemplatePack[] {
  const packs = recentStitchedTemplatePacks({ now: opts.now, lookbackMs: opts.lookbackMs });
  return matchTemplatePacksForTask(query, packs, { limit: opts.limit, now: opts.now });
}
