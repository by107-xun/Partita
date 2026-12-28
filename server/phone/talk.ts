import type { WebSocket } from "ws";
import type { PhoneToBrain, ServerToClient } from "../../shared/protocol";
import { privacyOn } from "../privacy";
import { clients } from "../state/clients";
import { phoneTalk, TALK_IDLE_MS, talkToPhone } from "../state/phoneTalk";
import { listStickerPackViews, readStickerFile } from "../wechat/stickers";
import { tapSend } from "../ws/hub";
import type { PhoneSession } from "./session";

let lastPhoneChatTarget: { session: PhoneSession; at: number } | null = null;
const STICKER_TAIL_WINDOW_MS = 25_000;
const RELAY_STICKER_MAX_BYTES = 900_000;
const LAN_STICKER_MAX_BYTES = 3_500_000;

function maxStickerBytesFor(via: "lan" | "relay"): number {
  return via === "relay" ? RELAY_STICKER_MAX_BYTES : LAN_STICKER_MAX_BYTES;
}

function parseDataUrlBytes(dataUrl: string): { buf: Buffer; mime: string } | null {
  const m = /^data:([^;]+);base64,(.+)$/.exec(dataUrl || "");
  if (!m) return null;
  try {
    const buf = Buffer.from(m[2], "base64");
    return buf.length ? { buf, mime: m[1] } : null;
  } catch {
    return null;
  }
}

const BYE_END = /(先这样|就这样|拜拜|再见|晚安|不聊了|我走了|没事了)(吧|了|啊|哈|呀|哦|啦)?$/;
export function isBye(text: string): boolean {
  const t = text.replace(/[。！!，,？?~～\s.]/g, "");
  return t.length <= 8 && BYE_END.test(t);
}

function end(why: string, afterPlay = false): void {
  if (!phoneTalk.out) return;
  try { phoneTalk.out({ type: "talk_state", state: "off", why, ...(afterPlay ? { afterPlay } : {}) }); } catch {  }
  const ears = clients.petSocket ? phoneTalk.ears.get(clients.petSocket) : undefined;
  ears?.setSource?.({ deviceKind: "phone", manualPush: false });
  phoneTalk.out = null; phoneTalk.sid = ""; phoneTalk.until = 0;
  phoneTalk.endAfterReply = false; phoneTalk.silent = false; phoneTalk.doneAt = 0;
  console.log(`[手机·说话] 结束（${why}）`);
}

export function handlePhoneTalk(s: PhoneSession, m: Extract<PhoneToBrain, { type: "talk" | "talk_audio" | "talk_barge" }>, body: Buffer): void {
  const now = Date.now();
  if (m.type === "talk_barge") {
    if (phoneTalk.sid !== s.sid) return;
    const ears = clients.petSocket ? phoneTalk.ears.get(clients.petSocket) : undefined;
    if (!ears || body.length < 16000) { s.send({ type: "talk_barge_result", ok: false }); return; }
    const copy = Buffer.from(body);
    const v = ears.ownerVoice(new Int16Array(copy.buffer, copy.byteOffset, copy.byteLength >> 1));
    s.send({ type: "talk_barge_result", ok: v.ok });
    if (!v.ok) { console.log(`[手机·说话] 手机听见有声音，但不像是你（声纹 ${v.sim?.toFixed(2) ?? "算不出"}）→ 多半是它自己的声音，接着说`); return; }
    console.log(`[手机·说话] 他在手机上打断了它（声纹 ${v.sim?.toFixed(2) ?? "没录"}）→ 停掉这一轮`);
    ears.barge();
    phoneTalk.endAfterReply = false;
    return;
  }
  if (m.type === "talk") {
    const devLabel = s.deviceKind === "watch" ? "手表" : "手机";
    if (!m.on) { if (phoneTalk.sid === s.sid) end(`${devLabel}上点了结束`); else s.send({ type: "talk_state", state: "off" }); return; }
    if (privacyOn()) { s.send({ type: "talk_state", state: "off", why: "隐私模式开着" }); return; }
    const ears = clients.petSocket ? phoneTalk.ears.get(clients.petSocket) : undefined;
    if (!ears) { s.send({ type: "talk_state", state: "no_pet", why: "桌宠没开" }); console.log(`[${devLabel}·说话] 想说话，但桌宠没开`); return; }
    if (phoneTalk.out && phoneTalk.sid !== s.sid) end("另一趟连接接手了");
    phoneTalk.sid = s.sid;
    phoneTalk.out = (msg, b) => s.send(msg, b);
    lastPhoneChatTarget = { session: s, at: now };
    phoneTalk.until = now + TALK_IDLE_MS;
    phoneTalk.silent = m.silent === true;
    ears.setSource?.({ deviceKind: s.deviceKind, manualPush: !m.wake });
    if (m.wake) {
      ears.verifyNext((ok, why) => {
        if (phoneTalk.sid !== s.sid) return;
        if (ok) { s.send({ type: "talk_state", state: "listening", confirmed: true }); console.log(`[${devLabel}·说话] 唤醒词：核过了，是你叫的`); }
        else end(`误醒：${why}`);
      });
      s.send({ type: "talk_state", state: "listening" });
      console.log(`[${devLabel}·说话] 唤醒词叫起来的（${s.via === "relay" ? "经服务器中转" : "家里直连"}），等头一句核是不是你`);
      return;
    }
    ears.verifyNext(null);
    s.send({ type: "talk_state", state: "listening" });
    console.log(`[${devLabel}·说话] 开始（${s.via === "relay" ? "经服务器中转" : "家里直连"}${phoneTalk.silent ? " · 静音文字" : ""}）`);
    return;
  }
  if (phoneTalk.sid !== s.sid || !talkToPhone(now) || privacyOn() || body.length < 2) return;
  const ears = clients.petSocket ? phoneTalk.ears.get(clients.petSocket) : undefined;
  if (!ears) { end("桌宠关了"); return; }
  phoneTalk.until = now + TALK_IDLE_MS;
  const copy = Buffer.from(body);
  ears.feed(new Int16Array(copy.buffer, copy.byteOffset, copy.byteLength >> 1));
}

export function handlePhoneChatText(
  s: PhoneSession,
  m: Extract<PhoneToBrain, { type: "chat_text" }>,
  body?: Buffer,
): void {
  const text = String(m.text ?? "").trim().slice(0, 1000);
  if (!text) return;
  const pet = clients.petSocket;
  if (!pet || pet.readyState !== pet.OPEN) {
    s.send({ type: "talk_state", state: "no_pet", why: "电脑上的桌宠没开" });
    console.log("[手机·文字] 收到手机文字消息，但桌宠没开");
    return;
  }
  const now = Date.now();
  if (phoneTalk.out && phoneTalk.sid !== s.sid) end("另一趟连接接手了");
  phoneTalk.sid = s.sid;
  phoneTalk.out = (msg, b) => s.send(msg, b);
  lastPhoneChatTarget = { session: s, at: now };
  phoneTalk.until = now + TALK_IDLE_MS;
  phoneTalk.silent = true;
  phoneTalk.endAfterReply = true;
  phoneTalk.doneAt = 0;

  let image: { dataUrl: string; label: string } | undefined;
  if (body && body.length > 32 && body.length <= 1_200_000 && !privacyOn()) {
    const rawMime = String(m.imageMime ?? "image/jpeg").toLowerCase();
    const mime = /^image\/(jpeg|jpg|png|webp)$/.test(rawMime) ? rawMime.replace("jpg", "jpeg") : "image/jpeg";
    const label = String(m.imageLabel ?? "AR实景画面").trim().slice(0, 32) || "AR实景画面";
    image = { dataUrl: `data:${mime};base64,${body.toString("base64")}`, label };
  }
  console.log(
    `[手机·文字] 收到文字（${text.length} 字${image ? ` + ${Math.round((body?.length ?? 0) / 1024)}KB ${image.label}` : ""}，${s.via === "relay" ? "经中转" : "家里直连"}，静音回传）`,
  );
  pet.emit(
    "message",
    Buffer.from(JSON.stringify({ type: "user_message", payload: image ? { text, image } : { text } })),
    false,
  );
}

export function handlePhoneChatSticker(s: PhoneSession, m: Extract<PhoneToBrain, { type: "chat_sticker" }>): void {
  const file = String(m.file ?? "").trim();
  const hit = readStickerFile(file);
  if (!hit) return;
  const pet = clients.petSocket;
  if (!pet || pet.readyState !== pet.OPEN) {
    s.send({ type: "talk_state", state: "no_pet", why: "电脑上的桌宠没开" });
    return;
  }
  const now = Date.now();
  if (phoneTalk.out && phoneTalk.sid !== s.sid) end("另一趟连接接手了");
  phoneTalk.sid = s.sid;
  phoneTalk.out = (msg, b) => s.send(msg, b);
  lastPhoneChatTarget = { session: s, at: now };
  phoneTalk.until = now + TALK_IDLE_MS;
  phoneTalk.silent = true;
  phoneTalk.endAfterReply = true;
  phoneTalk.doneAt = 0;
  const meaning = String(m.meaning ?? "").trim().slice(0, 80);
  console.log(`[手机·表情] 收到表情包（${file}${meaning ? ` · ${meaning}` : ""}，${s.via === "relay" ? "经中转" : "家里直连"}）`);
  pet.emit(
    "message",
    Buffer.from(JSON.stringify({ type: "user_message", payload: { text: "", sticker: { file, meaning } } })),
    false,
  );
}

export function handlePhoneStickerPackRequest(s: PhoneSession): void {
  const items = listStickerPackViews(maxStickerBytesFor(s.via))
    .slice(0, 24)
    .map((x) => ({ md5: x.md5, file: x.file, meaning: x.meaning, emotion: x.emotion, size: x.size }));
  s.send({ type: "sticker_pack", items });
}

export function handlePhoneStickerAssetRequest(s: PhoneSession, m: Extract<PhoneToBrain, { type: "sticker_asset_request" }>): void {
  const file = String(m.file ?? "").trim();
  const hit = readStickerFile(file);
  if (!hit) return;
  if (hit.buf.length > maxStickerBytesFor(s.via)) return;
  s.send({ type: "sticker_asset", file, mime: hit.mime }, hit.buf);
}

export function phoneTalkClosed(s: PhoneSession): void {
  if (lastPhoneChatTarget?.session.sid === s.sid) lastPhoneChatTarget = null;
  if (phoneTalk.sid === s.sid) {
    const ears = clients.petSocket ? phoneTalk.ears.get(clients.petSocket) : undefined;
    ears?.setSource?.({ deviceKind: "phone", manualPush: false });
    phoneTalk.out = null; phoneTalk.sid = ""; phoneTalk.until = 0; phoneTalk.silent = false;
    console.log(`[${s.deviceKind === "watch" ? "手表" : "手机"}·说话] 连接断了，结束`);
  }
}

export function talkSendTap(socket: WebSocket, msg: ServerToClient): boolean {
  if (socket !== clients.petSocket) return true;
  if (msg.type === "pet_sticker") {
    const now = Date.now();
    const targetSession =
      lastPhoneChatTarget && now - lastPhoneChatTarget.at <= STICKER_TAIL_WINDOW_MS
        ? lastPhoneChatTarget.session
        : null;
    if (targetSession && targetSession.deviceKind !== "watch") {
      const fromFile = msg.payload.file ? readStickerFile(msg.payload.file) : null;
      const resolved = fromFile ?? parseDataUrlBytes(msg.payload.dataUrl);
      if (resolved && resolved.buf.length <= maxStickerBytesFor(targetSession.via)) {
        const ext = resolved.mime.includes("gif") ? "gif" : resolved.mime.includes("webp") ? "webp" : resolved.mime.includes("jpeg") ? "jpg" : "png";
        const fileName = msg.payload.file || `pet_${now}.${ext}`;
        try {
          targetSession.send(
            { type: "talk_sticker", file: fileName, mime: resolved.mime, ...(msg.payload.meaning ? { meaning: msg.payload.meaning } : {}) },
            resolved.buf,
          );
        } catch {  }
      }
    }
    return true;
  }
  if (!talkToPhone()) return true;
  const out = phoneTalk.out!;
  switch (msg.type) {
    case "asr_text": {
      out({ type: "talk_heard", text: msg.payload.text, who: msg.payload.who ?? "你" });
      const who = msg.payload.who ?? "你";
      phoneTalk.endAfterReply = (who === "你") && isBye(msg.payload.text);
      phoneTalk.doneAt = 0;
      if (phoneTalk.endAfterReply) console.log("[手机·说话] 他说了「先这样」之类的：这一轮回完就结束");
      return true;
    }
    case "assistant_chunk":
      out({ type: "talk_text", text: msg.payload.text, done: msg.payload.done });
      phoneTalk.until = Date.now() + TALK_IDLE_MS;
      if (msg.payload.done && phoneTalk.endAfterReply) phoneTalk.doneAt = Date.now();
      return true;
    case "audio":
      if (phoneTalk.silent) return false;
      out({ type: "talk_audio", format: msg.payload.format }, Buffer.from(msg.payload.dataB64, "base64"));
      phoneTalk.until = Date.now() + TALK_IDLE_MS;
      phoneTalk.lastAudioAt = Date.now();
      return false;
    default:
      return true;
  }
}

let started = false;
export function startPhoneTalk(): void {
  if (started) return;
  started = true;
  tapSend(talkSendTap);
  setInterval(() => {
    const now = Date.now();
    if (phoneTalk.out && now >= phoneTalk.until) end("一阵子没动静");
    else if (phoneTalk.out && phoneTalk.endAfterReply && phoneTalk.doneAt && (
      (phoneTalk.silent && now - phoneTalk.doneAt > 500) ||
      (now - phoneTalk.doneAt > 2000 && now - phoneTalk.lastAudioAt > 3000)
    )) end(phoneTalk.silent ? "手机文字回复已送达" : "你说了先这样", !phoneTalk.silent);
  }, 1000).unref?.();
}
