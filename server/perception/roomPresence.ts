export interface RoomParticipant {
  role: "guest" | "stranger";
  personId: number;
  label: string;
  lastActive: number;
}

export interface RoomPresenceInput {
  participants: readonly RoomParticipant[];
  groupMode: boolean;
  othersPresentUntil: number;
  updatedAt: number;
}

export interface RoomPresenceSnapshot {
  othersPresent: boolean;
  cameraOthersPresent: boolean;
  cameraOthersReason?: string;
  groupMode: boolean;
  participants: RoomParticipant[];
  guestCount: number;
  strangerCount: number;
  updatedAt: number;
}

export const ROOM_PARTICIPANT_TTL_MS = 90_000;

const byConn = new Map<string, RoomPresenceInput>();
let cameraOthersUntil = 0;
let cameraOthersUpdatedAt = 0;
let cameraOthersReason = "";

export function detectCameraOthersInScene(note: {
  title?: string;
  summary?: string;
  faceCount?: number;
  ownerMatch?: string;
}): { detected: boolean; reason: string } {
  if (typeof note.faceCount === "number" && note.faceCount >= 2) {
    return { detected: true, reason: `画面检测到 ${note.faceCount} 张人脸` };
  }
  if (note.ownerMatch === "other" || note.ownerMatch === "known") {
    return { detected: true, reason: note.ownerMatch === "known" ? "镜头前为已识别熟人" : "镜头前核验为非本人" };
  }
  const text = `${note.title || ""} ${note.summary || ""}`.trim();
  if (!text) return { detected: false, reason: "" };
  const m = /(?:宿舍有人经过|房间(?:里|内)有人(?:走动|经过|站着)?|(?:身后|背后|后方|左后方|右后方|身旁|床边|门口)(?:右侧|左侧|不远处)?(?:另有|还有|有)?(?:一|两|几|\d+)?(?:名|个|位)?[^，。；]{0,18}(?:人|室友|同学|朋友)|另有(?:一|两|几|\d+)(?:名|个|位)?人|另一(?:名|个|位)人|两人|两个人|室友(?:在|走|站|经过))/.exec(text);
  if (m) {
    return { detected: true, reason: m[0].slice(0, 28) };
  }
  return { detected: false, reason: "" };
}

export function noteCameraOthersPresent(untilMs: number, reason = "", now = Date.now()): void {
  if (untilMs > cameraOthersUntil) cameraOthersUntil = untilMs;
  cameraOthersUpdatedAt = now;
  if (reason.trim()) cameraOthersReason = reason.trim().slice(0, 48);
}

export function clearCameraOthersPresent(): void {
  cameraOthersUntil = 0;
  cameraOthersUpdatedAt = 0;
  cameraOthersReason = "";
}

export function updateRoomPresence(connId: string, state: RoomPresenceInput): void {
  if (!connId) return;
  byConn.set(connId, {
    participants: state.participants.map((p) => ({ ...p })),
    groupMode: Boolean(state.groupMode),
    othersPresentUntil: Number(state.othersPresentUntil) || 0,
    updatedAt: Number(state.updatedAt) || Date.now(),
  });
}

export function clearRoomPresence(connId: string): void {
  byConn.delete(connId);
}

export function readRoomPresence(now = Date.now()): RoomPresenceSnapshot {
  const dedup = new Map<string, RoomParticipant>();
  let groupMode = false;
  let othersPresentUntil = 0;
  let updatedAt = 0;

  for (const s of byConn.values()) {
    if (s.updatedAt > updatedAt) updatedAt = s.updatedAt;
    if (s.othersPresentUntil > othersPresentUntil) othersPresentUntil = s.othersPresentUntil;
    for (const p of s.participants) {
      if (now - p.lastActive >= ROOM_PARTICIPANT_TTL_MS) continue;
      const key = p.personId > 0 ? `id:${p.personId}` : `${p.role}:${p.label}`;
      const prev = dedup.get(key);
      if (!prev || (prev.role === "stranger" && p.role === "guest") || (prev.role === p.role && p.lastActive > prev.lastActive)) {
        dedup.set(key, { ...p });
      }
    }
    if (s.groupMode && s.participants.some((p) => now - p.lastActive < ROOM_PARTICIPANT_TTL_MS)) {
      groupMode = true;
    }
  }

  const participants = [...dedup.values()].sort((a, b) => b.lastActive - a.lastActive);
  const guestCount = participants.filter((p) => p.role === "guest").length;
  const strangerCount = participants.filter((p) => p.role === "stranger").length;
  const cameraOthersPresent = now < cameraOthersUntil;
  if (cameraOthersPresent && cameraOthersUpdatedAt > updatedAt) updatedAt = cameraOthersUpdatedAt;
  const othersPresent = participants.length > 0 || now < othersPresentUntil || cameraOthersPresent;

  return {
    othersPresent,
    cameraOthersPresent,
    ...(cameraOthersPresent && cameraOthersReason ? { cameraOthersReason } : {}),
    groupMode: groupMode || participants.length > 0,
    participants,
    guestCount,
    strangerCount,
    updatedAt,
  };
}

export function _resetRoomPresenceForTest(): void {
  byConn.clear();
  cameraOthersUntil = 0;
  cameraOthersUpdatedAt = 0;
  cameraOthersReason = "";
}
