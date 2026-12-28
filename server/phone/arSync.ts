import {
  isAnimatedWebpBuffer,
  readActiveAvatarImage,
  readActiveAvatarImageForSync,
  resolveActiveAvatar,
} from "../embodiment/activeAvatar";
import { getPetLifeSnapshot, noteOwnerInteraction } from "../life/petLife";
import { getMood } from "../mood";
import { clients } from "../state/clients";
import { send } from "../ws/hub";
import { livePhoneSessions, type PhoneSession } from "./session";

const POKE_LINES = [
  "嘿嘿，在实景里也被你点到啦～",
  "我在呢，随时听你说话。",
  "轻点戳嘛，站稳着呢～",
  "收到～要我帮你看看眼前这是什么吗？",
];

const lastPushBySession = new Map<string, { hash: string; at: number }>();
let lastDesktopCaptureReqAt = 0;
let notifyTimer: NodeJS.Timeout | null = null;

export function requestDesktopPoseCaptureIfMissing(force = false): void {
  const info = resolveActiveAvatar();
  if (info.kind === "sprite" && info.states.length > 0) return;
  if (!force && info.states.length >= 6) return;
  const now = Date.now();
  if (!force && now - lastDesktopCaptureReqAt < 15_000) return;
  const pet = clients.petSocket;
  if (!pet || pet.readyState !== pet.OPEN) return;
  lastDesktopCaptureReqAt = now;
  send(pet, { type: "capture_avatar_poses" });
}

function currentMoodLabel(): string {
  try {
    const v = Number(getMood()) || 0;
    if (v >= 0.35) return "开心";
    if (v <= -0.25) return "有点蔫";
    return "平静";
  } catch {
    return "平静";
  }
}

export function pushArAvatarMetaToPhone(
  s: PhoneSession,
  currentHash?: string,
  opts?: { pushingAssets?: boolean },
): boolean {
  if (s.closed || s.deviceKind === "watch") return false;
  const info = resolveActiveAvatar();
  const upToDate = Boolean(currentHash && currentHash === info.versionHash);
  const life = (() => { try { return getPetLifeSnapshot().current; } catch { return null; } })();
  s.send({
    type: "ar_avatar_meta",
    avatarId: info.id,
    label: info.label,
    kind: info.kind,
    bodyForm: info.bodyForm,
    versionHash: info.versionHash,
    states: info.states,
    upToDate,
    ...(opts?.pushingAssets ? { pushingAssets: true } : {}),
    emotion: life?.emotion ?? "neutral",
    moodLabel: currentMoodLabel(),
    ...(life ? { lifeSpot: life.spotLabel, lifeActivity: life.activity } : {}),
  });
  return upToDate;
}

export function handlePhoneArAvatarSyncRequest(
  s: PhoneSession,
  currentHash?: string,
  haveStates?: readonly string[],
): void {
  if (s.closed || s.deviceKind === "watch") return;
  const info = resolveActiveAvatar();
  if (info.kind !== "sprite" && info.states.length < 6) {
    requestDesktopPoseCaptureIfMissing(!currentHash);
  }
  const MICRO_STATES = new Set(["blink", "talk", "speaking"]);
  const POSE_PRIORITY = ["idle", "default", "neutral", "happy", "cheek", "peek", "shy", "wave", "petting", "surprised", "blink", "talk", "speaking"];
  const rankState = (x: string) => {
    const i = POSE_PRIORITY.indexOf(x.toLowerCase());
    return i >= 0 ? i : 50;
  };
  const ordered = [...info.states]
    .sort((a, b) => rankState(a) - rankState(b))
    .slice(0, 6);

  const hashMatches = Boolean(currentHash && currentHash === info.versionHash);
  const haveSet = new Set((haveStates ?? []).map((x) => x.toLowerCase()));
  const toSend = hashMatches
    ? ordered.filter((st) => !haveSet.has(st.toLowerCase()))
    : ordered;

  if (hashMatches && toSend.length === 0) {
    pushArAvatarMetaToPhone(s, currentHash, { pushingAssets: false });
    return;
  }

  const now = Date.now();
  const prev = lastPushBySession.get(s.sid);
  if (prev && prev.hash === info.versionHash && now - prev.at < 12_000 && (!haveStates || toSend.length === ordered.length)) {
    return;
  }
  lastPushBySession.set(s.sid, { hash: info.versionHash, at: now });
  if (lastPushBySession.size > 32) {
    for (const [k, v] of lastPushBySession) {
      if (now - v.at > 60_000) lastPushBySession.delete(k);
    }
  }

  pushArAvatarMetaToPhone(s, currentHash, { pushingAssets: toSend.length > 0 });

  const MAX_RELAY_ASSET_BYTES = 920 * 1024;
  const emitAsset = (img: NonNullable<ReturnType<typeof readActiveAvatarImage>>) => {
    if (s.closed) return;
    if (img.buf.length > MAX_RELAY_ASSET_BYTES) {
      console.warn(`[AR同步] state=${img.state} 体积 ${Math.round(img.buf.length / 1024)}KB 超中继帧上限，已跳过`);
      return;
    }
    console.log(`[AR同步] 下发 ${info.label} state=${img.state} (${Math.round(img.buf.length / 1024)}KB, ${img.mime}, via=${s.via})`);
    s.send(
      {
        type: "ar_avatar_asset",
        avatarId: info.id,
        versionHash: info.versionHash,
        state: img.state,
        mime: img.mime,
      },
      img.buf,
    );
  };
  toSend.forEach((st, idx) => {
    const sendOne = () => {
      if (s.closed) return;
      const fastImg = readActiveAvatarImage(st);
      if (fastImg && fastImg.buf.length <= MAX_RELAY_ASSET_BYTES && !isAnimatedWebpBuffer(fastImg.buf)) {
        emitAsset(fastImg);
        return;
      }
      void readActiveAvatarImageForSync(st).then((img) => {
        if (img) emitAsset(img);
      }).catch(() => {});
    };
    if (idx === 0) {
      sendOne();
    } else {
      const delayMs = MICRO_STATES.has(st) ? 260 + idx * 80 : idx * 70;
      const t = setTimeout(sendOne, delayMs);
      t.unref?.();
    }
  });
}

export function handlePhoneArPoke(s: PhoneSession): void {
  if (s.closed) return;
  try { noteOwnerInteraction(); } catch {  }
  const line = POKE_LINES[Math.floor(Date.now() / 1000) % POKE_LINES.length];
  s.send({
    type: "ar_reaction",
    emotion: "happy",
    text: line,
    at: Date.now(),
  });
}

export function notifyPhonesAvatarChanged(): void {
  if (notifyTimer) clearTimeout(notifyTimer);
  notifyTimer = setTimeout(() => {
    notifyTimer = null;
    for (const s of livePhoneSessions()) {
      if (!s.closed && s.deviceKind !== "watch") {
        lastPushBySession.delete(s.sid);
        handlePhoneArAvatarSyncRequest(s);
      }
    }
  }, 1200);
  notifyTimer.unref?.();
}
