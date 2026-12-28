import { notePhoneContact } from "../whereTrail";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { PhoneItemKind, PhoneItemOrigin, PhoneItemTimeBasis, PhoneToBrain } from "../../shared/protocol";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import { reportDeviceTimezone } from "../timezone";
import { ingestJournalBatch } from "../devices/activityTimeline";
import type { PhoneSession, PhoneVia } from "./session";

export const PHONE_ITEM_MAX: Readonly<Record<PhoneItemKind, number>> = { shot: 20 * 1024 ** 2, photo: 20 * 1024 ** 2, file: 20 * 1024 ** 2, audio: 64 * 1024 ** 2 };
export const PHONE_CHUNK_MAX = 900 * 1024;
const ITEM_ID_RE = /^[A-Za-z0-9_-]{6,64}$/;
const DONE_KEEP = 2000;

export interface PhoneItem {
  phoneId: string;
  via: PhoneVia;
  kind: PhoneItemKind;
  name: string;
  mime: string;
  size: number;
  at: number;
  endAt?: number;
  origin?: PhoneItemOrigin;
  capturedAt?: number;
  timeBasis?: PhoneItemTimeBasis;
  groupId?: string;
  file: string;
  localOnly?: boolean;
  domain?: "life" | "work";
}

export interface PhoneSinks {
  item?: Partial<Record<PhoneItemKind, (it: PhoneItem) => Promise<void> | void>>;
  where?: (m: Extract<PhoneToBrain, { type: "where" }>, s: PhoneSession) => void;
  usage?: (m: Extract<PhoneToBrain, { type: "usage" }>, s: PhoneSession) => void;
  appTime?: (m: Extract<PhoneToBrain, { type: "app_time" }>) => void;
  notification?: (m: Extract<PhoneToBrain, { type: "notification" }>) => void;
  parcelScreen?: (m: Extract<PhoneToBrain, { type: "parcel_screen" }>) => void;
  steps?: (m: Extract<PhoneToBrain, { type: "steps" }>) => void;
  bluetooth?: (m: Extract<PhoneToBrain, { type: "bluetooth" }>) => void;
  health?: (m: Extract<PhoneToBrain, { type: "health" }>) => void;
  chatText?: (s: PhoneSession, m: Extract<PhoneToBrain, { type: "chat_text" }>, body?: Buffer) => void;
  chatSticker?: (s: PhoneSession, m: Extract<PhoneToBrain, { type: "chat_sticker" }>) => void;
  stickerPackReq?: (s: PhoneSession) => void;
  stickerAssetReq?: (s: PhoneSession, m: Extract<PhoneToBrain, { type: "sticker_asset_request" }>) => void;
  arAvatarSyncReq?: (s: PhoneSession, m: Extract<PhoneToBrain, { type: "ar_avatar_sync_request" }>) => void;
  arPoke?: (s: PhoneSession, m: Extract<PhoneToBrain, { type: "ar_poke" }>) => void;
  cameraLook?: (s: PhoneSession, m: Extract<PhoneToBrain, { type: "camera_look" }>, body: Buffer) => void;
  cameraAmbientState?: (s: PhoneSession, m: Extract<PhoneToBrain, { type: "camera_ambient_state" }>) => void;
  cameraAmbientFrame?: (s: PhoneSession, m: Extract<PhoneToBrain, { type: "camera_ambient_frame" }>, body: Buffer) => void;
  watchRemoteSnap?: (s: PhoneSession, m: Extract<PhoneToBrain, { type: "watch_remote_snap" }>) => void;
  watchMeeting?: (s: PhoneSession, m: Extract<PhoneToBrain, { type: "watch_meeting" }>) => void;
  calendar?: (s: PhoneSession, m: Extract<PhoneToBrain, { type: "calendar_result" }>) => void;
  calendarWrite?: (s: PhoneSession, m: Extract<PhoneToBrain, { type: "calendar_write_result" }>) => void;
  hello?: (s: PhoneSession) => void;
  answer?: (s: PhoneSession, m: Extract<PhoneToBrain, { type: "answer" }>) => void;
  talk?: (s: PhoneSession, m: Extract<PhoneToBrain, { type: "talk" | "talk_audio" | "talk_barge" }>, body: Buffer) => void;
  live?: (s: PhoneSession, m: Extract<PhoneToBrain, { type: "live" | "live_audio" }>, body: Buffer) => void;
  companion?: (s: PhoneSession, m: Extract<PhoneToBrain, { type: "companion" | "companion_audio" }>, body: Buffer) => void;
  noticeShown?: (m: Extract<PhoneToBrain, { type: "notice_shown" }>, s: PhoneSession) => void;
  noteUpsert?: (s: PhoneSession, m: Extract<PhoneToBrain, { type: "note_upsert" }>) => void;
  noteSyncReq?: (s: PhoneSession, m: Extract<PhoneToBrain, { type: "note_sync_req" }>) => void;
  zonePrivacyState?: (s: PhoneSession, m: Extract<PhoneToBrain, { type: "zone_privacy_state" }>) => void;
  scanPage?: (s: PhoneSession, m: Extract<PhoneToBrain, { type: "scan_page" }>, body: Buffer) => void;
  scanBatchAct?: (s: PhoneSession, m: Extract<PhoneToBrain, { type: "scan_batch_act" }>) => void;
  todoAction?: (s: PhoneSession, m: Extract<PhoneToBrain, { type: "todo_action" }>) => void;
  smartHomeAct?: (s: PhoneSession, m: Extract<PhoneToBrain, { type: "smarthome_act" }>) => void;
  syncDashboard?: (s: PhoneSession, m: Extract<PhoneToBrain, { type: "sync_dashboard" }>) => void;
  smartWatchAction?: (s: PhoneSession, m: Extract<PhoneToBrain, { type: "smart_watch_action" }>) => void;
  getMyProfileCard?: (s: PhoneSession) => void;
  saveMyProfileCard?: (s: PhoneSession, m: Extract<PhoneToBrain, { type: "save_my_profile_card" }>) => void;
  setMyProfileCardMedia?: (s: PhoneSession, m: Extract<PhoneToBrain, { type: "set_my_profile_card_media" }>) => void;
  publishMyProfileCard?: (s: PhoneSession) => void;
  previewProfileCard?: (s: PhoneSession, m: Extract<PhoneToBrain, { type: "preview_profile_card" }>) => void;
  importProfileCard?: (s: PhoneSession, m: Extract<PhoneToBrain, { type: "import_profile_card" }>) => void;
}
let sinks: PhoneSinks = {};
export function setPhoneSinks(s: PhoneSinks): void { sinks = { ...sinks, ...s, item: { ...sinks.item, ...s.item } }; }

export const lastArrived: Partial<Record<PhoneItemKind | "where" | "usage" | "hello" | "app_time" | "notification" | "steps" | "bluetooth" | "health", number>> = {};

interface Pending {
  key: string;
  sid: string;
  begin: Extract<PhoneToBrain, { type: "item_begin" }>;
  file: string;
  written: number;
  hash: crypto.Hash;
  dropping: boolean;
}
const pending = new Map<string, Pending>();

let doneDir: string | null = null;
export function _setInboxDir(d: string | null): void { doneDir = d; done = null; }
const inboxPath = (...p: string[]): string => {
  if (doneDir) { const f = path.join(doneDir, ...p); fs.mkdirSync(path.dirname(f), { recursive: true }); return f; }
  return dataPath("phone-inbox", ...p);
};

let done: string[] | null = null;
function doneList(): string[] {
  if (done) return done;
  try { const j = JSON.parse(fs.readFileSync(inboxPath("done.json"), "utf8")); done = Array.isArray(j) ? j.filter((x) => typeof x === "string") : []; }
  catch { done = []; }
  return done;
}
function markDone(key: string): void {
  const d = doneList();
  d.push(key);
  if (d.length > DONE_KEEP) d.splice(0, d.length - DONE_KEEP);
  try { fs.writeFileSync(inboxPath("done.json"), JSON.stringify(d), "utf8"); } catch {  }
}

function drop(p: Pending): void {
  pending.delete(p.key);
  try { fs.rmSync(p.file, { force: true }); } catch {  }
}

const kb = (n: number): string => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`);
const KIND_WORD: Record<PhoneItemKind, string> = { shot: "截图", photo: "照片", file: "文件", audio: "录音" };

export function handlePhoneMessage(s: PhoneSession, m: PhoneToBrain, body: Buffer): void {
  const now = Date.now();
  switch (m.type) {
    case "hello":
      lastArrived.hello = now;
      notePhoneContact(now);
      if (m.tz) {
        reportDeviceTimezone({
          id: s.phone.id,
          kind: s.deviceKind,
          name: s.phone.name,
          tz: m.tz,
          tzOffsetMin: m.tzOffsetMin,
          online: true,
        }, now);
      }
      console.log(`[手机] ${s.phone.name} 连上了（${s.via === "relay" ? "经服务器中转" : "家里直连"}${m.tz ? `，时区 ${m.tz}` : ""}${s.clockSkewMs ? `，手机钟差 ${Math.round(s.clockSkewMs / 1000)} 秒` : ""}）`);
      sinks.hello?.(s);
      return;
    case "tz_update":
      notePhoneContact(now);
      if (typeof m.tz === "string" && m.tz.trim()) {
        s.deviceTz = m.tz.trim().slice(0, 64);
        if (typeof m.tzOffsetMin === "number" && Number.isFinite(m.tzOffsetMin)) s.deviceTzOffsetMin = Math.round(m.tzOffsetMin);
        reportDeviceTimezone({
          id: s.phone.id,
          kind: s.deviceKind,
          name: s.phone.name,
          tz: s.deviceTz,
          tzOffsetMin: s.deviceTzOffsetMin ?? undefined,
          online: true,
        }, now);
      }
      return;
    case "journal_batch": {
      notePhoneContact(now);
      const batchId = typeof m.batchId === "string" ? m.batchId.slice(0, 64) : "";
      if (!batchId) return;
      const res = ingestJournalBatch(Array.isArray(m.entries) ? m.entries : [], {
        deviceKind: s.deviceKind,
        clockSkewMs: s.clockSkewMs,
        now,
      });
      s.send({ type: "journal_ack", batchId, ok: true, accepted: res.accepted });
      return;
    }
    case "note_upsert":
      notePhoneContact(now);
      sinks.noteUpsert?.(s, m);
      return;
    case "note_sync_req":
      notePhoneContact(now);
      sinks.noteSyncReq?.(s, m);
      return;
    case "zone_privacy_state":
      notePhoneContact(now);
      sinks.zonePrivacyState?.(s, { ...m, at: s.toLocalTime(Number(m.at) || now) });
      return;
    case "scan_page":
      if (privacyOn()) return;
      notePhoneContact(now);
      sinks.scanPage?.(s, { ...m, at: s.toLocalTime(Number(m.at) || now) }, body);
      return;
    case "scan_batch_act":
      notePhoneContact(now);
      sinks.scanBatchAct?.(s, { ...m, at: s.toLocalTime(Number(m.at) || now) });
      return;
    case "todo_action":
      notePhoneContact(now);
      sinks.todoAction?.(s, m);
      return;
    case "smarthome_act":
      notePhoneContact(now);
      sinks.smartHomeAct?.(s, m);
      return;
    case "sync_dashboard":
      notePhoneContact(now);
      sinks.syncDashboard?.(s, m);
      return;
    case "smart_watch_action":
      notePhoneContact(now);
      sinks.smartWatchAction?.(s, m);
      return;
    case "get_my_profile_card":
      notePhoneContact(now);
      sinks.getMyProfileCard?.(s);
      return;
    case "save_my_profile_card":
      notePhoneContact(now);
      sinks.saveMyProfileCard?.(s, m);
      return;
    case "set_my_profile_card_media":
      notePhoneContact(now);
      sinks.setMyProfileCardMedia?.(s, m);
      return;
    case "publish_my_profile_card":
      notePhoneContact(now);
      sinks.publishMyProfileCard?.(s);
      return;
    case "preview_profile_card":
      notePhoneContact(now);
      sinks.previewProfileCard?.(s, m);
      return;
    case "import_profile_card":
      notePhoneContact(now);
      sinks.importProfileCard?.(s, m);
      return;
    case "where":
      if (privacyOn()) return;
      lastArrived.where = now;
      notePhoneContact(now);
      if (sinks.where) sinks.where({ ...m, atMs: s.toLocalTime(Number(m.atMs) || now) }, s);
      else console.log(`[手机] 收到定位（${s.via}），还没接处理`);
      return;
    case "usage":
      if (privacyOn()) return;
      lastArrived.usage = now;
      notePhoneContact(now);
      if (sinks.usage) sinks.usage({ ...m, at: s.toLocalTime(Number(m.at) || now) }, s);
      else console.log(`[手机] 收到屏幕 / 前台（${s.via}），还没接处理`);
      return;
    case "app_time":
      if (privacyOn()) return;
      lastArrived.app_time = now;
      notePhoneContact(now);
      sinks.appTime?.(m);
      return;
    case "notification":
      if (privacyOn()) return;
      lastArrived.notification = now;
      notePhoneContact(now);
      if (String(m.title || "").trim() === "[PARCEL_SCREEN]") {
        sinks.parcelScreen?.({
          type: "parcel_screen",
          pkg: m.pkg,
          app: m.app,
          text: m.text,
          at: s.toLocalTime(Number(m.at) || now),
        });
        return;
      }
      sinks.notification?.({ ...m, at: s.toLocalTime(Number(m.at) || now) });
      return;
    case "parcel_screen":
      if (privacyOn()) return;
      lastArrived.notification = now;
      notePhoneContact(now);
      sinks.parcelScreen?.({ ...m, at: s.toLocalTime(Number(m.at) || now) });
      return;
    case "steps":
      if (privacyOn()) return;
      lastArrived.steps = now;
      notePhoneContact(now);
      sinks.steps?.({ ...m, atMs: s.toLocalTime(Number(m.atMs) || now), sinceMs: s.toLocalTime(Number(m.sinceMs) || now) });
      return;
    case "bluetooth":
      if (privacyOn()) return;
      lastArrived.bluetooth = now;
      notePhoneContact(now);
      sinks.bluetooth?.({ ...m, at: s.toLocalTime(Number(m.at) || now) });
      return;
    case "health":
      if (privacyOn()) return;
      lastArrived.health = now;
      notePhoneContact(now);
      sinks.health?.({
        ...m,
        at: s.toLocalTime(Number(m.at) || now),
        ...(Array.isArray(m.sleep)
          ? {
              sleep: m.sleep.map((seg) => ({
                startMs: s.toLocalTime(Number(seg.startMs)),
                endMs: s.toLocalTime(Number(seg.endMs)),
                ...(seg.source ? { source: seg.source } : {}),
              })),
            }
          : {}),
        ...(m.heartRate ? { heartRate: { bpm: m.heartRate.bpm, atMs: s.toLocalTime(Number(m.heartRate.atMs) || now) } } : {}),
        ...(m.hrv ? { hrv: { ...m.hrv, atMs: s.toLocalTime(Number(m.hrv.atMs) || now) } } : {}),
        ...(typeof m.ambientLuxAt === "number" && m.ambientLuxAt > 0 ? { ambientLuxAt: s.toLocalTime(m.ambientLuxAt) } : {}),
        ...(typeof m.lastWristTiltAt === "number" && m.lastWristTiltAt > 0 ? { lastWristTiltAt: s.toLocalTime(m.lastWristTiltAt) } : {}),
        ...(typeof m.lastSigMotionAt === "number" && m.lastSigMotionAt > 0 ? { lastSigMotionAt: s.toLocalTime(m.lastSigMotionAt) } : {}),
      });
      return;
    case "chat_text":
      notePhoneContact(now);
      sinks.chatText?.(s, { ...m, at: s.toLocalTime(Number(m.at) || now) }, body);
      return;
    case "chat_sticker":
      sinks.chatSticker?.(s, { ...m, at: s.toLocalTime(Number(m.at) || now) });
      return;
    case "sticker_pack_request":
      sinks.stickerPackReq?.(s);
      return;
    case "sticker_asset_request":
      sinks.stickerAssetReq?.(s, m);
      return;
    case "ar_avatar_sync_request":
      sinks.arAvatarSyncReq?.(s, m);
      return;
    case "ar_poke":
      sinks.arPoke?.(s, m);
      return;
    case "camera_look":
      notePhoneContact(now);
      sinks.cameraLook?.(s, { ...m, at: s.toLocalTime(Number(m.at) || now) }, body);
      return;
    case "camera_ambient_state":
      notePhoneContact(now);
      sinks.cameraAmbientState?.(s, { ...m, at: s.toLocalTime(Number(m.at) || now) });
      return;
    case "camera_ambient_frame":
      notePhoneContact(now);
      sinks.cameraAmbientFrame?.(s, { ...m, at: s.toLocalTime(Number(m.at) || now) }, body);
      return;
    case "watch_remote_snap":
      notePhoneContact(now);
      sinks.watchRemoteSnap?.(s, { ...m, at: s.toLocalTime(Number(m.at) || now) });
      return;
    case "watch_meeting":
      notePhoneContact(now);
      sinks.watchMeeting?.(s, { ...m, at: s.toLocalTime(Number(m.at) || now) });
      return;
    case "calendar_changed":
      if (!privacyOn() && s.deviceKind !== "watch") void import("./calendar").then(({calendarEdited}) => calendarEdited(s));
      return;
    case "calendar_result":
      if (!privacyOn()) sinks.calendar?.(s, m);
      return;
    case "calendar_write_result":
      if (!privacyOn()) sinks.calendarWrite?.(s, m);
      return;
    case "answer":
      sinks.answer?.(s, m);
      return;
    case "talk":
    case "talk_audio":
    case "talk_barge":
      sinks.talk?.(s, m, body);
      return;
    case "live":
    case "live_audio":
      sinks.live?.(s, m, body);
      return;
    case "companion":
    case "companion_audio":
      sinks.companion?.(s, m, body);
      return;
    case "notice_shown":
      sinks.noticeShown?.({ ...m, at: s.toLocalTime(Number(m.at) || now) }, s);
      return;
    case "item_begin": return itemBegin(s, m);
    case "item_chunk": return itemChunk(s, m, body);
    case "item_end": void itemEnd(s, m); return;
    default: return;
  }
}

function itemBegin(s: PhoneSession, m: Extract<PhoneToBrain, { type: "item_begin" }>): void {
  const id = String(m.itemId ?? "");
  if (!ITEM_ID_RE.test(id)) return;
  const key = `${s.phone.id}:${id}`;
  if (doneList().includes(key)) { s.send({ type: "ack", itemId: id, ok: true, why: "收过了" }); return; }
  const kind = m.kind;
  const max = PHONE_ITEM_MAX[kind];
  if (!max) { s.send({ type: "ack", itemId: id, ok: false, why: "不认这种东西" }); return; }
  const size = Number(m.size);
  if (!Number.isSafeInteger(size) || size <= 0 || size > max) { s.send({ type: "ack", itemId: id, ok: false, why: `太大了（上限 ${kb(max)}）` }); return; }
  if (!/^[0-9a-f]{64}$/.test(String(m.sha256))) { s.send({ type: "ack", itemId: id, ok: false, why: "缺校验" }); return; }
  const old = pending.get(key);
  if (old) drop(old);
  const file = inboxPath("tmp", `${s.phone.id}-${id}.part`);
  const dropping = privacyOn();
  if (!dropping) fs.writeFileSync(file, "");
  pending.set(key, { key, sid: s.sid, begin: m, file, written: 0, hash: crypto.createHash("sha256"), dropping });
}

function itemChunk(s: PhoneSession, m: Extract<PhoneToBrain, { type: "item_chunk" }>, body: Buffer): void {
  const id = String(m.itemId ?? "");
  const p = pending.get(`${s.phone.id}:${id}`);
  if (!p || p.sid !== s.sid) return;
  if (Number(m.offset) !== p.written || body.length === 0 || body.length > PHONE_CHUNK_MAX || p.written + body.length > p.begin.size) {
    drop(p);
    s.send({ type: "ack", itemId: id, ok: false, retry: true, why: "块对不上" });
    return;
  }
  p.written += body.length;
  if (p.dropping) return;
  p.hash.update(body);
  try { fs.appendFileSync(p.file, body); }
  catch { drop(p); s.send({ type: "ack", itemId: id, ok: false, retry: true, why: "电脑这边写不进去" }); }
}

async function itemEnd(s: PhoneSession, m: Extract<PhoneToBrain, { type: "item_end" }>): Promise<void> {
  const id = String(m.itemId ?? "");
  const p = pending.get(`${s.phone.id}:${id}`);
  if (!p || p.sid !== s.sid) return;
  if (p.dropping || privacyOn()) {
    drop(p);
    markDone(p.key);
    s.send({ type: "ack", itemId: id, ok: true, why: "隐私模式，没收" });
    return;
  }
  if (p.written !== p.begin.size || p.hash.digest("hex") !== p.begin.sha256) {
    drop(p);
    s.send({ type: "ack", itemId: id, ok: false, retry: true, why: "校验对不上" });
    return;
  }
  pending.delete(p.key);
  markDone(p.key);
  s.send({ type: "ack", itemId: id, ok: true });
  const b = p.begin;
  lastArrived[b.kind] = Date.now();
  notePhoneContact();
  const rawOrigin = b.origin;
  const origin: PhoneItemOrigin | undefined =
    rawOrigin === "camera" || rawOrigin === "share" || rawOrigin === "screenshot" || rawOrigin === "file" || rawOrigin === "call_record"
      ? rawOrigin
      : undefined;
  const rawBasis = b.timeBasis;
  const timeBasis: PhoneItemTimeBasis | undefined =
    rawBasis === "mediastore" || rawBasis === "exif" || rawBasis === "received" || rawBasis === "unknown"
      ? rawBasis
      : undefined;
  const rawCaptured = Number(b.capturedAt);
  const capturedAt = Number.isFinite(rawCaptured) && rawCaptured > 0 && timeBasis !== "unknown"
    ? s.toLocalTime(rawCaptured)
    : undefined;
  const rawGroupId = typeof b.groupId === "string" ? b.groupId.trim() : "";
  const groupId = /^[A-Za-z0-9_-]{3,64}$/.test(rawGroupId) ? rawGroupId : undefined;
  const item: PhoneItem = {
    phoneId: s.phone.id, via: s.via, kind: b.kind, name: String(b.name ?? "").slice(0, 200), mime: String(b.mime ?? ""),
    size: p.written, at: s.toLocalTime(Number(b.at) || Date.now()),
    ...(Number.isFinite(Number(b.endAt)) ? { endAt: s.toLocalTime(Number(b.endAt)) } : {}),
    ...(origin ? { origin } : {}),
    ...(capturedAt !== undefined ? { capturedAt } : {}),
    ...(timeBasis ? { timeBasis } : {}),
    ...(groupId ? { groupId } : {}),
    file: p.file,
  };
  const h = sinks.item?.[b.kind];
  console.log(`[手机] 收到${KIND_WORD[b.kind]} ${kb(p.written)}（${s.via === "relay" ? "经中转" : "直连"}）${h ? "" : "，还没接处理，丢掉"}`);
  try { if (h) await h(item); }
  catch (e) { console.warn(`[手机] 处理${KIND_WORD[b.kind]}出错（不影响别的）：`, e instanceof Error ? e.message : e); }
  finally { try { fs.rmSync(p.file, { force: true }); } catch {  } }
}

export function dropPendingOf(sid: string): void {
  for (const p of [...pending.values()]) if (p.sid === sid) drop(p);
}

export function cleanInboxTmp(): void {
  try {
    const d = path.dirname(inboxPath("tmp", "x"));
    for (const f of fs.readdirSync(d)) if (f.endsWith(".part")) fs.rmSync(path.join(d, f), { force: true });
  } catch {  }
}
