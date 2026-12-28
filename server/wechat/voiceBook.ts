import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { dataPath, resDir } from "../paths";
import { peopleDb, saveWechatVoiceprint } from "../people";
import { isPersonWxid, ownerWechatIds, personForWechat } from "../peopleGraph";
import { resetVoiceNamesMemo } from "../phone/voiceNames";
import { privacyOn } from "../privacy";
import { saveOwnerWechat } from "../speaker";
import { decryptedDir } from "./brief";
import { resolveToolLaunch } from "./launcher";
import { syncWechatInteractionVisibility } from "./ownerInteract";
import { wechatConfig } from "./source";
import type { VoiceJob, VoiceResult } from "./voiceBookWorker";
import { appDayKey } from "../timezone";

export const VOICE_BOOK_EVERY_MS = 7 * 86400_000;
export const VOICE_BOOK_LOOKBACK_DAYS = 5 * 365;
export const VOICE_BOOK_MAX_SENDERS = 300;
export const VOICE_BOOK_MIN_RAW = 3;

interface BookState { at: number; owner: number; people: number; created?: number }
const stateFile = () => dataPath("voice-book.json");
function readState(): BookState | null {
  try { return JSON.parse(fs.readFileSync(stateFile(), "utf8")) as BookState; } catch { return null; }
}

export function voiceBookOn(): boolean { return process.env.PARTITA_VOICE_BOOK !== "0"; }

export function realWxid(w: string): boolean { return isPersonWxid(w) && !/^\d+$/.test(w.trim()); }

function usableAutoName(name: string, wxid: string): boolean {
  const n = name.trim();
  if (!n || n === wxid) return false;
  if (/^(微信团队|文件传输助手|微信支付|服务通知|系统消息|未知|我)$/.test(n)) return false;
  if (/\d{8,}/.test(n)) return false;
  return true;
}

export function discoverVoiceSenders(
  decrypted: string,
  sinceSec: number,
  owner: string,
  minRaw = VOICE_BOOK_MIN_RAW,
  limit = VOICE_BOOK_MAX_SENDERS,
): { wxids: string[]; counts: Map<string, number> } {
  const counts = new Map<string, number>();
  const msgDir = path.join(decrypted, "message");
  if (!fs.existsSync(msgDir)) return { wxids: [], counts };
  let shards: string[] = [];
  try {
    shards = fs.readdirSync(msgDir).filter((n) => /^message_\d+\.db$/i.test(n)).sort();
  } catch { return { wxids: [], counts }; }
  for (const shard of shards) {
    const file = path.join(msgDir, shard);
    let d: Database.Database | null = null;
    try {
      d = new Database(file, { readonly: true, fileMustExist: true });
      d.pragma("busy_timeout = 2000");
      const name2id = new Map<number, string>();
      for (const r of d.prepare("SELECT rowid, user_name FROM Name2Id").all() as { rowid: number; user_name: unknown }[]) {
        const u = Buffer.isBuffer(r.user_name) ? r.user_name.toString("utf8").trim() : String(r.user_name ?? "").trim();
        if (u) name2id.set(Number(r.rowid), u);
      }
      if (!name2id.size) continue;
      const tables = (d.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'Msg_%'").all() as { name: string }[]).map((r) => r.name);
      for (const table of tables) {
        if (!/^Msg_[0-9a-fA-F]+$/.test(table)) continue;
        try {
          const rows = d.prepare(`SELECT real_sender_id, COUNT(*) AS c FROM [${table}] WHERE (local_type & 65535) = 34 AND create_time >= ? GROUP BY real_sender_id`).all(sinceSec) as { real_sender_id: number; c: number }[];
          for (const r of rows) {
            const wxid = name2id.get(Number(r.real_sender_id ?? 0)) ?? "";
            if (!wxid || wxid === owner || !realWxid(wxid)) continue;
            counts.set(wxid, (counts.get(wxid) ?? 0) + Number(r.c || 0));
          }
        } catch {  }
      }
    } catch {  }
    finally { try { d?.close(); } catch {  } }
  }
  const wxids = [...counts.entries()]
    .filter(([, c]) => c >= minRaw)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([w]) => w);
  return { wxids, counts };
}

export function loadContactNames(decrypted: string): Map<string, { name: string; fromRemark: boolean }> {
  const out = new Map<string, { name: string; fromRemark: boolean }>();
  const candidates = [path.join(decrypted, "contact", "contact.db"), path.join(decrypted, "contact.db")];
  const file = candidates.find((p) => fs.existsSync(p));
  if (!file) return out;
  let d: Database.Database | null = null;
  try {
    d = new Database(file, { readonly: true, fileMustExist: true });
    d.pragma("busy_timeout = 2000");
    for (const r of d.prepare("SELECT username, remark, nick_name, alias FROM contact").all() as { username?: string; remark?: string; nick_name?: string; alias?: string }[]) {
      const wxid = (r.username || "").trim();
      if (!wxid) continue;
      const remark = (r.remark || "").trim();
      const nick = (r.nick_name || "").trim();
      const alias = (r.alias || "").trim();
      if (remark && remark !== wxid) out.set(wxid, { name: remark, fromRemark: true });
      else if (nick && nick !== wxid) out.set(wxid, { name: nick, fromRemark: false });
      else if (alias && alias !== wxid) out.set(wxid, { name: alias, fromRemark: false });
    }
  } catch {  }
  finally { try { d?.close(); } catch {  } }
  return out;
}

export function voiceBookDue(last: number | null, now: number): boolean {
  return !last || now - last >= VOICE_BOOK_EVERY_MS;
}

function workerCommand(): string[] | null {
  const packaged = path.join(path.dirname(process.argv[1] ?? ""), "voiceBookWorker.mjs");
  if (fs.existsSync(packaged)) return [packaged];
  const tsx = path.join(resDir(), "..", "node_modules", "tsx", "dist", "cli.mjs");
  const script = path.join(resDir(), "wechat", "voiceBookWorker.ts");
  if (fs.existsSync(tsx) && fs.existsSync(script)) return [tsx, script];
  return null;
}

let running = false;

export async function runVoiceBook(force = false, now = Date.now()): Promise<string> {
  if (!voiceBookOn()) return "声音名册关着（PARTITA_VOICE_BOOK=0）";
  if (privacyOn()) return "隐私模式开着，不算";
  if (running) return "正在算";
  if (!force && !voiceBookDue(readState()?.at ?? null, now)) return "还没到重算的时候";
  const cfg = wechatConfig();
  const launch = resolveToolLaunch(cfg.toolPath);
  if (!launch) return "找不到微信工具";
  const decrypted = decryptedDir(cfg.toolPath, cfg.backupOutputDir);
  if (!decrypted || !fs.existsSync(decrypted)) return "微信工具还没解出数据";
  const db = peopleDb();
  if (!db) return "人物库没开";
  const owner = [...ownerWechatIds()].find(realWxid) ?? "";
  if (!owner) return "还不知道你自己的微信号";
  const sinceMs = now - VOICE_BOOK_LOOKBACK_DAYS * 86400_000;
  const known = (db.prepare("select distinct key from identities where kind = 'wechat'").all() as { key: string }[])
    .map((r) => r.key).filter((w) => realWxid(w) && w !== owner);
  const discovered = discoverVoiceSenders(decrypted, Math.floor(sinceMs / 1000), owner);
  const others = discovered.wxids.length
    ? discovered.wxids
    : known.slice(0, VOICE_BOOK_MAX_SENDERS);
  const cmd = workerCommand();
  if (!cmd) return "这个版本里没有算声纹的子进程";
  const tmp = path.join(os.tmpdir(), `partita-voice-${process.pid}`);
  const result = path.join(os.tmpdir(), `partita-voice-${process.pid}.json`);
  const job: VoiceJob = {
    tool: { cmd: launch.cmd, args: launch.args, cwd: launch.cwd }, decrypted, owner, senders: [owner, ...others],
    from: appDayKey(sinceMs), tmp, result,
  };
  running = true;
  console.log(`[声音名册] 开始：全量发现 ${discovered.wxids.length} 位发过语音的微信联系人，准备算你和 ${others.length} 个人的声纹（低优先级，语音导出来算完就删）`);
  try {
    const ok = await new Promise<boolean>((resolve) => {
      const child = spawn(process.execPath, cmd, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, SL_VOICE_JOB: JSON.stringify(job) } });
      try { if (child.pid) os.setPriority(child.pid, os.constants.priority.PRIORITY_LOW); } catch {  }
      let buf = "";
      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", (c: string) => {
        buf += c;
        const lines = buf.split(/\r?\n/); buf = lines.pop() ?? "";
        for (const l of lines) {
          try {
            const j = JSON.parse(l) as { stage?: string; error?: string; done?: number; of?: number };
            if (j.stage === "error") console.warn(`[声音名册] 没算成：${j.error}`);
            else if (j.stage === "embed" && j.done) console.log(`[声音名册] 算到第 ${j.done}/${j.of} 个人`);
          } catch {  }
        }
      });
      child.stderr?.resume();
      child.on("close", (code) => resolve(code === 0));
    });
    if (!ok || !fs.existsSync(result)) return "没算成（看上面那行）";
    const r = JSON.parse(fs.readFileSync(result, "utf8")) as VoiceResult;
    if (r.owner) saveOwnerWechat(r.owner.vec);
    const contacts = loadContactNames(decrypted);
    const idOf = db.prepare("select i.person_id from identities i join people p on p.id = i.person_id where i.kind = 'wechat' and i.key = ? and p.is_owner = 0");
    let n = 0, created = 0;
    for (const p of r.people) {
      let pid = (idOf.get(p.wxid) as { person_id: number } | undefined)?.person_id ?? 0;
      if (!pid) {
        const c = contacts.get(p.wxid);
        const name = c?.name || p.name || "";
        if (!usableAutoName(name, p.wxid)) continue;
        pid = personForWechat(p.wxid, name, "voice_book", !!c?.fromRemark, undefined, { visibility: "background" });
        if (pid) created++;
      }
      if (pid) { saveWechatVoiceprint(pid, new Float32Array(p.vec), p.n); n++; }
    }
    syncWechatInteractionVisibility({ decrypted });
    resetVoiceNamesMemo();
    fs.writeFileSync(stateFile(), JSON.stringify({ at: now, owner: r.owner?.n ?? 0, people: n, created } satisfies BookState));
    const msg = `你的声纹用了 ${r.owner?.n ?? 0} 段语音${r.owner ? "" : "（太少，没换）"}；另外 ${n} 个人有了声纹${created ? `（其中新收录 ${created} 人）` : ""}`;
    console.log(`[声音名册] 算完：${msg}`);
    return msg;
  } finally {
    running = false;
    fs.rmSync(result, { force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (/voiceBook\.ts$/.test(process.argv[1] ?? "")) {
  void (async () => {
    const { initPeople } = await import("../people");
    initPeople();
    console.log(await runVoiceBook(true));
    process.exit(0);
  })();
}
