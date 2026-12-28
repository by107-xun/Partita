import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import QRCode from "qrcode";
import { WebSocket } from "ws";
import { lanAddresses, phoneStatus, setPhoneOn } from "../phone/index";
import { setLocalImage } from "../localImage";
import { pairingPayload, pairNewPhone, relayConf, revokePhone, setRelayConf } from "../phone/pairing";
import { relayConfChanged } from "../phone/relayLink";
import { livePhoneSessions } from "../phone/session";
import { forgetHeard, heardDay } from "../phone/mic";
import { setBanterSettings } from "../companion/banter";
import { bindVoiceCluster, invalidateStrangerCache, voiceClustersOfDay } from "../phone/voiceBind";
import { resetVoiceNamesMemo } from "../phone/voiceNames";
import { deletePersonVoiceprint, listVoiceprintBook } from "../people";
import { bindScreenrecVoiceCluster, screenrecVoiceClustersOfDay } from "../screenrec/voiceBind";
import { runVoiceBook } from "../wechat/voiceBook";
import { phoneNoticesView, setNoticeApp } from "../phone/notifications";
import { clearOwnerWatch } from "../speaker";
import { phoneTalk } from "../state/phoneTalk";
import { type ClientMsg, send } from "./hub";
import { broadcastPeople } from "./peopleHandlers";

const pendingWatchPair = new Map<string, { b64: string; expiresAt: number }>();
const WATCH_PAIR_TTL_MS = 5 * 60_000;
const WATCH_PKG = "com.partita.watch";

function prunePendingWatchPairs(now = Date.now()): void {
  for (const [id, entry] of pendingWatchPair) {
    if (entry.expiresAt <= now) pendingWatchPair.delete(id);
  }
}

function findAdbBinary(): string {
  const exe = process.platform === "win32" ? "adb.exe" : "adb";
  for (const envKey of ["ANDROID_SDK_ROOT", "ANDROID_HOME"]) {
    const root = process.env[envKey]?.trim();
    if (!root) continue;
    const candidate = path.join(root, "platform-tools", exe);
    if (fs.existsSync(candidate)) return candidate;
  }
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    const winDefault = path.join(process.env.LOCALAPPDATA, "Android", "Sdk", "platform-tools", "adb.exe");
    if (fs.existsSync(winDefault)) return winDefault;
  }
  return "adb";
}

function runAdb(adb: string, args: string[], timeoutMs = 8000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(adb, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
      if (err) return reject(new Error((stderr || err.message || "").trim()));
      resolve(stdout);
    });
  });
}

const status = () => ({ type: "phone_status" as const, payload: phoneStatus() });

export async function onGetPhone(socket: WebSocket, _msg: ClientMsg<"get_phone">) {
  send(socket, status());
}

export async function onSetPhone(socket: WebSocket, msg: ClientMsg<"set_phone">) {
  const p = msg.payload ?? {};
  if (p.relay === null) { setRelayConf(null); relayConfChanged(); }
  else if (p.relay) {
    const url = String(p.relay.url ?? "").trim().replace(/\/+$/, "");
    const pin = String(p.relay.pin ?? "").toLowerCase().replace(/[^0-9a-f]/g, "") || relayConf()?.pin || "";
    const token = String(p.relay.token ?? "").trim() || relayConf()?.token || "";
    if (!/^wss:\/\/[^\s/]+$/.test(url)) { send(socket, { type: "system", payload: { text: "服务器地址要写成 wss://IP:端口" } }); return send(socket, status()); }
    if (!/^[0-9a-f]{64}$/.test(pin)) { send(socket, { type: "system", payload: { text: "证书指纹要 64 位（0-9 a-f）" } }); return send(socket, status()); }
    if (!/^[0-9a-f]{64}$/.test(token)) { send(socket, { type: "system", payload: { text: "大脑口令要 64 位（0-9 a-f）" } }); return send(socket, status()); }
    setRelayConf({ url, pin, token });
    relayConfChanged();
  }
  if (typeof p.enabled === "boolean") setPhoneOn(p.enabled);
  if (typeof p.imageCloud === "boolean" || typeof p.imageRestSec === "number") {
    setLocalImage({ ...(typeof p.imageCloud === "boolean" ? { phoneCloud: p.imageCloud } : {}), ...(typeof p.imageRestSec === "number" ? { restSec: p.imageRestSec } : {}) });
  }
  if (p.banter && typeof p.banter === "object") {
    setBanterSettings({
      mode: p.banter.mode,
      whisper: typeof p.banter.whisper === "boolean" ? p.banter.whisper : undefined,
      respectFocus: typeof p.banter.respectFocus === "boolean" ? p.banter.respectFocus : undefined,
    });
  }
  send(socket, status());
}

export async function onPhonePairNew(socket: WebSocket, msg: ClientMsg<"phone_pair_new">) {
  prunePendingWatchPairs();
  const kind = msg.payload?.kind === "watch" ? "watch" : "phone";
  const defaultName = kind === "watch" ? "我的手表" : "手机";
  const { phone, token } = pairNewPhone(String(msg.payload?.name ?? "").trim() || defaultName, Date.now(), kind);
  const payload = JSON.stringify(pairingPayload(phone, token, relayConf(), lanAddresses()));
  const svg = await QRCode.toString(payload, { type: "svg", errorCorrectionLevel: "M", margin: 2 });
  const pairB64 = kind === "watch" ? Buffer.from(payload, "utf8").toString("base64") : undefined;
  if (pairB64) {
    pendingWatchPair.set(phone.id, { b64: pairB64, expiresAt: Date.now() + WATCH_PAIR_TTL_MS });
  }
  console.log(`[${kind === "watch" ? "手表" : "手机"}] 配了一台新的：${phone.name}（${phone.id}）`);
  send(socket, { type: "phone_pairing", payload: { id: phone.id, name: phone.name, kind, svg, ...(pairB64 ? { pairB64 } : {}) } });
  send(socket, status());
}

export async function onWatchPairUsb(socket: WebSocket, msg: ClientMsg<"watch_pair_usb">) {
  prunePendingWatchPairs();
  const id = String(msg.payload?.id ?? "").trim();
  const entry = pendingWatchPair.get(id);
  if (!entry) {
    send(socket, { type: "watch_pair_usb_result", payload: { id, ok: false, note: "这条配对口令已过期（超过 5 分钟），请重新点「配对一台新手表」。" } });
    return;
  }
  const adb = findAdbBinary();
  let devicesOut = "";
  try {
    devicesOut = await runAdb(adb, ["devices"]);
  } catch {
    send(socket, { type: "watch_pair_usb_result", payload: { id, ok: false, note: "本机没找到 adb 工具，请确认已安装 Android platform-tools，或复制下方命令手动写入。" } });
    return;
  }
  const serials = devicesOut
    .split(/\r?\n/)
    .map((line) => /^\s*(\S+)\s+device\b/.exec(line)?.[1])
    .filter((s): s is string => !!s);
  if (!serials.length) {
    send(socket, { type: "watch_pair_usb_result", payload: { id, ok: false, note: "没检测到已开启 USB 调试的设备。请把手表接上充电底座连电脑并在手表上允许 USB 调试。" } });
    return;
  }
  let watchSerial = "";
  for (const serial of serials) {
    try {
      const pkgOut = await runAdb(adb, ["-s", serial, "shell", "pm", "path", WATCH_PKG], 4000);
      if (pkgOut.includes("package:")) { watchSerial = serial; break; }
    } catch {  }
  }
  if (!watchSerial) {
    send(socket, { type: "watch_pair_usb_result", payload: { id, ok: false, note: "检测到 USB 设备，但上面还没安装「Partita Watch」（com.partita.watch），请先安装手表端 APK。" } });
    return;
  }
  try {
    await runAdb(adb, [
      "-s", watchSerial, "shell", "am", "start",
      "-n", `${WATCH_PKG}/.WatchMainActivity`,
      "--es", "pair_b64", entry.b64,
    ], 8000);
    console.log(`[手表] 已通过 USB 写入配对信息：${id}`);
    send(socket, { type: "watch_pair_usb_result", payload: { id, ok: true, note: "已通过 USB 写入手表并拉起「桌宠手表」；请确认上方连接开关已打开，几秒内会自动上线。" } });
  } catch {
    send(socket, { type: "watch_pair_usb_result", payload: { id, ok: false, note: "USB 写入失败，请解锁手表屏幕后再试一次，或复制下方 ADB 命令手动执行。" } });
  }
}

export async function onPhoneRevoke(socket: WebSocket, msg: ClientMsg<"phone_revoke">) {
  const id = String(msg.payload?.id ?? "");
  pendingWatchPair.delete(id);
  if (revokePhone(id)) {
    console.log(`[手机/手表] 作废了一台：${id}`);
    for (const s of livePhoneSessions()) if (s.phone.id === id) s.close("revoked");
  }
  send(socket, status());
}

export async function onClearWatchVoiceprint(socket: WebSocket, _msg: ClientMsg<"clear_watch_voiceprint">) {
  const removed = clearOwnerWatch();
  for (const ears of phoneTalk.ears.values()) ears.clearWatchVoiceprint?.();
  console.log(removed ? "[声纹] ⌚ 已清空重置手表专属声纹（仅本机）" : "[声纹] ⌚ 手表专属声纹本来就是空的");
  send(socket, status());
}

const notices = () => ({ type: "phone_notices" as const, payload: phoneNoticesView() });

export async function onGetPhoneNotices(socket: WebSocket, _msg: ClientMsg<"get_phone_notices">) {
  send(socket, notices());
}

export async function onSetPhoneNoticeApp(socket: WebSocket, msg: ClientMsg<"set_phone_notice_app">) {
  const pkg = String(msg.payload?.pkg ?? "");
  if (pkg) setNoticeApp(pkg, msg.payload?.read === true);
  send(socket, notices());
}

const heard = (day: number) => ({ type: "phone_heard" as const, payload: { day, ...heardDay(day) } });

export async function onGetPhoneHeard(socket: WebSocket, msg: ClientMsg<"get_phone_heard">) {
  send(socket, heard(Math.max(0, Math.min(30, Number(msg.payload?.day) || 0))));
}

const voices = (day: number, note?: string) => ({ type: "phone_voices" as const, payload: { day, ...voiceClustersOfDay(day), ...(note ? { note } : {}) } });
const dayOf = (d: unknown) => Math.max(0, Math.min(30, Number(d) || 0));

export async function onGetPhoneVoices(socket: WebSocket, msg: ClientMsg<"get_phone_voices">) {
  send(socket, voices(dayOf(msg.payload?.day)));
}

export async function onBindPhoneVoice(socket: WebSocket, msg: ClientMsg<"bind_phone_voice">) {
  const p = msg.payload ?? { day: 0, key: "" };
  const note = bindVoiceCluster(String(p.key ?? ""), {
    owner: p.owner === true,
    noise: p.noise === true,
    personId: Number(p.personId) || undefined,
    newName: typeof p.newName === "string" ? p.newName : undefined,
  });
  send(socket, voices(dayOf(p.day), note));
}

export async function onDeletePhoneHeard(socket: WebSocket, msg: ClientMsg<"delete_phone_heard">) {
  const p = msg.payload ?? { day: 0 };
  if (forgetHeard({ clipId: p.clipId, group: p.group })) console.log(`[手机·随身听] 控制台上删了${p.clipId ? "一段录音" : "一组要点"}`);
  send(socket, heard(Math.max(0, Math.min(30, Number(p.day) || 0))));
}

const screenrecVoices = (day: number, note?: string) => ({
  type: "screenrec_voices" as const,
  payload: { day, ...screenrecVoiceClustersOfDay(day), ...(note ? { note } : {}) },
});

export async function onGetScreenrecVoices(socket: WebSocket, msg: ClientMsg<"get_screenrec_voices">) {
  send(socket, screenrecVoices(dayOf(msg.payload?.day)));
}

export async function onBindScreenrecVoice(socket: WebSocket, msg: ClientMsg<"bind_screenrec_voice">) {
  const p = msg.payload ?? { day: 0, key: "" };
  const note = bindScreenrecVoiceCluster(String(p.key ?? ""), {
    owner: p.owner === true,
    noise: p.noise === true,
    personId: Number(p.personId) || undefined,
    newName: typeof p.newName === "string" ? p.newName : undefined,
  });
  send(socket, screenrecVoices(dayOf(p.day), note));
  broadcastPeople();
}

const voiceprintBookMsg = (note?: string) => ({
  type: "voiceprint_book" as const,
  payload: { ...listVoiceprintBook(), ...(note ? { note } : {}) },
});

export async function onGetVoiceprintBook(socket: WebSocket, _msg: ClientMsg<"get_voiceprint_book">) {
  send(socket, voiceprintBookMsg());
}

export async function onDeleteVoiceprintItem(socket: WebSocket, msg: ClientMsg<"delete_voiceprint_item">) {
  const p = msg.payload;
  const ok = p && (p.kind === "phone" || p.kind === "nearfield" || p.kind === "wechat" || p.kind === "live" || p.kind === "noise")
    ? deletePersonVoiceprint(p.kind, Number(p.id) || 0, Number(p.personId) || undefined)
    : false;
  if (ok) {
    resetVoiceNamesMemo();
    invalidateStrangerCache();
    broadcastPeople();
  }
  send(socket, voiceprintBookMsg(ok ? "已删掉这条声纹" : "这条声纹已经不在了"));
}

export async function onRefreshVoiceBook(socket: WebSocket, _msg: ClientMsg<"refresh_voice_book">) {
  send(socket, voiceprintBookMsg("正在全量扫描微信语音并重算声纹（低优先级后台运行，约 1~3 分钟）…"));
  const note = await runVoiceBook(true);
  invalidateStrangerCache();
  broadcastPeople();
  send(socket, voiceprintBookMsg(note));
}
