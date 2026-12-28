import fs from "node:fs";
import path from "node:path";
import { dataPath } from "../paths";
import { writeFileAtomic } from "../system/atomicWrite";
import { type WxMedia, type WxMessage, WX_TYPE } from "./pullClient";

export interface SenseEntry {
  kind: "image" | "file";
  text: string;
  desc: string;
  thumbOnly?: boolean;
  about?: string;
  skipped?: string;
  at: number;
}

export const IMAGE_TEXT_MAX = 1500;
export const FILE_TEXT_MAX = 3000;
export const THUMB_MAX_EDGE = 260;

export const FILE_READABLE = ["docx", "doc", "xlsx", "pptx", "pdf", "txt", "md", "csv"] as const;
export const FILE_MAX_BYTES = 20 * 1024 * 1024;
const MACRO = new Set(["docm", "xlsm", "pptm", "dotm", "xltm", "potm", "xlsb"]);
const EXEC = new Set(["exe", "msi", "bat", "cmd", "ps1", "vbs", "vbe", "js", "jse", "wsf", "wsh", "hta", "scr", "com", "lnk", "jar", "reg", "sh", "py", "html", "htm", "svg"]);

function extOfName(name: string): string { return (/\.([A-Za-z0-9]+)$/.exec(name || "")?.[1] ?? "").toLowerCase(); }

export function fileSkipReason(name: string, bytes?: number): string {
  const ext = extOfName(name);
  if (MACRO.has(ext)) return "带宏的格式，为了安全不读";
  if (EXEC.has(ext)) return "可执行 / 脚本 / 网页类文件，为了安全不读";
  if (!(FILE_READABLE as readonly string[]).includes(ext)) return ext ? `.${ext} 这种格式读不了` : "认不出是什么格式";
  if (bytes !== undefined && bytes > FILE_MAX_BYTES) return "文件太大（超过 20MB），没读";
  return "";
}

export function cleanMaterial(s: string, max: number): string {
  const t = (s || "")
    .replace(/[​-‏‪-‮⁠-⁤﻿]/g, "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/【/g, "[").replace(/】/g, "]")
    .replace(/「/g, "『").replace(/」/g, "』")
    .replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, " / ").trim();
  return t.length > max ? `${t.slice(0, max)}……（后面还有，没全列）` : t;
}

const MAX_MEDIA_CACHE_ENTRIES = 6000;
let cache: Map<string, SenseEntry> | null = null;
let saveCacheTimer: ReturnType<typeof setTimeout> | null = null;
function cacheFile(): string { return dataPath("wechat-media", "index.json"); }
function trimMapNewest<V>(m: Map<string, V>, max: number): void {
  while (m.size > max) {
    const oldest = m.keys().next().value;
    if (oldest === undefined) break;
    m.delete(oldest);
  }
}
function loadCache(): Map<string, SenseEntry> {
  if (cache) return cache;
  cache = new Map();
  try {
    const j = JSON.parse(fs.readFileSync(cacheFile(), "utf8")) as Record<string, SenseEntry>;
    for (const [k, v] of Object.entries(j)) if (v && typeof v === "object") cache.set(k, v);
    trimMapNewest(cache, MAX_MEDIA_CACHE_ENTRIES);
  } catch {  }
  return cache;
}
function flushCacheNow(): void {
  if (saveCacheTimer) { clearTimeout(saveCacheTimer); saveCacheTimer = null; }
  try {
    const mem = loadCache();
    try {
      const disk = JSON.parse(fs.readFileSync(cacheFile(), "utf8")) as Record<string, SenseEntry>;
      for (const [k, v] of Object.entries(disk)) if (v && typeof v === "object" && !mem.has(k)) mem.set(k, v);
    } catch {  }
    trimMapNewest(mem, MAX_MEDIA_CACHE_ENTRIES);
    writeFileAtomic(cacheFile(), JSON.stringify(Object.fromEntries(mem)));
  } catch (e) { console.warn("[微信·看图读文件] 存结果失败：", e instanceof Error ? e.message : e); }
}
function saveCache(): void {
  trimMapNewest(loadCache(), MAX_MEDIA_CACHE_ENTRIES);
  if (saveCacheTimer) return;
  saveCacheTimer = setTimeout(() => { saveCacheTimer = null; flushCacheNow(); }, 1500);
  saveCacheTimer.unref?.();
}
function keyOf(m: WxMedia): string { return m.md5 || m.localPath; }
export function senseOf(m: WxMedia): SenseEntry | undefined { return loadCache().get(keyOf(m)); }
export function _setSenseCache(entries: Record<string, SenseEntry> | null): void {
  if (saveCacheTimer) { clearTimeout(saveCacheTimer); saveCacheTimer = null; }
  cache = entries ? new Map(Object.entries(entries)) : null;
}

let alias: Map<string, string> | null = null;
let saveAliasTimer: ReturnType<typeof setTimeout> | null = null;
function aliasFile(): string { return dataPath("wechat-media", "alias.json"); }
function loadAlias(): Map<string, string> {
  if (alias) return alias;
  alias = new Map();
  try {
    for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(aliasFile(), "utf8")) as Record<string, string>)) {
      if (typeof v === "string") alias.set(k, v);
    }
    trimMapNewest(alias, MAX_MEDIA_CACHE_ENTRIES);
  } catch {  }
  return alias;
}
function flushAliasNow(): void {
  if (saveAliasTimer) { clearTimeout(saveAliasTimer); saveAliasTimer = null; }
  const a = loadAlias();
  try {
    try {
      for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(aliasFile(), "utf8")) as Record<string, string>)) if (typeof v === "string" && !a.has(k)) a.set(k, v);
    } catch {  }
    trimMapNewest(a, MAX_MEDIA_CACHE_ENTRIES);
    writeFileAtomic(aliasFile(), JSON.stringify(Object.fromEntries(a)));
  } catch (e) { console.warn("[微信·看图读文件] 存图片对照表失败：", e instanceof Error ? e.message : e); }
}
export function noteImageAlias(m: WxMedia | undefined): boolean {
  if (!m?.xmlMd5 || m.kind !== "image") return false;
  const a = loadAlias(), key = keyOf(m);
  if (!key || a.get(m.xmlMd5) === key) return false;
  a.set(m.xmlMd5, key);
  trimMapNewest(a, MAX_MEDIA_CACHE_ENTRIES);
  if (!saveAliasTimer) {
    saveAliasTimer = setTimeout(() => { saveAliasTimer = null; flushAliasNow(); }, 1500);
    saveAliasTimer.unref?.();
  }
  return true;
}
export function senseOfQuotedImage(xmlMd5: string): SenseEntry | undefined {
  const k = loadAlias().get(xmlMd5);
  return k ? loadCache().get(k) : undefined;
}
export function _setImageAlias(entries: Record<string, string> | null): void { alias = entries ? new Map(Object.entries(entries)) : null; }

export function quotedImageLine(xmlMd5: string, look: (k: string) => SenseEntry | undefined = senseOfQuotedImage): string {
  const e = xmlMd5 ? look(xmlMd5) : undefined;
  if (!e || e.skipped) return "";
  const text = typeof e.text === "string" && e.text !== "[object Object]" ? e.text : "";
  if (text) return `[图片] 图上的字：${cleanMaterial(text, 120)}`;
  return e.desc ? `[图片] 画面：${cleanMaterial(e.desc, 80)}` : "";
}
export function withQuotedImage(m: Pick<WxMessage, "content" | "referImg">, look?: (k: string) => SenseEntry | undefined): string {
  if (!m.referImg || !m.content.includes("「[图片]」")) return m.content;
  const line = quotedImageLine(m.referImg, look);
  return line ? m.content.replace("「[图片]」", `「${line}」`) : m.content;
}

export function mediaLine(m: WxMessage, look: (x: WxMedia) => SenseEntry | undefined = senseOf): string {
  if (m.type === WX_TYPE.IMAGE) {
    const got = m.media ? look(m.media) : undefined;
    const e = got && got.text === "[object Object]" ? { ...got, text: "" } : got;
    if (!m.media) return "[图片·取不到]";
    if (!e) return "[图片·还没看]";
    if (e.skipped) return `[图片·没看成：${e.skipped}]`;
    if (e.thumbOnly) return `[图片·只有缩略图，字看不清]${e.desc ? `画面：${e.desc}` : ""}`;
    const about = e.about ? `；结合聊天看：${e.about}` : "";
    if (e.text) return `[图片] 图上的字：「${e.text}」${e.desc || about ? `（${e.desc ? `画面：${e.desc}` : ""}${about}）` : ""}`;
    return `[图片] 画面：${e.desc || "看不出是什么"}（图上没有字${about}）`;
  }
  if (m.type === WX_TYPE.FILE) {
    const name = (m.content || "").replace(/^\s*\[文件\]\s*/, "").trim() || m.media?.fileName || "一个文件";
    const e = m.media ? look(m.media) : undefined;
    if (!m.media) return `[文件] ${name}`;
    if (!e) return `[文件] ${name}（正文还没读）`;
    if (e.skipped) return `[文件] ${name}（没读：${e.skipped}）`;
    return e.text ? `[文件] ${name}，正文：「${e.text}」` : `[文件] ${name}（里面没读出文字）`;
  }
  return m.content;
}

export interface SenseDeps {
  fetchBytes(m: WxMedia): Promise<Buffer>;
  seeImage(file: string, context?: string): Promise<{ text: string; desc: string; about?: string; w: number; h: number }>;
  readFile(file: string, ext: string): Promise<string>;
}

let deps: SenseDeps | null = null;
export function setSenseDeps(d: SenseDeps | null): void { deps = d; }

const pending = new Map<string, Promise<SenseEntry | null>>();
let chain: Promise<unknown> = Promise.resolve();

function tmpPath(name: string): string {
  return dataPath("wechat-media", "tmp", `${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${name}`);
}

async function senseOne(m: WxMedia, context?: string): Promise<SenseEntry | null> {
  if (!deps) return null;
  const at = Date.now();
  if (m.kind === "file") {
    const pre = fileSkipReason(m.fileName);
    if (pre) return { kind: "file", text: "", desc: "", skipped: pre, at };
  }
  let buf: Buffer;
  try { buf = await deps.fetchBytes(m); } catch { return null; }
  if (!buf?.length) return null;
  if (m.kind === "file") {
    const why = fileSkipReason(m.fileName, buf.length);
    if (why) return { kind: "file", text: "", desc: "", skipped: why, at };
    const ext = extOfName(m.fileName);
    const tmp = tmpPath(`f.${ext}`);
    try {
      fs.writeFileSync(tmp, buf);
      const raw = await deps.readFile(tmp, ext);
      return { kind: "file", text: cleanMaterial(raw, FILE_TEXT_MAX), desc: "", at };
    } catch (e) {
      return { kind: "file", text: "", desc: "", skipped: (e instanceof Error ? e.message : "解不开").slice(0, 60), at };
    } finally { try { fs.unlinkSync(tmp); } catch {  } }
  }
  const ext = buf[0] === 0x89 ? "png" : buf[0] === 0x47 ? "gif" : "jpg";
  const tmp = tmpPath(`i.${ext}`);
  try {
    fs.writeFileSync(tmp, buf);
    const r = await deps.seeImage(tmp, context);
    const thumbOnly = Math.max(r.w, r.h) > 0 && Math.max(r.w, r.h) <= THUMB_MAX_EDGE;
    return {
      kind: "image", at, ...(thumbOnly ? { thumbOnly: true } : {}),
      text: thumbOnly ? "" : cleanMaterial(r.text, IMAGE_TEXT_MAX),
      desc: cleanMaterial(r.desc, 120),
      ...(r.about ? { about: cleanMaterial(r.about, 80) } : {}),
    };
  } catch {
    return null;
  } finally { try { fs.unlinkSync(tmp); } catch {  } }
}

export function queueSense(m: WxMedia, onDone?: (e: SenseEntry) => void, context?: string): Promise<SenseEntry | null> {
  const key = keyOf(m);
  const hit = loadCache().get(key);
  if (hit) return Promise.resolve(hit);
  const running = pending.get(key);
  if (running) { if (onDone) void running.then((e) => { if (e) onDone(e); }); return running; }
  const p = chain.then(() => senseOne(m, context)).then((e) => {
    if (e) { loadCache().set(key, e); saveCache(); onDone?.(e); }
    return e;
  }).catch((e) => { noteSenseFail(m, e); return null; }).finally(() => { pending.delete(key); });
  chain = p;
  pending.set(key, p);
  return p;
}

let lastFailLogAt = 0, failsSinceLog = 0;
function noteSenseFail(m: WxMedia, e: unknown): void {
  failsSinceLog++;
  const now = Date.now();
  if (now - lastFailLogAt < 30 * 60_000) return;
  lastFailLogAt = now;
  const why = e instanceof Error ? e.message : String(e);
  console.warn(`[微信·看图读文件] ${m.kind === "image" ? "图片" : "文件"}没看成（这半小时第 ${failsSinceLog} 个）：${why.slice(0, 80)}${m.kind === "image" ? "｜本机模型没开的话，微信页打开「图交给云端看」才看得了" : ""}`);
  failsSinceLog = 0;
}

export async function senseWithin(m: WxMedia, waitMs: number): Promise<SenseEntry | undefined> {
  const t = new Promise<null>((r) => setTimeout(() => r(null), waitMs));
  return (await Promise.race([queueSense(m), t])) ?? undefined;
}

export function _drainSense(): Promise<unknown> { return chain; }

export function cleanSenseTmp(): void {
  try {
    const dir = path.dirname(tmpPath("x"));
    for (const f of fs.readdirSync(dir)) { try { fs.unlinkSync(path.join(dir, f)); } catch {  } }
  } catch {  }
}
