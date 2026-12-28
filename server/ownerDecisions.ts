import fs from "node:fs";
import { dataPath } from "./paths";

export type DecisionKind = "work_offer" | "todo_offer";
export type DecisionChoice = "yes" | "no" | "not_asked";

export interface OwnerDecision {
  at: string;
  kind: DecisionKind;
  via: "console" | "voice" | "unknown";
  choice: DecisionChoice;
  ask?: string;
  task?: string;
  origin?: "event" | "goal" | "promise" | "route" | "event_todo" | "todo";
  from?: string;
  why?: string;
  offeredAt?: string;
  id?: string;
  title?: string;
  quote?: string;
  reason?: string;
  todoId?: number;
  backfill?: "log" | "offers-file";
  dryRun?: true;
}

export const DECISIONS_FILE = "owner-decisions.jsonl";
let persist = true;
const mem: OwnerDecision[] = [];

export function noteDecision(d: Omit<OwnerDecision, "at"> & { at?: string }): void {
  const row: OwnerDecision = { at: d.at ?? new Date().toISOString(), ...d } as OwnerDecision;
  if (!persist) { mem.push(row); return; }
  try { fs.appendFileSync(dataPath(DECISIONS_FILE), JSON.stringify(row) + "\n", "utf8"); }
  catch (e) { console.warn("[点头账] 没记上（不影响别的）：", e instanceof Error ? e.message : e); }
}

export const DRY_RUN_FLAG = "offer-dry-run.flag";
export function offerDryRun(): boolean {
  try { return fs.existsSync(dataPath(DRY_RUN_FLAG)); } catch { return false; }
}

export interface WorkOfferReplyResolution {
  mode: "run" | "already_done" | "dry_run" | "decline";
  choice: "yes" | "no";
  dryRun: boolean;
  quote?: string;
}

export function resolveWorkOfferReply(
  payload: { ok?: boolean; alreadyDone?: boolean } | undefined,
  dryRunFlagOn = offerDryRun(),
): WorkOfferReplyResolution {
  if (payload?.alreadyDone === true) {
    return { mode: "already_done", choice: "yes", dryRun: true, quote: "我已做完" };
  }
  if (payload?.ok === true) {
    if (dryRunFlagOn) return { mode: "dry_run", choice: "yes", dryRun: true };
    return { mode: "run", choice: "yes", dryRun: false };
  }
  return { mode: "decline", choice: "no", dryRun: false };
}

export function offerOrigin(goalId: string): OwnerDecision["origin"] {
  return goalId.startsWith("promise:") ? "promise" : goalId.startsWith("event:") ? "event" : goalId.startsWith("route:") ? "route" : "goal";
}

export function readDecisions(text?: string): OwnerDecision[] {
  if (text === undefined) {
    if (!persist) return [...mem];
    try { text = fs.readFileSync(dataPath(DECISIONS_FILE), "utf8"); } catch { return []; }
  }
  const out: OwnerDecision[] = [];
  for (const l of text.split("\n")) {
    if (!l.trim()) continue;
    try { out.push(JSON.parse(l) as OwnerDecision); } catch {  }
  }
  return out;
}

export function resetDecisionsForTest(): void { persist = false; mem.length = 0; }
