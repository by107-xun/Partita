import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { dataPath } from "../paths";
import { appMd } from "../timezone";

export interface GroupNoticeRow { room: string; name: string; text: string; editor: string; at: number }

export const NOTICE_FRESH_MS = 3 * 86400_000;
const TEXT_MAX = 600;

export function readGroupNotices(contactDb: string): GroupNoticeRow[] {
  if (!fs.existsSync(contactDb)) return [];
  const db = new Database(contactDb, { readonly: true, fileMustExist: true });
  try {
    const name = db.prepare("SELECT COALESCE(NULLIF(remark,''), NULLIF(nick_name,''), username) n FROM contact WHERE username = ?");
    const rows = db.prepare("SELECT username_ room, announcement_ text, announcement_editor_ editor, announcement_publish_time_ at FROM chat_room_info_detail WHERE length(announcement_) > 0").all() as { room: string; text: string; editor: string; at: number }[];
    return rows.map((r) => ({
      room: String(r.room), text: String(r.text).trim(), at: Number(r.at) * 1000,
      name: String((name.get(r.room) as { n?: string } | undefined)?.n ?? r.room),
      editor: r.editor ? String((name.get(r.editor) as { n?: string } | undefined)?.n ?? "") : "",
    })).filter((r) => r.text && r.at > 0);
  } catch { return []; } finally { db.close(); }
}

export function pickNewNotices(rows: readonly GroupNoticeRow[], allowed: ReadonlySet<string>, seen: Readonly<Record<string, number>>, now: number): { all: GroupNoticeRow[]; fresh: GroupNoticeRow[] } {
  const all = rows.filter((r) => allowed.has(r.room) && r.at > (seen[r.room] ?? 0));
  return { all, fresh: all.filter((r) => now - r.at <= NOTICE_FRESH_MS) };
}

export function noticePoint(r: GroupNoticeRow): string {
  const text = r.text.replace(/\s*\n\s*/g, " / ").replace(/\s+/g, " ").slice(0, TEXT_MAX);
  return `群公告（${r.editor ? `${r.editor} ` : ""}${appMd(r.at)} 发）：${text}`;
}

const seenFile = () => dataPath("wechat-group-notices.json");
function loadSeen(): Record<string, number> { try { return JSON.parse(fs.readFileSync(seenFile(), "utf8")) as Record<string, number>; } catch { return {}; } }
function saveSeen(s: Record<string, number>): void { try { fs.writeFileSync(seenFile(), JSON.stringify(s), "utf8"); } catch {  } }

export function toolContactDb(toolPath: string): string {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(toolPath, ".wechat_exp_config.json"), "utf8").replace(/^﻿/, "")) as { last_backup_data_dir?: string };
    return cfg.last_backup_data_dir ? path.join(cfg.last_backup_data_dir, "contact", "contact.db") : "";
  } catch { return ""; }
}

export interface NoticeDeps {
  record(r: GroupNoticeRow, point: string): void;
  onFresh(r: GroupNoticeRow, point: string): void;
}
export function pollGroupNotices(contactDb: string, allowed: ReadonlySet<string>, deps: NoticeDeps, now = Date.now()): number {
  if (process.env.PARTITA_WECHAT_GROUP_NOTICE === "0" || !contactDb || !allowed.size) return 0;
  const seen = loadSeen();
  const { all, fresh } = pickNewNotices(readGroupNotices(contactDb), allowed, seen, now);
  if (!all.length) return 0;
  const freshSet = new Set(fresh);
  for (const r of all) {
    const point = noticePoint(r);
    try { deps.record(r, point); if (freshSet.has(r)) deps.onFresh(r, point); } catch (e) { console.warn("[微信·群公告] 记不下（跳过这条）：", e instanceof Error ? e.message : e); continue; }
    seen[r.room] = r.at;
  }
  saveSeen(seen);
  return all.length;
}
