import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { peopleDb } from "../people";
import { ownerWechatIds } from "../peopleGraph";
import { hasFace } from "../personFace";
import { decryptedDir } from "./brief";
import { wechatConfig } from "./source";

export function findOwnerSentPrivateWxids(
  decrypted: string,
  ownerWxids: ReadonlySet<string>,
  candidateWxids: readonly string[],
): Set<string> {
  const sent = new Set<string>();
  if (!decrypted || !ownerWxids.size || !candidateWxids.length) return sent;
  const msgDir = path.join(decrypted, "message");
  if (!fs.existsSync(msgDir)) return sent;

  const md5ToWxid = new Map<string, string>();
  for (const w of candidateWxids) {
    const clean = (w || "").trim();
    if (!clean || /^\d+$/.test(clean) || clean.endsWith("@chatroom")) continue;
    const h = crypto.createHash("md5").update(clean).digest("hex").toLowerCase();
    md5ToWxid.set(`msg_${h}`, clean);
  }
  if (!md5ToWxid.size) return sent;

  let shards: string[] = [];
  try {
    shards = fs.readdirSync(msgDir).filter((n) => /^message_\d+\.db$/i.test(n)).sort();
  } catch { return sent; }

  for (const shard of shards) {
    let d: Database.Database | null = null;
    try {
      d = new Database(path.join(msgDir, shard), { readonly: true, fileMustExist: true });
      d.pragma("busy_timeout = 2000");
      const ownerRowIds: number[] = [];
      for (const r of d.prepare("SELECT rowid, user_name FROM Name2Id").all() as { rowid: number; user_name: unknown }[]) {
        const u = Buffer.isBuffer(r.user_name) ? r.user_name.toString("utf8").trim() : String(r.user_name ?? "").trim();
        if (ownerWxids.has(u)) ownerRowIds.push(Number(r.rowid));
      }
      if (!ownerRowIds.length) continue;
      const inClause = ownerRowIds.join(",");
      const tables = (d.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'Msg_%'").all() as { name: string }[]).map((r) => r.name);
      for (const t of tables) {
        const wx = md5ToWxid.get(t.toLowerCase());
        if (!wx || sent.has(wx)) continue;
        if (!/^Msg_[0-9a-fA-F]+$/.test(t)) continue;
        try {
          const hit = d.prepare(`SELECT 1 FROM [${t}] WHERE real_sender_id IN (${inClause}) AND (local_type & 65535) NOT IN (10000, 10002) LIMIT 1`).get();
          if (hit) sent.add(wx);
        } catch {  }
      }
    } catch {  }
    finally { try { d?.close(); } catch {  } }
  }
  return sent;
}

export interface VisibilitySyncResult {
  checked: number;
  main: number;
  background: number;
  newlyHidden: number;
  newlyPromoted: number;
  usedDecryptedDb: boolean;
}

export function syncWechatInteractionVisibility(opts: { decrypted?: string | null } = {}): VisibilitySyncResult {
  const db = peopleDb();
  if (!db) return { checked: 0, main: 0, background: 0, newlyHidden: 0, newlyPromoted: 0, usedDecryptedDb: false };

  const ownerWx = ownerWechatIds();
  let dec = opts.decrypted;
  if (dec === undefined) {
    try {
      const cfg = wechatConfig();
      dec = decryptedDir(cfg.toolPath, cfg.backupOutputDir);
    } catch { dec = null; }
  }

  const wxRows = db.prepare(`
    select p.id, p.named_by_owner, p.label_source, coalesce(p.visibility, 'main') as visibility, i.key as wxid
    from people p
    join identities i on i.person_id = p.id and i.kind = 'wechat'
    where p.is_owner = 0
  `).all() as { id: number; named_by_owner: number; label_source: string; visibility: string; wxid: string }[];

  if (!wxRows.length) return { checked: 0, main: 0, background: 0, newlyHidden: 0, newlyPromoted: 0, usedDecryptedDb: false };

  const byPid = new Map<number, { wxids: string[]; namedByOwner: boolean; labelSource: string; prevVis: string }>();
  for (const r of wxRows) {
    const cur = byPid.get(r.id) ?? { wxids: [], namedByOwner: r.named_by_owner === 1, labelSource: r.label_source, prevVis: r.visibility };
    cur.wxids.push(r.wxid);
    byPid.set(r.id, cur);
  }

  const allWxids = wxRows.map((r) => r.wxid);
  const usedDecryptedDb = !!(dec && ownerWx.size && fs.existsSync(path.join(dec, "message")));
  const ownerSentSet = usedDecryptedDb ? findOwnerSentPrivateWxids(dec!, ownerWx, allWxids) : new Set<string>();

  const idSet = (sql: string): Set<number> => {
    const s = new Set<number>();
    try { for (const r of db.prepare(sql).all() as { id: number }[]) s.add(r.id); } catch {  }
    return s;
  };
  const relInteracted = idSet("select distinct a_id as id from relations where b_id = 0 and kind in ('owner_sent','exchanged','replied','mentioned','sns_commented_by_owner','sns_liked_by_owner') and count > 0");
  const hasCard = idSet("select person_id as id from chat_cards");
  const hasOwnerRel = idSet("select person_id as id from person_relation where source = 'owner' or confirmed = 1");
  const hasOwnerTag = idSet("select distinct person_id as id from person_tags where source = 'owner'");
  const hasCallings = idSet("select distinct person_id as id from person_callings");
  const hasAliases = idSet("select distinct person_id as id from person_aliases");
  const hasLiveVp = idSet("select distinct person_id as id from voiceprints");
  const hasPhoneVp = idSet("select distinct person_id as id from phone_voiceprints");
  const hasNfVp = idSet("select distinct person_id as id from nearfield_voiceprints");

  const now = new Date().toISOString();
  let main = 0, background = 0, newlyHidden = 0, newlyPromoted = 0;

  db.transaction(() => {
    const markOwnerSent = db.prepare(`insert into relations (a_id, b_id, kind, scope, count, last_at) values (?, 0, 'owner_sent', '', 1, ?)
      on conflict(a_id, b_id, kind, scope) do update set count = max(count, 1)`);
    const setVis = db.prepare("update people set visibility = ? where id = ?");

    for (const [pid, info] of byPid) {
      const sentPriv = info.wxids.some((w) => ownerSentSet.has(w));
      if (sentPriv) markOwnerSent.run(pid, now);

      const interacted =
        sentPriv ||
        relInteracted.has(pid) ||
        info.namedByOwner ||
        info.labelSource === "owner" ||
        hasCard.has(pid) ||
        hasOwnerRel.has(pid) ||
        hasOwnerTag.has(pid) ||
        hasCallings.has(pid) ||
        hasAliases.has(pid) ||
        hasLiveVp.has(pid) ||
        hasPhoneVp.has(pid) ||
        hasNfVp.has(pid) ||
        hasFace(pid);

      const hasAnyPriv = !usedDecryptedDb && !!db.prepare("select 1 from relations where a_id = ? and b_id = 0 and kind = 'private_chat' and count > 0 limit 1").get(pid);
      const nextVis: "main" | "background" = interacted || hasAnyPriv ? "main" : "background";

      if (nextVis === "main") main++;
      else background++;

      if (info.prevVis !== nextVis) {
        setVis.run(nextVis, pid);
        if (nextVis === "background") newlyHidden++;
        else newlyPromoted++;
      }
    }
  })();

  if (newlyHidden || newlyPromoted) {
    console.log(`[人物库] 按真实互动整理微信联系人：主列表 ${main} 位 · 折叠未互动 ${background} 位（本次折叠 ${newlyHidden} / 恢复 ${newlyPromoted}）`);
  }
  return { checked: byPid.size, main, background, newlyHidden, newlyPromoted, usedDecryptedDb };
}
