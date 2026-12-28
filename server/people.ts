import Database from "better-sqlite3";
import fs from "node:fs";
import { dataPath } from "./paths";
import { entityGraphReady, ingestPersonRelationToGraph } from "./memory/entityGraph";
import { privacyOn } from "./privacy";
import { memoryDb } from "./memory";
import { wipeLiveVoiceClips } from "./liveVoiceClips";
import { extractCoreChineseName, pinyinKey } from "./nameCandidates";
import { recordAmbientBystanderSpeech } from "./observed/ambientWorld";

const DB_PATH = dataPath("people.db");

let db: Database.Database | null = null;

export function initPeople(file: string = DB_PATH): boolean {
  if (db) return true;
  try {
    db = new Database(file);
    db.pragma("journal_mode = WAL");
    db.pragma("busy_timeout = 3000");
    db.pragma("foreign_keys = ON");
    db.exec(`
      CREATE TABLE IF NOT EXISTS people (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        label          TEXT NOT NULL,                      -- 「某人1」→ 主人命名 →「小李」
        named_by_owner INTEGER NOT NULL DEFAULT 0,         -- 自动编号 vs 主人起的名，可信度天差地别
        is_owner       INTEGER NOT NULL DEFAULT 0,         -- ★ 主人也要在图里，否则画不出关系
        first_heard_at TEXT NOT NULL,
        last_heard_at  TEXT NOT NULL,
        encounter_count INTEGER NOT NULL DEFAULT 0         -- "是不是第一次见""多久见一次"
      );
      CREATE TABLE IF NOT EXISTS voiceprints (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        person_id  INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
        vec        BLOB NOT NULL,                          -- Float32Array 原样存，192 维 = 768 字节
        captured_at TEXT NOT NULL,
        quality    REAL NOT NULL DEFAULT 0                 -- 这条录得好不好（段长/音量），将来挑代表用
      );
      CREATE INDEX IF NOT EXISTS idx_vp_person ON voiceprints(person_id);
      CREATE TABLE IF NOT EXISTS utterances (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        person_id  INTEGER REFERENCES people(id) ON DELETE SET NULL,  -- ★ 可空：先存下来，认不出就留空
        text       TEXT NOT NULL,
        heard_at   TEXT NOT NULL,
        addressed_to_pet INTEGER NOT NULL DEFAULT 0,        -- 是不是冲桌宠说的（§4.2 那根真正的轴）
        peak_rms   REAL NOT NULL DEFAULT 0,                 -- 段峰值音量：将来回看"这句是不是远场"
        blocked    INTEGER NOT NULL DEFAULT 0               -- ★ 被隐私闸拦下的：留在本机，但不进上下文
      );
      CREATE INDEX IF NOT EXISTS idx_utt_person ON utterances(person_id);
      CREATE INDEX IF NOT EXISTS idx_utt_heard ON utterances(heard_at);
      -- 👥 别人的名字有几种写法（2026-09-24 主人：「别人的姓名我也希望进行统一」）。
      --    转写后把同音写法统一成 people.label（nameUnify.ts）。★ 只有主人点头合并的才进来
      CREATE TABLE IF NOT EXISTS person_aliases (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        person_id  INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
        alias      TEXT NOT NULL UNIQUE,
        added_at   TEXT NOT NULL
      );
      -- 主人说「不是人名」的候选，下次别再列出来
      CREATE TABLE IF NOT EXISTS name_ignores (
        name       TEXT PRIMARY KEY,
        added_at   TEXT NOT NULL
      );
      -- 👥 人物页（2026-10-16，方案 docs/PARTITA_人物页方案.md）：一个人的几种身份、人和人之间数得出来的关系、标签。
      --    ★ 只存身份 / 次数 / 时间 / 在哪个群，【聊天原文不进这里】（原文在见闻库）
      CREATE TABLE IF NOT EXISTS identities (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        person_id  INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
        kind       TEXT NOT NULL,                  -- wechat＝微信号 / wechat_nick＝在某个群里的昵称 / name＝别的写法
        key        TEXT NOT NULL,                  -- 微信号 / 「群id 微信号」/ 名字
        display    TEXT NOT NULL DEFAULT '',
        source     TEXT NOT NULL DEFAULT '',       -- address_book / chat / owner …
        first_seen TEXT NOT NULL,
        last_seen  TEXT NOT NULL,
        UNIQUE(kind, key)
      );
      CREATE INDEX IF NOT EXISTS idx_ident_person ON identities(person_id);
      CREATE TABLE IF NOT EXISTS relations (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        a_id       INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
        b_id       INTEGER NOT NULL DEFAULT 0,     -- 0＝主人（不用非得有一行「主人」）
        kind       TEXT NOT NULL,                  -- private_chat＝跟主人私聊 / in_group＝在群里说话 / replied＝回过 b / mentioned＝@过 b
        scope      TEXT NOT NULL DEFAULT '',       -- 群 id（私聊为空）
        count      INTEGER NOT NULL DEFAULT 0,
        last_at    TEXT,
        UNIQUE(a_id, b_id, kind, scope)
      );
      CREATE INDEX IF NOT EXISTS idx_rel_a ON relations(a_id);
      CREATE INDEX IF NOT EXISTS idx_rel_b ON relations(b_id);
      -- 💬 他跟你是什么关系（chatCard.REL_KINDS）：owner＝你在人物页定的 / guess＝模型从私聊猜的（confirmed=0，你点了「对」才 1）
      CREATE TABLE IF NOT EXISTS person_relation (
        person_id  INTEGER PRIMARY KEY REFERENCES people(id) ON DELETE CASCADE,
        kind       TEXT NOT NULL,
        source     TEXT NOT NULL,
        confirmed  INTEGER NOT NULL DEFAULT 1,
        quote      TEXT NOT NULL DEFAULT '',
        at         TEXT NOT NULL
      );
      -- 💬 他跟别人之间的关系：「a 是 b 的 rel」（导师 / 同事 / 女朋友…），从群聊 / 私聊里读出来的，附原话；猜的 confirmed=0
      CREATE TABLE IF NOT EXISTS person_links (
        a_id       INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
        b_id       INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
        rel        TEXT NOT NULL,
        quote      TEXT NOT NULL DEFAULT '',
        source     TEXT NOT NULL,
        confirmed  INTEGER NOT NULL DEFAULT 0,
        at         TEXT NOT NULL,
        PRIMARY KEY (a_id, b_id)
      );
      -- 💬 聊天要点卡（按关系换栏目）：只存结论和作出处的那一两句原话，聊天原文不存
      CREATE TABLE IF NOT EXISTS chat_cards (
        person_id  INTEGER PRIMARY KEY REFERENCES people(id) ON DELETE CASCADE,
        kind       TEXT NOT NULL,
        body       TEXT NOT NULL,                  -- JSON：{ rhythm: string[], sections: [...] }
        made_at    TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS person_tags (
        person_id  INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
        tag        TEXT NOT NULL,
        source     TEXT NOT NULL,                  -- wechat_label＝你在微信打的 / owner＝你在人物页加的 / guess＝模型猜的
        confirmed  INTEGER NOT NULL DEFAULT 1,     -- 猜的先是 0，你点了「对」才 1
        added_at   TEXT NOT NULL,
        PRIMARY KEY (person_id, tag)
      );
      -- 👥 跟主人共同的群（peopleCircles.ts）：只存群名和人数，算不到聊天内容；每小时整表重算
      CREATE TABLE IF NOT EXISTS person_circles (
        person_id  INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
        name       TEXT NOT NULL,
        size       INTEGER NOT NULL,
        PRIMARY KEY (person_id, name)
      );
      -- 凭这批共同群猜过关系了（群变了才再猜）
      CREATE TABLE IF NOT EXISTS circle_guess (
        person_id  INTEGER PRIMARY KEY REFERENCES people(id) ON DELETE CASCADE,
        sig        TEXT NOT NULL,
        at         TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS chat_groups (
        id         TEXT PRIMARY KEY,               -- 微信群 id
        name       TEXT NOT NULL,
        last_seen  TEXT NOT NULL
      );
      -- 💬 上张要点卡之后又聊了几条（私聊两边都算 + 群里一来一回的那几句）；够 50 自动重出、重出后归零。只存条数，不存原文
      CREATE TABLE IF NOT EXISTS card_new (
        person_id  INTEGER PRIMARY KEY REFERENCES people(id) ON DELETE CASCADE,
        n          INTEGER NOT NULL DEFAULT 0
      );
      -- 🎙 电脑实时麦试听片段索引（音频 WAV 存 <dataDir>/live-voice-clips/，删人/删库一起清）
      CREATE TABLE IF NOT EXISTS live_voice_clips (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        person_id   INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
        file        TEXT NOT NULL,
        text        TEXT NOT NULL DEFAULT '',
        duration_ms INTEGER NOT NULL DEFAULT 0,
        peak_rms    REAL NOT NULL DEFAULT 0,
        captured_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_live_clips_person ON live_voice_clips(person_id);
      -- 🏷 多义称呼与暂存候选（mode='multi' 多人共用按场景区分 / mode='deferred' 暂时无法判断）
      CREATE TABLE IF NOT EXISTS ambiguous_names (
        name       TEXT PRIMARY KEY,
        mode       TEXT NOT NULL,
        note       TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL
      );
      -- 🏷 支持一对多的称呼表（允许多个不同人物共用「某老师 / 王总」并各自带场景备注，无需微信号）
      CREATE TABLE IF NOT EXISTS person_callings (
        person_id  INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
        calling    TEXT NOT NULL,
        scene_hint TEXT NOT NULL DEFAULT '',
        added_at   TEXT NOT NULL,
        PRIMARY KEY (person_id, calling)
      );
      CREATE INDEX IF NOT EXISTS idx_person_callings_name ON person_callings(calling);
      -- 🤝 长期共同记忆（sharedMemories.ts）：一起玩过 / 安利过 / 去过 / 共同梗 / 一起做过的事；只存一句结论 + 锚点词，不存原文；只增不覆盖
      CREATE TABLE IF NOT EXISTS person_shared_memories (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        person_id    INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
        category     TEXT NOT NULL,
        summary      TEXT NOT NULL,
        anchors_json TEXT NOT NULL DEFAULT '[]',
        evidence_at  INTEGER NOT NULL,             -- 最早那句原话的时刻（毫秒）
        updated_at   INTEGER NOT NULL              -- 最近一次被（再）抽到（毫秒）
      );
      CREATE INDEX IF NOT EXISTS idx_shared_mem_person ON person_shared_memories(person_id);
      -- 🪪 对方通过 Partita 资料卡扫码导入的自填名片（称呼/简介/喜好/避雷/基本信息，source='self_card'，绝不覆盖主人备注）
      CREATE TABLE IF NOT EXISTS person_profile_cards (
        person_id    INTEGER PRIMARY KEY REFERENCES people(id) ON DELETE CASCADE,
        card_json    TEXT NOT NULL,
        modules_json TEXT NOT NULL DEFAULT '[]',
        source       TEXT NOT NULL DEFAULT 'self_card',
        imported_at  TEXT NOT NULL
      );
    `);
    try { db.exec("ALTER TABLE people ADD COLUMN label_source TEXT NOT NULL DEFAULT 'auto'"); } catch {  }
    try { db.exec("ALTER TABLE people ADD COLUMN status TEXT NOT NULL DEFAULT 'active'"); } catch {  }
    try { db.exec("ALTER TABLE people ADD COLUMN visibility TEXT NOT NULL DEFAULT 'main'"); } catch {  }
    const n = db.prepare("select count(*) as n from people").get() as { n: number };
    const u = db.prepare("select count(*) as n from utterances").get() as { n: number };
    console.log(`[人物库] 就绪：${DB_PATH}  人 ${n.n} 位，听过的话 ${u.n} 句`);
    return true;
  } catch (e) {
    console.error("[人物库] 打开失败（关于别人的记录这次不会留，不影响对话）：", e);
    db = null;
    return false;
  }
}

export function peopleReady(): boolean { return db !== null; }
export function peopleDb(): Database.Database | null { return db; }

const storeBlocked = (): boolean => privacyOn();

const nowIso = () => new Date().toISOString();
const toBlob = (v: Float32Array) => Buffer.from(v.buffer, v.byteOffset, v.byteLength);
const fromBlob = (b: Buffer): Float32Array => {
  const len = b.byteLength - (b.byteLength % 4);
  if (len <= 0) return new Float32Array(0);
  const copy = new Uint8Array(len);
  copy.set(b.subarray(0, len));
  return new Float32Array(copy.buffer, 0, len / 4);
};

export interface KnownPerson { id: number; label: string; vecs: Float32Array[] }

export function loadPeople(): KnownPerson[] {
  if (!db) return [];
  try {
    const people = db.prepare("select id, label from people where is_owner = 0").all() as { id: number; label: string }[];
    const vp = db.prepare("select person_id, vec from voiceprints").all() as { person_id: number; vec: Buffer }[];
    return people.map((p) => ({
      id: p.id, label: p.label,
      vecs: vp.filter((v) => v.person_id === p.id).map((v) => fromBlob(v.vec)),
    }));
  } catch (e) { console.error("[人物库] 读取失败：", e); return []; }
}

export function addPerson(label: string): number {
  if (!db || storeBlocked()) return 0;
  try {
    const t = nowIso();
    const r = db.prepare(
      "insert into people (label, named_by_owner, is_owner, first_heard_at, last_heard_at, encounter_count) values (?, 0, 0, ?, ?, 1)",
    ).run(label, t, t);
    return Number(r.lastInsertRowid);
  } catch (e) { console.error("[人物库] 记人失败：", e); return 0; }
}

export const ENCOUNTER_GAP_MS = 30 * 60_000;

export function touchPerson(id: number, opts: { now?: number; encounterGapMs?: number } = {}): void {
  if (!db || !id || storeBlocked()) return;
  try {
    const now = Number.isFinite(opts.now) ? Number(opts.now) : Date.now();
    const gap = Number.isFinite(opts.encounterGapMs) ? Math.max(0, Number(opts.encounterGapMs)) : ENCOUNTER_GAP_MS;
    const row = db.prepare("select last_heard_at, encounter_count from people where id = ?").get(id) as { last_heard_at: string; encounter_count: number } | undefined;
    if (!row) return;
    const prevMs = Date.parse(row.last_heard_at);
    const isNewEncounter = row.encounter_count <= 0 || !Number.isFinite(prevMs) || now - prevMs >= gap;
    const iso = new Date(now).toISOString();
    if (isNewEncounter) {
      db.prepare("update people set last_heard_at = ?, encounter_count = encounter_count + 1 where id = ?").run(iso, id);
    } else {
      db.prepare("update people set last_heard_at = ? where id = ?").run(iso, id);
    }
  } catch (e) { console.error("[人物库] 更新失败：", e); }
}

export interface PersonEncounterSummary {
  id: number;
  label: string;
  namedByOwner: boolean;
  firstHeardAt: string;
  lastHeardAt: string;
  encounterCount: number;
  isFirstTime: boolean;
  frequencyHint: string;
}

export function describeEncounterFrequency(
  input: { encounterCount: number; firstHeardAt: string; lastHeardAt: string },
  now = Date.now(),
): { isFirstTime: boolean; frequencyHint: string } {
  const count = Math.max(0, Math.trunc(input.encounterCount));
  if (count <= 1) return { isFirstTime: true, frequencyHint: "第一次听到" };
  const lastMs = Date.parse(input.lastHeardAt);
  const firstMs = Date.parse(input.firstHeardAt);
  const daysAgo = Number.isFinite(lastMs) ? Math.max(0, Math.floor((now - lastMs) / 86_400_000)) : -1;
  const spanDays = Number.isFinite(firstMs) && Number.isFinite(lastMs)
    ? Math.max(1, Math.ceil((lastMs - firstMs) / 86_400_000))
    : 1;
  if (daysAgo === 0) {
    return {
      isFirstTime: false,
      frequencyHint: count >= 4 && spanDays <= 14 ? `听见过 ${count} 次（最近常碰到）` : `听见过 ${count} 次（今天也听见过）`,
    };
  }
  if (daysAgo > 0) {
    return {
      isFirstTime: false,
      frequencyHint: `听见过 ${count} 次（上次约 ${daysAgo} 天前）`,
    };
  }
  return { isFirstTime: false, frequencyHint: `听见过 ${count} 次` };
}

export function getPersonEncounterSummary(id: number, now = Date.now()): PersonEncounterSummary | null {
  if (!db || !id) return null;
  try {
    const row = db.prepare(
      "select id, label, named_by_owner, first_heard_at, last_heard_at, encounter_count from people where id = ? and is_owner = 0",
    ).get(id) as {
      id: number;
      label: string;
      named_by_owner: number;
      first_heard_at: string;
      last_heard_at: string;
      encounter_count: number;
    } | undefined;
    if (!row) return null;
    const freq = describeEncounterFrequency({
      encounterCount: row.encounter_count,
      firstHeardAt: row.first_heard_at,
      lastHeardAt: row.last_heard_at,
    }, now);
    return {
      id: row.id,
      label: row.label,
      namedByOwner: !!row.named_by_owner,
      firstHeardAt: row.first_heard_at,
      lastHeardAt: row.last_heard_at,
      encounterCount: row.encounter_count,
      isFirstTime: freq.isFirstTime,
      frequencyHint: freq.frequencyHint,
    };
  } catch { return null; }
}

export const MAX_LIVE_VOICEPRINTS_PER_PERSON = 30;

export function addVoiceprint(personId: number, vec: Float32Array, quality = 0): void {
  if (!db || !personId || storeBlocked()) return;
  try {
    db.prepare("insert into voiceprints (person_id, vec, captured_at, quality) values (?, ?, ?, ?)").run(personId, toBlob(vec), nowIso(), quality);
    db.prepare(
      "delete from voiceprints where person_id = ? and id not in (select id from voiceprints where person_id = ? order by quality desc, id desc limit ?)",
    ).run(personId, personId, MAX_LIVE_VOICEPRINTS_PER_PERSON);
  }
  catch (e) { console.error("[人物库] 存声纹失败：", e); }
}

function ensureWechatVp(d: Database.Database): void {
  d.exec("CREATE TABLE IF NOT EXISTS wechat_voiceprints (person_id INTEGER PRIMARY KEY REFERENCES people(id) ON DELETE CASCADE, vec BLOB NOT NULL, n INTEGER NOT NULL, made_at TEXT NOT NULL)");
}
export function saveWechatVoiceprint(personId: number, vec: Float32Array, n: number): void {
  if (!db || !personId || storeBlocked()) return;
  try {
    ensureWechatVp(db);
    db.prepare("insert into wechat_voiceprints (person_id, vec, n, made_at) values (?, ?, ?, ?) on conflict(person_id) do update set vec = excluded.vec, n = excluded.n, made_at = excluded.made_at")
      .run(personId, toBlob(vec), n, nowIso());
  } catch (e) { console.error("[人物库] 存微信语音声纹失败：", e); }
}
export function wechatVoiceprints(): { personId: number; label: string; n: number; vec: Float32Array }[] {
  if (!db) return [];
  try {
    ensureWechatVp(db);
    return (db.prepare("select w.person_id, p.label, w.n, w.vec from wechat_voiceprints w join people p on p.id = w.person_id where p.is_owner = 0").all() as { person_id: number; label: string; n: number; vec: Buffer }[])
      .map((r) => ({ personId: r.person_id, label: r.label, n: r.n, vec: fromBlob(r.vec) }));
  } catch { return []; }
}

export const PHONE_VP_KEEP = 5;
export const NEARFIELD_VP_KEEP = 5;
function ensurePhoneVp(d: Database.Database): void {
  d.exec("CREATE TABLE IF NOT EXISTS phone_voiceprints (id INTEGER PRIMARY KEY AUTOINCREMENT, person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, vec BLOB NOT NULL, n INTEGER NOT NULL, made_at TEXT NOT NULL)");
  try { d.exec("ALTER TABLE phone_voiceprints ADD COLUMN centered INTEGER NOT NULL DEFAULT 0"); } catch {  }
  try { d.exec("ALTER TABLE phone_voiceprints ADD COLUMN note TEXT NOT NULL DEFAULT ''"); } catch {  }
  d.exec("CREATE TABLE IF NOT EXISTS phone_noise_prints (id INTEGER PRIMARY KEY AUTOINCREMENT, vec BLOB NOT NULL, n INTEGER NOT NULL, made_at TEXT NOT NULL)");
}
function ensureNearfieldVp(d: Database.Database): void {
  d.exec("CREATE TABLE IF NOT EXISTS nearfield_voiceprints (id INTEGER PRIMARY KEY AUTOINCREMENT, person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE, vec BLOB NOT NULL, n INTEGER NOT NULL, source TEXT NOT NULL DEFAULT 'meeting', note TEXT NOT NULL DEFAULT '', made_at TEXT NOT NULL)");
}
export function savePhoneVoiceprint(personId: number, vec: Float32Array, n: number, note = ""): boolean {
  if (!db || !personId || storeBlocked()) return false;
  try {
    ensurePhoneVp(db);
    db.prepare("insert into phone_voiceprints (person_id, vec, n, made_at, centered, note) values (?, ?, ?, ?, 1, ?)").run(personId, toBlob(vec), n, nowIso(), note.slice(0, 80));
    db.prepare("delete from phone_voiceprints where person_id = ? and id not in (select id from phone_voiceprints where person_id = ? order by id desc limit ?)").run(personId, personId, PHONE_VP_KEEP);
    return true;
  } catch (e) { console.error("[人物库] 存手机声纹失败：", e); return false; }
}
export function phoneVoiceprints(): { id: number; personId: number; label: string; isOwner: boolean; centered: boolean; n: number; note: string; madeAt: string; vec: Float32Array }[] {
  if (!db) return [];
  try {
    ensurePhoneVp(db);
    return (db.prepare("select v.id, v.person_id, p.label, p.is_owner, v.centered, v.n, v.note, v.made_at, v.vec from phone_voiceprints v join people p on p.id = v.person_id order by v.id desc").all() as { id: number; person_id: number; label: string; is_owner: number; centered: number; n: number; note: string; made_at: string; vec: Buffer }[])
      .map((r) => ({ id: r.id, personId: r.person_id, label: r.label, isOwner: r.is_owner === 1, centered: r.centered === 1, n: r.n, note: r.note || "", madeAt: r.made_at, vec: fromBlob(r.vec) }));
  } catch { return []; }
}
export function saveNearfieldVoiceprint(personId: number, vec: Float32Array, n: number, source = "meeting", note = ""): boolean {
  if (!db || !personId || storeBlocked()) return false;
  try {
    ensureNearfieldVp(db);
    db.prepare("insert into nearfield_voiceprints (person_id, vec, n, source, note, made_at) values (?, ?, ?, ?, ?, ?)").run(personId, toBlob(vec), n, source.slice(0, 24), note.slice(0, 80), nowIso());
    db.prepare("delete from nearfield_voiceprints where person_id = ? and id not in (select id from nearfield_voiceprints where person_id = ? order by id desc limit ?)").run(personId, personId, NEARFIELD_VP_KEEP);
    return true;
  } catch (e) { console.error("[人物库] 存会议/通话声纹失败：", e); return false; }
}
export function nearfieldVoiceprints(): { id: number; personId: number; label: string; isOwner: boolean; n: number; source: string; note: string; madeAt: string; vec: Float32Array }[] {
  if (!db) return [];
  try {
    ensureNearfieldVp(db);
    return (db.prepare("select v.id, v.person_id, p.label, p.is_owner, v.n, v.source, v.note, v.made_at, v.vec from nearfield_voiceprints v join people p on p.id = v.person_id order by v.id desc").all() as { id: number; person_id: number; label: string; is_owner: number; n: number; source: string; note: string; made_at: string; vec: Buffer }[])
      .map((r) => ({ id: r.id, personId: r.person_id, label: r.label, isOwner: r.is_owner === 1, n: r.n, source: r.source, note: r.note || "", madeAt: r.made_at, vec: fromBlob(r.vec) }));
  } catch { return []; }
}
export function saveNoisePrint(vec: Float32Array, n: number): boolean {
  if (!db || storeBlocked()) return false;
  try {
    ensurePhoneVp(db);
    db.prepare("insert into phone_noise_prints (vec, n, made_at) values (?, ?, ?)").run(toBlob(vec), n, nowIso());
    db.prepare("delete from phone_noise_prints where id not in (select id from phone_noise_prints order by id desc limit 20)").run();
    return true;
  } catch (e) { console.error("[人物库] 存杂音失败：", e); return false; }
}
export function noisePrints(): Float32Array[] {
  if (!db) return [];
  try { ensurePhoneVp(db); return (db.prepare("select vec from phone_noise_prints").all() as { vec: Buffer }[]).map((r) => fromBlob(r.vec)); } catch { return []; }
}
export function listNoisePrints(): { id: number; n: number; madeAt: string }[] {
  if (!db) return [];
  try {
    ensurePhoneVp(db);
    return (db.prepare("select id, n, made_at from phone_noise_prints order by id desc").all() as { id: number; n: number; made_at: string }[])
      .map((r) => ({ id: r.id, n: r.n, madeAt: r.made_at }));
  } catch { return []; }
}
export interface PersonVoiceprintsView {
  wechat: { n: number; madeAt: string } | null;
  nearfield: { id: number; n: number; source: string; note: string; madeAt: string }[];
  phone: { id: number; n: number; centered: boolean; note: string; madeAt: string }[];
  live: { id: number; quality: number; capturedAt: string }[];
}
export function listPersonVoiceprints(personId: number): PersonVoiceprintsView {
  const empty: PersonVoiceprintsView = { wechat: null, nearfield: [], phone: [], live: [] };
  if (!db || !personId) return empty;
  try {
    ensureWechatVp(db); ensurePhoneVp(db); ensureNearfieldVp(db);
    const wx = db.prepare("select n, made_at from wechat_voiceprints where person_id = ?").get(personId) as { n: number; made_at: string } | undefined;
    const nearfield = (db.prepare("select id, n, source, note, made_at from nearfield_voiceprints where person_id = ? order by id desc").all(personId) as { id: number; n: number; source: string; note: string; made_at: string }[])
      .map((r) => ({ id: r.id, n: r.n, source: r.source, note: r.note || "", madeAt: r.made_at }));
    const phone = (db.prepare("select id, n, centered, note, made_at from phone_voiceprints where person_id = ? order by id desc").all(personId) as { id: number; n: number; centered: number; note: string; made_at: string }[])
      .map((r) => ({ id: r.id, n: r.n, centered: r.centered === 1, note: r.note || "", madeAt: r.made_at }));
    const live = (db.prepare("select id, quality, captured_at from voiceprints where person_id = ? order by id desc").all(personId) as { id: number; quality: number; captured_at: string }[])
      .map((r) => ({ id: r.id, quality: r.quality, capturedAt: r.captured_at }));
    return { wechat: wx ? { n: wx.n, madeAt: wx.made_at } : null, nearfield, phone, live };
  } catch { return empty; }
}
export function deletePersonVoiceprint(kind: "phone" | "nearfield" | "wechat" | "live" | "noise", id: number, personId?: number): boolean {
  if (!db) return false;
  try {
    ensureWechatVp(db); ensurePhoneVp(db); ensureNearfieldVp(db);
    if (kind === "noise") return db.prepare("delete from phone_noise_prints where id = ?").run(id).changes > 0;
    if (kind === "wechat") {
      const pid = personId || id;
      return pid > 0 && db.prepare("delete from wechat_voiceprints where person_id = ?").run(pid).changes > 0;
    }
    const table = kind === "phone" ? "phone_voiceprints" : kind === "nearfield" ? "nearfield_voiceprints" : "voiceprints";
    if (personId && personId > 0) return db.prepare(`delete from ${table} where id = ? and person_id = ?`).run(id, personId).changes > 0;
    return db.prepare(`delete from ${table} where id = ?`).run(id).changes > 0;
  } catch (e) { console.error("[人物库] 删声纹失败：", e); return false; }
}
export function listVoiceprintBook(): {
  people: {
    personId: number; label: string; isOwner: boolean;
    wechatN: number;
    phone: { id: number; n: number; centered: boolean; note: string; madeAt: string }[];
    nearfield: { id: number; n: number; source: string; note: string; madeAt: string }[];
  }[];
  noise: { id: number; n: number; madeAt: string }[];
  wechatCount: number;
} {
  if (!db) return { people: [], noise: [], wechatCount: 0 };
  try {
    ensureWechatVp(db); ensurePhoneVp(db); ensureNearfieldVp(db);
    const wxMap = new Map<number, number>();
    for (const r of db.prepare("select person_id, n from wechat_voiceprints").all() as { person_id: number; n: number }[]) wxMap.set(r.person_id, r.n);
    const by = new Map<number, {
      personId: number; label: string; isOwner: boolean; wechatN: number;
      phone: { id: number; n: number; centered: boolean; note: string; madeAt: string }[];
      nearfield: { id: number; n: number; source: string; note: string; madeAt: string }[];
    }>();
    const ensure = (pid: number, label: string, isOwner: boolean) => {
      let cur = by.get(pid);
      if (!cur) { cur = { personId: pid, label: isOwner ? "我自己" : label, isOwner, wechatN: wxMap.get(pid) ?? 0, phone: [], nearfield: [] }; by.set(pid, cur); }
      return cur;
    };
    for (const r of db.prepare("select v.id, v.person_id, p.label, p.is_owner, v.n, v.centered, v.note, v.made_at from phone_voiceprints v join people p on p.id = v.person_id order by v.id desc").all() as { id: number; person_id: number; label: string; is_owner: number; n: number; centered: number; note: string; made_at: string }[]) {
      ensure(r.person_id, r.label, r.is_owner === 1).phone.push({ id: r.id, n: r.n, centered: r.centered === 1, note: r.note || "", madeAt: r.made_at });
    }
    for (const r of db.prepare("select v.id, v.person_id, p.label, p.is_owner, v.n, v.source, v.note, v.made_at from nearfield_voiceprints v join people p on p.id = v.person_id order by v.id desc").all() as { id: number; person_id: number; label: string; is_owner: number; n: number; source: string; note: string; made_at: string }[]) {
      ensure(r.person_id, r.label, r.is_owner === 1).nearfield.push({ id: r.id, n: r.n, source: r.source, note: r.note || "", madeAt: r.made_at });
    }
    const people = [...by.values()].sort((a, b) => Number(b.isOwner) - Number(a.isOwner) || (b.phone.length + b.nearfield.length) - (a.phone.length + a.nearfield.length));
    return { people, noise: listNoisePrints(), wechatCount: wxMap.size };
  } catch { return { people: [], noise: [], wechatCount: 0 }; }
}
export function ownerPersonId(): number {
  if (!db) return 0;
  try { return (db.prepare("select id from people where is_owner = 1 order by id limit 1").get() as { id: number } | undefined)?.id ?? 0; } catch { return 0; }
}
export function peopleForPick(limit = 200): { id: number; label: string }[] {
  if (!db) return [];
  try {
    return db.prepare(`
      select p.id, p.label from people p
      where p.is_owner = 0 and coalesce(p.status, 'active') != 'uncertain'
      order by
        case when coalesce(p.visibility, 'main') = 'main' then 0 else 1 end asc,
        (select count(*) from identities i where i.person_id = p.id and i.kind = 'wechat') desc,
        p.last_heard_at desc
      limit ?
    `).all(limit) as { id: number; label: string }[];
  } catch { return []; }
}

export interface UtteranceRow {
  personId: number | null;
  text: string;
  addressedToPet: boolean;
  peakRms?: number;
  blocked?: boolean;
}

export function addUtterance(u: UtteranceRow): void {
  if (!db || storeBlocked()) return;
  try {
    db.prepare(
      "insert into utterances (person_id, text, heard_at, addressed_to_pet, peak_rms, blocked) values (?, ?, ?, ?, ?, ?)",
    ).run(u.personId, u.text, nowIso(), u.addressedToPet ? 1 : 0, u.peakRms ?? 0, u.blocked ? 1 : 0);
    if (!u.addressedToPet && !u.blocked) {
      let speakerLabel = "旁人";
      let isOwner = false;
      if (u.personId) {
        const p = db.prepare("select label, is_owner from people where id = ?").get(u.personId) as { label: string; is_owner: number } | undefined;
        if (p) {
          isOwner = p.is_owner === 1;
          speakerLabel = p.label || "旁人";
        }
      }
      if (!isOwner) {
        recordAmbientBystanderSpeech({
          text: u.text,
          speakerLabel,
          addressedToPet: u.addressedToPet,
          blocked: u.blocked,
          isOwner,
        });
      }
    }
  } catch (e) { console.error("[人物库] 记录失败：", e); }
}

export function pruneOldGuestUtterances(keepDays = 180, now = Date.now()): number {
  if (!db) return 0;
  const cutoffIso = new Date(now - Math.max(30, keepDays) * 86_400_000).toISOString();
  try {
    const r = db.prepare(
      `DELETE FROM utterances WHERE heard_at < ? AND (person_id IS NULL OR person_id NOT IN (SELECT id FROM people WHERE is_owner = 1))`,
    ).run(cutoffIso);
    return r.changes;
  } catch {
    return 0;
  }
}

export function wipePeople(): boolean {
  try {
    db?.close();
    db = null;
    for (const f of [DB_PATH, `${DB_PATH}-wal`, `${DB_PATH}-shm`]) if (fs.existsSync(f)) fs.unlinkSync(f);
    wipeLiveVoiceClips();
    try { memoryDb()?.prepare("UPDATE episodes SET speaker_person_id = NULL WHERE speaker_person_id IS NOT NULL").run(); } catch {  }
    console.log("[人物库] 已整个删除（关于别人的记录一条不剩）");
    return true;
  } catch (e) { console.error("[人物库] 删除失败：", e); return false; }
}

export interface PersonView {
  id: number;
  label: string;
  namedByOwner: boolean;
  firstHeardAt: string;
  lastHeardAt: string;
  encounterCount: number;
  utterances: number;
  aliases: string[];
}

export function listPeopleView(): PersonView[] {
  if (!db) return [];
  try {
    return db.prepare(`
      select p.id, p.label, p.named_by_owner, p.first_heard_at, p.last_heard_at, p.encounter_count,
             (select count(*) from utterances u where u.person_id = p.id) as utts
      from people p where p.is_owner = 0
      order by p.last_heard_at desc
    `).all().map((r: any) => ({
      id: r.id, label: r.label, namedByOwner: !!r.named_by_owner,
      firstHeardAt: r.first_heard_at, lastHeardAt: r.last_heard_at,
      encounterCount: r.encounter_count, utterances: r.utts,
      aliases: (db!.prepare("select alias from person_aliases where person_id = ? order by alias").all(r.id) as { alias: string }[]).map((a) => a.alias),
    }));
  } catch (e) { console.error("[人物库] 列表失败：", e); return []; }
}

export function renamePerson(id: number, label: string): boolean {
  if (!db || !id) return false;
  const name = label.trim().slice(0, 20);
  if (!name) return false;
  try {
    db.prepare("update people set label = ?, named_by_owner = 1, label_source = 'owner', status = 'active', visibility = 'main' where id = ?").run(name, id);
    console.log(`[人物库] #${id} 改名为「${name}」`);
    if (entityGraphReady()) {
      try { ingestPersonRelationToGraph({ name, sourceChannel: "people_rename" }); } catch {  }
    }
    return true;
  } catch (e) { console.error("[人物库] 改名失败：", e); return false; }
}

export function setPersonStatus(id: number, status: "active" | "uncertain"): boolean {
  if (!db || !id || (status !== "active" && status !== "uncertain")) return false;
  try {
    const r = db.prepare("update people set status = ? where id = ? and is_owner = 0").run(status, id);
    if (r.changes) console.log(`[人物库] #${id} 状态改为 ${status === "uncertain" ? "无法判断（暂存）" : "正常"}`);
    return r.changes > 0;
  } catch { return false; }
}

export function setPersonVisibility(id: number, visibility: "main" | "background"): boolean {
  if (!db || !id || (visibility !== "main" && visibility !== "background")) return false;
  try {
    const r = db.prepare("update people set visibility = ? where id = ? and is_owner = 0").run(visibility, id);
    return r.changes > 0;
  } catch { return false; }
}

export interface AmbiguousNameRecord { name: string; mode: "multi" | "deferred"; note: string; updatedAt: string }

export function markAmbiguousName(names: readonly string[], mode: "multi" | "deferred", note = ""): boolean {
  if (!db || (mode !== "multi" && mode !== "deferred")) return false;
  try {
    const t = nowIso();
    const cleanNote = (note || "").trim().slice(0, 60);
    const put = db.prepare(
      "insert into ambiguous_names (name, mode, note, updated_at) values (?, ?, ?, ?) on conflict(name) do update set mode = excluded.mode, note = excluded.note, updated_at = excluded.updated_at",
    );
    let n = 0;
    for (const raw of names) {
      const s = String(raw || "").trim().slice(0, 20);
      if (!s) continue;
      put.run(s, mode, cleanNote, t);
      n++;
    }
    if (n) console.log(`[人物库] 标记「${names.join(" / ")}」为 ${mode === "multi" ? "多人共用称呼（按场景区分）" : "无法判断（暂存）"}`);
    return n > 0;
  } catch { return false; }
}

export function unmarkAmbiguousName(name: string): boolean {
  if (!db) return false;
  const s = (name || "").trim();
  if (!s) return false;
  try { return db.prepare("delete from ambiguous_names where name = ?").run(s).changes > 0; }
  catch { return false; }
}

export function listAmbiguousNames(): AmbiguousNameRecord[] {
  if (!db) return [];
  try {
    return (db.prepare("select name, mode, note, updated_at from ambiguous_names order by updated_at desc").all() as { name: string; mode: string; note: string; updated_at: string }[])
      .map((r) => ({ name: r.name, mode: r.mode === "multi" ? "multi" : "deferred", note: r.note || "", updatedAt: r.updated_at }));
  } catch { return []; }
}

export function multiAmbiguousNameSet(): Set<string> {
  const out = new Set<string>();
  if (!db) return out;
  try {
    for (const r of db.prepare("select name from ambiguous_names where mode = 'multi'").all() as { name: string }[]) out.add(r.name);
  } catch {  }
  return out;
}

export function recentUtteranceTexts(days = 14, limit = 2000): string[] {
  if (!db) return [];
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  return (db.prepare("SELECT text FROM utterances WHERE blocked=0 AND heard_at >= ? ORDER BY id DESC LIMIT ?").all(since, limit) as { text: string }[]).map((r) => r.text);
}

export function countBlocked(): number {
  if (!db) return 0;
  try { return (db.prepare("select count(*) as n from utterances where blocked = 1").get() as { n: number }).n; }
  catch { return 0; }
}

export function countUtterances(): number {
  if (!db) return 0;
  try { return (db.prepare("select count(*) as n from utterances").get() as { n: number }).n; }
  catch { return 0; }
}

export function peopleAliasTable(): { alias: string; to: string }[] {
  if (!db) return [];
  try {
    const rows = db.prepare(`
      select a.alias, p.label from person_aliases a join people p on p.id = a.person_id where p.is_owner = 0
      union select p.label as alias, p.label from people p where p.is_owner = 0 and p.named_by_owner = 1
    `).all() as { alias: string; label: string }[];
    return rows.map((r) => ({ alias: r.alias, to: r.label }));
  } catch (e) { console.error("[人物库] 读名字表失败：", e); return []; }
}

export function peopleWechatContactAliases(): { alias: string; to: string; strict: boolean }[] {
  if (!db) return [];
  try {
    const rows = db.prepare(`
      select label from people
      where is_owner = 0
        and coalesce(visibility, 'main') = 'main'
        and coalesce(status, 'active') = 'active'
        and label not like '某人%'
    `).all() as { label: string }[];
    const byPy = new Map<string, Set<string>>();
    for (const r of rows) {
      const core = extractCoreChineseName(r.label);
      if (!core) continue;
      const k = pinyinKey(core);
      if (!k) continue;
      const set = byPy.get(k) ?? new Set<string>();
      set.add(core);
      byPy.set(k, set);
    }
    const out: { alias: string; to: string; strict: boolean }[] = [];
    for (const names of byPy.values()) {
      if (names.size !== 1) continue;
      const [name] = names;
      out.push({ alias: name, to: name, strict: name.length <= 2 });
    }
    return out;
  } catch (e) { console.error("[人物库] 读熟人姓名同音表失败：", e); return []; }
}

export function peopleIdentityClusters(): Array<{ label: string; aliases: string[] }> {
  if (!db) return [];
  try {
    const peopleRows = db.prepare(`
      select id, label from people
      where is_owner = 0 and coalesce(status, 'active') = 'active' and label not like '某人%'
    `).all() as { id: number; label: string }[];
    const aliasRows = db.prepare(`
      select person_id, alias as val from person_aliases
      union
      select person_id, coalesce(nullif(trim(display), ''), key) as val from identities where kind in ('wechat', 'wechat_nick', 'name')
    `).all() as { person_id: number; val: string }[];
    const byId = new Map<number, { label: string; set: Set<string> }>();
    for (const p of peopleRows) {
      const label = String(p.label || "").trim();
      if (!label) continue;
      byId.set(p.id, { label, set: new Set([label]) });
    }
    for (const a of aliasRows) {
      const entry = byId.get(a.person_id);
      const val = String(a.val || "").trim();
      if (!entry || !val) continue;
      entry.set.add(val);
    }
    return [...byId.values()].map((e) => ({ label: e.label, aliases: [...e.set] }));
  } catch (e) {
    console.error("[人物库] 读人物别名聚类失败：", e);
    return [];
  }
}

export function expandWechatNickAliases(rawNames: readonly string[]): string[] {
  const out = new Set<string>();
  for (const raw of rawNames) {
    const s = String(raw || "").trim();
    if (s.length < 2 || /^(?:我|主人|wxid_|微信用户)/i.test(s)) continue;
    out.add(s);
    const stem = s.replace(/[（(][^）)]{1,16}[）)]\s*$/, "").trim();
    if (stem.length >= 2 && stem !== s) out.add(stem);
  }
  return [...out];
}

export function ownerWechatAliases(): string[] {
  if (!db) return [];
  try {
    const displays = (db.prepare(
      "select i.display from identities i join people p on p.id = i.person_id where p.is_owner = 1 and i.kind = 'wechat' and length(i.display) >= 2",
    ).all() as { display: string }[]).map((r) => r.display);
    const aliases = (db.prepare(
      "select a.alias from person_aliases a join people p on p.id = a.person_id where p.is_owner = 1 and length(a.alias) >= 2",
    ).all() as { alias: string }[]).map((r) => r.alias);
    return expandWechatNickAliases([...displays, ...aliases]);
  } catch {
    return [];
  }
}

export function knownAndIgnoredNames(): { known: Set<string>; ignored: Set<string> } {
  const known = new Set<string>(), ignored = new Set<string>();
  if (!db) return { known, ignored };
  try {
    for (const r of peopleAliasTable()) { known.add(r.alias); known.add(r.to); }
    for (const r of db.prepare("select key from identities where kind = 'name'").all() as { key: string }[]) known.add(r.key);
    try { for (const r of db.prepare("select calling from person_callings").all() as { calling: string }[]) known.add(r.calling); } catch {  }
    for (const r of db.prepare("select label from people where label_source != 'auto' or label not like '某人%'").all() as { label: string }[]) known.add(r.label);
    for (const r of db.prepare("select name from name_ignores").all() as { name: string }[]) ignored.add(r.name);
    try { for (const r of db.prepare("select name from ambiguous_names").all() as { name: string }[]) ignored.add(r.name); } catch {  }
  } catch {  }
  return { known, ignored };
}

export function mergeNames(names: readonly string[], label: string): number {
  if (!db) return 0;
  const name = label.trim().slice(0, 20);
  if (!name) return 0;
  try {
    const t = nowIso();
    let row = db.prepare(`select id from people p where label = ? and is_owner = 0
      and not exists (select 1 from identities i where i.person_id = p.id and i.kind = 'wechat')
      order by named_by_owner desc limit 1`).get(name) as { id: number } | undefined;
    const id = row?.id ?? Number(db.prepare(
      "insert into people (label, named_by_owner, is_owner, first_heard_at, last_heard_at, encounter_count) values (?, 1, 0, ?, ?, 0)",
    ).run(name, t, t).lastInsertRowid);
    db.prepare("update people set named_by_owner = 1 where id = ?").run(id);
    const put = db.prepare("insert into person_aliases (person_id, alias, added_at) values (?, ?, ?) on conflict(alias) do update set person_id = excluded.person_id");
    for (const n of names) { const a = n.trim(); if (a && a !== name) put.run(id, a, t); }
    db.prepare("delete from name_ignores where name in (select value from json_each(?))").run(JSON.stringify([name, ...names]));
    console.log(`[人物库] 主人确认：${names.join(" / ")} 是同一个人 →「${name}」(#${id})`);
    return id;
  } catch (e) { console.error("[人物库] 合并名字失败：", e); return 0; }
}

export function ignoreNames(names: readonly string[]): void {
  if (!db) return;
  try {
    const t = nowIso();
    const put = db.prepare("insert or ignore into name_ignores (name, added_at) values (?, ?)");
    for (const n of names) if (n.trim()) put.run(n.trim(), t);
  } catch (e) { console.error("[人物库] 记「不是人名」失败：", e); }
}

export interface PersonProfileCardRecord {
  nickname?: string;
  preferredCalling?: string;
  bio?: string;
  likes?: string[];
  dislikes?: string[];
  basicInfo?: {
    city?: string;
    role?: string;
    mbti?: string;
    birthday?: string;
    note?: string;
  };
  modules: string[];
  source: "self_card";
  importedAt: string;
}

function ensureProfileCardsTable(d: Database.Database): void {
  d.exec(`CREATE TABLE IF NOT EXISTS person_profile_cards (
    person_id    INTEGER PRIMARY KEY REFERENCES people(id) ON DELETE CASCADE,
    card_json    TEXT NOT NULL,
    modules_json TEXT NOT NULL DEFAULT '[]',
    source       TEXT NOT NULL DEFAULT 'self_card',
    imported_at  TEXT NOT NULL
  )`);
}

export function savePersonProfileCard(personId: number, card: Omit<PersonProfileCardRecord, "source" | "importedAt"> & { importedAt?: string }): boolean {
  if (!db || !personId || storeBlocked()) return false;
  try {
    ensureProfileCardsTable(db);
    const importedAt = card.importedAt || nowIso();
    const cleanPayload = {
      ...(card.nickname ? { nickname: card.nickname } : {}),
      ...(card.preferredCalling ? { preferredCalling: card.preferredCalling } : {}),
      ...(card.bio ? { bio: card.bio } : {}),
      ...(card.likes?.length ? { likes: card.likes } : {}),
      ...(card.dislikes?.length ? { dislikes: card.dislikes } : {}),
      ...(card.basicInfo && Object.values(card.basicInfo).some(Boolean) ? { basicInfo: card.basicInfo } : {}),
    };
    db.prepare(`insert into person_profile_cards (person_id, card_json, modules_json, source, imported_at)
      values (?, ?, ?, 'self_card', ?)
      on conflict(person_id) do update set card_json = excluded.card_json, modules_json = excluded.modules_json, imported_at = excluded.imported_at`)
      .run(personId, JSON.stringify(cleanPayload), JSON.stringify(card.modules ?? []), importedAt);
    return true;
  } catch (e) {
    console.error("[人物库] 存个人资料卡失败：", e);
    return false;
  }
}

export function getPersonProfileCard(personId: number): PersonProfileCardRecord | null {
  if (!db || !personId) return null;
  try {
    ensureProfileCardsTable(db);
    const row = db.prepare("select card_json, modules_json, source, imported_at from person_profile_cards where person_id = ?").get(personId) as
      { card_json: string; modules_json: string; source: string; imported_at: string } | undefined;
    if (!row) return null;
    const parsed = JSON.parse(row.card_json || "{}") as Record<string, unknown>;
    const modules = JSON.parse(row.modules_json || "[]");
    return {
      ...(typeof parsed.nickname === "string" && parsed.nickname ? { nickname: parsed.nickname } : {}),
      ...(typeof parsed.preferredCalling === "string" && parsed.preferredCalling ? { preferredCalling: parsed.preferredCalling } : {}),
      ...(typeof parsed.bio === "string" && parsed.bio ? { bio: parsed.bio } : {}),
      ...(Array.isArray(parsed.likes) && parsed.likes.length ? { likes: parsed.likes.map(String) } : {}),
      ...(Array.isArray(parsed.dislikes) && parsed.dislikes.length ? { dislikes: parsed.dislikes.map(String) } : {}),
      ...(parsed.basicInfo && typeof parsed.basicInfo === "object" ? { basicInfo: parsed.basicInfo as PersonProfileCardRecord["basicInfo"] } : {}),
      modules: Array.isArray(modules) ? modules.map(String) : [],
      source: "self_card",
      importedAt: row.imported_at,
    };
  } catch {
    return null;
  }
}

export function deletePersonProfileCard(personId: number): boolean {
  if (!db || !personId) return false;
  try {
    ensureProfileCardsTable(db);
    return db.prepare("delete from person_profile_cards where person_id = ?").run(personId).changes > 0;
  } catch {
    return false;
  }
}

export function closePeopleForTest(): void { try { db?.close(); } catch {  } db = null; }
