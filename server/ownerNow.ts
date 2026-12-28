import type { OwnerStateView } from "../shared/behavior/BehaviorTypes";
import { type HeardInput, type ProbedInput, type SaidInput, mergeOwnerState } from "./ownerState";
import { registerBuiltinActivitySources } from "./perception/builtinSources";
import { type ActivityBasis, type Observation, readObservations } from "./perception/observations";
import { fuseOwnerActivity } from "./perception/ownerFusion";
import { freshFocus, allowNow } from "./state/attentionNow";

registerBuiltinActivitySources();

function latest(obs: readonly Observation[], basis: ActivityBasis): Observation | undefined {
  return obs.filter((o) => o.basis === basis).sort((a, b) => b.at - a.at)[0];
}

export function ownerStateNow(now = Date.now()): OwnerStateView {
  const obs = readObservations(now, { subject: "owner", kind: "activity" });
  const said = latest(obs, "said");
  const probed = latest(obs, "probed");
  const heard = latest(obs, "heard");
  const saidIn: SaidInput = said
    ? { label: said.value, since: said.since ?? 0, updatedAt: said.at, watching: said.extra?.watching === true }
    : { label: "", since: 0, updatedAt: 0, watching: false };
  const probedIn: ProbedInput = probed
    ? { label: probed.value, ...(probed.detail ? { detail: probed.detail } : {}), since: probed.since ?? 0, updatedAt: probed.at }
    : { label: "", since: 0, updatedAt: 0 };
  const heardIn: HeardInput | null = heard
    ? {
      phase: heard.extra?.phase === "ended" ? "ended" : "ongoing", label: heard.value, kind: String(heard.extra?.kind ?? ""),
      ...(typeof heard.extra?.source === "string" ? { source: heard.extra.source } : {}),
      since: heard.since ?? 0, updatedAt: heard.at,
    }
    : null;
  const merged = mergeOwnerState(saidIn, probedIn, now, heardIn);
  const fused = fuseOwnerActivity(obs, now);
  const view = fused.known ? { ...merged, activities: fused.activities.map(({ activity, p }) => ({ activity, p })) } : merged;
  const focusNow = freshFocus(now);
  const idleAct = allowNow(now)?.idleAct;
  const withFocus = focusNow === undefined ? view : { ...view, focus: focusNow };
  return idleAct ? { ...withFocus, idleAct } : withFocus;
}
