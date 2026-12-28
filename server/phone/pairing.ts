import crypto from "node:crypto";
import fs from "node:fs";
import { dataPath } from "../paths";

export type PairedDeviceKind = "phone" | "watch";

export interface PairedPhone {
  id: string;
  name: string;
  kind?: PairedDeviceKind;
  key: string;
  tokenSha256: string;
  pairedAt: number;
}

export interface RelayConf {
  url: string;
  pin: string;
  token: string;
}

export interface PhoneFile { enabled?: boolean; relay?: RelayConf; phones: PairedPhone[] }

let fileOverride: string | null = null;
export function _setPhoneFile(p: string | null): void { fileOverride = p; cache = null; }
const file = (): string => fileOverride ?? dataPath("phone-link.json");

let cache: PhoneFile | null = null;
function load(): PhoneFile {
  if (cache) return cache;
  try {
    const j = JSON.parse(fs.readFileSync(file(), "utf8")) as Partial<PhoneFile>;
    cache = { ...(j.enabled ? { enabled: true } : {}), ...(j.relay ? { relay: j.relay } : {}), phones: Array.isArray(j.phones) ? j.phones : [] };
  } catch { cache = { phones: [] }; }
  return cache;
}
function save(): void {
  if (!cache) return;
  const p = file();
  fs.writeFileSync(`${p}.tmp`, JSON.stringify(cache, null, 1), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(`${p}.tmp`, p);
  for (const fn of listeners) { try { fn(); } catch {  } }
}

const listeners: (() => void)[] = [];
export function onPhonesChanged(fn: () => void): void { listeners.push(fn); }

export function pairedPhones(): readonly PairedPhone[] { return load().phones; }
export function phoneSwitchSaved(): boolean { return load().enabled === true; }
export function savePhoneSwitch(on: boolean): void { const f = load(); if (on) f.enabled = true; else delete f.enabled; save(); }
export function phoneById(id: string): PairedPhone | undefined { return load().phones.find((p) => p.id === id); }
export function phoneKey(p: PairedPhone): Buffer { return Buffer.from(p.key, "base64"); }

const seenPhoneHttpNonces = new Map<string, number>();

export function verifyPairedPhoneHttpAuth(
  headers: Record<string, string | string[] | undefined>,
  expectedPath: string,
  now = Date.now(),
): boolean {
  const id = String(headers["x-partita-phone-id"] || "").trim();
  const tsRaw = String(headers["x-partita-phone-ts"] || "").trim();
  const nonce = String(headers["x-partita-phone-nonce"] || "").trim();
  const sigHex = String(headers["x-partita-phone-sig"] || "").trim().toLowerCase();
  if (!id || !tsRaw || !/^[0-9a-f]{64}$/.test(sigHex)) return false;
  const ts = Number(tsRaw);
  if (!Number.isFinite(ts) || Math.abs(now - ts) > 120_000) return false;
  if (nonce) {
    for (const [k, exp] of seenPhoneHttpNonces) {
      if (exp <= now) seenPhoneHttpNonces.delete(k);
    }
    const nonceKey = `${id}:${nonce}`;
    if (seenPhoneHttpNonces.has(nonceKey)) return false;
    seenPhoneHttpNonces.set(nonceKey, now + 150_000);
  }
  const phone = phoneById(id);
  if (!phone) return false;
  try {
    const payload = nonce ? `${expectedPath}:${tsRaw}:${nonce}` : `${expectedPath}:${tsRaw}`;
    const expected = crypto
      .createHmac("sha256", phoneKey(phone))
      .update(payload, "utf8")
      .digest();
    const got = Buffer.from(sigHex, "hex");
    return got.length === expected.length && crypto.timingSafeEqual(got, expected);
  } catch {
    return false;
  }
}

export function relayConf(): RelayConf | null {
  const r = load().relay;
  return r && /^wss:\/\/[^\s/]+$/.test(r.url) && /^[0-9a-f]{64}$/.test(r.pin) && /^[0-9a-f]{64}$/.test(r.token) ? r : null;
}
export function setRelayConf(r: RelayConf | null): void {
  const f = load();
  if (r) f.relay = { url: r.url.replace(/\/+$/, ""), pin: r.pin.toLowerCase().replace(/[^0-9a-f]/g, ""), token: r.token };
  else delete f.relay;
  save();
}

export function sha256Hex(s: string): string { return crypto.createHash("sha256").update(s, "utf8").digest("hex"); }

export function pairNewPhone(name: string, now = Date.now(), kind: PairedDeviceKind = "phone"): { phone: PairedPhone; token: string } {
  const normalizedKind: PairedDeviceKind = kind === "watch" ? "watch" : "phone";
  const prefix = normalizedKind === "watch" ? "w" : "p";
  const fallbackName = normalizedKind === "watch" ? "我的手表" : "手机";
  const token = crypto.randomBytes(32).toString("hex");
  const phone: PairedPhone = {
    id: `${prefix}${crypto.randomBytes(6).toString("hex")}`,
    name: String(name || fallbackName).slice(0, 40),
    kind: normalizedKind,
    key: crypto.randomBytes(32).toString("base64"),
    tokenSha256: sha256Hex(token),
    pairedAt: now,
  };
  load().phones.push(phone);
  save();
  return { phone, token };
}

export function updatePairedDeviceKind(id: string, kind: PairedDeviceKind): void {
  const f = load();
  const p = f.phones.find((x) => x.id === id);
  if (!p || p.kind === kind) return;
  p.kind = kind;
  save();
}

export function revokePhone(id: string): boolean {
  const f = load();
  const n = f.phones.length;
  f.phones = f.phones.filter((p) => p.id !== id);
  if (f.phones.length === n) return false;
  save();
  return true;
}

export function pairingPayload(phone: PairedPhone, token: string, relay: RelayConf | null, lan: readonly string[]): Record<string, unknown> {
  return {
    v: 1,
    id: phone.id,
    token,
    key: phone.key,
    ...(relay ? { relay: relay.url, pin: relay.pin } : {}),
    lan,
  };
}
