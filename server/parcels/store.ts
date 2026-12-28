import crypto from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import { appDayKey } from "../timezone";
import { pushPhoneNotice } from "../phone/notice";
import { detectCarrier, normalizeStationName, parseCainiaoHomeSnapshot, parseParcelSignals, stationsCompatible } from "./parser";
import {
  formatParcelGeofenceMessage,
  formatParcelQueryContext,
  matchParcelGeofence,
  parcelMetersBetween,
  STATION_PLACE_RE,
  type ParcelGeofenceInput,
} from "./query";
import { dueParcelsForPoll, queryParcelTracking, resolveTrackingConfig, type TrackingFetch } from "./tracker";
import type {
  ParcelOrigin,
  ParcelRecord,
  ParcelStationSpot,
  ParcelStatus,
  ParsedParcelSignal,
  TrackingConfig,
  TrackingProviderId,
} from "./types";

interface ParcelStoreFile {
  version: 1;
  parcels: ParcelRecord[];
  stations?: ParcelStationSpot[];
  tracking?: TrackingConfig;
  pollDay?: string;
  pollCount?: number;
  lastUnmatchedPickupAt?: number;
}

const KEEP_PICKED_MS = 30 * 86_400_000;
const MAX_PARCELS = 120;
const MAX_STATIONS = 30;
const STATION_MERGE_M = 120;
const GEOFENCE_COOLDOWN_MS = 45 * 60_000;
const MAX_POLL_PER_DAY = 40;

let cache: ParcelStoreFile | null = null;
let fileOverride = "";
const lastGeofencePush = new Map<string, number>();
const parcelChangeListeners = new Set<() => void>();

export function onParcelChanged(cb: () => void): () => void {
  parcelChangeListeners.add(cb);
  return () => { parcelChangeListeners.delete(cb); };
}

function emitParcelChanged(): void {
  for (const cb of parcelChangeListeners) {
    try { cb(); } catch {  }
  }
}

function storePath(): string {
  return fileOverride || dataPath("parcels.json");
}

function emptyStore(): ParcelStoreFile {
  return { version: 1, parcels: [] };
}

function loadStore(): ParcelStoreFile {
  if (cache) return cache;
  cache = emptyStore();
  try {
    const raw = JSON.parse(fs.readFileSync(storePath(), "utf8")) as Partial<ParcelStoreFile>;
    if (Array.isArray(raw.parcels)) {
      cache.parcels = raw.parcels.filter(
        (p): p is ParcelRecord =>
          !!p && typeof p.id === "string" && (p.status === "waiting_arrival" || p.status === "ready_for_pickup" || p.status === "picked_up"),
      );
    }
    if (raw.tracking && typeof raw.tracking === "object") cache.tracking = raw.tracking;
    if (Array.isArray(raw.stations)) {
      cache.stations = raw.stations.filter(
        (s): s is ParcelStationSpot =>
          !!s &&
          typeof s.station === "string" &&
          Number.isFinite(s.lat) &&
          Number.isFinite(s.lon),
      );
    }
    if (typeof raw.pollDay === "string") cache.pollDay = raw.pollDay;
    if (typeof raw.pollCount === "number") cache.pollCount = raw.pollCount;
    if (typeof raw.lastUnmatchedPickupAt === "number" && Number.isFinite(raw.lastUnmatchedPickupAt)) {
      cache.lastUnmatchedPickupAt = raw.lastUnmatchedPickupAt;
    }
    if (dedupeWaitingParcels(cache.parcels)) {
      saveStore();
    }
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
    console.warn("[快递管家] 存盘失败（不影响主流程）：", e instanceof Error ? e.message : e);
  }
}

export function _setParcelsFileForTest(p: string | null): void {
  fileOverride = p ?? "";
  cache = null;
  lastGeofencePush.clear();
}

function pruneStore(st: ParcelStoreFile, now: number): void {
  st.parcels = st.parcels
    .filter((p) => p.status !== "picked_up" || now - (p.pickedUpAt ?? p.updatedAt) <= KEEP_PICKED_MS)
    .sort((a, b) => {
      const rank = (s: ParcelStatus) => (s === "ready_for_pickup" ? 0 : s === "waiting_arrival" ? 1 : 2);
      return rank(a.status) - rank(b.status) || b.updatedAt - a.updatedAt;
    })
    .slice(0, MAX_PARCELS);
}

function addOrigin(origins: ParcelOrigin[], o: ParcelOrigin): ParcelOrigin[] {
  return origins.includes(o) ? origins : [...origins, o];
}

function isIdentifierLessStub(p: Readonly<ParcelRecord>): boolean {
  return !p.trackingNo && !p.pickupCode && !p.carrier && !p.station;
}

function isSignalIdentifierLess(sig: Readonly<ParsedParcelSignal>): boolean {
  return sig.trackingNos.length === 0 && !sig.pickupCode && !sig.tail4 && !sig.carrier && !sig.station;
}

const GENERIC_ITEM_SUMMARY_RE = /^(?:\d{1,3}\s*[件个包]|取包裹|寄包裹|小V建议|手机截图|菜鸟|包裹|快递)[，,。]?$/;
const RECENT_FOCUS_PICKUP_WINDOW_MS = 10 * 60_000;
const UNMATCHED_PICKUP_RECONCILE_MS = 6 * 3_600_000;

function isGenericItemSummary(s?: string): boolean {
  const t = String(s ?? "").trim();
  return !t || GENERIC_ITEM_SUMMARY_RE.test(t);
}

function normItemText(s?: string): string {
  if (isGenericItemSummary(s)) return "";
  return String(s || "").replace(/[^\u4e00-\u9fffA-Za-z0-9]/g, "").toLowerCase();
}

function normNoteCore(s?: string): string {
  return String(s || "")
    .replace(/(?:运输中|\d{1,3}\s*[件个包]|左滑查看更多|备注|隐藏|删除|可关注[^，。,\s]*微信公众号[^，。,\s]*)/g, "")
    .replace(/[^\u4e00-\u9fffA-Za-z0-9]/g, "")
    .toLowerCase();
}

function bigramDice(a: string, b: string): number {
  if (a.length < 2 || b.length < 2) return 0;
  const setA = new Set<string>();
  for (let i = 0; i + 1 < a.length; i++) setA.add(a.slice(i, i + 2));
  const setB = new Set<string>();
  for (let i = 0; i + 1 < b.length; i++) setB.add(b.slice(i, i + 2));
  let hit = 0;
  for (const g of setA) if (setB.has(g)) hit++;
  return (2 * hit) / (setA.size + setB.size);
}

function waitingCardsMatch(
  a: { carrier?: string; itemSummary?: string; lastNote?: string },
  b: { carrier?: string; itemSummary?: string; lastNote?: string },
): boolean {
  if (a.carrier && b.carrier && a.carrier !== b.carrier) return false;
  const ia = normItemText(a.itemSummary);
  const ib = normItemText(b.itemSummary);
  if (ia.length >= 2 && ib.length >= 2) {
    if (ia === ib || ia.includes(ib) || ib.includes(ia) || bigramDice(ia, ib) >= 0.6) return true;
  }
  const na = normNoteCore(a.lastNote);
  const nb = normNoteCore(b.lastNote);
  if (na.length >= 8 && nb.length >= 8) {
    if (na === nb || na.includes(nb) || nb.includes(na) || bigramDice(na, nb) >= 0.65) return true;
  }
  return false;
}

function dedupeWaitingParcels(parcels: ParcelRecord[]): boolean {
  let removed = false;
  for (let i = parcels.length - 1; i >= 0; i--) {
    const cur = parcels[i];
    if (cur.status !== "waiting_arrival" || cur.trackingNo || cur.pickupCode) continue;
    const keeper = parcels.find((other, j) =>
      j < i
      && other.status === "waiting_arrival"
      && !other.trackingNo
      && !other.pickupCode
      && waitingCardsMatch(other, cur),
    );
    if (!keeper) continue;
    keeper.createdAt = Math.min(keeper.createdAt, cur.createdAt);
    keeper.updatedAt = Math.max(keeper.updatedAt, cur.updatedAt);
    if (isGenericItemSummary(keeper.itemSummary) && !isGenericItemSummary(cur.itemSummary)) {
      keeper.itemSummary = cur.itemSummary;
    }
    for (const o of cur.origins) keeper.origins = addOrigin(keeper.origins, o);
    parcels.splice(i, 1);
    removed = true;
  }
  return removed;
}

function findMatchingParcel(
  parcels: readonly ParcelRecord[],
  sig: ParsedParcelSignal,
  allowedStatuses: readonly ParcelStatus[],
  now = Date.now(),
): ParcelRecord | undefined {
  const pool = parcels.filter((p) => allowedStatuses.includes(p.status));
  if (!pool.length) return undefined;

  for (const no of sig.trackingNos) {
    const hit = pool.find((p) => p.trackingNo && p.trackingNo.toUpperCase() === no.toUpperCase());
    if (hit) return hit;
  }
  if (sig.pickupCode) {
    const codeUpper = sig.pickupCode.toUpperCase();
    const hit = pool.find((p) => p.pickupCode && p.pickupCode.toUpperCase() === codeUpper);
    if (hit) return hit;
    const codeTail4 = /(\d{4})$/.exec(codeUpper)?.[1];
    if (codeTail4) {
      const byCodeTail = pool.filter((p) => p.trackingNo && p.trackingNo.endsWith(codeTail4));
      if (byCodeTail.length === 1) return byCodeTail[0];
    }
  }
  if (sig.tail4) {
    const hit = pool.find(
      (p) => (p.trackingNo && p.trackingNo.endsWith(sig.tail4!))
        || (p.pickupCode && p.pickupCode.endsWith(sig.tail4!)),
    );
    if (hit) return hit;
  }
  if (sig.action === "picked_up") {
    const concretePool = pool.filter((p) => !isIdentifierLessStub(p));
    const searchPool = concretePool.length ? concretePool : pool;
    if (sig.carrier) {
      const byCarrier = searchPool.filter((p) => p.carrier === sig.carrier);
      if (byCarrier.length === 1) return byCarrier[0];
    }
    if (sig.station) {
      const byStation = searchPool.filter((p) => stationsCompatible(p.station, sig.station));
      if (byStation.length === 1) return byStation[0];
      const readyByStation = byStation.filter((p) => p.status === "ready_for_pickup");
      if (readyByStation.length === 1) return readyByStation[0];
    }
    const readyOnly = searchPool.filter((p) => p.status === "ready_for_pickup");
    if (readyOnly.length === 1) return readyOnly[0];
    if (readyOnly.length > 1) {
      const focused = readyOnly
        .filter((p) => typeof p.lastFocusedAt === "number" && now - p.lastFocusedAt >= 0 && now - p.lastFocusedAt <= RECENT_FOCUS_PICKUP_WINDOW_MS)
        .sort((a, b) => (b.lastFocusedAt ?? 0) - (a.lastFocusedAt ?? 0));
      if (focused.length === 1) return focused[0];
      if (focused.length >= 2 && (focused[0].lastFocusedAt ?? 0) - (focused[1].lastFocusedAt ?? 0) >= 15_000) {
        return focused[0];
      }
    }
    return undefined;
  }
  if (sig.action === "ready_for_pickup") {
    if (sig.carrier) {
      const waitingSameCarrier = pool.filter((p) => p.status === "waiting_arrival" && p.carrier === sig.carrier);
      if (waitingSameCarrier.length === 1) return waitingSameCarrier[0];
    }
    if (isSignalIdentifierLess(sig)) {
      const waitingAll = pool.filter((p) => p.status === "waiting_arrival");
      if (waitingAll.length === 1) return waitingAll[0];
      const readyAll = pool.filter((p) => p.status === "ready_for_pickup");
      if (readyAll.length === 1) return readyAll[0];
    } else {
      const stub = pool.find((p) => p.status === "ready_for_pickup" && isIdentifierLessStub(p));
      if (stub) return stub;
    }
  }
  if (sig.action === "waiting_arrival" && !sig.trackingNos.length && sig.carrier) {
    const sameCarrierWaiting = pool.filter((p) => p.status === "waiting_arrival" && p.carrier === sig.carrier);
    const byContent = sameCarrierWaiting.find((p) =>
      waitingCardsMatch(p, { carrier: sig.carrier, itemSummary: sig.itemSummary, lastNote: sig.note }),
    );
    if (byContent) return byContent;
    if (
      sameCarrierWaiting.length === 1
      && (isGenericItemSummary(sig.itemSummary) || isGenericItemSummary(sameCarrierWaiting[0].itemSummary))
    ) {
      return sameCarrierWaiting[0];
    }
  }
  return undefined;
}

function isCainiaoManagedParcel(p: Readonly<ParcelRecord>): boolean {
  return p.origins.includes("screen_sync") || stationsCompatible(p.station, "菜鸟驿站");
}

export interface ParcelIngestResult {
  changed: boolean;
  created: boolean;
  count: number;
  parcel: ParcelRecord;
  parcels: ParcelRecord[];
  summary: string;
}

export function ingestParcelText(input: {
  text: string;
  desc?: string;
  sourceLabel?: string;
  origin: ParcelOrigin;
  atMs?: number;
}): ParcelIngestResult | null {
  if (privacyOn()) return null;
  const now = input.atMs ?? Date.now();
  const isScreenLike = input.origin === "screenshot" || input.origin === "screen_sync";
  const homeSnap = isScreenLike ? parseCainiaoHomeSnapshot(input.text || "") : null;
  const signals = parseParcelSignals(input);

  const st = loadStore();
  const touched: ParcelRecord[] = [];
  let anyChanged = false;
  let anyCreated = false;
  const summaries: string[] = [];

  if (!signals.length && !(homeSnap && homeSnap.isHomeList)) return null;

  for (const sig of signals) {
    if (sig.action === "picked_up") {
      const activeReady = st.parcels.filter((p) => p.status === "ready_for_pickup");
      const concreteReady = activeReady.filter((p) => !isIdentifierLessStub(p));
      const targets: ParcelRecord[] = [];
      if (sig.pickedUpCount && concreteReady.length > 0 && sig.pickedUpCount >= concreteReady.length) {
        targets.push(...concreteReady);
      } else {
        const one = findMatchingParcel(st.parcels, sig, ["ready_for_pickup", "waiting_arrival"], now);
        if (one) targets.push(one);
      }
      if (!targets.length) {
        if (concreteReady.length > 0) {
          st.lastUnmatchedPickupAt = now;
          saveStore();
        }
        continue;
      }
      st.lastUnmatchedPickupAt = undefined;
      for (const target of targets) {
        target.status = "picked_up";
        target.pickedUpAt = now;
        target.updatedAt = now;
        target.origins = addOrigin(target.origins, input.origin);
        if (sig.station && (!target.station || normalizeStationName(target.station).length < sig.station.length)) {
          target.station = sig.station;
        }
        if (sig.note) target.lastNote = sig.note;
        touched.push({ ...target });
        anyChanged = true;
        const tag = target.itemSummary || target.carrier || target.pickupCode || target.trackingNo || "快递";
        summaries.push(`已标记签收：${tag}`);
      }
      const remainingConcrete = st.parcels.filter((p) => p.status === "ready_for_pickup" && !isIdentifierLessStub(p));
      if (remainingConcrete.length === 0) {
        const beforeLen = st.parcels.length;
        st.parcels = st.parcels.filter((p) => !(p.status === "ready_for_pickup" && isIdentifierLessStub(p)));
        if (st.parcels.length !== beforeLen) anyChanged = true;
      }
      continue;
    }

    const trackingList = sig.trackingNos.length ? sig.trackingNos : [undefined];
    const isSingleDetailFocus = isScreenLike && signals.length === 1 && !homeSnap?.isHomeList && sig.action === "ready_for_pickup";
    for (const no of trackingList) {
      const singleSig: ParsedParcelSignal = {
        ...sig,
        trackingNos: no ? [no] : [],
        tail4: no ? no.slice(-4) : sig.tail4,
        carrier: detectCarrier(sig.note, no) || sig.carrier,
      };

      const existing = findMatchingParcel(st.parcels, singleSig, ["waiting_arrival", "ready_for_pickup"], now);
      if (existing) {
        let changed = false;
        const wasStub = isIdentifierLessStub(existing);
        if (no && !existing.trackingNo) { existing.trackingNo = no; changed = true; }
        if (singleSig.carrier && !existing.carrier) { existing.carrier = singleSig.carrier; changed = true; }
        if (singleSig.itemSummary && !isGenericItemSummary(singleSig.itemSummary) && (isGenericItemSummary(existing.itemSummary) || wasStub)) {
          existing.itemSummary = singleSig.itemSummary;
          changed = true;
        }
        if (singleSig.station && (!existing.station || normalizeStationName(existing.station).length < singleSig.station.length)) {
          existing.station = singleSig.station;
          changed = true;
        }
        if (singleSig.pickupCode && existing.pickupCode !== singleSig.pickupCode) {
          existing.pickupCode = singleSig.pickupCode;
          changed = true;
        }
        if (singleSig.action === "ready_for_pickup" && existing.status === "waiting_arrival") {
          existing.status = "ready_for_pickup";
          existing.arrivedAt = now;
          changed = true;
        }
        if (isSingleDetailFocus) {
          existing.lastFocusedAt = now;
        }
        existing.origins = addOrigin(existing.origins, input.origin);
        if (singleSig.note && !isSignalIdentifierLess(singleSig)) existing.lastNote = singleSig.note;
        existing.updatedAt = now;
        if (changed) anyChanged = true;
        touched.push({ ...existing });
        summaries.push(
          existing.status === "ready_for_pickup"
            ? `${existing.itemSummary || existing.carrier || "包裹"}${existing.pickupCode ? `【${existing.pickupCode}】` : ""}${existing.station ? `@${existing.station}` : ""}`
            : `${existing.carrier || "快递"} ${existing.trackingNo || ""}`.trim(),
        );
        continue;
      }

      if (isSignalIdentifierLess(singleSig)) continue;

      const created: ParcelRecord = {
        id: `pkg_${crypto.randomBytes(5).toString("hex")}`,
        ...(no ? { trackingNo: no } : {}),
        ...(singleSig.carrier ? { carrier: singleSig.carrier } : {}),
        ...(singleSig.itemSummary && !isGenericItemSummary(singleSig.itemSummary) ? { itemSummary: singleSig.itemSummary } : {}),
        ...(singleSig.pickupCode ? { pickupCode: singleSig.pickupCode } : {}),
        ...(singleSig.station ? { station: singleSig.station } : {}),
        status: singleSig.action,
        origins: [input.origin],
        lastNote: singleSig.note,
        createdAt: now,
        updatedAt: now,
        ...(singleSig.action === "ready_for_pickup" ? { arrivedAt: now } : {}),
        ...(isSingleDetailFocus ? { lastFocusedAt: now } : {}),
      };
      st.parcels.unshift(created);
      anyChanged = true;
      anyCreated = true;
      touched.push({ ...created });
      summaries.push(
        created.status === "ready_for_pickup"
          ? `${created.itemSummary || created.carrier || "包裹"}${created.pickupCode ? `【${created.pickupCode}】` : ""}${created.station ? `@${created.station}` : ""}`
          : `${created.carrier || "快递"} ${created.trackingNo || ""}${created.itemSummary ? `（${created.itemSummary}）` : ""}`.trim(),
      );
    }
  }

  if (homeSnap && homeSnap.isHomeList) {
    const visibleCodeSet = new Set(homeSnap.visiblePickupCodes.map((c) => c.toUpperCase()));
    const cainiaoReady = st.parcels.filter(
      (p) => p.status === "ready_for_pickup" && !isIdentifierLessStub(p) && isCainiaoManagedParcel(p) && now - (p.arrivedAt ?? p.createdAt) >= 30_000,
    );
    const hasRecentUnmatchedPickup =
      typeof st.lastUnmatchedPickupAt === "number"
      && now - st.lastUnmatchedPickupAt >= 0
      && now - st.lastUnmatchedPickupAt <= UNMATCHED_PICKUP_RECONCILE_MS;
    const confirmedZeroReady =
      homeSnap.declaredEmpty
      || homeSnap.declaredReadyCount === 0
      || homeSnap.declaredTotalReceive === 0
      || (hasRecentUnmatchedPickup && visibleCodeSet.size === 0);
    const confirmedFullReadyList =
      homeSnap.declaredReadyCount !== undefined
      && homeSnap.declaredReadyCount > 0
      && visibleCodeSet.size >= homeSnap.declaredReadyCount;
    const declaredCountBlocksClose =
      homeSnap.declaredReadyCount !== undefined
      && visibleCodeSet.size < homeSnap.declaredReadyCount;
    const confirmedClosedReadySection =
      homeSnap.readySectionClosed
      && !homeSnap.hasExpandToggle
      && !declaredCountBlocksClose
      && visibleCodeSet.size < cainiaoReady.length;
    const unmatchedSubsetReady =
      hasRecentUnmatchedPickup && visibleCodeSet.size < cainiaoReady.length;

    if (
      cainiaoReady.length > 0
      && (confirmedZeroReady || confirmedFullReadyList || confirmedClosedReadySection || unmatchedSubsetReady)
    ) {
      const missing = confirmedZeroReady
        ? cainiaoReady
        : cainiaoReady.filter((p) => !p.pickupCode || !visibleCodeSet.has(p.pickupCode.toUpperCase()));
      if (missing.length > 0) {
        for (const p of missing) {
          p.status = "picked_up";
          p.pickedUpAt = now;
          p.updatedAt = now;
          p.lastNote = `菜鸟列表已无此待取件，自动核销（原：${p.lastNote.slice(0, 60)}）`;
          touched.push({ ...p });
          anyChanged = true;
          const tag = p.itemSummary || p.carrier || p.pickupCode || p.trackingNo || "快递";
          summaries.push(`列表对账已核销：${tag}`);
        }
        st.lastUnmatchedPickupAt = undefined;
      }
    }
  }

  if (dedupeWaitingParcels(st.parcels)) anyChanged = true;
  if (!touched.length) {
    if (anyChanged) {
      pruneStore(st, now);
      saveStore();
      emitParcelChanged();
    }
    return null;
  }
  pruneStore(st, now);
  saveStore();
  if (anyChanged) emitParcelChanged();

  const summary =
    touched.length > 1
      ? `已同步 ${touched.length} 件快递：${summaries.slice(0, 5).join("、")}`
      : touched[0].status === "picked_up"
        ? summaries[0]
        : touched[0].status === "ready_for_pickup"
          ? `已记待取快递：${summaries[0]}`
          : `已记在途单号：${summaries[0]}，等待到站取件码与签收`;

  return {
    changed: anyChanged,
    created: anyCreated,
    count: touched.length,
    parcel: touched[touched.length - 1],
    parcels: touched,
    summary,
  };
}

export function listParcels(now = Date.now()): ParcelRecord[] {
  const st = loadStore();
  pruneStore(st, now);
  return st.parcels.map((p) => ({ ...p }));
}

export function upsertManualParcel(input: {
  id?: string;
  trackingNo?: string;
  carrier?: string;
  itemSummary?: string;
  pickupCode?: string;
  station?: string;
  status?: ParcelStatus;
  now?: number;
}): ParcelRecord | null {
  const now = input.now ?? Date.now();
  const trackingNo = String(input.trackingNo ?? "").replace(/[\s-]/g, "").toUpperCase().slice(0, 24);
  const pickupCode = String(input.pickupCode ?? "").trim().slice(0, 24);
  const itemSummary = String(input.itemSummary ?? "").trim().slice(0, 32);
  const station = String(input.station ?? "").trim().slice(0, 28);
  if (!trackingNo && !pickupCode && !itemSummary) return null;
  const carrier = String(input.carrier ?? "").trim().slice(0, 16) || (trackingNo ? detectCarrier("", trackingNo) : "");
  const st = loadStore();
  const target = input.id ? st.parcels.find((p) => p.id === input.id) : undefined;
  const nextStatus: ParcelStatus = input.status ?? (pickupCode ? "ready_for_pickup" : "waiting_arrival");

  if (target) {
    if (trackingNo) target.trackingNo = trackingNo;
    if (carrier) target.carrier = carrier;
    if (itemSummary) target.itemSummary = itemSummary;
    if (pickupCode) target.pickupCode = pickupCode;
    if (station) target.station = station;
    target.status = nextStatus;
    if (nextStatus === "picked_up") target.pickedUpAt = now;
    if (nextStatus === "ready_for_pickup" && !target.arrivedAt) target.arrivedAt = now;
    target.origins = addOrigin(target.origins, "manual");
    target.updatedAt = now;
    pruneStore(st, now);
    saveStore();
    emitParcelChanged();
    return { ...target };
  }

  const created: ParcelRecord = {
    id: `pkg_${crypto.randomBytes(5).toString("hex")}`,
    ...(trackingNo ? { trackingNo } : {}),
    ...(carrier ? { carrier } : {}),
    ...(itemSummary ? { itemSummary } : {}),
    ...(pickupCode ? { pickupCode } : {}),
    ...(station ? { station } : {}),
    status: nextStatus,
    origins: ["manual"],
    lastNote: "手动登记",
    createdAt: now,
    updatedAt: now,
    ...(nextStatus === "ready_for_pickup" ? { arrivedAt: now } : {}),
    ...(nextStatus === "picked_up" ? { pickedUpAt: now } : {}),
  };
  st.parcels.unshift(created);
  pruneStore(st, now);
  saveStore();
  emitParcelChanged();
  return { ...created };
}

export function markParcelPickedUp(id: string, now = Date.now()): ParcelRecord | null {
  const st = loadStore();
  const p = st.parcels.find((x) => x.id === id);
  if (!p) return null;
  p.status = "picked_up";
  p.pickedUpAt = now;
  p.updatedAt = now;
  saveStore();
  emitParcelChanged();
  return { ...p };
}

export function deleteParcel(id: string): boolean {
  const st = loadStore();
  const next = st.parcels.filter((x) => x.id !== id);
  if (next.length === st.parcels.length) return false;
  st.parcels = next;
  saveStore();
  emitParcelChanged();
  return true;
}

export function listParcelStations(): ParcelStationSpot[] {
  const st = loadStore();
  return (st.stations ?? []).map((s) => ({ ...s }));
}

export function readyParcels(now = Date.now()): ParcelRecord[] {
  return listParcels(now).filter((p) => p.status === "ready_for_pickup");
}

export function learnParcelStationLocation(input: {
  station: string;
  lat: number;
  lon: number;
  radiusM?: number;
  learnedFrom: ParcelStationSpot["learnedFrom"];
  now?: number;
}): ParcelStationSpot | null {
  if (privacyOn()) return null;
  const lat = Number(input.lat);
  const lon = Number(input.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const rawStation = String(input.station ?? "").trim().slice(0, 36);
  const station = rawStation && STATION_PLACE_RE.test(rawStation) ? rawStation : "菜鸟驿站";
  const now = input.now ?? Date.now();
  const radiusM = Math.max(120, Math.min(250, Math.round(Number(input.radiusM) || 160)));
  const st = loadStore();
  if (!Array.isArray(st.stations)) st.stations = [];

  const existing = st.stations.find((s) => parcelMetersBetween(s, { lat, lon }) <= STATION_MERGE_M);
  if (existing) {
    const n = Math.max(1, existing.samples || 1);
    const weight = Math.min(n, 8);
    existing.lat = (existing.lat * weight + lat) / (weight + 1);
    existing.lon = (existing.lon * weight + lon) / (weight + 1);
    existing.samples = n + 1;
    if (station.length > existing.station.length || existing.station === "菜鸟驿站") {
      existing.station = station;
    }
    existing.radiusM = Math.max(existing.radiusM || 160, radiusM);
    existing.updatedAt = now;
    saveStore();
    emitParcelChanged();
    return { ...existing };
  }

  const created: ParcelStationSpot = {
    station,
    lat,
    lon,
    radiusM,
    learnedFrom: input.learnedFrom,
    samples: 1,
    updatedAt: now,
  };
  st.stations.unshift(created);
  st.stations = st.stations
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_STATIONS);
  saveStore();
  emitParcelChanged();
  return { ...created };
}

const VALID_PROVIDERS = new Set<TrackingProviderId>(["none", "kuaidi100", "kdniao", "alicloud", "alapi"]);

export function getTrackingStatus(): {
  provider: TrackingProviderId;
  configured: boolean;
  hasCustomerId: boolean;
  phoneLast4Set: boolean;
} {
  const cfg = resolveTrackingConfig(loadStore().tracking);
  return {
    provider: cfg.provider,
    configured: cfg.provider !== "none" && Boolean(cfg.apiKey),
    hasCustomerId: Boolean(cfg.customerId),
    phoneLast4Set: Boolean(cfg.phoneLast4),
  };
}

export function saveTrackingConfig(input: {
  provider?: TrackingProviderId;
  apiKey?: string;
  customerId?: string;
  phoneLast4?: string;
}): ReturnType<typeof getTrackingStatus> {
  const st = loadStore();
  const prev = st.tracking ?? { provider: "none" as TrackingProviderId };
  const provider = input.provider && VALID_PROVIDERS.has(input.provider) ? input.provider : prev.provider;
  if (provider === "none") {
    st.tracking = { provider: "none" };
  } else {
    const apiKey = input.apiKey?.trim() || prev.apiKey;
    const customerId = input.customerId !== undefined ? input.customerId.trim() : prev.customerId;
    const phoneLast4 = input.phoneLast4 !== undefined ? input.phoneLast4.replace(/\D/g, "").slice(-4) : prev.phoneLast4;
    st.tracking = {
      provider,
      ...(apiKey ? { apiKey } : {}),
      ...(customerId ? { customerId } : {}),
      ...(phoneLast4 ? { phoneLast4 } : {}),
    };
  }
  saveStore();
  return getTrackingStatus();
}

export interface ParcelPollSummary {
  checked: number;
  arrived: number;
  pickedUp: number;
  provider: TrackingProviderId;
  errors: string[];
}

export async function pollParcelsNow(opts: {
  id?: string;
  force?: boolean;
  now?: number;
  fetchFn?: TrackingFetch;
  notify?: (msg: string) => void;
} = {}): Promise<ParcelPollSummary> {
  const now = opts.now ?? Date.now();
  const st = loadStore();
  const cfg = resolveTrackingConfig(st.tracking);
  if (privacyOn() || cfg.provider === "none" || !cfg.apiKey) {
    return { checked: 0, arrived: 0, pickedUp: 0, provider: cfg.provider, errors: cfg.provider === "none" ? ["未配置物流查询密钥"] : [] };
  }

  const today = appDayKey(now);
  if (st.pollDay !== today) {
    st.pollDay = today;
    st.pollCount = 0;
  }

  let targets: ParcelRecord[];
  if (opts.id) {
    const one = st.parcels.find((p) => p.id === opts.id && Boolean(p.trackingNo));
    targets = one ? [one] : [];
  } else if (opts.force) {
    targets = st.parcels.filter((p) => Boolean(p.trackingNo) && p.status !== "picked_up").slice(0, 5);
  } else {
    targets = dueParcelsForPoll(st.parcels, now, 3);
  }

  let checked = 0;
  let arrived = 0;
  let pickedUp = 0;
  const errors: string[] = [];
  const notify = opts.notify ?? ((msg: string) => { pushPhoneNotice(msg, "快递取件管家"); });

  for (const p of targets) {
    if ((st.pollCount ?? 0) >= MAX_POLL_PER_DAY) {
      errors.push("今日物流查询已达上限（40 次）");
      break;
    }
    const res = await queryParcelTracking({ trackingNo: p.trackingNo!, carrier: p.carrier }, cfg, opts.fetchFn);
    st.pollCount = (st.pollCount ?? 0) + 1;
    p.lastCheckedAt = now;
    checked++;

    if (!res.ok) {
      if (res.error) errors.push(`${p.trackingNo?.slice(-4) || p.id}: ${res.error}`);
      continue;
    }

    const prevStatus = p.status;
    if (res.carrier && !p.carrier) p.carrier = res.carrier;
    if (res.station && !p.station) p.station = res.station;
    if (res.pickupCode && !p.pickupCode) p.pickupCode = res.pickupCode;
    if (res.latestText) {
      p.lastTrace = res.latestText.slice(0, 140);
      p.lastNote = res.latestText.slice(0, 120);
    }
    if (res.latestTime) p.lastTraceTime = res.latestTime.slice(0, 32);

    if (res.state === "picked_up" && prevStatus !== "picked_up") {
      p.status = "picked_up";
      p.pickedUpAt = now;
      pickedUp++;
    } else if (res.state === "ready_for_pickup" && prevStatus === "waiting_arrival") {
      p.status = "ready_for_pickup";
      p.arrivedAt = now;
      arrived++;
      const label = p.itemSummary || p.carrier || `尾号${p.trackingNo?.slice(-4) ?? ""}`;
      notify(`📦 你的快递「${label}」已到站${p.station ? `（${p.station}）` : ""}${p.pickupCode ? `，取件码 ${p.pickupCode}` : "，可以去取件或截图记取件码了"}`);
    }
    p.updatedAt = now;
  }

  if (checked > 0) {
    pruneStore(st, now);
    saveStore();
    if (arrived > 0 || pickedUp > 0) emitParcelChanged();
  }
  return { checked, arrived, pickedUp, provider: cfg.provider, errors };
}

let pollTimer: ReturnType<typeof setInterval> | null = null;
export function startParcelTrackingPoller(): void {
  if (pollTimer || process.env.PARTITA_PARCEL_POLL === "0") return;
  const tick = () => {
    if (privacyOn()) return;
    if (!getTrackingStatus().configured) return;
    void pollParcelsNow().catch(() => {});
  };
  setTimeout(tick, 90_000).unref?.();
  pollTimer = setInterval(tick, 15 * 60_000);
  pollTimer.unref?.();
}

export function parcelGeofenceHint(input: string | ParcelGeofenceInput, now = Date.now()): string {
  if (privacyOn()) return "";
  if (typeof input === "string" && !input.trim()) return "";
  const hit = matchParcelGeofence(listParcels(now), listParcelStations(), input);
  if (!hit || !hit.matched.length) return "";
  const key = hit.matched.map((m) => m.id).sort().join(",");
  const prev = lastGeofencePush.get(key) ?? 0;
  if (now - prev < GEOFENCE_COOLDOWN_MS) return "";
  lastGeofencePush.set(key, now);
  return formatParcelGeofenceMessage(hit.matched, hit.spotLabel);
}

export function parcelQueryContext(userText: string, now = Date.now()): string {
  if (privacyOn()) return "";
  return formatParcelQueryContext(userText, listParcels(now), now);
}

function sendParcelJson(res: http.ServerResponse, status: number, body: unknown, origin?: string): void {
  const headers: Record<string, string> = { "Content-Type": "application/json; charset=utf-8" };
  if (origin && /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Headers"] = "Content-Type";
    headers["Access-Control-Allow-Methods"] = "GET,POST,OPTIONS";
  }
  res.writeHead(status, headers);
  res.end(JSON.stringify(body));
}

function readParcelBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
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

export async function handleParcelHttpRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  const rawUrl = req.url || "";
  const pathname = rawUrl.split("?")[0];
  if (!pathname.startsWith("/api/parcels")) return false;
  const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;

  if (req.method === "OPTIONS") {
    sendParcelJson(res, 204, {}, origin);
    return true;
  }

  const now = Date.now();
  if (req.method === "GET" && pathname === "/api/parcels") {
    sendParcelJson(res, 200, { ok: true, parcels: listParcels(now), tracking: getTrackingStatus() }, origin);
    return true;
  }
  if (req.method === "POST" && pathname === "/api/parcels/tracking-config") {
    try {
      const body = await readParcelBody(req);
      const tracking = saveTrackingConfig({
        provider: typeof body.provider === "string" ? body.provider as TrackingProviderId : undefined,
        apiKey: typeof body.apiKey === "string" ? body.apiKey : undefined,
        customerId: typeof body.customerId === "string" ? body.customerId : undefined,
        phoneLast4: typeof body.phoneLast4 === "string" ? body.phoneLast4 : undefined,
      });
      sendParcelJson(res, 200, { ok: true, tracking, parcels: listParcels(now) }, origin);
    } catch (e) {
      sendParcelJson(res, 400, { ok: false, message: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }
  if (req.method === "POST" && pathname === "/api/parcels/poll") {
    try {
      const body = await readParcelBody(req);
      const summary = await pollParcelsNow({
        id: typeof body.id === "string" && body.id.trim() ? body.id.trim() : undefined,
        force: body.force !== false,
        now,
      });
      sendParcelJson(res, 200, { ok: true, summary, parcels: listParcels(now), tracking: getTrackingStatus() }, origin);
    } catch (e) {
      sendParcelJson(res, 400, { ok: false, message: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }
  if (req.method === "POST" && pathname === "/api/parcels/upsert") {
    try {
      const body = await readParcelBody(req);
      const saved = upsertManualParcel({
        id: typeof body.id === "string" ? body.id : undefined,
        trackingNo: typeof body.trackingNo === "string" ? body.trackingNo : undefined,
        carrier: typeof body.carrier === "string" ? body.carrier : undefined,
        itemSummary: typeof body.itemSummary === "string" ? body.itemSummary : undefined,
        pickupCode: typeof body.pickupCode === "string" ? body.pickupCode : undefined,
        station: typeof body.station === "string" ? body.station : undefined,
        status: typeof body.status === "string" ? body.status as ParcelStatus : undefined,
        now,
      });
      if (!saved) {
        sendParcelJson(res, 400, { ok: false, message: "请至少填写单号、取件码或物品名之一" }, origin);
        return true;
      }
      sendParcelJson(res, 200, { ok: true, saved, parcels: listParcels(now) }, origin);
    } catch (e) {
      sendParcelJson(res, 400, { ok: false, message: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }
  if (req.method === "POST" && pathname === "/api/parcels/pickup") {
    try {
      const body = await readParcelBody(req);
      const id = String(body.id || "").trim();
      const updated = id ? markParcelPickedUp(id, now) : null;
      sendParcelJson(res, 200, { ok: true, updated, parcels: listParcels(now) }, origin);
    } catch (e) {
      sendParcelJson(res, 400, { ok: false, message: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }
  if (req.method === "POST" && pathname === "/api/parcels/delete") {
    try {
      const body = await readParcelBody(req);
      const id = String(body.id || "").trim();
      const deleted = id ? deleteParcel(id) : false;
      sendParcelJson(res, 200, { ok: true, deleted, parcels: listParcels(now) }, origin);
    } catch (e) {
      sendParcelJson(res, 400, { ok: false, message: e instanceof Error ? e.message : String(e) }, origin);
    }
    return true;
  }
  return false;
}
