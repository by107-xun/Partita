import { pageInfo } from "./questPages";

export interface OrganizedPageInput {
  pageIndex: number;
  blurScore: number;
  status: "ok" | "warn" | "retake";
  ocrText: string;
}

export interface WaitingAskRef {
  questId: string;
  askId: number;
  title: string;
  spec: string;
}

export interface FilteredDuplicatePage {
  pageIndex: number;
  keptPageIndex: number;
  similarity: number;
  reason: string;
}

export interface ScanDocumentGroup {
  groupIndex: number;
  title: string;
  askId?: number;
  questId?: string;
  pageIndices: number[];
  missingPages: number[];
  pdfFile?: string;
}

export interface ScanOrganizePlan {
  keptPageIndices: number[];
  filteredPages: FilteredDuplicatePage[];
  groups: ScanDocumentGroup[];
  warnings: string[];
  reviewSummary: string;
}

function cleanChars(s: string): string {
  return String(s ?? "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

function bigrams(s: string): Set<string> {
  const c = cleanChars(s);
  const out = new Set<string>();
  for (let i = 0; i + 1 < c.length; i++) out.add(c.slice(i, i + 2));
  return out;
}

export function ocrTextSimilarity(a: string, b: string): number {
  const ga = bigrams(a);
  const gb = bigrams(b);
  if (ga.size < 6 || gb.size < 6) return 0;
  let inter = 0;
  for (const g of ga) if (gb.has(g)) inter++;
  return (2 * inter) / (ga.size + gb.size);
}

export function extractPageMarker(ocrText: string): { num: number; total?: number } | null {
  const pi = pageInfo(ocrText);
  if (pi) return { num: pi.num, total: pi.total };
  const lines = String(ocrText ?? "").normalize("NFKC").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const edges = [...lines.slice(0, 2), ...lines.slice(-2)];
  for (const line of edges) {
    const m =
      /^(?:第\s*(\d{1,3})\s*页|page\s*(\d{1,3})|p\.?\s*(\d{1,3})|[-—–·\s]{1,4}(\d{1,3})[-—–·\s]{1,4})$/i.exec(line)
      || /^第\s*(\d{1,3})\s*页(?:\D|$)/.exec(line);
    const num = Number(m?.[1] || m?.[2] || m?.[3] || m?.[4] || 0);
    if (num >= 1 && num <= 200) return { num };
  }
  return null;
}

const DOC_TYPE_KEYWORDS: Record<string, RegExp> = {
  invoice: /发票|税号|价税合计|收据|票据|报销单|金额|开票日期/,
  sign: /签字|签名|盖章|确认表|审批表|承诺书|知情同意|手签/,
  idcard: /居民身份证|公民身份号码|身份证|护照|学生证|工作证/,
  contract: /合同|协议|甲方|乙方|条款|违约责任/,
  report: /检验报告|体检报告|成绩单|证明|汇总表|统计表/,
};

function scorePageAgainstAsk(ocrText: string, ask: WaitingAskRef): number {
  const gPage = bigrams(ocrText);
  const gAsk = bigrams(`${ask.spec} ${ask.title}`);
  let score = 0;
  for (const g of gAsk) if (gPage.has(g)) score += 1;
  for (const re of Object.values(DOC_TYPE_KEYWORDS)) {
    if (re.test(ask.spec) && re.test(ocrText)) score += 6;
  }
  return score;
}

function shortGroupTitle(spec: string, fallback: string): string {
  const cleaned = spec
    .replace(/^(?:请|麻烦|需要|补交|补充|提供|上传|拍一下|发一下)+/, "")
    .replace(/[（(][^）)]{1,40}[）)]/g, "")
    .trim();
  return (cleaned.slice(0, 22) || fallback).trim();
}

export function organizeScannedPages(
  pages: readonly OrganizedPageInput[],
  waitingAsks: readonly WaitingAskRef[],
  defaultTitle = "扫描材料",
  fallbackAsk?: { questId?: string; askId?: number },
): ScanOrganizePlan {
  const sortedByCapture = [...pages].sort((a, b) => a.pageIndex - b.pageIndex);
  const filteredPages: FilteredDuplicatePage[] = [];
  const kept: OrganizedPageInput[] = [];

  for (const cur of sortedByCapture) {
    const curMark = extractPageMarker(cur.ocrText);
    let dupIdx = -1;
    let dupSim = 0;
    for (let i = kept.length - 1; i >= 0; i--) {
      const prevMark = extractPageMarker(kept[i].ocrText);
      if (curMark && prevMark && curMark.num !== prevMark.num) continue;
      const sim = ocrTextSimilarity(kept[i].ocrText, cur.ocrText);
      if (sim >= 0.72) {
        dupIdx = i;
        dupSim = sim;
        break;
      }
    }
    if (dupIdx >= 0) {
      const prev = kept[dupIdx];
      const keepCur = cur.blurScore >= prev.blurScore - 3 && cur.status !== "retake";
      if (keepCur) {
        filteredPages.push({
          pageIndex: prev.pageIndex,
          keptPageIndex: cur.pageIndex,
          similarity: Math.round(dupSim * 100) / 100,
          reason: `与第 ${cur.pageIndex} 页高度重复（清晰度 ${prev.blurScore} < ${cur.blurScore}），已保留更清晰版本`,
        });
        kept[dupIdx] = cur;
      } else {
        filteredPages.push({
          pageIndex: cur.pageIndex,
          keptPageIndex: prev.pageIndex,
          similarity: Math.round(dupSim * 100) / 100,
          reason: `与第 ${prev.pageIndex} 页高度重复（清晰度 ${cur.blurScore} < ${prev.blurScore}），已保留更清晰版本`,
        });
      }
    } else {
      kept.push(cur);
    }
  }

  const groupBuckets = new Map<string, { title: string; askId?: number; questId?: string; pages: OrganizedPageInput[] }>();
  if (waitingAsks.length >= 2 && kept.length >= 2) {
    let lastAskKey = "";
    for (const p of kept) {
      let bestAsk: WaitingAskRef | null = null;
      let bestScore = 0;
      for (const a of waitingAsks) {
        const sc = scorePageAgainstAsk(p.ocrText, a);
        if (sc > bestScore) {
          bestScore = sc;
          bestAsk = a;
        }
      }
      const chosen = bestScore >= 3 && bestAsk
        ? bestAsk
        : (lastAskKey ? waitingAsks.find((a) => `ask:${a.askId}` === lastAskKey) ?? waitingAsks[0] : waitingAsks[0]);
      const key = `ask:${chosen.askId}`;
      lastAskKey = key;
      const bucket = groupBuckets.get(key) ?? {
        title: shortGroupTitle(chosen.spec, chosen.title),
        askId: chosen.askId,
        questId: chosen.questId,
        pages: [],
      };
      bucket.pages.push(p);
      groupBuckets.set(key, bucket);
    }
  } else {
    const singleAsk = waitingAsks[0];
    groupBuckets.set("single", {
      title: singleAsk ? shortGroupTitle(singleAsk.spec, defaultTitle) : defaultTitle,
      askId: singleAsk?.askId ?? fallbackAsk?.askId,
      questId: singleAsk?.questId ?? fallbackAsk?.questId,
      pages: [...kept],
    });
  }

  const warnings: string[] = [];
  const groups: ScanDocumentGroup[] = [];
  let gIdx = 1;
  for (const bucket of groupBuckets.values()) {
    if (!bucket.pages.length) continue;
    const annotated = bucket.pages.map((p) => ({ p, mark: extractPageMarker(p.ocrText) }));
    const numberedCount = annotated.filter((x) => x.mark !== null).length;
    if (numberedCount >= 2) {
      annotated.sort((a, b) => {
        if (a.mark && b.mark) return a.mark.num - b.mark.num;
        if (a.mark) return -1;
        if (b.mark) return 1;
        return a.p.pageIndex - b.p.pageIndex;
      });
    }
    const nums = annotated.map((x) => x.mark?.num).filter((n): n is number => typeof n === "number");
    const declaredTotal = annotated.map((x) => x.mark?.total).find((t): t is number => typeof t === "number" && t > 1);
    const maxNum = Math.max(declaredTotal ?? 0, ...(nums.length ? nums : [0]));
    const missingPages: number[] = [];
    if (nums.length >= 2 && maxNum > nums.length && maxNum <= 40) {
      const have = new Set(nums);
      for (let i = 1; i <= maxNum; i++) {
        if (!have.has(i)) missingPages.push(i);
      }
    }
    if (missingPages.length) {
      warnings.push(`《${bucket.title}》疑似缺第 ${missingPages.join("、")} 页`);
    }
    const retakeWarns = annotated.filter((x) => x.p.status === "retake").map((x) => x.p.pageIndex);
    if (retakeWarns.length) {
      warnings.push(`《${bucket.title}》第 ${retakeWarns.join("、")} 页偏糊/切角`);
    }
    groups.push({
      groupIndex: gIdx++,
      title: bucket.title,
      ...(bucket.askId ? { askId: bucket.askId } : {}),
      ...(bucket.questId ? { questId: bucket.questId } : {}),
      pageIndices: annotated.map((x) => x.p.pageIndex),
      missingPages,
    });
  }

  const groupStrs = groups.map(
    (g, i) => `①②③④⑤⑥⑦⑧⑨⑩`[i] + `《${g.title}.pdf》（${g.pageIndices.length} 页${g.missingPages.length ? `，疑似缺第 ${g.missingPages.join("、")} 页` : ""}）`,
  );
  const dedupNote = filteredPages.length ? `，已自动剔除 ${filteredPages.length} 张模糊/重复重拍` : "";
  const reviewSummary =
    `已整理 ${groups.length} 份材料：${groupStrs.join(" ")}${dedupNote}。` +
    (warnings.length ? `提醒：${warnings.join("；")}。` : "无缺页。");

  return {
    keptPageIndices: groups.flatMap((g) => g.pageIndices),
    filteredPages,
    groups,
    warnings,
    reviewSummary,
  };
}
