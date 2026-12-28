import fs from "node:fs";
import { unxml } from "../officeText";
import { dataPath } from "../paths";
import { appDayKey, appHm } from "../timezone";

export interface DocPara { text: string; style: string; outline: number | null; commentIds: string[]; revisions: number }

export function docxParas(xml: string): DocPara[] {
  const out: DocPara[] = [];
  for (const chunk of xml.split(/<w:p[ >]/).slice(1)) {
    let text = "";
    for (const m of chunk.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)) text += unxml(m[1] ?? "");
    for (const m of chunk.matchAll(/<w:drawing>[\s\S]*?<\/w:drawing>|<w:pict[\s>][\s\S]*?<\/w:pict>/g)) text += `[图${fingerprint(m[0])}]`;
    for (const m of chunk.matchAll(/<m:t(?:\s[^>]*)?>([\s\S]*?)<\/m:t>/g)) text += unxml(m[1] ?? "");
    const style = chunk.match(/<w:pStyle\s+w:val="([^"]+)"/)?.[1] ?? "";
    const ol = chunk.match(/<w:outlineLvl\s+w:val="(\d)"/)?.[1];
    const ids = new Set<string>();
    for (const m of chunk.matchAll(/<w:comment(?:RangeStart|Reference)\s+w:id="(\d+)"/g)) ids.add(m[1]);
    out.push({ text: text.trim(), style, outline: ol === undefined ? null : Number(ol), commentIds: [...ids], revisions: (chunk.match(/<w:(?:ins|del)\s/g) ?? []).length });
  }
  return out;
}

const HEADING_STYLE = /^(heading|标题)\s*[1-3]$|^[1-3]$|^title$/i;
const HEADING_TEXT = /^(第[一二三四五六七八九十百\d]+[部分章节篇]|[一二三四五六七八九十]+[、.．]|[（(][一二三四五六七八九十]+[)）]|\d+(\.\d+){0,2}[\s、.．]\s*\S)/;
export function looksLikeHeading(text: string): boolean {
  const t = text.trim();
  return t.length >= 2 && t.length <= 30 && HEADING_TEXT.test(t) && !/[。；，,;]$/.test(t);
}

export interface DocSection {
  title: string; text: string; commentIds: string[]; revisions: number;
  level?: number;
  empty?: boolean;
}

export function headingLevel(p: Pick<DocPara, "text" | "style" | "outline">): number {
  if (/^title$/i.test(p.style)) return 0;
  const n = p.style.match(/([1-9])$/)?.[1];
  if (n && HEADING_STYLE.test(p.style)) return Number(n);
  if (p.outline !== null) return p.outline + 1;
  const t = p.text.trim();
  if (/^第[一二三四五六七八九十百\d]+[部分章篇]/.test(t)) return 1;
  if (/^第[一二三四五六七八九十百\d]+节/.test(t)) return 2;
  if (/^[一二三四五六七八九十]+[、.．]/.test(t)) return 3;
  if (/^[（(][一二三四五六七八九十]+[)）]/.test(t)) return 4;
  const dots = t.match(/^\d+((?:\.\d+)*)/)?.[1] ?? "";
  return 5 + (dots.match(/\./g) ?? []).length;
}

export function sectionsOf(paras: readonly DocPara[]): DocSection[] {
  const styled = paras.some((p) => HEADING_STYLE.test(p.style) || (p.outline !== null && p.outline <= 2));
  const isHead = (p: DocPara) => !!p.text && (styled ? HEADING_STYLE.test(p.style) || (p.outline !== null && p.outline <= 2) : looksLikeHeading(p.text));
  const out: DocSection[] = [{ title: "开头", text: "", commentIds: [], revisions: 0 }];
  for (const p of paras) {
    if (isHead(p)) out.push({ title: p.text.slice(0, 30), text: "", commentIds: [], revisions: 0, level: headingLevel(p) });
    const cur = out[out.length - 1];
    if (!isHead(p)) cur.text += `${p.text}\n`;
    cur.commentIds.push(...p.commentIds);
    cur.revisions += p.revisions;
  }
  return out.filter((s, i) => i > 0 || s.text.trim() || s.commentIds.length || s.revisions);
}

export function textSections(text: string): DocSection[] {
  const paras: DocPara[] = text.split(/\r?\n/).map((l) => {
    const md = l.match(/^(#{1,3})\s+(.+)$/);
    return { text: (md?.[2] ?? l).trim(), style: md ? `heading${md[1].length}` : "", outline: null, commentIds: [], revisions: 0 };
  });
  return sectionsOf(paras);
}

const PLACEHOLDER = /待补充?|待完善|待填写?|待撰写|待写|TODO|TBD|【\s*】|【[^】]{0,12}(?:待|补|填|此处)[^】]{0,12}】/gi;

export function placeholdersIn(text: string): number {
  return (text.match(PLACEHOLDER) ?? []).length;
}

export function isEmptySection(s: Pick<DocSection, "text" | "empty">): boolean {
  if (s.empty !== undefined) return s.empty;
  return !s.text.replace(PLACEHOLDER, "").replace(/[\s.。…、,，:：;；!！?？\-—_*#>|·]+/g, "");
}

export function emptyOf(sections: readonly DocSection[]): { emptyParts: string[]; placeholders: number } {
  const emptyParts: string[] = [];
  let placeholders = 0;
  sections.forEach((s, i) => {
    const next = sections[i + 1];
    const parent = s.level !== undefined && next?.level !== undefined && next.level > s.level;
    if (isEmptySection(s) && !parent && s.title !== "开头") emptyParts.push(s.title);
    else placeholders += placeholdersIn(s.text);
  });
  return { emptyParts, placeholders };
}

export function openCommentIds(commentsXml: string, extXml: string): Set<string> {
  const ext = new Map<string, { done: boolean; reply: boolean }>();
  for (const m of extXml.matchAll(/<w15:commentEx\b([^>]*)\/?>/g)) {
    const a = m[1];
    const pid = a.match(/w15:paraId="([^"]+)"/)?.[1];
    if (pid) ext.set(pid, { done: /w15:done="1"/.test(a), reply: /w15:paraIdParent=/.test(a) });
  }
  const open = new Set<string>();
  for (const m of commentsXml.matchAll(/<w:comment\s[^>]*w:id="(\d+)"[^>]*>([\s\S]*?)<\/w:comment>/g)) {
    const pids = [...m[2].matchAll(/w14:paraId="([^"]+)"/g)].map((x) => x[1]);
    const info = pids.map((p) => ext.get(p)).filter((x): x is { done: boolean; reply: boolean } => !!x);
    if (info.some((x) => x.reply) || info.some((x) => x.done)) continue;
    open.add(m[1]);
  }
  return open;
}

function relsOf(xml: string, baseDir: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of xml.matchAll(/<Relationship\s([^>]*)\/?>/g)) {
    const id = m[1].match(/\bId="([^"]+)"/)?.[1], target = m[1].match(/\bTarget="([^"]+)"/)?.[1];
    if (!id || !target) continue;
    const parts = (target.startsWith("/") ? target.slice(1) : `${baseDir}/${target}`).split("/");
    const norm: string[] = [];
    for (const p of parts) { if (p === "..") norm.pop(); else if (p && p !== ".") norm.push(p); }
    out.set(id, norm.join("/"));
  }
  return out;
}
const relsPath = (part: string) => part.replace(/([^/]+)$/, "_rels/$1.rels");
const dirOf = (part: string) => part.replace(/\/[^/]*$/, "");

export function xlsxCellText(xml: string, shared: readonly string[]): string {
  let out = "";
  for (const m of xml.matchAll(/<c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const attrs = m[1] ?? "", body = m[2] ?? "";
    if (!body) continue;
    const ref = attrs.match(/\br="([A-Z]+\d+)"/i)?.[1] ?? "";
    const type = attrs.match(/\bt="([^"]+)"/)?.[1] ?? "";
    const f = body.match(/<f(?:\s[^>]*)?>([\s\S]*?)<\/f>/)?.[1] ?? "";
    const v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1] ?? "";
    let val = type === "s" ? shared[Number(v)] ?? "" : unxml(v);
    if (type === "inlineStr") for (const t of body.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) val += unxml(t[1] ?? "");
    if (f || val) out += `${ref}=${f ? `=${unxml(f)}` : val}\n`;
  }
  return out;
}

export function openThreadedComments(xml: string): string[] {
  const out: string[] = [];
  for (const m of xml.matchAll(/<threadedComment\s([^>]*)>/g)) {
    const a = m[1];
    if (/\bparentId=/.test(a) || /\bdone="(1|true)"/.test(a)) continue;
    out.push(a.match(/\bid="([^"]+)"/)?.[1] ?? `${out.length}`);
  }
  return out;
}

export function xlsxSections(m: ReadonlyMap<string, string>): { sections: DocSection[]; open: Set<string> } {
  const shared: string[] = [];
  for (const si of (m.get("xl/sharedStrings.xml") ?? "").split(/<si[ >]/).slice(1)) {
    let s = "";
    for (const t of si.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) s += unxml(t[1] ?? "");
    shared.push(s);
  }
  const rels = relsOf(m.get("xl/_rels/workbook.xml.rels") ?? "", "xl");
  const sections: DocSection[] = [], open = new Set<string>();
  for (const s of (m.get("xl/workbook.xml") ?? "").matchAll(/<sheet\s([^>]*)\/?>/g)) {
    const name = unxml(s[1].match(/\bname="([^"]*)"/)?.[1] ?? "");
    const part = rels.get(s[1].match(/\br:id="([^"]+)"/)?.[1] ?? "");
    const xml = part ? m.get(part) : undefined;
    if (xml === undefined || !part) continue;
    const commentIds: string[] = [];
    for (const [, target] of relsOf(m.get(relsPath(part)) ?? "", dirOf(part))) {
      if (!/threadedComments\//.test(target)) continue;
      for (const id of openThreadedComments(m.get(target) ?? "")) { const k = `${name}:${id}`; commentIds.push(k); open.add(k); }
    }
    sections.push({ title: name.slice(0, 30) || `表 ${sections.length + 1}`, text: xlsxCellText(xml, shared), commentIds, revisions: 0, empty: false });
  }
  return { sections, open };
}

export function openSlideComments(xml: string): string[] {
  const out: string[] = [];
  for (const m of xml.matchAll(/<(p\d*:cm)\s([^>]*)>/g)) {
    const a = m[2];
    if (m[1] !== "p:cm" && /\bstatus="(resolved|closed)"/.test(a)) continue;
    out.push(a.match(/\bid="([^"]+)"/)?.[1] ?? a.match(/\bidx="([^"]+)"/)?.[1] ?? `${out.length}`);
  }
  return out;
}

export function pptxSections(m: ReadonlyMap<string, string>): { sections: DocSection[]; open: Set<string> } {
  const rels = relsOf(m.get("ppt/_rels/presentation.xml.rels") ?? "", "ppt");
  const order = [...(m.get("ppt/presentation.xml") ?? "").matchAll(/<p:sldId\s[^>]*r:id="([^"]+)"/g)].map((x) => rels.get(x[1]) ?? "").filter(Boolean);
  const slides = order.length ? order : [...m.keys()].filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k)).sort((a, b) => Number(a.match(/(\d+)\.xml$/)?.[1]) - Number(b.match(/(\d+)\.xml$/)?.[1]));
  const sections: DocSection[] = [], open = new Set<string>();
  slides.forEach((part, i) => {
    const xml = m.get(part);
    if (xml === undefined) return;
    const texts = (chunk: string) => [...chunk.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)].map((t) => unxml(t[1] ?? "")).join("");
    const shapes = xml.split(/<p:sp[ >]/).slice(1);
    const isTitle = (sp: string) => /<p:ph\s[^>]*type="(title|ctrTitle)"/.test(sp);
    const titleShape = shapes.find(isTitle);
    const head = titleShape ? texts(titleShape).trim() : "";
    const unfilled = shapes.some((sp) => /<p:ph\b/.test(sp) && !isTitle(sp) && !/<p:ph\s[^>]*type="(subTitle|sldNum|dt|ftr|hdr)"/.test(sp) && !texts(sp).trim());
    const bodyText = shapes.filter((sp) => !isTitle(sp)).map(texts).join("").trim() || (/<p:(pic|graphicFrame)[ >]/.test(xml) ? "[图]" : "");
    const commentIds: string[] = [];
    for (const [, target] of relsOf(m.get(relsPath(part)) ?? "", dirOf(part))) {
      if (!/\/comments\//.test(target)) continue;
      for (const id of openSlideComments(m.get(target) ?? "")) { const k = `${i + 1}:${id}`; commentIds.push(k); open.add(k); }
    }
    sections.push({ title: head ? head.slice(0, 20) : `第 ${i + 1} 页`, text: texts(xml), commentIds, revisions: 0, empty: unfilled && !bodyText });
  });
  return { sections, open };
}

export function fingerprint(s: string): string {
  let h = 5381;
  const t = s.replace(/\s+/g, "");
  for (let i = 0; i < t.length; i++) h = ((h << 5) + h + t.charCodeAt(i)) | 0;
  return `${t.length}:${(h >>> 0).toString(36)}`;
}

export interface DocSnapshot { at: number; parts: { title: string; fp: string }[] }
export interface DocProgress {
  at: number;
  changed: string[];
  untouched: string[];
  openComments: number;
  commentParts: string[];
  revisions: number;
  unit?: string;
  emptyParts?: string[];
  placeholders?: number;
}

export function snapshotOf(sections: readonly DocSection[], at: number): DocSnapshot {
  return { at, parts: sections.map((s) => ({ title: s.title, fp: fingerprint(s.text) })) };
}

export function progressOf(base: DocSnapshot | undefined, now: readonly DocSection[], open: ReadonlySet<string>, at: number): DocProgress {
  const was = new Map<string, string[]>();
  for (const p of base?.parts ?? []) was.set(p.title, [...(was.get(p.title) ?? []), p.fp]);
  const changed: string[] = [], untouched: string[] = [];
  const seen = new Map<string, number>();
  for (const s of now) {
    const k = seen.get(s.title) ?? 0;
    seen.set(s.title, k + 1);
    const before = was.get(s.title)?.[k];
    if (!base) continue;
    (before === fingerprint(s.text) ? untouched : changed).push(s.title);
  }
  const commentParts = now.filter((s) => s.commentIds.some((id) => open.has(id))).map((s) => s.title);
  return {
    at, changed, untouched, commentParts,
    openComments: now.reduce((n, s) => n + new Set(s.commentIds.filter((id) => open.has(id))).size, 0),
    revisions: now.reduce((n, s) => n + s.revisions, 0),
    ...emptyOf(now),
  };
}

const list = (ts: readonly string[], unit = "部分") => ts.slice(0, 3).map((t) => `「${t.slice(0, 14)}」`).join("") + (ts.length > 3 ? ` 等 ${ts.length} ${unit}` : "");
const when = (ms: number, now: number) => {
  const day = (t: number) => appDayKey(t);
  const clock = appHm(ms);
  return day(ms) === day(now) ? `今天 ${clock}` : day(ms) === day(now - 86_400_000) ? `昨天 ${clock}` : `${Math.round((now - ms) / 86_400_000)} 天前`;
};

export function docClause(p: DocProgress | undefined, now: number): string {
  if (!p) return "";
  const parts: string[] = [];
  const empty = p.emptyParts ?? [];
  const rest = p.untouched.filter((t) => !empty.includes(t));
  if (p.changed.length && (rest.length || empty.length)) parts.push(`上次（${when(p.at, now)}）改了${list(p.changed, p.unit)}${rest.length ? `，${list(rest, p.unit)}没动过` : ""}`);
  if (empty.length) parts.push(`${list(empty, p.unit)}还空着`);
  if (p.placeholders) parts.push(`还有 ${p.placeholders} 处标着待补`);
  if (p.openComments) parts.push(`还有 ${p.openComments} 条批注没处理${p.commentParts.length ? `（在${list(p.commentParts, p.unit)}）` : ""}`);
  if (p.revisions) parts.push(`${p.revisions} 处修订还没接受`);
  return parts.join("；");
}

export function docKind(name: string): "docx" | "xlsx" | "pptx" | "text" | null {
  if (/\.docx$/i.test(name)) return "docx";
  if (/\.(xlsx|xlsm)$/i.test(name)) return "xlsx";
  if (/\.pptx$/i.test(name)) return "pptx";
  if (/\.(md|markdown|txt)$/i.test(name)) return "text";
  return null;
}
const UNIT = { docx: "部分", text: "部分", xlsx: "张表", pptx: "页" } as const;

export async function docPathOf(name: string): Promise<string> {
  return docKind(name) ? filePathOf(name) : "";
}

export async function filePathOf(name: string): Promise<string> {
  if (!/\.[a-z0-9]{1,6}$/i.test(name)) return "";
  const { searchFiles } = await import("../fileIndex");
  const rows = searchFiles(name, 10).filter((r) => r.name.toLowerCase() === name.toLowerCase());
  rows.sort((a, b) => Math.max(b.mtime, b.openedAt ?? 0) - Math.max(a.mtime, a.openedAt ?? 0));
  return rows[0]?.path ?? "";
}

export async function readSections(path: string): Promise<{ sections: DocSection[]; open: Set<string> }> {
  const kind = docKind(path);
  if (kind === "docx") {
    const { readDocxParts } = await import("../readDoc");
    const x = await readDocxParts(path);
    return { sections: sectionsOf(docxParas(x.document)), open: openCommentIds(x.comments, x.commentsExtended) };
  }
  if (kind === "xlsx") return xlsxSections(await (await import("../readDoc")).readXlsxParts(path));
  if (kind === "pptx") return pptxSections(await (await import("../readDoc")).readPptxParts(path));
  const st = await fs.promises.stat(path);
  if (st.size > 4 * 1024 * 1024) throw new Error("太大了，不看");
  return { sections: textSections(await fs.promises.readFile(path, "utf8")), open: new Set() };
}

interface DocFile { base: Record<string, DocSnapshot>; last: Record<string, DocProgress> }
const file = () => dataPath("doc-progress.json");
let cache: DocFile | null = null;
let persist = true;
function load(): DocFile {
  if (cache) return cache;
  try { const j = JSON.parse(fs.readFileSync(file(), "utf8")) as DocFile; cache = { base: j.base ?? {}, last: j.last ?? {} }; }
  catch { cache = { base: {}, last: {} }; }
  return cache;
}
function save(): void {
  if (!persist || !cache) return;
  const cut = Date.now() - 14 * 86_400_000;
  for (const k of Object.keys(cache.base)) if (cache.base[k].at < cut) delete cache.base[k];
  for (const k of Object.keys(cache.last)) if (cache.last[k].at < cut) delete cache.last[k];
  try { fs.writeFileSync(`${file()}.tmp`, JSON.stringify(cache), "utf8"); fs.renameSync(`${file()}.tmp`, file()); }
  catch (e) { console.warn("[改到哪了] 没存成（不影响别的）：", e instanceof Error ? e.message : e); }
}

const MAX_DOC_PATHS = 200;
const docPaths = new Map<string, string>();
export function rememberDocPath(key: string, path: string): void {
  if (docPaths.has(key)) docPaths.delete(key);
  else if (docPaths.size >= MAX_DOC_PATHS) {
    const oldest = docPaths.keys().next().value;
    if (oldest !== undefined) docPaths.delete(oldest);
  }
  docPaths.set(key, path);
}
export function docPathFor(key: string): string { return docPaths.get(key) ?? ""; }

export function lastProgress(path: string): DocProgress | undefined { return load().last[path]; }

export async function docSessionStart(path: string, newSession: boolean, now = Date.now()): Promise<void> {
  const f = load();
  if (!newSession && f.base[path]) return;
  const { sections } = await readSections(path);
  f.base[path] = snapshotOf(sections, now);
  save();
}

export async function docSessionEnd(path: string, now = Date.now()): Promise<DocProgress> {
  const f = load();
  const { sections, open } = await readSections(path);
  const kind = docKind(path);
  const p = { ...progressOf(f.base[path], sections, open, now), ...(kind ? { unit: UNIT[kind] } : {}) };
  const prev = f.last[path];
  f.last[path] = !p.changed.length && prev ? { ...prev, openComments: p.openComments, commentParts: p.commentParts, revisions: p.revisions, emptyParts: p.emptyParts, placeholders: p.placeholders } : p;
  save();
  return f.last[path];
}

export function _resetDocProgressForTest(): void { cache = { base: {}, last: {} }; persist = false; }
