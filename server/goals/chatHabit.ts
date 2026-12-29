import type { Alias } from "../nameUnify";
import type { OwnerDecision } from "../ownerDecisions";
import { findQuoteLineIndex, isOwnLine, sameSpeakerBurst } from "./ownLine";

export const HABIT_MIN_ASKS = 6;
export const HABIT_MAX_YES = 0.25;
const HABIT_WINDOW_MS = 30 * 86400_000;

export function quietChat(decisions: readonly OwnerDecision[], from: string, now: number): boolean {
  if (process.env.PARTITA_CHAT_HABIT === "0" || !from) return false;
  const mine = decisions.filter((d) => d.kind === "todo_offer" && d.from === from && now - Date.parse(d.at) <= HABIT_WINDOW_MS);
  return mine.length >= HABIT_MIN_ASKS && mine.filter((d) => d.choice === "yes").length / mine.length <= HABIT_MAX_YES;
}

export function meetsQuietBar(p: { file?: string; mandatoryAll?: boolean }, hasTime: boolean): boolean {
  return hasTime || !!p.file || !!p.mandatoryAll;
}

const AT_SOMEONE = /[@＠](?!所有人|全体|all\b)/i;

export function explicitForOwner(p: { quote: string; mine: boolean; claimed?: boolean }, points: readonly string[], aliases: readonly Alias[]): boolean {
  if (p.claimed) return true;
  const flat = p.quote.replace(/\s+/g, "");
  const idx = findQuoteLineIndex(points, flat);
  const line = idx >= 0 ? points[idx] : "";
  if (isOwnLine(line)) return true;
  const scope = idx >= 0 ? sameSpeakerBurst(points, idx).joined : p.quote;
  if (aliases.some((a) => a.alias.length >= 2 && scope.includes(a.alias))) return true;
  return p.mine && AT_SOMEONE.test(scope);
}
