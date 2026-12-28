import fs from "node:fs";
import path from "node:path";
import { searchFiles } from "./fileIndex";
import { isExecutable } from "./filePolicy";
import { privacyOn } from "./privacy";
import { searchRanaKnowledge, type RanaKnowledgeRecord } from "./ranaKnowledge";
import { formatEntityDisambiguation } from "./memory/entityGraph";
import { SOURCES_DIR_NAME, SOURCES_INDEX_NAME } from "./appTasks/folder";

export interface WorkRanaRef {
  title: string;
  kind: "video" | "article" | "digest";
  platform: string;
  author: string;
  url: string;
  summary: string;
  takeaways: string[];
  topics: string[];
  score: number;
}

export interface WorkLocalFileRef {
  path: string;
  name: string;
  dir: string;
  ext: string;
  mtime: number;
  snippet: string;
}

export interface WorkKnowledgeBundle {
  rana: WorkRanaRef[];
  files: WorkLocalFileRef[];
  entityHint?: string;
}

export const WORK_KNOWLEDGE_FILE = "收藏与参考知识.md";

const STOP_VERBS_RE =
  /(?:帮我|请帮我|麻烦|顺便|先帮我|把这[个件份]|把那个|关于|有关|针对|一下|一份|一个|一篇|做个|做一个|写个|写一份|整理|总结|汇总|调研|分析|起草|生成|制作|准备|修改|完善|汇报|方案|报告|文档|材料|任务|事情|今天|明天|下周|本周)/g;

const NOISE_PATH_RE = /(?:^|[\\/])(?:\.git|node_modules|\.partita-tmp|__pycache__|\.venv|dist|build|cache)(?:[\\/]|$)/i;

const GENERIC_TOKENS = new Set([
  "ppt", "pptx", "docx", "xlsx", "pdf", "md", "txt", "doc", "xls",
  "代码", "文件", "资料", "内容", "东西", "问题", "项目", "作业", "课程",
]);

export function extractWorkKeywords(query: string): string[] {
  const cleaned = String(query || "")
    .replace(/[《》「」【】（）()""''：:；;，,。！？!?/\\|]+/g, " ")
    .replace(STOP_VERBS_RE, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return [];
  const rawParts = cleaned.split(" ").filter(Boolean);
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (tok: string) => {
    const t = tok.trim();
    const low = t.toLowerCase();
    if (t.length < 2 || t.length > 24 || GENERIC_TOKENS.has(low) || seen.has(low)) return;
    seen.add(low);
    out.push(t);
  };
  for (const part of rawParts) {
    const enMatches = part.match(/[A-Za-z][A-Za-z0-9_+-]{1,20}/g) ?? [];
    for (const m of enMatches) push(m);
    const zhMatches = part.match(/[\u4e00-\u9fff]{2,14}/g) ?? [];
    for (const m of zhMatches) push(m);
  }
  return out.slice(0, 6);
}

export interface CollectWorkKnowledgeOpts {
  excludePaths?: readonly string[];
  maxRana?: number;
  maxFiles?: number;
  ranaSearch?: (q: string, limit: number) => Array<{ record: RanaKnowledgeRecord; score: number }>;
  fileSearch?: (q: string, limit: number) => Array<{
    path: string;
    name: string;
    dir: string;
    ext: string;
    mtime: number;
    content?: { body?: string } | null;
  }>;
}

export function collectWorkKnowledge(query: string, opts: CollectWorkKnowledgeOpts = {}): WorkKnowledgeBundle {
  if (privacyOn() || process.env.PARTITA_WORK_KNOWLEDGE === "0") {
    return { rana: [], files: [] };
  }
  const q = String(query || "").trim();
  if (q.length < 2) return { rana: [], files: [] };

  const maxRana = opts.maxRana ?? 3;
  const maxFiles = opts.maxFiles ?? 4;
  const exclude = new Set((opts.excludePaths ?? []).map((p) => path.resolve(p).toLowerCase()));

  const rana: WorkRanaRef[] = [];
  try {
    const hits = opts.ranaSearch
      ? opts.ranaSearch(q, maxRana)
      : searchRanaKnowledge(q, null, { limit: maxRana });
    for (const h of hits.slice(0, maxRana)) {
      const r = h.record;
      rana.push({
        title: r.title,
        kind: r.kind,
        platform: r.platform,
        author: r.author,
        url: r.url,
        summary: r.summary,
        takeaways: [...r.takeaways].slice(0, 3),
        topics: [...r.topics].slice(0, 4),
        score: h.score,
      });
    }
  } catch {  }

  const files: WorkLocalFileRef[] = [];
  try {
    const searchFn = opts.fileSearch ?? ((kw: string, lim: number) => searchFiles(kw, lim));
    const kws = extractWorkKeywords(q);
    const probes: string[] = [];
    if (kws.length >= 2) probes.push(kws.slice(0, 2).join(" "));
    for (const k of kws.slice(0, 3)) probes.push(k);

    const seenPaths = new Set<string>(exclude);
    for (const probe of probes) {
      if (files.length >= maxFiles) break;
      const rows = searchFn(probe, maxFiles + 2);
      for (const row of rows) {
        if (files.length >= maxFiles) break;
        if (!row?.path || isExecutable(row.path) || NOISE_PATH_RE.test(row.path)) continue;
        const norm = path.resolve(row.path).toLowerCase();
        if (seenPaths.has(norm)) continue;
        seenPaths.add(norm);
        const body = String(row.content?.body ?? "").replace(/\s+/g, " ").trim().slice(0, 140);
        files.push({
          path: row.path,
          name: row.name || path.basename(row.path),
          dir: row.dir || path.dirname(row.path),
          ext: row.ext || path.extname(row.path).replace(/^\./, ""),
          mtime: Number(row.mtime) || 0,
          snippet: body,
        });
      }
    }
  } catch {  }

  let entityHint = "";
  try { entityHint = formatEntityDisambiguation(q); } catch {  }

  return { rana, files, ...(entityHint ? { entityHint } : {}) };
}

export function hasWorkKnowledge(bundle: WorkKnowledgeBundle): boolean {
  return bundle.rana.length > 0 || bundle.files.length > 0 || Boolean(bundle.entityHint);
}

export function formatWorkKnowledgeForDsh(bundle: WorkKnowledgeBundle): string {
  if (!hasWorkKnowledge(bundle)) return "";
  const lines: string[] = [
    "【主人收藏与本机参考资料（来自 Rana 收藏库、本地文件索引与实体图谱；仅作背景参考与已有底稿线索，以主人原话和当前要求为准）】",
  ];
  if (bundle.entityHint) {
    lines.push(`· [实体关联防串台] ${bundle.entityHint}`);
  }
  for (const r of bundle.rana) {
    const tag = r.kind === "video" ? "收藏视频" : r.kind === "digest" ? "专题日报" : "收藏文章";
    const meta = [r.platform, r.author].filter(Boolean).join("·");
    const core = r.takeaways[0] || r.summary;
    lines.push(`· [${tag}${meta ? `/${meta}` : ""}] 《${r.title.slice(0, 48)}》：${core.slice(0, 120)}${r.url ? `（${r.url}）` : ""}`);
  }
  for (const f of bundle.files) {
    lines.push(`· [本机相关文件] ${f.path}${f.snippet ? `（摘要：${f.snippet.slice(0, 72)}）` : ""}`);
  }
  return lines.join("\n");
}

export function buildKnowledgeBriefLines(bundle: WorkKnowledgeBundle): string[] {
  if (!hasWorkKnowledge(bundle)) return [];
  const lines: string[] = [];
  if (bundle.entityHint) {
    lines.push(`[实体关联防串台] ${bundle.entityHint}`);
  }
  for (const r of bundle.rana) {
    const tag = r.kind === "video" ? "Rana视频" : r.kind === "digest" ? "Rana日报" : "Rana文章";
    const point = (r.takeaways[0] || r.summary).slice(0, 90);
    lines.push(`[${tag}] 《${r.title.slice(0, 50)}》：${point}`);
  }
  for (const f of bundle.files) {
    lines.push(`[本机索引] \`${f.path}\`${f.snippet ? ` — ${f.snippet.slice(0, 60)}` : ""}`);
  }
  return lines;
}

export function renderWorkKnowledgeMd(query: string, bundle: WorkKnowledgeBundle): string {
  const sections: string[] = [
    "# 收藏与参考知识（桌宠自动从 Rana 知识库与本机文件索引检索）",
    "",
    `- 检索主题：${query.trim().slice(0, 120)}`,
    "- 使用说明：以下资料来自主人平时收藏的视频/文章沉淀与电脑历史文件索引，可作为背景参考、框架灵感或已有底稿线索；正式产出中若引用数字或结论，务必核对原出处并标明来源。",
    "",
  ];
  if (bundle.rana.length) {
    sections.push("## 一、Rana 收藏库同主题知识沉淀", "");
    for (let i = 0; i < bundle.rana.length; i++) {
      const r = bundle.rana[i];
      const kindLabel = r.kind === "video" ? "视频" : r.kind === "digest" ? "专题日报" : "文章";
      sections.push(`### ${i + 1}. 《${r.title}》（${kindLabel}${r.platform ? ` · ${r.platform}` : ""}${r.author ? ` · ${r.author}` : ""}）`);
      if (r.url) sections.push(`- 链接：${r.url}`);
      if (r.topics.length) sections.push(`- 主题标签：${r.topics.join("、")}`);
      if (r.summary) sections.push(`- 摘要：${r.summary}`);
      if (r.takeaways.length) {
        sections.push("- 核心要点：");
        for (const t of r.takeaways) sections.push(`  - ${t}`);
      }
      sections.push("");
    }
  }
  if (bundle.files.length) {
    sections.push("## 二、本机文件索引同主题参考（只读，原文件不动）", "");
    for (const f of bundle.files) {
      sections.push(`- \`${f.path}\`${f.snippet ? `\n  - 内容摘录：${f.snippet}` : ""}`);
    }
    sections.push("");
  }
  return sections.join("\n");
}

export function stageWorkKnowledgeIntoFolder(
  folder: string,
  query: string,
  bundle: WorkKnowledgeBundle,
): string | null {
  if (!hasWorkKnowledge(bundle)) return null;
  const srcDir = path.join(folder, SOURCES_DIR_NAME);
  const outPath = path.join(srcDir, WORK_KNOWLEDGE_FILE);
  try {
    fs.mkdirSync(srcDir, { recursive: true });
    fs.writeFileSync(outPath, renderWorkKnowledgeMd(query, bundle), "utf8");
    const idxPath = path.join(srcDir, SOURCES_INDEX_NAME);
    if (fs.existsSync(idxPath)) {
      const line = `- ${WORK_KNOWLEDGE_FILE} —— 桌宠从 Rana 收藏库（${bundle.rana.length} 条）与本机文件索引（${bundle.files.length} 份）自动匹配的同主题参考资料 —— 背景参考与底稿线索`;
      const cur = fs.readFileSync(idxPath, "utf8");
      if (!cur.includes(WORK_KNOWLEDGE_FILE)) {
        const next = cur
          .replace("（还没有）\n", "")
          .replace("## 文件\n\n", `## 文件\n\n${line}\n`);
        fs.writeFileSync(idxPath, next, "utf8");
      }
    }
    return outPath;
  } catch {
    return null;
  }
}
