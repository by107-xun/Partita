import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import type { WechatRecentFileItem } from "../../shared/protocol";
import { eventCardState, type EventCard } from "../observed/eventCards";
import { listObserved, observedReady, recentChatLines, type ObservedItem } from "../observed/store";
import { dataPath } from "../paths";
import { openTodos, type TodoRow } from "../todos";
import { cleanWechatFileName, safeFileName, stageChatFileFromConfig } from "./files";
import { wechatOn } from "./source";

const FILE_LINE_RE = /^(.*?)\s*发来文件[：:]\s*(.+)$/;
const SELF_RE = /^我（主人自己）/;
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

export interface CollectFilesDeps {
  contextLines?: (chatName: string, atMs: number) => string[];
  todos?: readonly Pick<TodoRow, "what">[];
  cards?: readonly Pick<EventCard, "title" | "sources" | "files">[];
  isStaged?: (safeName: string) => boolean;
}

export function collectRecentWechatFiles(
  items: readonly ObservedItem[],
  opts: { now?: number; days?: number; query?: string; limit?: number } = {},
  deps: CollectFilesDeps = {},
): WechatRecentFileItem[] {
  const now = opts.now ?? Date.now();
  const days = Math.max(1, Math.min(90, Math.round(opts.days ?? 14)));
  const minAt = now - days * 86_400_000;
  const query = (opts.query ?? "").trim().toLowerCase();
  const limit = Math.max(1, Math.min(80, opts.limit ?? 40));

  const seen = new Set<string>();
  const out: WechatRecentFileItem[] = [];
  const todos = deps.todos ?? [];
  const cards = deps.cards ?? [];

  for (const it of items) {
    if (it.channel !== "chat" || it.localOnly) continue;
    if (it.fromMs < minAt) continue;
    const m = FILE_LINE_RE.exec((it.statement || "").trim());
    if (!m) continue;

    const rawSender = m[1].trim();
    const name = cleanWechatFileName(m[2]);
    if (!name) continue;

    const parts = (it.groupId || "").split(":");
    const chatId = parts[0] === "wx" && parts[1] ? parts[1] : "";
    if (!chatId) continue;

    const dedup = `${chatId}|${name}`;
    if (seen.has(dedup)) continue;
    seen.add(dedup);

    const chatName = (it.sourceLabel || chatId).trim();
    const self = SELF_RE.test(rawSender);
    const sender = self ? "我" : (rawSender || chatName);

    const baseStem = name.replace(/\.[^.]+$/, "").toLowerCase();
    const contextLines = (deps.contextLines ? deps.contextLines(chatName, it.fromMs) : [])
      .filter((l) => !l.includes(`发来文件：${name}`) && !l.includes(`发来文件:${name}`))
      .slice(-3);

    const relatedTodo = todos.find((t) => {
      const w = t.what.toLowerCase();
      return (baseStem.length >= 3 && w.includes(baseStem.slice(0, 12))) || (chatName.length >= 2 && w.includes(chatName.toLowerCase()));
    })?.what;

    const relatedCardTitle = cards.find((c) => {
      if ((c.files ?? []).some((f) => f.name === name)) return true;
      if (baseStem.length >= 3 && c.title.toLowerCase().includes(baseStem.slice(0, 12))) return true;
      return c.sources.some((s) => s.where.includes(chatName) && Math.abs(s.atMs - it.fromMs) < 3 * 86_400_000);
    })?.title;

    if (query) {
      const hay = `${name} ${chatName} ${sender} ${contextLines.join(" ")} ${relatedTodo ?? ""} ${relatedCardTitle ?? ""}`.toLowerCase();
      if (!hay.includes(query)) continue;
    }

    const sName = safeFileName(name);
    const stagedName = deps.isStaged?.(sName) ? sName : undefined;

    out.push({
      id: `${chatId}:${it.fromMs}:${sName}`,
      name,
      chatId,
      chatName,
      sender,
      self,
      atMs: it.fromMs,
      contextLines,
      ...(relatedTodo ? { relatedTodo } : {}),
      ...(relatedCardTitle ? { relatedCardTitle } : {}),
      ...(stagedName ? { stagedName } : {}),
    });
    if (out.length >= limit) break;
  }

  return out.sort((a, b) => b.atMs - a.atMs);
}

export function listRecentWechatFiles(opts: { days?: number; query?: string } = {}): {
  items: WechatRecentFileItem[];
  wechatReady: boolean;
} {
  const ready = wechatOn();
  if (!observedReady()) return { items: [], wechatReady: ready };
  const days = Math.max(1, Math.min(90, Math.round(opts.days ?? 14)));
  const rawItems = listObserved({ channel: "chat", sinceMs: Date.now() - days * 86_400_000, limit: 500 });
  const todos = (() => { try { return openTodos(40); } catch { return []; } })();
  const cards = (() => { try { return eventCardState().cards; } catch { return []; } })();
  const stagedDir = dataPath("wechat-files");

  const items = collectRecentWechatFiles(rawItems, opts, {
    contextLines: (chatName, atMs) => {
      try { return recentChatLines(chatName, atMs + 5 * 60_000, 5, 12 * 3600_000); }
      catch { return []; }
    },
    todos,
    cards,
    isStaged: (sName) => {
      try { return fs.existsSync(path.join(stagedDir, sName)); }
      catch { return false; }
    },
  });
  return { items, wechatReady: ready };
}

export async function stageWechatFileForDownload(chatId: string, name: string): Promise<{
  ok: boolean;
  stagedName?: string;
  bytes?: number;
  error?: string;
}> {
  const cleanName = String(name || "").trim();
  const cleanChatId = String(chatId || "").trim();
  if (!cleanName || !cleanChatId) return { ok: false, error: "缺少会话或文件名" };
  const sName = safeFileName(cleanName);
  const existing = dataPath("wechat-files", sName);
  try {
    if (fs.existsSync(existing)) {
      const st = fs.statSync(existing);
      if (st.isFile() && st.size > 0) return { ok: true, stagedName: sName, bytes: st.size };
    }
  } catch {  }

  if (!wechatOn()) return { ok: false, error: "微信接入未开启，且本地暂存区没有这份文件" };
  const staged = await stageChatFileFromConfig(cleanChatId, cleanName);
  if (!staged) return { ok: false, error: "从微信仪表盘拉取文件失败（原件可能未在微信里点击下载或已过期）" };
  return { ok: true, stagedName: path.basename(staged.path), bytes: staged.bytes };
}

export function serveWechatStagedFile(req: http.IncomingMessage, res: http.ServerResponse): void {
  const url = new URL(req.url || "/", "http://x");
  const rawName = (url.searchParams.get("name") || "").trim();
  const base = path.basename(rawName);
  if (!base || base !== rawName || base.includes("..")) {
    res.statusCode = 400;
    res.end("invalid file name");
    return;
  }
  const dir = path.resolve(dataPath("wechat-files"));
  const full = path.resolve(dir, base);
  if (!full.startsWith(dir + path.sep) || !fs.existsSync(full)) {
    res.statusCode = 404;
    res.end("not found");
    return;
  }
  const st = fs.statSync(full);
  if (!st.isFile()) { res.statusCode = 404; res.end("not found"); return; }
  res.setHeader("Content-Type", "application/octet-stream");
  res.setHeader("Content-Length", String(st.size));
  res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(base)}`);
  fs.createReadStream(full).pipe(res);
}

export async function handleWorkbenchUpload(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const url = new URL(req.url || "/", "http://x");
  const rawName = (url.searchParams.get("name") || "upload.bin").trim();
  const rawChat = (url.searchParams.get("chat") || "").trim();
  const cleanName = safeFileName(rawName);
  const cleanChat = rawChat ? safeFileName(rawChat).slice(0, 24) : "";

  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += b.length;
    if (total > MAX_UPLOAD_BYTES) {
      res.statusCode = 413;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ ok: false, error: "文件超过 50 MB 上限" }));
      return;
    }
    chunks.push(b);
  }
  if (!total) {
    res.statusCode = 400;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ ok: false, error: "上传内容为空" }));
    return;
  }

  const outDir = dataPath("wechat-workbench-outbox");
  fs.mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().slice(5, 16).replace(/[-:T]/g, "");
  const savedName = cleanChat ? `${stamp}_${cleanChat}_${cleanName}` : `${stamp}_${cleanName}`;
  const full = path.join(outDir, safeFileName(savedName));
  fs.writeFileSync(full, Buffer.concat(chunks));
  console.log(`[轻工作台] 收到回传文件（${Math.round(total / 1024)} KB）→ wechat-workbench-outbox/`);
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify({ ok: true, savedName: path.basename(full), bytes: total, folder: outDir }));
}
