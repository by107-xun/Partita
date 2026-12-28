import type { OwnerStateView } from "../shared/behavior/BehaviorTypes";

export const SAID_STALE_MS = 25 * 60_000;
export const SAID_GONE_MS = 90 * 60_000;
export const PROBED_FRESH_MS = 2 * 60_000;

export const UNKNOWN_OWNER_STATE: OwnerStateView = {
  label: "", basis: "none", since: 0, updatedAt: 0, freshness: "gone", urgency: 0,
};

export interface SaidInput {
  label: string;
  watching?: boolean;
  since: number;
  updatedAt: number;
}
export interface ProbedInput {
  label: string;
  since: number;
  detail?: string;
  updatedAt: number;
}

export interface HeardInput {
  confirmedMeeting?: boolean;
  callPurpose?: "meeting" | "game" | "casual" | "unknown";
  phase: "ongoing" | "ended";
  label: string;
  kind: string;
  source?: string;
  since: number;
  updatedAt: number;
}

export const HEARD_ACTIVITY: Record<string, string> = { meeting: "开会", call: "通话", video: "看视频", music: "听音乐" };

export function heardActivityOf(h: Pick<HeardInput, "kind" | "callPurpose">): string {
  if (h.kind === "call") {
    if (h.callPurpose === "game") return "打游戏";
    if (h.callPurpose === "casual") return "聊天";
  }
  return HEARD_ACTIVITY[h.kind] ?? "";
}

export function heardBusy(h: HeardInput | null | undefined): boolean {
  if (!h || h.phase !== "ongoing") return false;
  if (h.kind === "meeting") return true;
  if (h.kind === "call") return h.callPurpose !== "game" && h.callPurpose !== "casual";
  return false;
}

export function mergeOwnerState(said: SaidInput, probed: ProbedInput, now: number, heard?: HeardInput | null): OwnerStateView {
  const saidAge = said.label ? now - said.updatedAt : Infinity;
  const probedFresh = probed.label && now - probed.updatedAt < PROBED_FRESH_MS ? probed.label : "";
  if (said.label && saidAge < SAID_GONE_MS) {
    return {
      label: said.label, basis: "said", activity: probedFresh,
      since: said.since || said.updatedAt,
      updatedAt: said.updatedAt,
      freshness: saidAge > SAID_STALE_MS ? "waiting" : "active",
      urgency: said.watching ? 0.7 : 0.45,
    };
  }
  if (heard && heard.phase === "ongoing" && heard.label) {
    return {
      label: heard.label, basis: "heard", activity: heardActivityOf(heard),
      since: heard.since || heard.updatedAt,
      updatedAt: heard.updatedAt,
      freshness: "active",
      urgency: heardBusy(heard) ? 0.6 : 0.1,
    };
  }
  const probedAge = probed.label ? now - probed.updatedAt : Infinity;
  const justEnded = heard && heard.phase === "ended" && heard.label ? heard.label : "";
  if (probed.label && probedAge < PROBED_FRESH_MS) {
    return {
      label: `${probed.label}${probed.detail ? `：${probed.detail}` : ""}${justEnded ? `（${justEnded}）` : ""}`, basis: "probed", activity: probed.label,
      since: probed.since || probed.updatedAt,
      updatedAt: probed.updatedAt,
      freshness: "active",
      urgency: 0.1,
    };
  }
  if (justEnded && heard) {
    return {
      label: justEnded, basis: "heard", activity: "刚开完会",
      since: heard.since || heard.updatedAt,
      updatedAt: heard.updatedAt,
      freshness: "waiting",
      urgency: 0.1,
    };
  }
  return UNKNOWN_OWNER_STATE;
}

export function ownerStateKnown(s: OwnerStateView): boolean {
  return s.basis !== "none" && !!s.label;
}
