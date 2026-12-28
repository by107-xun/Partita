import crypto from "node:crypto";

export const ENVELOPE_VERSION = 1;
export const MAX_HEAD_BYTES = 64 * 1024;
export type Direction = "u" | "d";

function aad(phoneId: string, dir: Direction): Buffer {
  return Buffer.from(`SLP1${dir}${phoneId}`, "utf8");
}

export function seal(key: Buffer, phoneId: string, dir: Direction, head: object, body?: Buffer): Buffer {
  if (key.length !== 32) throw new Error("钥匙要 32 字节");
  const h = Buffer.from(JSON.stringify(head), "utf8");
  if (h.length > MAX_HEAD_BYTES) throw new Error("头太大");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(h.length, 0);
  const plain = Buffer.concat([len, h, body ?? Buffer.alloc(0)]);
  const nonce = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key, nonce);
  c.setAAD(aad(phoneId, dir));
  const enc = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([Buffer.from([ENVELOPE_VERSION]), nonce, enc, c.getAuthTag()]);
}

export function open(key: Buffer, phoneId: string, dir: Direction, frame: Buffer): { head: Record<string, unknown>; body: Buffer } | null {
  if (key.length !== 32 || frame.length < 1 + 12 + 16 + 4 || frame[0] !== ENVELOPE_VERSION) return null;
  const nonce = frame.subarray(1, 13);
  const tag = frame.subarray(frame.length - 16);
  let plain: Buffer;
  try {
    const d = crypto.createDecipheriv("aes-256-gcm", key, nonce);
    d.setAAD(aad(phoneId, dir));
    d.setAuthTag(tag);
    plain = Buffer.concat([d.update(frame.subarray(13, frame.length - 16)), d.final()]);
  } catch {
    return null;
  }
  const hl = plain.readUInt32BE(0);
  if (hl > MAX_HEAD_BYTES || 4 + hl > plain.length) return null;
  let head: unknown;
  try { head = JSON.parse(plain.subarray(4, 4 + hl).toString("utf8")); } catch { return null; }
  if (!head || typeof head !== "object" || Array.isArray(head)) return null;
  return { head: head as Record<string, unknown>, body: plain.subarray(4 + hl) };
}

export function withPhoneId(phoneId: string, payload: Buffer): Buffer {
  const id = Buffer.from(phoneId, "ascii");
  return Buffer.concat([Buffer.from([id.length]), id, payload]);
}

export const PHONE_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;

export function splitPhoneId(frame: Buffer): { phoneId: string; payload: Buffer } | null {
  if (frame.length < 2) return null;
  const n = frame[0];
  if (n < 1 || frame.length < 1 + n) return null;
  const phoneId = frame.subarray(1, 1 + n).toString("ascii");
  if (!PHONE_ID_RE.test(phoneId)) return null;
  return { phoneId, payload: frame.subarray(1 + n) };
}
