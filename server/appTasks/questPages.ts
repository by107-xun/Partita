import path from "node:path";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { memoryDb } from "../memory";
import { SOURCES_DIR_NAME } from "./folder";
import { safeQuestDir, storeQuestFile, type MaterialEvidence } from "./questFiles";
import { importOptionalPackage } from "../system/optionalModules";

type Page = { num: number; total: number; doc: string };
type Stored = Page & { name: string; text: string; hash: string };
type Target = { id: number; spec: string; title: string; folder: string; kind: MaterialEvidence["kind"] };
const clean = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const strip = (s: string) => clean(s.replace(/模板|文档|报告|截图|演示文稿|幻灯片|资料|文件|样式|格式|课件|word|pptx?|docx?|pdf/gi, ""));
const db = () => memoryDb()!;
export function initPageStore() {
  db().exec("CREATE TABLE IF NOT EXISTS quest_pages(ask INTEGER, doc TEXT, num INTEGER, total INTEGER, name TEXT, text TEXT, hash TEXT, PRIMARY KEY(ask,num), UNIQUE(ask,hash))");
}
export function pageInfo(text: string): Page | null {
  const lines = text.normalize("NFKC").split(/\n/).map(s => s.trim());
  const hits = lines.flatMap(line => {
    const m = /^(?:第\s*|页码\s*[:：]?\s*|page\s*|p\.?\s*)?(\d{1,3})\s*(?:页\s*[,，·/]?\s*共\s*|页?\s*\/\s*共?\s*|\s+of\s+)(\d{1,3})\s*页?$/i.exec(line)
      || /(?:^|\s)(?:第\s*|page\s*|p\.?\s*)(\d{1,3})\s*(?:页\s*[,，·/]?\s*共\s*|页?\s*\/\s*共?\s*|\s+of\s+)(\d{1,3})\s*页?$/i.exec(line);
    return m && +m[1] >= 1 && +m[1] <= +m[2] && +m[2] > 1 ? [{ num: +m[1], total: +m[2] }] : [];
  });
  if (!hits.length || hits.some(h => h.num !== hits[0].num || h.total !== hits[0].total)) return null;
  const filename = lines.slice(0, 6).map(l => /^(.{2,90})\.(?:pptx?|docx?|pdf|xlsx?)$/i.exec(l)?.[1]).find(Boolean);
  const title = filename || lines.slice(0, 4).find(l => l.length >= 4 && l.length <= 48 && /模板|样式|样稿|范本/.test(l)) || "";
  return { ...hits[0], doc: clean(title) };
}
export const expectedPages = (spec: string) => Number(/(\d{1,3})\s*(?:页|张|幅)/.exec(spec)?.[1] ?? 0);
export const multiAsked = (spec: string) => expectedPages(spec) > 1 || /多页|全套|每页|各页|逐页|整份模板|完整模板|全部页面/.test(spec);
const rowsOf = (id: number) => db().prepare("SELECT * FROM quest_pages WHERE ask=? ORDER BY num").all(id) as Stored[];
export const collectingPages = (id: number) => !!db().prepare("SELECT 1 FROM quest_pages WHERE ask=? LIMIT 1").get(id);

export function pageTarget<T extends Target>(targets: T[], page: Page) {
  const token = strip(page.doc);
  if (token.length < 2 || page.total > 40) return;
  const hits = targets.filter(t => {
    const saved = rowsOf(t.id)[0];
    if (saved) return saved.doc === page.doc && saved.total === page.total;
    if (expectedPages(t.spec) && expectedPages(t.spec) !== page.total) return false;
    if (!multiAsked(t.spec) && !/模板|范本|版式|样稿/.test(t.spec)) return false;
    const task = strip(t.spec + " " + t.title);
    return task.includes(token) || (token.length >= 4 && Array.from({length: token.length - 3}, (_, i) => token.slice(i, i + 4)).some(s => task.includes(s)));
  });
  return hits.length === 1 ? hits[0] : undefined;
}

export function stagePage(t: Target, page: Page, material: MaterialEvidence): string {
  const { file } = material;
  if (expectedPages(t.spec) && expectedPages(t.spec) !== page.total) return "页数不符合要求，请核对原件";
  if (!file || !/^\.(?:png|jpe?g|webp)$/i.test(file.ext) || file.bytes.length > 8 * 1024 * 1024 ||
      page.total > 40 || page.num < 1 || page.num > page.total || !page.doc) return "需要清晰页码和文档标题，请补交整份材料";
  const rows = rowsOf(t.id);
  const hash = createHash("sha256").update(file.bytes).digest("hex");
  const clash = rows.find(r => r.num === page.num || r.hash === hash);
  if (clash && (clash.hash !== hash || clash.num !== page.num)) return "页码或内容冲突，请核对后补交整份材料";
  if (rows.some(r => r.doc !== page.doc || r.total !== page.total)) return "文档或总页数有变，请核对后补交整份材料";
  if (!clash) {
    const name = storeQuestFile(t.folder, SOURCES_DIR_NAME, "模板页-" + t.id + "-" + String(page.num).padStart(2, "0"), file.bytes, file.ext);
    db().prepare("INSERT INTO quest_pages VALUES(?,?,?,?,?,?,?)").run(t.id, page.doc, page.num, page.total, name, material.text.slice(0, 6000), hash);
  }
  const have = rowsOf(t.id);
  const missing = Array.from({ length: page.total }, (_, i) => i + 1).filter(i => !have.some(p => p.num === i));
  return missing.length ? "模板已收 " + have.length + "/" + page.total + "，还缺第 " + missing.join("、") + " 页" : "";
}

export async function assembledPages(t: Target): Promise<MaterialEvidence | null> {
  const rows = rowsOf(t.id);
  if (!rows.length || rows.length !== rows[0].total || rows.some((r,i) => r.num !== i+1 || r.doc !== rows[0].doc || r.total !== rows.length)) return null;
  const dir = safeQuestDir(t.folder, SOURCES_DIR_NAME);
  const sharpMod = await importOptionalPackage<any>("sharp", "local-connectors");
  const sharp = sharpMod?.default ?? sharpMod;
  if (!sharp) throw new Error("未安装图像处理模块（local-connectors），请先在「设置 → 模块与模型」中启用后重试");
  const { buildPdfFromJpegs } = await import("./scanEnhance");
  const pages = [];
  for (const row of rows) {
    if (path.basename(row.name) !== row.name) throw new Error("模板页路径无效");
    const f = path.join(dir, row.name);
    const stat = fs.lstatSync(f);
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw new Error("模板页无效");
    const bytes = fs.readFileSync(f);
    if (createHash("sha256").update(bytes).digest("hex") !== row.hash) throw new Error("模板页已改变，请重新核对");
    const { data, info } = await sharp(bytes).rotate().resize({ width: 1800, height: 1800, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" }).toColourspace("srgb").jpeg({quality: 90}).toBuffer({ resolveWithObject: true });
    pages.push({ jpeg: data, width: info.width, height: info.height });
  }
  const text = rows.map(r => "第" + r.num + "页 · " + r.text.slice(0, Math.floor(9300 / rows.length))).join("\n");
  return { kind: t.kind, source: "整套模板（" + rows.length + "页）", text, file: { ext: ".pdf", bytes: buildPdfFromJpegs(pages) } };
}
