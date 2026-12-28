import {
  enqueueDelivery,
  hasRecentSentDelivery,
  hasRecentSimilarDelivery,
  markDeliverySent,
  normalizeDeliveryText,
  type DeliveryKind,
} from "../devices/outbox";
import { privacyOn } from "../privacy";
import { livePhoneSessions, type PhoneSession } from "./session";

export interface PushPhoneNoticeOpts {
  id?: string;
  ticketId?: string;
  kind?: DeliveryKind;
  idDedupMs?: number;
  contentDedupMs?: number;
  crossTitleDedupMs?: number;
  allowDuplicate?: boolean;
  now?: number;
}

export type NoticeTargetSession = {
  send: (m: Parameters<PhoneSession["send"]>[0]) => unknown;
  sendChecked?: (m: Parameters<PhoneSession["send"]>[0]) => boolean;
  phone?: Pick<PhoneSession["phone"], "id">;
  via?: PhoneSession["via"];
  closed?: boolean;
  lastSeenAt?: number;
};

const DEFAULT_ID_DEDUP_MS = 12 * 3_600_000;
const DEFAULT_CONTENT_DEDUP_MS = 20 * 60_000;
const DEFAULT_CROSS_TITLE_DEDUP_MS = 5 * 60_000;
const MAX_MEM_TRACK = 240;

let seq = 0;
const recentById = new Map<string, number>();
const recentByContent = new Map<string, number>();
const recentByBody = new Map<string, number>();

export function _resetPhoneNoticeDedupForTest(): void {
  recentById.clear();
  recentByContent.clear();
  recentByBody.clear();
  seq = 0;
}

function pruneMap(map: Map<string, number>, maxAgeMs: number, now: number): void {
  if (map.size <= MAX_MEM_TRACK) return;
  for (const [k, at] of map.entries()) {
    if (now - at >= maxAgeMs) map.delete(k);
  }
  while (map.size > MAX_MEM_TRACK) {
    const first = map.keys().next().value;
    if (!first) break;
    map.delete(first);
  }
}

function deduplicateSessions(raw: readonly NoticeTargetSession[], now: number): NoticeTargetSession[] {
  const byDevice = new Map<string, NoticeTargetSession>();
  const anonymous: NoticeTargetSession[] = [];
  for (const s of raw) {
    if (s.closed) continue;
    const deviceId = s.phone?.id;
    if (!deviceId) {
      anonymous.push(s);
      continue;
    }
    const prev = byDevice.get(deviceId);
    if (!prev) {
      byDevice.set(deviceId, s);
      continue;
    }
    const prevSeen = prev.lastSeenAt ?? 0;
    const curSeen = s.lastSeenAt ?? 0;
    const prevFreshLan = prev.via === "lan" && (prevSeen === 0 || (now - prevSeen <= 60_000 && curSeen - prevSeen <= 30_000));
    const curFreshLan = s.via === "lan" && (curSeen === 0 || (now - curSeen <= 60_000 && prevSeen - curSeen <= 30_000));
    if (curFreshLan && !prevFreshLan) {
      byDevice.set(deviceId, s);
    } else if (prevFreshLan && !curFreshLan) {
      continue;
    } else if (curSeen > prevSeen) {
      byDevice.set(deviceId, s);
    }
  }
  return [...byDevice.values(), ...anonymous];
}

export function pushPhoneNotice(
  text: string,
  title = "桌宠",
  sessions: () => readonly NoticeTargetSession[] = livePhoneSessions,
  opts?: PushPhoneNoticeOpts,
): boolean {
  const cleanText = String(text || "").trim();
  const cleanTitle = String(title || "桌宠").trim() || "桌宠";
  if (!cleanText || privacyOn()) return false;

  const now = opts?.now ?? Date.now();
  const explicitId = opts?.id?.trim() || "";
  const idDedupMs = opts?.idDedupMs ?? DEFAULT_ID_DEDUP_MS;
  const contentDedupMs = opts?.contentDedupMs ?? DEFAULT_CONTENT_DEDUP_MS;
  const crossTitleDedupMs = opts?.crossTitleDedupMs ?? DEFAULT_CROSS_TITLE_DEDUP_MS;
  const normTitle = normalizeDeliveryText(cleanTitle);
  const normText = normalizeDeliveryText(cleanText);
  const contentSig = `${normTitle}|${normText}`;

  if (opts?.allowDuplicate !== true) {
    if (explicitId) {
      const memAt = recentById.get(explicitId);
      if ((memAt !== undefined && now - memAt < idDedupMs) || hasRecentSentDelivery(explicitId, idDedupMs, now)) {
        console.log(`[手机] 跳过重复提醒（同 id 已送出）：${cleanTitle}（${explicitId}）`);
        return false;
      }
    }
    const contentAt = recentByContent.get(contentSig);
    const bodyAt = normText.length >= 12 ? recentByBody.get(normText) : undefined;
    if (
      (contentAt !== undefined && now - contentAt < contentDedupMs) ||
      (bodyAt !== undefined && now - bodyAt < crossTitleDedupMs) ||
      hasRecentSimilarDelivery({
        targetDevice: "phone.paired",
        title: cleanTitle,
        text: cleanText,
        windowMs: contentDedupMs,
        crossTitleWindowMs: crossTitleDedupMs,
        now,
      })
    ) {
      console.log(`[手机] 跳过重复提醒（冷却期内内容重复）：${cleanTitle}`);
      return false;
    }
  }

  const targets = deduplicateSessions(sessions(), now);
  if (!targets.length) return false;

  const id = explicitId || `${now}-${++seq}`;
  let sent = false;
  for (const s of targets) {
    try {
      const msg = { type: "notice" as const, id, title: cleanTitle, text: cleanText };
      const ok = s.sendChecked ? s.sendChecked(msg) : s.send(msg) !== false;
      if (ok) sent = true;
    } catch {  }
  }
  if (sent) {
    if (explicitId) {
      recentById.set(explicitId, now);
      pruneMap(recentById, idDedupMs, now);
    }
    recentByContent.set(contentSig, now);
    pruneMap(recentByContent, contentDedupMs, now);
    if (normText.length >= 12) {
      recentByBody.set(normText, now);
      pruneMap(recentByBody, crossTitleDedupMs, now);
    }
    try {
      enqueueDelivery({ id, ticketId: opts?.ticketId, kind: opts?.kind ?? "inform", title: cleanTitle, text: cleanText }, now);
      markDeliverySent(id, "phone.paired", "notification", "手机直推提醒", now);
    } catch {  }
    console.log(`[手机] 推了一条提醒：${cleanTitle}（${id}）`);
  }
  return sent;
}
