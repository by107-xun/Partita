import fs from "node:fs";
import { dataPath } from "../paths";
import { listObserved } from "../observed/store";
import { wechatConfig, wechatOn } from "./source";

export interface ChatFileRef {
  localId: number;
  name: string;
  md5: string;
  localPath: string;
  mediaType: number;
  createTime: number;
  self: boolean;
}

export interface DashboardClient {
  fileMessages(chatId: string, perPage?: number): Promise<ChatFileRef[]>;
  fetchBytes(ref: ChatFileRef): Promise<Buffer>;
}

const WECHAT_FILE_TYPE = 6;

export function parseFileMessages(j: unknown): ChatFileRef[] {
  const msgs = (j && typeof j === "object" && Array.isArray((j as { messages?: unknown }).messages))
    ? (j as { messages: unknown[] }).messages : [];
  const out: ChatFileRef[] = [];
  for (const m of msgs) {
    if (!m || typeof m !== "object") continue;
    const o = m as Record<string, unknown>;
    const mi = (o.media_info && typeof o.media_info === "object") ? o.media_info as Record<string, unknown> : null;
    if (!mi) continue;
    const md5 = typeof mi.md5 === "string" ? mi.md5 : "";
    const localPath = typeof mi.local_path === "string" ? mi.local_path : "";
    const name = typeof mi.file_name === "string" ? mi.file_name : "";
    const mt = Number(mi.media_type);
    if (mt !== WECHAT_FILE_TYPE && !(mt === 49 && name)) continue;
    if (!md5 && !localPath) continue;
    out.push({
      localId: Number(o.id) || 0,
      name: name || "文件",
      md5, localPath, mediaType: WECHAT_FILE_TYPE,
      createTime: Number(o.create_time) || 0,
      self: o.is_sender === true,
    });
  }
  return out.sort((a, b) => b.createTime - a.createTime);
}

export function httpDashboard(base: string, token?: string, timeoutMs = 20_000): DashboardClient {
  const root = base.replace(/\/+$/, "");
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
    async fileMessages(chatId, perPage = 80) {
      const j = await get(`/api/messages?chat_id=${encodeURIComponent(chatId)}&page=1&per_page=${perPage}`);
      return parseFileMessages(j);
    },
    async fetchBytes(ref) {
      const q = `?md5=${encodeURIComponent(ref.md5)}&path=${encodeURIComponent(ref.localPath)}`
        + `&type=${ref.mediaType}&file_name=${encodeURIComponent(ref.name)}&local_id=${ref.localId}`;
      return await get(`/api/hardlink-media${q}`, true) as Buffer;
    },
  };
}

export function safeFileName(name: string): string {
  const base = (name || "文件").replace(/[\\/]/g, "_").replace(/[:*?"<>|]/g, "_").replace(/^\.+/, "").trim();
  return base.slice(0, 150) || "文件";
}

export interface StagedFile { path: string; name: string; bytes: number; }

export async function stageChatFile(
  client: DashboardClient, chatId: string, nameHint?: string,
): Promise<StagedFile | null> {
  let files: ChatFileRef[];
  try { files = await client.fileMessages(chatId); }
  catch { return null; }
  if (!files.length) return null;
  const hint = (nameHint || "").trim();
  const pick = hint ? (files.find((f) => f.name.includes(hint)) ?? null) : files[0];
  if (!pick) return null;

  let buf: Buffer;
  try { buf = await client.fetchBytes(pick); }
  catch { return null; }
  if (!buf || !buf.length) return null;

  const out = dataPath("wechat-files", safeFileName(pick.name));
  try { fs.writeFileSync(out, buf); }
  catch { return null; }
  return { path: out, name: pick.name, bytes: buf.length };
}

export async function stageRecentChatFiles(client: DashboardClient, chatId: string, destDir: string, sinceSec: number, max = 5): Promise<StagedFile[]> {
  let files: ChatFileRef[];
  try { files = await client.fileMessages(chatId); } catch { return []; }
  const seen = new Set<string>();
  const out: StagedFile[] = [];
  for (const f of files) {
    if (out.length >= max || f.createTime < sinceSec) break;
    if (seen.has(f.name)) continue;
    seen.add(f.name);
    try {
      const buf = await client.fetchBytes(f);
      if (!buf?.length) continue;
      const p = `${destDir}/${safeFileName(f.name)}`;
      fs.writeFileSync(p, buf);
      out.push({ path: p, name: f.name, bytes: buf.length });
    } catch {  }
  }
  return out;
}

export async function stageMatchingChatFiles(client: DashboardClient, chatId: string, destDir: string, match: (name: string) => boolean, max = 5): Promise<StagedFile[]> {
  let files: ChatFileRef[];
  try { files = await client.fileMessages(chatId, 200); } catch { return []; }
  const seen = new Set<string>();
  const out: StagedFile[] = [];
  for (const f of files) {
    if (out.length >= max) break;
    if (seen.has(f.name) || !match(f.name)) continue;
    seen.add(f.name);
    try {
      const buf = await client.fetchBytes(f);
      if (!buf?.length) continue;
      const p = `${destDir}/${safeFileName(f.name)}`;
      fs.writeFileSync(p, buf);
      out.push({ path: p, name: f.name, bytes: buf.length });
    } catch {  }
  }
  return out;
}

export async function stageChatFileFromConfig(chatId: string, nameHint?: string): Promise<StagedFile | null> {
  const cfg = wechatConfig();
  return stageChatFile(httpDashboard(cfg.dashboardUrl, cfg.token), chatId, nameHint);
}

const FILE_REF = /文件|附件|那份|这份|表格|报表|文档|资料|pdf|docx?|xlsx?|pptx?|压缩包|\.zip/i;
export function mentionsChatFile(text: string): boolean { return FILE_REF.test(text || ""); }

export function cleanWechatFileName(raw: string): string {
  return String(raw ?? "")
    .trim()
    .replace(/[，,]\s*(?:正文|内容|摘要|说明|备注)[：:][\s\S]*$/u, "")
    .replace(/\s*[（(](?:已读|未读|正文|图片|文件|转发)[^）)]*[）)]\s*$/u, "")
    .trim();
}

export function recentChatFileRef(nameHint?: string): { chatId: string; name: string } | null {
  let items;
  try { items = listObserved({ channel: "chat", limit: 40 }); } catch { return null; }
  const hint = (nameHint || "").trim();
  for (const it of items) {
    const m = /发来文件[：:]\s*(.+)$/.exec(it.statement || "");
    if (!m) continue;
    const name = cleanWechatFileName(m[1]);
    if (!name) continue;
    if (hint && !name.includes(hint)) continue;
    const parts = (it.groupId || "").split(":");
    if (parts[0] !== "wx" || !parts[1]) continue;
    return { chatId: parts[1], name };
  }
  return null;
}

export async function chatFileBriefLine(text: string, explicitChatId?: string): Promise<string> {
  if (!wechatOn()) return "";
  let chatId = explicitChatId;
  let name: string | undefined;
  if (!chatId) {
    if (!mentionsChatFile(text)) return "";
    const ref = recentChatFileRef();
    if (!ref) return "";
    chatId = ref.chatId; name = ref.name;
  }
  const staged = await stageChatFileFromConfig(chatId, name);
  if (!staged) return "";
  return `【相关文件】微信里的「${staged.name}」已经取到本地：${staged.path}\n需要就直接读这个文件（已是解好的原件，不用再找、也别问主人要）。`;
}
