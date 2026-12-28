import crypto from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import { dataPath } from "../paths";
import { chatEvidence, listObserved, observedReady } from "../observed/store";
import { privacyOn } from "../privacy";
import { timetable } from "../schedule/store";
import { listSemanticPlaces } from "../whereSemantic";
import { harvestMatterCards } from "./learner";
import { formatMattersForPrompt, matchMatterCards, pickRelevantMattersForPrompt } from "./matcher";
import type { MatterCard, MatterCategory, MatterMatchResult, MatterObservedSignal, MatterScheduleSlot } from "./types";

interface MatterStoreFile {
  version: 1;
  cards: MatterCard[];
  lastRefreshedAt: number;
}

const VALID_CATEGORIES = new Set<MatterCategory>(["duty", "work", "study", "project", "life", "other"]);
const AUTO_REFRESH_INTERVAL_MS = 10 * 60_000;
const HARVEST_WINDOW_MS = 30 * 86_400_000;

let cache: MatterStoreFile | null = null;
let fileOverride = "";

function storePath(): string {
  return fileOverride || dataPath("matters.json");
}

function emptyStore(): MatterStoreFile {
  return { version: 1, cards: [], lastRefreshedAt: 0 };
}

function loadStore(): MatterStoreFile {
  if (cache) return cache;
  cache = emptyStore();
  try {
    const raw = JSON.parse(fs.readFileSync(storePath(), "utf8")) as Partial<MatterStoreFile>;
    if (Array.isArray(raw.cards)) {
      cache.cards = raw.cards.filter(
        (c): c is MatterCard =>
          !!c &&
          typeof c.id === "string" &&
          typeof c.name === "string" &&
          c.name.trim().length > 0 &&
          VALID_CATEGORIES.has(c.category),
      );
    }
    if (typeof raw.lastRefreshedAt === "number") cache.lastRefreshedAt = raw.lastRefreshedAt;
  } catch {  }
  return cache;
}

function saveStore(): void {
  if (!cache || privacyOn()) return;
  try {
    const p = storePath();
    fs.writeFileSync(`${p}.tmp`, JSON.stringify(cache, null, 2), "utf8");
    fs.renameSync(`${p}.tmp`, p);
  } catch (e) {
    console.warn("[事项档案] 存盘失败（不影响主流程）：", e instanceof Error ? e.message : e);
  }
}

export function _setMattersFileForTest(p: string | null): void {
  fileOverride = p ?? "";
  cache = null;
}

function collectSignalsForHarvest(now: number): MatterObservedSignal[] {
  if (privacyOn() || !observedReady()) return [];
  const out: MatterObservedSignal[] = [];
  try {
    const chats = chatEvidence("", now - HARVEST_WINDOW_MS, now + 60_000, 2000);
    for (const c of chats) {
      out.push({ sourceLabel: c.sourceLabel, text: c.text, atMs: c.atMs, channel: "chat", localOnly: false });
    }
  } catch {  }
  try {
    const obs = listObserved({ limit: 400 });
    for (const o of obs) {
      if (o.localOnly || o.channel === "chat") continue;
      if (now - o.fromMs > HARVEST_WINDOW_MS) continue;
      out.push({
        sourceLabel: o.sourceLabel || o.channel,
        text: o.statement,
        atMs: o.fromMs,
        channel: o.channel,
        localOnly: o.localOnly,
      });
    }
  } catch {  }
  return out;
}

export function refreshMatterCards(now = Date.now(), force = false): MatterCard[] {
  const st = loadStore();
  if (!force && st.lastRefreshedAt > 0 && now - st.lastRefreshedAt < AUTO_REFRESH_INTERVAL_MS) {
    return st.cards;
  }
  if (privacyOn()) return st.cards;
  let tt: ReturnType<typeof timetable> = [];
  let sem: ReturnType<typeof listSemanticPlaces> = [];
  try { tt = timetable(); } catch { tt = []; }
  try { sem = listSemanticPlaces(now, false); } catch { sem = []; }
  const signals = collectSignalsForHarvest(now);
  st.cards = harvestMatterCards({
    timetable: tt,
    semanticPlaces: sem,
    observedSignals: signals,
    existing: st.cards,
    now,
  });
  st.lastRefreshedAt = now;
  saveStore();
  return st.cards;
}

export function listMatterCards(now = Date.now(), forceRefresh = false): MatterCard[] {
  return refreshMatterCards(now, forceRefresh).map((c) => ({ ...c }));
}

function cleanStrList(v: unknown, max = 12): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of v) {
    const s = String(item ?? "").trim().slice(0, 32);
    if (s.length < 2 || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

export function upsertUserMatterCard(input: {
  id?: string;
  name: string;
  category?: MatterCategory;
  aliases?: string[];
  schedules?: MatterScheduleSlot[];
  places?: string[];
  people?: string[];
  responsibilities?: string[];
  outcomes?: string[];
  now?: number;
}): MatterCard | null {
  const now = input.now ?? Date.now();
  const name = String(input.name || "").trim().slice(0, 32);
  if (!name) return null;
  const category: MatterCategory = input.category && VALID_CATEGORIES.has(input.category) ? input.category : "other";
  const st = loadStore();
  let target = input.id ? st.cards.find((c) => c.id === input.id) : st.cards.find((c) => c.name === name);
  if (target) {
    target.name = name;
    target.category = category;
    if (input.aliases !== undefined) target.aliases = cleanStrList(input.aliases, 10);
    if (Array.isArray(input.schedules)) target.schedules = input.schedules;
    if (input.places !== undefined) target.places = cleanStrList(input.places, 8);
    if (input.people !== undefined) target.people = cleanStrList(input.people, 10);
    if (input.responsibilities !== undefined) target.responsibilities = cleanStrList(input.responsibilities, 12);
    if (input.outcomes !== undefined) target.outcomes = cleanStrList(input.outcomes, 10);
    target.source = "user";
    target.confidence = 1;
    target.evidence = ["主人手动定义/锁定"];
    target.updatedAt = now;
    saveStore();
    return { ...target };
  }
  const created: MatterCard = {
    id: `mt_${crypto.randomBytes(5).toString("hex")}`,
    name,
    category,
    aliases: cleanStrList(input.aliases ?? [name], 10),
    schedules: Array.isArray(input.schedules) ? input.schedules : [],
    places: cleanStrList(input.places ?? [], 8),
    people: cleanStrList(input.people ?? [], 10),
    responsibilities: cleanStrList(input.responsibilities ?? [], 12),
    outcomes: cleanStrList(input.outcomes ?? [], 10),
    source: "user",
    confidence: 1,
    evidence: ["主人手动定义"],
    updatedAt: now,
  };
  st.cards.unshift(created);
  saveStore();
  return { ...created };
}

export function deleteMatterCard(id: string): boolean {
  const st = loadStore();
  const next = st.cards.filter((c) => c.id !== id);
  if (next.length === st.cards.length) return false;
  st.cards = next;
  saveStore();
  return true;
}

export function resolveMatterLive(input: {
  what: string;
  quote?: string;
  contextLines?: readonly string[];
  atMs: number;
  now?: number;
}): MatterMatchResult | null {
  if (privacyOn()) return null;
  const cards = refreshMatterCards(input.now ?? Date.now(), false);
  if (!cards.length) return null;
  return matchMatterCards(input, cards).winner;
}

export function relevantMattersPromptLive(text: string, atMs: number, now = Date.now()): string {
  if (privacyOn()) return "";
  const cards = refreshMatterCards(now, false);
  if (!cards.length) return "";
  const picked = pickRelevantMattersForPrompt(text, cards, atMs, 4);
  return formatMattersForPrompt(picked);
}

function sendMatterJson(res: http.ServerResponse, status: number, body: unknown, origin?: string): void {
  const headers: Record<string, string> = { "Content-Type": "application/json; charset=utf-8" };
  if (origin && /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Headers"] = "Content-Type";
    headers["Access-Control-Allow-Methods"] = "GET,POST,OPTIONS";
  }
  res.writeHead(status, headers);
  res.end(JSON.stringify(body));
}

function readMatterBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (c: Buffer) => {
      total += c.length;
      if (total > 64 * 1024) { reject(new Error("payload too large")); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown> : {}); }
      catch { reject(new Error("invalid json")); }
    });
    req.on("error", reject);
  });
}

export async function handleMatterHttpRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  const rawUrl = req.url || "";
  const pathname = rawUrl.split("?")[0];
  if (!pathname.startsWith("/api/matters")) return false;
  const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;

  if (req.method === "OPTIONS") {
    sendMatterJson(res, 204, {}, origin);
    return true;
  }

  const now = Date.now();
  if (req.method === "GET" && pathname === "/api/matters") {
    sendMatterJson(res, 200, { ok: true, cards: listMatterCards(now, false) }, origin);
    return true;
  }
  if (req.method === "POST" && pathname === "/api/matters/refresh") {
    sendMatterJson(res, 200, { ok: true, cards: listMatterCards(now, true) }, origin);
    return true;
  }
  if (req.method === "POST" && pathname === "/api/matters/upsert") {
    try {
      const body = await readMatterBody(req);
      const saved = upsertUserMatterCard({
        id: typeof body.id === "string" ? body.id : undefined,
        name: String(body.name || ""),
        category: typeof body.category === "string" ? body.category as MatterCategory : undefined,
        aliases: Array.isArray(body.aliases) ? body.aliases.map(String) : undefined,
        schedules: Array.isArray(body.schedules) ? body.schedules as MatterScheduleSlot[] : undefined,
        places: Array.isArray(body.places) ? body.places.map(String) : undefined,
        people: Array.isArray(body.people) ? body.people.map(String) : undefined,
        responsibilities: Array.isArray(body.responsibilities) ? body.responsibilities.map(String) : undefined,
        outcomes: Array.isArray(body.outcomes) ? body.outcomes.map(String) : undefined,
        now,
      });
      if (!saved) {
        sendMatterJson(res, 400, { ok: false, message: "缺少事项名称" }, origin);
        return true;
      }
      sendMatterJson(res, 200, { ok: true, saved, cards: listMatterCards(now, false) }, origin);
    } catch (e) {
      sendMatterJson(res, 400, { ok: false, message: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }
  if (req.method === "POST" && pathname === "/api/matters/delete") {
    try {
      const body = await readMatterBody(req);
      const id = String(body.id || "").trim();
      const deleted = id ? deleteMatterCard(id) : false;
      sendMatterJson(res, 200, { ok: true, deleted, cards: listMatterCards(now, false) }, origin);
    } catch (e) {
      sendMatterJson(res, 400, { ok: false, message: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }
  return false;
}
