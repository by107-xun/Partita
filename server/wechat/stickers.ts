import fs from "node:fs";
import type http from "node:http";
import { allowedOrigin } from "../access";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import { wechatConfig, wechatOn } from "./source";

export interface EmojiRef {
  md5: string;
  emojiUrl: string;
  createTime: number;
  context?: string;
}

export interface StickerClient {
  emojiMessages(chatId: string, perPage?: number): Promise<EmojiRef[]>;
  fetchEmoji(ref: EmojiRef): Promise<Buffer>;
}

function textContentAt(msgs: unknown[], i: number): string {
  const o = msgs[i];
  if (!o || typeof o !== "object") return "";
  const r = o as Record<string, unknown>;
  if (Number(r.msg_type) !== 1) return "";
  const c = typeof r.content === "string" ? r.content.trim() : "";
  return c.slice(0, 60);
}

export function parseEmojiMessages(j: unknown): EmojiRef[] {
  const msgs = (j && typeof j === "object" && Array.isArray((j as { messages?: unknown }).messages))
    ? (j as { messages: unknown[] }).messages : [];
  const out: EmojiRef[] = [];
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (!m || typeof m !== "object") continue;
    const o = m as Record<string, unknown>;
    if (Number(o.msg_type) !== 47) continue;
    const xp = (o.xml_parsed && typeof o.xml_parsed === "object") ? o.xml_parsed as Record<string, unknown> : null;
    if (!xp) continue;
    const md5 = typeof xp.md5 === "string" ? xp.md5.trim().toLowerCase() : "";
    const emojiUrl = typeof xp.emoji_url === "string" ? xp.emoji_url : "";
    if (md5.length !== 32 && !emojiUrl) continue;
    const context = [i - 2, i - 1, i + 1, i + 2]
      .map((k) => textContentAt(msgs, k)).filter(Boolean).join(" / ").slice(0, 160);
    out.push({ md5, emojiUrl, createTime: Number(o.create_time) || 0, context });
  }
  return out.sort((a, b) => b.createTime - a.createTime);
}

export function sniffImageExt(buf: Buffer): string {
  if (buf.length < 12) return "";
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return "gif";
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "png";
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 && buf[8] === 0x57) return "webp";
  return "";
}

export function httpStickers(dashboardUrl: string, token?: string, timeoutMs = 15_000): StickerClient {
  const root = dashboardUrl.replace(/\/+$/, "");
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  async function get(path: string, asBytes = false): Promise<unknown> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const r = await fetch(root + path, { headers, signal: ctl.signal });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return asBytes ? Buffer.from(await r.arrayBuffer()) : await r.json();
    } finally { clearTimeout(timer); }
  }
  return {
    async emojiMessages(chatId, perPage = 80) {
      return parseEmojiMessages(await get(`/api/messages?chat_id=${encodeURIComponent(chatId)}&page=1&per_page=${perPage}`));
    },
    async fetchEmoji(ref) {
      const q = `?md5=${encodeURIComponent(ref.md5)}${ref.emojiUrl ? `&emoji_url=${encodeURIComponent(ref.emojiUrl)}` : ""}`;
      return await get(`/api/emoji${q}`, true) as Buffer;
    },
  };
}

export interface StickerEntry {
  md5: string;
  file: string;
  count: number;
  lastAt: number;
  meaning?: string;
  emotion?: string;
}

export type StickerDescriber = (dataUrl: string, context?: string) => Promise<{ meaning: string; emotion: string; sensitive: boolean }>;

const MIME: Record<string, string> = { gif: "image/gif", png: "image/png", jpg: "image/jpeg", webp: "image/webp" };
function dataUrlOf(buf: Buffer, ext: string): string { return `data:${MIME[ext] || "image/png"};base64,${buf.toString("base64")}`; }

function indexFile(): string { return dataPath("pet-stickers", "index.json"); }
export function loadStickers(): StickerEntry[] {
  try { const j = JSON.parse(fs.readFileSync(indexFile(), "utf8")); return Array.isArray(j) ? j as StickerEntry[] : []; }
  catch { return []; }
}
function saveStickers(list: StickerEntry[]): void {
  try {
    fs.writeFileSync(`${indexFile()}.tmp`, JSON.stringify(list, null, 2), "utf8");
    fs.renameSync(`${indexFile()}.tmp`, indexFile());
  } catch (e) { console.warn("[表情] 存索引失败：", e instanceof Error ? e.message : e); }
}

export async function harvestStickers(
  client: StickerClient, chatIds: readonly string[],
  opts: { maxKeep?: number; maxNewPerRun?: number; describe?: StickerDescriber } = {},
): Promise<number> {
  const maxKeep = opts.maxKeep ?? 30;
  const maxNewPerRun = opts.maxNewPerRun ?? 8;
  const seen = new Map<string, { count: number; lastAt: number; url: string; ctx: string }>();
  for (const cid of chatIds) {
    let refs: EmojiRef[];
    try { refs = await client.emojiMessages(cid); } catch { continue; }
    for (const r of refs) {
      if (r.md5.length !== 32) continue;
      const e = seen.get(r.md5) ?? { count: 0, lastAt: 0, url: "", ctx: "" };
      e.count++; e.lastAt = Math.max(e.lastAt, r.createTime); if (!e.url) e.url = r.emojiUrl;
      if (!e.ctx && r.context) e.ctx = r.context;
      seen.set(r.md5, e);
    }
  }
  const have = new Set(loadStickers().map((s) => s.md5));
  const ranked = [...seen.entries()]
    .filter(([md5]) => !have.has(md5))
    .sort((a, b) => b[1].count - a[1].count || b[1].lastAt - a[1].lastAt)
    .slice(0, maxNewPerRun);

  const list = loadStickers();
  let added = 0;
  for (const [md5, info] of ranked) {
    if (list.length >= maxKeep) break;
    let buf: Buffer;
    try { buf = await client.fetchEmoji({ md5, emojiUrl: info.url, createTime: info.lastAt }); } catch { continue; }
    const ext = sniffImageExt(buf);
    if (!ext || !buf.length) continue;
    let meaning = "", emotion = "";
    if (opts.describe) {
      try {
        const s = await opts.describe(dataUrlOf(buf, ext), info.ctx || undefined);
        if (s.sensitive) continue;
        meaning = s.meaning; emotion = s.emotion;
      } catch {  }
    }
    const file = `${md5}.${ext}`;
    try { fs.writeFileSync(dataPath("pet-stickers", file), buf); } catch { continue; }
    list.push({ md5, file, count: info.count, lastAt: info.lastAt, meaning, emotion });
    added++;
  }
  if (added) saveStickers(list);
  return added;
}

export async function backfillStickerMeanings(describe: StickerDescriber, max = 8): Promise<number> {
  const list = loadStickers();
  const todo = list.filter((s) => !s.meaning).slice(0, max);
  if (!todo.length) return 0;
  let filled = 0;
  const drop = new Set<string>();
  for (const s of todo) {
    let buf: Buffer;
    try { buf = fs.readFileSync(dataPath("pet-stickers", s.file)); } catch { continue; }
    const ext = s.file.split(".").pop() || "png";
    try {
      const sense = await describe(dataUrlOf(buf, ext));
      if (sense.sensitive) { drop.add(s.md5); try { fs.unlinkSync(dataPath("pet-stickers", s.file)); } catch {  } continue; }
      s.meaning = sense.meaning; s.emotion = sense.emotion; filled++;
    } catch {  }
  }
  if (filled || drop.size) saveStickers(list.filter((s) => !drop.has(s.md5)));
  return filled;
}

async function stickerDescriber(): Promise<StickerDescriber | null> {
  try {
    const { describeSticker } = await import("../vision");
    return (dataUrl, context) => describeSticker(dataUrl, context);
  } catch { return null; }
}

export async function harvestStickersFromConfig(chatIds: readonly string[]): Promise<number> {
  const cfg = wechatConfig();
  if (!chatIds.length) return 0;
  const describe = await stickerDescriber();
  return harvestStickers(httpStickers(cfg.dashboardUrl, cfg.token), chatIds, { describe: describe ?? undefined });
}

export async function backfillStickerMeaningsFromConfig(): Promise<number> {
  const describe = await stickerDescriber();
  if (!describe) return 0;
  return backfillStickerMeanings(describe);
}

export async function harvestStickersFromRecentChat(): Promise<{ added: number; filled: number }> {
  if (!wechatOn() || privacyOn()) return { added: 0, filled: 0 };
  let chatIds: string[] = [];
  try {
    const { listObserved } = await import("../observed/store");
    chatIds = [...new Set(listObserved({ channel: "chat", limit: 60 })
      .map((it) => (it.groupId || "").split(":")).filter((p) => p[0] === "wx" && p[1]).map((p) => p[1]))].slice(0, 20);
  } catch {  }
  const added = await harvestStickersFromConfig(chatIds);
  const filled = await backfillStickerMeaningsFromConfig();
  return { added, filled };
}

export function petStickerOn(): boolean { return process.env.PARTITA_PET_STICKER !== "0"; }

const NO_STICKER_EMOTIONS = new Set(["sad", "aggrieved", "afraid", "nervous", "sleepy"]);
export const STICKER_CONSIDER_CHANCE = 0.35;
export const STICKER_GAP_MS = 3 * 60_000;
const STICKER_MENU_MAX = 15;
let lastStickerAt = 0;

export function stickerMenu(list: readonly StickerEntry[]): StickerEntry[] {
  const seen = new Set<string>();
  return [...list].filter((s) => s.meaning).sort((a, b) => b.count - a.count)
    .filter((s) => { const k = s.meaning!.trim(); if (seen.has(k)) return false; seen.add(k); return true; })
    .slice(0, STICKER_MENU_MAX);
}

export function stickerPrompt(menu: readonly StickerEntry[], said: string, reply: string): { system: string; user: string } {
  return {
    system: "你是桌宠，刚回了主人一句话。像人聊微信那样：大多数时候【不配】表情，只有某张表情的意思跟你这句话的情绪【一模一样】时才配。\n"
      + "这些一律不配：你在安慰他 / 关心他累不累；你在讲正事、答问题、解释报错；你在答应去办事；他在说难过、烦心、生气的事；意思只沾一点边。\n"
      + "这些可以配：你在开玩笑、斗嘴、撒娇、装生气、无语、惊呆、得意。\n"
      + "先判断该不该配，再挑。只输出 JSON：{\"配\":true或false,\"n\":编号}，不配就 {\"配\":false,\"n\":0}。",
    user: `${said ? `主人说：${said}\n` : ""}你回的：${reply}\n可选的表情（编号. 意思）：\n${menu.map((s, i) => `${i + 1}. ${s.meaning}`).join("\n")}`,
  };
}

export async function stickerForReply(
  chat: (o: { system: string; user: string; maxTokens: number; temperature: number; json: boolean }) => Promise<string>,
  o: { emotion: string; reply: string; said?: string },
  rand: () => number = Math.random, now = Date.now(),
): Promise<{ dataUrl: string; meaning: string; file: string; md5: string } | null> {
  if (!petStickerOn() || NO_STICKER_EMOTIONS.has(o.emotion) || !o.reply.trim()) return null;
  if (now - lastStickerAt < STICKER_GAP_MS || rand() >= STICKER_CONSIDER_CHANCE) return null;
  const menu = stickerMenu(loadStickers());
  if (!menu.length) return null;
  const { system, user } = stickerPrompt(menu, (o.said ?? "").slice(0, 120), o.reply.replace(/（[^）]*）/g, "").slice(0, 160));
  let n = 0;
  try {
    const raw = await chat({ system, user, maxTokens: 20, temperature: 0, json: true });
    const j = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)) as { n?: unknown; 配?: unknown };
    n = j.配 === false ? 0 : Number(j.n) || 0;
  } catch { return null; }
  const pick = n >= 1 && n <= menu.length ? menu[n - 1] : null;
  if (!pick) return null;
  const ext = pick.file.split(".").pop() || "";
  try {
    const dataUrl = dataUrlOf(fs.readFileSync(dataPath("pet-stickers", pick.file)), ext);
    lastStickerAt = now;
    return { dataUrl, meaning: pick.meaning ?? "", file: pick.file, md5: pick.md5 };
  } catch { return null; }
}

export function resetStickerGapForTest(): void { lastStickerAt = 0; }

const STICKER_FILE_RE = /^[a-f0-9]{32}\.(gif|png|jpg|webp)$/i;

export function readStickerFile(file: string): { buf: Buffer; mime: string; ext: string } | null {
  const clean = String(file || "").trim();
  if (!STICKER_FILE_RE.test(clean)) return null;
  const ext = clean.split(".").pop()?.toLowerCase() || "";
  try {
    const buf = fs.readFileSync(dataPath("pet-stickers", clean));
    if (!buf.length) return null;
    return { buf, mime: MIME[ext] || "image/png", ext };
  } catch {
    return null;
  }
}

export interface StickerPackItemView {
  md5: string;
  file: string;
  meaning: string;
  emotion: string;
  count: number;
  size: number;
  url: string;
}

export function listStickerPackViews(maxBytes?: number): StickerPackItemView[] {
  const sorted = [...loadStickers()].sort((a, b) => (b.count - a.count) || (b.lastAt - a.lastAt));
  const out: StickerPackItemView[] = [];
  for (const s of sorted) {
    if (!STICKER_FILE_RE.test(s.file)) continue;
    let size = 0;
    try {
      size = fs.statSync(dataPath("pet-stickers", s.file)).size;
    } catch {
      continue;
    }
    if (size <= 0) continue;
    if (typeof maxBytes === "number" && maxBytes > 0 && size > maxBytes) continue;
    out.push({
      md5: s.md5,
      file: s.file,
      meaning: (s.meaning || "").trim(),
      emotion: (s.emotion || "").trim(),
      count: s.count || 0,
      size,
      url: `/api/stickers/file/${encodeURIComponent(s.file)}`,
    });
  }
  return out;
}

export async function handlePetStickerHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<boolean> {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  const pathname = url.pathname;
  if (pathname !== "/api/stickers" && !pathname.startsWith("/api/stickers/file/")) return false;
  const origin = req.headers.origin;
  const corsHeaders: Record<string, string> = {
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    ...(origin && allowedOrigin(origin) ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" } : {}),
  };
  if (req.method === "OPTIONS") {
    res.writeHead(204, corsHeaders);
    res.end();
    return true;
  }
  if (req.method === "GET" && pathname === "/api/stickers") {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...corsHeaders });
    res.end(JSON.stringify({ ok: true, items: listStickerPackViews() }));
    return true;
  }
  if (req.method === "GET" && pathname.startsWith("/api/stickers/file/")) {
    const file = decodeURIComponent(pathname.slice("/api/stickers/file/".length));
    const hit = readStickerFile(file);
    if (!hit) {
      res.writeHead(404, { "Content-Type": "application/json; charset=utf-8", ...corsHeaders });
      res.end(JSON.stringify({ ok: false, error: "not_found" }));
      return true;
    }
    res.writeHead(200, {
      "Content-Type": hit.mime,
      "Content-Length": String(hit.buf.length),
      "Cache-Control": "public, max-age=86400",
      ...corsHeaders,
    });
    res.end(hit.buf);
    return true;
  }
  return false;
}
