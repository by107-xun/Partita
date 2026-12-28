import { privacyOn } from "../privacy";
import { ingestParcelText } from "../parcels/store";
import { looksLikeParcelAdPage, parseParcelSignals, stripParcelAdNoiseLines } from "../parcels/parser";
import { learnStationFromPickup } from "../parcels/geofence";

export const PARCEL_SCREEN_TITLE_MARKER = "[PARCEL_SCREEN]";

export interface ParcelScreenPayload {
  pkg?: string;
  app?: string;
  text?: string;
  at?: number;
}

export function isParcelScreenMarkerTitle(title: unknown): boolean {
  return String(title ?? "").trim() === PARCEL_SCREEN_TITLE_MARKER;
}

export function handleParcelScreenEvent(m: ParcelScreenPayload): void {
  if (privacyOn()) return;
  try {
    const rawText = String(m.text || "").slice(0, 4000);
    const lineCount = rawText.split(/\r?\n/).filter((l) => l.trim()).length;
    const appLabel = String(m.app || m.pkg || "快递页").trim() || "快递页";
    const atMs = Number(m.at) || Date.now();
    const res = ingestParcelText({
      text: rawText,
      sourceLabel: `${appLabel}同步`,
      origin: "screen_sync",
      atMs,
    });
    if (res?.changed) {
      console.log(`[快递管家] 无障碍快递页同步（${appLabel}，${lineCount}行）：${res.summary}`);
      const picked = res.parcels.find((p) => p.status === "picked_up");
      if (picked) {
        learnStationFromPickup({ station: picked.station, appLabel: m.app || "菜鸟", atMs });
      }
    } else {
      const isAd = looksLikeParcelAdPage(rawText);
      const cleaned = stripParcelAdNoiseLines(rawText);
      const cleanLines = cleaned.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const sigs = isAd ? [] : parseParcelSignals({ text: rawText, sourceLabel: `${appLabel}同步`, origin: "screen_sync" });
      const reason = isAd
        ? "判定广告页已拦"
        : sigs.length > 0
          ? `已同步过或无新变动（信号 ${sigs.length} 条：${sigs.map((s) => `${s.action}${s.pickupCode ? `/${s.pickupCode}` : s.trackingNos[0] ? `/${s.trackingNos[0].slice(-4)}` : s.itemSummary ? `/${s.itemSummary.slice(0, 10)}` : ""}`).join("、")}）`
          : `清洗后剩 ${cleanLines.length} 行，无待取/新单号信号`;
      console.log(`[快递管家] 收到无障碍快递页（${appLabel}，${lineCount}行）→ ${reason}`);
    }
  } catch (e) {
    console.warn("[快递管家] 无障碍快递页同步失败（不影响别的）：", e instanceof Error ? e.message : e);
  }
}
