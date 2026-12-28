import { SAID_BONUS, WAITING_FACTOR, activityWeight } from "../attention/ownerWeight";
import { activityDomain } from "../../shared/activity";
import { HEARD_ACTIVITY, PROBED_FRESH_MS, SAID_GONE_MS, SAID_STALE_MS } from "../ownerState";
import type { Observation } from "./observations";

export interface ActivityShare {
  activity: string;
  domain: string;
  p: number;
  sources: string[];
}

export interface OwnerFusion {
  activities: ActivityShare[];
  focusInstant: number;
  known: boolean;
}

interface Vote { activity: string; weight: number; stimulation: number; source: string }

function stim(activity: string, said: boolean, waiting: boolean): number {
  const w = activityWeight(activity);
  return Math.max(0, Math.min(1, (w + (said ? SAID_BONUS : 0)) * (waiting ? WAITING_FACTOR : 1)));
}

export function fuseOwnerActivity(obs: readonly Observation[], now: number): OwnerFusion {
  const votes: Vote[] = [];
  const probed = obs.filter((o) => o.subject === "owner" && o.kind === "activity" && o.basis === "probed" && now - o.at < PROBED_FRESH_MS)
    .sort((a, b) => b.at - a.at)[0];
  for (const o of obs) {
    if (o.subject !== "owner" || o.kind !== "activity") continue;
    const age = now - o.at;
    if (o.basis === "probed") {
      if (o !== probed) continue;
      votes.push({ activity: o.value, weight: o.confidence, stimulation: stim(o.value, false, false), source: o.source });
    } else if (o.basis === "said") {
      if (age >= SAID_GONE_MS) continue;
      const waiting = age > SAID_STALE_MS;
      const activity = probed?.value ?? "";
      votes.push({ activity, weight: o.confidence * (waiting ? WAITING_FACTOR : 1), stimulation: stim(activity, true, waiting), source: o.source });
    } else if (o.basis === "heard") {
      const ended = o.extra?.phase === "ended";
      const activity = ended ? "刚开完会" : (HEARD_ACTIVITY[String(o.extra?.kind ?? "")] ?? "");
      votes.push({ activity, weight: o.confidence * (ended ? 0.5 : 1), stimulation: stim(activity, false, false), source: o.source });
    } else {
      votes.push({ activity: o.value, weight: o.confidence, stimulation: stim(o.value, false, false), source: o.source });
    }
  }
  const total = votes.reduce((s, v) => s + v.weight, 0);
  if (!(total > 0)) return { activities: [], focusInstant: 0, known: false };
  const byActivity = new Map<string, ActivityShare>();
  for (const v of votes) {
    const cur = byActivity.get(v.activity) ?? { activity: v.activity, domain: activityDomain(v.activity), p: 0, sources: [] };
    cur.p += v.weight / total;
    if (!cur.sources.includes(v.source)) cur.sources.push(v.source);
    byActivity.set(v.activity, cur);
  }
  const focusInstant = votes.reduce((s, v) => s + (v.weight / total) * v.stimulation, 0);
  return {
    activities: [...byActivity.values()].sort((a, b) => b.p - a.p).map((a) => ({ ...a, p: Math.round(a.p * 100) / 100 })),
    focusInstant: Math.round(focusInstant * 1000) / 1000,
    known: true,
  };
}

export const OWNER_FOCUS_FOLLOW = 0.5;
export function stepOwnerFocus(prev: number, f: Pick<OwnerFusion, "focusInstant" | "known">): number {
  if (prev <= 0.001 && f.known) return f.focusInstant;
  const target = f.known ? f.focusInstant : 0;
  return Math.round((prev + OWNER_FOCUS_FOLLOW * (target - prev)) * 1000) / 1000;
}
