import { fileIndexReady, searchFiles, type FileRow } from "./fileIndex";
import { privacyOn } from "./privacy";
import { appDayKey } from "./timezone";
import { cleanMaterial } from "./wechat/mediaSense";

export interface CreationTaskSpec {
  isCreation: boolean;
  preferredExts: string[];
  keywords: string[];
  explicitTemplateHint: boolean;
}

const CREATION_VERB_RE = /写|做|起草|生成|整理|制作|排版|汇总|输出|仿照|参考|照着|编一份|出一份|帮我弄一份|准备一份/;
const DELIVERABLE_NOUN_RE = /报告|ppt|pptx|幻灯片|演示文稿|文档|word|docx|方案|总结|纪要|表格|excel|xlsx|简历|论文|综述|周报|月报|讲义|提纲|汇报|草稿|策划|申请书|计划书|说明书|模板|范例|示例/i;
const EXPLICIT_TEMPLATE_RE = /模板|范例|示例|样板|照.{0,12}(?:格式|风格|样子)|参考.{0,12}(?:上次|之前|以前|旧)/;

const DOC_EXTS = ["docx", "doc", "pdf", "md", "txt", "wps"];
const PPT_EXTS = ["pptx", "ppt", "pdf"];
const SHEET_EXTS = ["xlsx", "xls", "csv"];
const ALL_TEMPLATE_EXTS = new Set([...DOC_EXTS, ...PPT_EXTS, ...SHEET_EXTS]);

const SKIP_PATH_RE = /(?:^|[\\/])(?:node_modules|\.git|partita-备份|partita-备份|__pycache__|dist|build)(?:[\\/]|$)/i;
const SKIP_NAME_RE = /^~\$|\.tmp$|\.bak$/i;
const TEMPLATE_NAME_BONUS_RE = /模板|范例|示例|样板|格式|标准|定稿|终稿|final/i;

const STOP_WORDS = new Set([
  "帮我", "帮忙", "麻烦", "一下", "一份", "一个", "这个", "那个", "之前", "以前", "上次", "类似",
  "参考", "模板", "示例", "范例", "格式", "风格", "内容", "文件", "文档", "材料", "东西", "今天",
  "明天", "下午", "上午", "晚上", "周三", "周四", "周五", "下周", "需要", "可以", "做好", "写好",
  "整理", "制作", "生成", "起草", "输出", "做成", "写成", "弄成", "照着", "仿照",
]);

export function detectCreationTask(rawText: string): CreationTaskSpec {
  const text = String(rawText || "").trim();
  if (!text) return { isCreation: false, preferredExts: [], keywords: [], explicitTemplateHint: false };

  const explicitTemplateHint = EXPLICIT_TEMPLATE_RE.test(text);
  const isCreation = explicitTemplateHint || (CREATION_VERB_RE.test(text) && DELIVERABLE_NOUN_RE.test(text));
  if (!isCreation) {
    return { isCreation: false, preferredExts: [], keywords: [], explicitTemplateHint: false };
  }

  const lower = text.toLowerCase();
  const preferredExts: string[] = [];
  if (/ppt|幻灯片|演示文稿/.test(lower)) preferredExts.push(...PPT_EXTS);
  if (/excel|xlsx|csv|表格|清单|台账|统计表/.test(lower)) preferredExts.push(...SHEET_EXTS);
  if (/word|docx|报告|方案|总结|纪要|论文|综述|周报|月报|讲义|计划书|申请书|简历|文档|策划/.test(lower)) {
    preferredExts.push(...DOC_EXTS);
  }
  const exts = preferredExts.length ? [...new Set(preferredExts)] : ["docx", "pptx", "xlsx", "pdf", "md"];

  const kws = new Set<string>();
  for (const m of text.matchAll(/[「『“"《]([^」』”"》]{2,18})[」』”"》]/g)) {
    const t = m[1].trim();
    if (t.length >= 2 && !STOP_WORDS.has(t)) kws.add(t);
  }
  for (const m of text.matchAll(/实验报告|调研报告|研究报告|开题报告|结题报告|汇报|综述|周报|月报|总结|纪要|方案|策划|简历|讲义|提纲|申请书|计划书|分析报告|评估报告|合同|报价单/g)) {
    kws.add(m[0]);
  }
  for (const m of text.matchAll(/[A-Za-z][A-Za-z0-9_-]{2,14}/g)) {
    const tok = m[0].toLowerCase();
    if (!["ppt", "pptx", "doc", "docx", "xls", "xlsx", "pdf", "word", "excel", "txt", "md"].includes(tok)) {
      kws.add(m[0]);
    }
  }
  const zhRuns = text.match(/[\u4e00-\u9fff]{2,8}/g) ?? [];
  for (const r of zhRuns) {
    if (r.length <= 4 && !STOP_WORDS.has(r)) kws.add(r);
    else if (r.length > 4) {
      for (const piece of [r.slice(0, 2), r.slice(2, 4), r.slice(-2)]) {
        if (piece.length >= 2 && !STOP_WORDS.has(piece)) kws.add(piece);
      }
    }
  }

  return {
    isCreation: true,
    preferredExts: exts,
    keywords: [...kws].slice(0, 8),
    explicitTemplateHint,
  };
}

export function rankTemplateCandidates(
  candidates: readonly FileRow[],
  spec: CreationTaskSpec,
  now = Date.now(),
  limit = 3,
): FileRow[] {
  if (!candidates.length || !spec.isCreation) return [];
  const prefSet = new Set(spec.preferredExts.map((e) => e.toLowerCase()));
  const seenPath = new Set<string>();
  const scored: Array<{ row: FileRow; score: number }> = [];

  for (const row of candidates) {
    if (!row?.path || !row?.name) continue;
    const key = row.path.toLowerCase();
    if (seenPath.has(key)) continue;
    seenPath.add(key);

    const ext = (row.ext || "").toLowerCase().replace(/^\./, "");
    if (!ALL_TEMPLATE_EXTS.has(ext)) continue;
    if (SKIP_PATH_RE.test(row.path) || SKIP_NAME_RE.test(row.name)) continue;

    const nameLower = row.name.toLowerCase();
    const bodyLower = (row.content?.body || "").toLowerCase();
    let kwHits = 0;
    let score = 0;

    if (prefSet.has(ext)) score += 3.0;
    else score += 0.5;

    if (TEMPLATE_NAME_BONUS_RE.test(row.name)) score += 2.2;

    for (const kw of spec.keywords) {
      const k = kw.toLowerCase();
      if (nameLower.includes(k)) {
        score += 2.8;
        kwHits += 1;
      } else if (bodyLower && bodyLower.includes(k)) {
        score += 1.2;
        kwHits += 1;
      }
    }

    if (kwHits === 0 && !prefSet.has(ext)) continue;
    if (kwHits === 0 && !spec.explicitTemplateHint && !TEMPLATE_NAME_BONUS_RE.test(row.name)) continue;

    const ageDays = Math.max(0, (now - Math.max(row.mtime || 0, row.openedAt || 0)) / 86_400_000);
    if (ageDays <= 30) score += 1.4;
    else if (ageDays <= 180) score += 0.7;

    if (row.content?.body) score += 0.6;
    scored.push({ row, score });
  }

  scored.sort((a, b) => b.score - a.score || (b.row.mtime || 0) - (a.row.mtime || 0));
  return scored.slice(0, Math.max(1, limit)).map((s) => s.row);
}

export function formatTemplateReferenceBlock(rows: readonly FileRow[]): string {
  if (!rows.length) return "";
  const lines = rows.map((r, i) => {
    const day = r.mtime ? appDayKey(r.mtime) : "";
    const snippet = r.content?.body ? cleanMaterial(r.content.body, 110) : "";
    return [
      `${i + 1}. ${r.name}${day ? `（改于 ${day}）` : ""}`,
      `   路径：${r.path}`,
      ...(snippet ? [`   参考开头：「${snippet}」`] : []),
    ].join("\n");
  });
  return [
    "【可供参考的历史同类成品 / 模板（系统从本机文件索引自动检出，只读参考）】",
    ...lines,
    "★ 动笔前可挑最贴合的 1 份读取其版式结构、标题层级、字体配色与写作风格作为示例模板；",
    "  但正文事实、数据、日期与对象必须严格以本次新材料为准，严禁照抄旧文件里的过时信息，也严禁修改原参考文件。",
  ].join("\n");
}

export function findTemplateFiles(
  taskText: string,
  deps?: {
    search?: (q: string, limit?: number) => FileRow[];
    privacy?: boolean;
    ready?: boolean;
    now?: number;
    limit?: number;
  },
): FileRow[] {
  const isPriv = deps?.privacy ?? privacyOn();
  const isReady = deps?.ready ?? fileIndexReady();
  if (isPriv || !isReady) return [];

  const spec = detectCreationTask(taskText);
  if (!spec.isCreation) return [];

  const runSearch = deps?.search ?? searchFiles;
  const pool: FileRow[] = [];

  const queries: string[] = [];
  if (spec.keywords.length >= 2) queries.push(`${spec.keywords[0]} ${spec.keywords[1]}`);
  for (const kw of spec.keywords.slice(0, 4)) queries.push(kw);
  if (spec.explicitTemplateHint) queries.push("模板");

  for (const q of [...new Set(queries)]) {
    try {
      pool.push(...runSearch(q, 5));
    } catch {  }
  }

  if (pool.length < 3) {
    try {
      pool.push(...runSearch("最近", 18));
    } catch {  }
  }

  return rankTemplateCandidates(pool, spec, deps?.now ?? Date.now(), deps?.limit ?? 3);
}

export function templateReferenceBlock(
  taskText: string,
  deps?: {
    search?: (q: string, limit?: number) => FileRow[];
    privacy?: boolean;
    ready?: boolean;
    now?: number;
  },
): string {
  const picked = findTemplateFiles(taskText, { ...deps, limit: 3 });
  return formatTemplateReferenceBlock(picked);
}
