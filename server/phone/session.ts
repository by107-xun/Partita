import crypto from "node:crypto";
import type { BrainToPhone, PhoneToBrain } from "../../shared/protocol";
import { open, seal } from "./envelope";
import { phoneKey, updatePairedDeviceKind, type PairedPhone } from "./pairing";
import { isPcUtcDrifted } from "../clockHealth";

export type PhoneVia = "relay" | "lan";

export interface PhoneTransport {
  via: PhoneVia;
  send(frame: Buffer): void | boolean;
  close(why: string): void;
}

export interface PhoneSink {
  onMessage(s: PhoneSession, m: PhoneToBrain, body: Buffer): void;
  onClose?(s: PhoneSession): void;
}

export const SKEW_TOLERANCE_MS = 2 * 60_000;

const live = new Set<PhoneSession>();
export function livePhoneSessions(): readonly PhoneSession[] { return [...live]; }
export function liveWatchSessions(): readonly PhoneSession[] {
  return [...live].filter((s) => !s.closed && s.deviceKind === "watch");
}

export class PhoneSession {
  readonly sid = crypto.randomBytes(8).toString("hex");
  readonly openedAt = Date.now();
  lastSeenAt = 0;
  clockSkewMs = 0;
  calendarReadable = false;
  calendarWritable = false;
  deviceKind: "phone" | "watch" = "phone";
  deviceTz = "";
  deviceTzOffsetMin: number | null = null;
  caps: string[] = [];
  closed = false;
  private helloed = false;
  private inSeq = 0;
  private outSeq = 0;
  private readonly key: Buffer;
  private readonly cloudBridged: boolean;
  private bridgeSid: string | null = null;

  constructor(
    readonly phone: PairedPhone,
    readonly transport: PhoneTransport,
    private readonly sink: PhoneSink,
    private readonly privacy: () => boolean,
    opts?: { cloudBridged?: boolean; preHello?: boolean },
  ) {
    this.key = phoneKey(phone);
    this.deviceKind = phone.kind === "watch" ? "watch" : "phone";
    this.cloudBridged = opts?.cloudBridged === true;
    if (this.cloudBridged && opts?.preHello) {
      this.helloed = true;
      this.lastSeenAt = Date.now();
      live.add(this);
    }
  }

  get via(): PhoneVia { return this.transport.via; }
  get ready(): boolean { return this.helloed && !this.closed; }

  toLocalTime(ms: number): number { return ms - this.clockSkewMs; }

  onFrame(frame: Buffer): void {
    if (this.closed) return;
    const o = open(this.key, this.phone.id, "u", frame);
    if (!o) {
      if (!this.helloed) this.close("第一帧解不开");
      return;
    }
    const seq = Number(o.head.seq);
    const m = o.head as unknown as PhoneToBrain & { sid?: string };
    if (this.cloudBridged && this.helloed && typeof m.sid === "string" && m.sid && m.sid !== this.bridgeSid) {
      this.bridgeSid = m.sid;
      this.inSeq = 0;
    }
    if (!Number.isSafeInteger(seq) || seq <= this.inSeq) return;
    if (!this.helloed) {
      if (m.type !== "hello") {
        if (this.cloudBridged && typeof m.sid === "string" && m.sid) {
          this.helloed = true;
          this.bridgeSid = m.sid;
          this.inSeq = seq;
          this.lastSeenAt = Date.now();
          live.add(this);
          if (m.type === "ping") { this.send({ type: "pong", at: Date.now() }); return; }
          this.sink.onMessage(this, m, o.body);
          return;
        }
        this.close("第一句不是 hello");
        return;
      }
      this.inSeq = seq;
      this.helloed = true;
      this.calendarReadable = m.calendar === true;
      this.calendarWritable = m.calendarWritable === true || (Array.isArray(m.caps) && m.caps.includes("calendar_write"));
      this.deviceKind = m.deviceKind === "watch" || this.phone.kind === "watch" ? "watch" : "phone";
      if (this.deviceKind === "watch" && this.phone.kind !== "watch") {
        updatePairedDeviceKind(this.phone.id, "watch");
      }
      this.caps = Array.isArray(m.caps) ? m.caps.filter((x): x is string => typeof x === "string").slice(0, 20) : [];
      if (typeof m.tz === "string" && m.tz.trim()) this.deviceTz = m.tz.trim().slice(0, 64);
      if (typeof m.tzOffsetMin === "number" && Number.isFinite(m.tzOffsetMin)) this.deviceTzOffsetMin = Math.round(m.tzOffsetMin);
      this.lastSeenAt = Date.now();
      const skew = Number(m.at) - this.lastSeenAt;
      if (Number.isFinite(skew) && Math.abs(skew) > SKEW_TOLERANCE_MS) {
        const skewMin = Math.round(skew / 60_000);
        if (isPcUtcDrifted()) {
          this.clockSkewMs = 0;
          console.warn(`[手机·时钟] ⚠ 设备「${this.phone.name}」与本机差 ${skewMin} 分钟，但检测到本机 UTC 已漂移 → 保持设备原时间戳，不按本机反拨`);
        } else {
          this.clockSkewMs = skew;
          console.warn(`[手机·时钟] 设备「${this.phone.name}」时钟与本机差 ${skewMin} 分钟 → 已按差值对齐`);
        }
      } else {
        this.clockSkewMs = 0;
      }
      live.add(this);
      this.send({ type: "welcome", sid: this.sid, privacy: this.privacy() });
      this.sink.onMessage(this, m, o.body);
      return;
    }
    const expectSid = this.cloudBridged && this.bridgeSid ? this.bridgeSid : this.sid;
    if (m.sid !== expectSid) return;
    this.inSeq = seq;
    this.lastSeenAt = Date.now();
    if (m.type === "ping") { this.send({ type: "pong", at: Date.now() }); return; }
    this.sink.onMessage(this, m, o.body);
  }

  send(m: BrainToPhone, body?: Buffer): void {
    this.sendChecked(m, body);
  }

  sendChecked(m: BrainToPhone, body?: Buffer): boolean {
    if (this.closed) return false;
    try {
      const ok = this.transport.send(seal(this.key, this.phone.id, "d", { ...m, seq: ++this.outSeq, sid: this.sid }, body));
      return ok !== false;
    } catch {
      return false;
    }
  }

  close(why: string): void {
    if (this.closed) return;
    this.closed = true;
    live.delete(this);
    try { this.transport.close(why); } catch {  }
    this.sink.onClose?.(this);
  }

  dropped(): void {
    if (this.closed) return;
    this.closed = true;
    live.delete(this);
    this.sink.onClose?.(this);
  }
}

let watchZonePrivacy: (() => boolean) | null = null;
export function setWatchZonePrivacySource(fn: (() => boolean) | null): void { watchZonePrivacy = fn; }

export function tellPhonesPrivacy(on: boolean): void {
  for (const s of live) {
    const effective = s.deviceKind === "watch" ? (on || (watchZonePrivacy?.() ?? false)) : on;
    s.send({ type: "privacy", on: effective });
  }
}
