import { recognizeOfflineAsync, offlineReady } from "../asr-offline";
import { polishHeard } from "../asr";
import { recognizeWhole, streamReady } from "../asr-stream";
import { onAmbientSpeechHeard } from "../cameraAmbient";
import { isJunkText, looksGarbled, nameMatches } from "../heardText";
import { unifyNames } from "../nameUnify";
import { ownerAliases } from "../ownerAliases";
import { peopleAliasTable } from "../people";
import { noteLiveCompanionLine, notePetDialogueLine } from "../phone/mic";
import type { PhoneSession } from "../phone/session";
import { privacyOn } from "../privacy";
import { cosine, embed, loadOwner, loadOwnerWatch } from "../speaker";
import { OWNER_THRESHOLD } from "../conn/voiceIn";
import type { PhoneToBrain } from "../../shared/protocol";
import { feedBanterLine } from "./banter";

const SAMPLE_RATE = 16_000;
const MAX_BURST_SAMPLES = SAMPLE_RATE * 12;
const MIN_BURST_SAMPLES = Math.round(SAMPLE_RATE * 0.35);
export const MAX_PENDING_BURSTS = 6;
const MERGE_BURST_GAP_MS = 4_000;

export interface PendingBurst {
  samples: Float32Array;
  segAt: number;
  endedAt: number;
}

export function enqueuePendingBurst(
  queue: PendingBurst[],
  burst: PendingBurst,
  maxPending = MAX_PENDING_BURSTS,
  maxSamples = MAX_BURST_SAMPLES,
): { merged: boolean; dropped?: PendingBurst } {
  if (queue.length < maxPending) {
    queue.push(burst);
    return { merged: false };
  }
  for (let i = 0; i < queue.length - 1; i++) {
    const a = queue[i]!;
    const b = queue[i + 1]!;
    if (a.samples.length + b.samples.length <= maxSamples && Math.abs(b.segAt - a.endedAt) <= MERGE_BURST_GAP_MS) {
      const mergedSamples = new Float32Array(a.samples.length + b.samples.length);
      mergedSamples.set(a.samples, 0);
      mergedSamples.set(b.samples, a.samples.length);
      queue.splice(i, 2, { samples: mergedSamples, segAt: a.segAt, endedAt: b.endedAt });
      queue.push(burst);
      return { merged: true };
    }
  }
  const dropped = queue.shift();
  queue.push(burst);
  return { merged: false, dropped };
}

interface CompanionStreamState {
  session: PhoneSession;
  chunks: Float32Array[];
  samples: number;
  startedAt: number;
  flushing: boolean;
  announced: boolean;
  pendingBursts: PendingBurst[];
}

export function computeCompanionLagSec(
  nowMs: number,
  segAtMs: number,
  durationMs: number,
  eosReceivedMs: number,
): number {
  const speechEndMs = Math.min(eosReceivedMs, segAtMs + durationMs);
  return Math.max(0, (nowMs - speechEndMs) / 1000);
}

const streams = new Map<string, CompanionStreamState>();
let directCallHandler: ((s: PhoneSession, text: string) => void) | null = null;
let petNameProvider: () => string = () => "";

export function setCompanionHooks(hooks: {
  onDirectCall?: (s: PhoneSession, text: string) => void;
  getPetName?: () => string;
}): void {
  if (hooks.onDirectCall) directCallHandler = hooks.onDirectCall;
  if (hooks.getPetName) petNameProvider = hooks.getPetName;
}

function pcm16ToFloat32(buf: Buffer): Float32Array {
  const n = buf.length >> 1;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(i * 2) / 32768;
  return out;
}

function concatFloat32(chunks: readonly Float32Array[], total: number): Float32Array {
  const merged = new Float32Array(total);
  let off = 0;
  for (const c of chunks) {
    merged.set(c, off);
    off += c.length;
  }
  return merged;
}

async function transcribeBurst(samples: Float32Array): Promise<string> {
  if (offlineReady()) {
    const off = await recognizeOfflineAsync(samples).catch(() => "");
    if (off && off.trim()) return polishHeard(off).trim();
  }
  if (streamReady()) {
    try {
      return polishHeard(recognizeWhole(samples)).trim();
    } catch {  }
  }
  return "";
}

function verifyOwnerVoice(samples: Float32Array): boolean {
  const owner = loadOwner();
  if (!owner) return false;
  const ev = embed(samples);
  if (!ev) return false;
  let sim = cosine(ev, owner);
  const watchEmb = loadOwnerWatch();
  if (watchEmb && watchEmb.length === ev.length) {
    const ws = cosine(ev, watchEmb);
    if (ws > sim) sim = ws;
  }
  return sim >= OWNER_THRESHOLD;
}

async function processOneBurst(st: CompanionStreamState, burst: PendingBurst): Promise<void> {
  const { samples, segAt, endedAt } = burst;
  try {
    if (privacyOn()) return;
    let text = await transcribeBurst(samples);
    if (!text || isJunkText(text) || looksGarbled(text)) return;
    const aliases = (() => { try { return [...ownerAliases(), ...peopleAliasTable()]; } catch { return []; } })();
    if (aliases.length) text = unifyNames(text, aliases).text;

    const isOwner = verifyOwnerVoice(samples);
    const durMs = (samples.length / SAMPLE_RATE) * 1000;
    const lagS = computeCompanionLagSec(Date.now(), segAt, durMs, endedAt);
    console.log(`[随身陪伴] 听到一句：${(samples.length / SAMPLE_RATE).toFixed(1)} 秒 / ${text.length} 字，${isOwner ? "像主人" : "别人"}，说完 ${lagS.toFixed(1)} 秒后认出`);
    const petName = petNameProvider().trim();
    const ownList = (() => { try { return ownerAliases().map((a) => a.alias); } catch { return []; } })();
    const called = isOwner && !!petName && nameMatches(text, petName, ownList);

    if (called && directCallHandler) {
      notePetDialogueLine(text, segAt);
      console.log(`[随身陪伴] 主人声纹通过且点名「${petName}」→ 转直接对话：${text.slice(0, 40)}`);
      directCallHandler(st.session, text);
      return;
    }

    noteLiveCompanionLine({ text, isOwner, atMs: segAt });
    onAmbientSpeechHeard(text, { source: "live_phone" });
    feedBanterLine({ atMs: segAt, text, self: isOwner, device: "live" });
  } catch (e) {
    console.warn("[随身陪伴] 识别/分流出错（忽略本句）：", e instanceof Error ? e.message : e);
  }
}

async function flushBurst(st: CompanionStreamState, atMs: number, receivedAtMs = Date.now()): Promise<void> {
  if (st.samples < MIN_BURST_SAMPLES) {
    st.chunks = [];
    st.samples = 0;
    st.startedAt = 0;
    return;
  }
  const burst: PendingBurst = {
    samples: concatFloat32(st.chunks, st.samples),
    segAt: st.startedAt || atMs,
    endedAt: receivedAtMs,
  };
  st.chunks = [];
  st.samples = 0;
  st.startedAt = 0;

  if (st.flushing) {
    const { dropped } = enqueuePendingBurst(st.pendingBursts, burst);
    if (dropped) {
      console.log(`[随身陪伴] 识别排队已满，丢弃最早一句（${(dropped.samples.length / SAMPLE_RATE).toFixed(1)} 秒）`);
    }
    return;
  }

  st.flushing = true;
  try {
    let cur: PendingBurst | undefined = burst;
    while (cur) {
      await processOneBurst(st, cur);
      cur = st.pendingBursts.shift();
    }
  } finally {
    st.flushing = false;
  }
}

export function handlePhoneCompanion(
  s: PhoneSession,
  m: Extract<PhoneToBrain, { type: "companion" | "companion_audio" }>,
  body: Buffer,
): void {
  if (m.type === "companion") {
    if (!m.on) {
      const prev = streams.get(s.sid);
      streams.delete(s.sid);
      if (prev && prev.samples >= MIN_BURST_SAMPLES) void flushBurst(prev, Date.now());
      s.send({ type: "companion_state", on: false, why: "已关闭实时陪伴" });
      console.log(`[随身陪伴] ${s.phone.name} 关闭实时陪伴`);
      return;
    }
    if (privacyOn()) {
      s.send({ type: "companion_state", on: false, why: "电脑开着隐私模式" });
      return;
    }
    if (s.deviceKind === "watch") {
      s.send({ type: "companion_state", on: false, why: "手表保续航保持分段随身听，实时陪伴流由手机承担" });
      console.log(`[随身陪伴] 拒绝手表 ${s.phone.name} 开启连续实时流（按电量梯度保持分段随身听）`);
      return;
    }
    const existing = streams.get(s.sid);
    if (existing) {
      existing.session = s;
      const alreadyAnnounced = existing.announced;
      existing.announced = true;
      s.send({ type: "companion_state", on: true, why: "实时陪伴已开启（端侧门控静音 0 流量，戴耳机可耳语吐槽）" });
      if (!alreadyAnnounced) {
        console.log(`[随身陪伴] 手机 ${s.phone.name} 开启实时陪伴（${s.via === "lan" ? "家里直连" : "经中转"}）`);
      }
      return;
    }
    streams.set(s.sid, { session: s, chunks: [], samples: 0, startedAt: 0, flushing: false, announced: true, pendingBursts: [] });
    s.send({ type: "companion_state", on: true, why: "实时陪伴已开启（端侧门控静音 0 流量，戴耳机可耳语吐槽）" });
    console.log(`[随身陪伴] 手机 ${s.phone.name} 开启实时陪伴（${s.via === "lan" ? "家里直连" : "经中转"}）`);
    return;
  }

  if (privacyOn() || s.deviceKind === "watch") return;
  let st = streams.get(s.sid);
  if (!st) {
    st = { session: s, chunks: [], samples: 0, startedAt: 0, flushing: false, announced: false, pendingBursts: [] };
    streams.set(s.sid, st);
  }
  const receivedAt = Date.now();
  const now = m.at ? s.toLocalTime(Number(m.at)) : receivedAt;
  if (body.length >= 2) {
    const f32 = pcm16ToFloat32(body);
    if (!st.startedAt) st.startedAt = now;
    st.chunks.push(f32);
    st.samples += f32.length;
  }
  if (m.eos === true || st.samples >= MAX_BURST_SAMPLES) {
    void flushBurst(st, now, receivedAt);
  }
}

export function phoneCompanionClosed(s: PhoneSession): void {
  const st = streams.get(s.sid);
  if (!st) return;
  streams.delete(s.sid);
  if (st.samples >= MIN_BURST_SAMPLES) void flushBurst(st, Date.now());
}

export function companionStreamCount(): number {
  return streams.size;
}
