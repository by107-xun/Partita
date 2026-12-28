import { embedReady, embedText, vecToBuf } from "./embed";
import { setEpisodeVec, setFactVec, setRuleVec } from "./memory";

export function embedEpisode(ep: { id: number; content: string; entities?: string; time_note?: string } | null): void {
  if (!ep || !embedReady()) return;
  const text = [ep.content, ep.entities, ep.time_note].filter(Boolean).join(" ");
  embedText(text).then((v) => { if (v) setEpisodeVec(ep.id, vecToBuf(v)); }).catch(() => {  });
}
export function embedFact(f: { id: number; content: string } | null): void {
  if (!f || !embedReady()) return;
  embedText(f.content).then((v) => { if (v) setFactVec(f.id, vecToBuf(v)); }).catch(() => {  });
}

export function embedRule(rule: { id: number; topic: string; content: string } | null): void {
  if (!rule || !embedReady()) return;
  embedText(`${rule.topic} ${rule.content}`).then((v) => { if (v) setRuleVec(rule.id, vecToBuf(v)); }).catch(() => {  });
}
