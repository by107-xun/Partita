import {
  type AttentionCandidate, type AttentionDecision, type Incumbent,
  FOCUS_FOLLOW, MAX_HISTORY, decideAttention, rentOf, traceLine,
} from "./shadow";
import type { OwnerStateView } from "../../shared/behavior/BehaviorTypes";
import { ownerStimulation } from "./ownerWeight";
import { type OwnerGoal, goalDetailOf, relevantToNow } from "../goals/ownerGoals";
import { PROMISE_WINDOW_MS, type PetGoal } from "../goals/petGoals";
import { type PresenceSource, readPresence, registerPresenceSource } from "./signals";
import { PC_ACTIVE_IDLE_SEC } from "../perception/nowSnapshot";

export interface AttentionTickInput {
  lastOwnerSpokeAt: number;
  pendingFollowUp: { line: string; askedAt: number } | null;
  ownerState: OwnerStateView | null;
  envCategory: string;
  envFresh: boolean;
  ongoing: { id: string; label: string; urgency?: number; status: string; updatedAt: number } | null;
  goals?: readonly OwnerGoal[];
  petGoals?: readonly PetGoal[];
  urgentTodos?: readonly { id: number; what: string; dueMs: number }[];
  pendingOffers?: readonly { id: string; label: string; atMs: number; source: string }[];
  ambient?: { scene?: string | null; wherePlace?: string; phoneApp?: string; watchActivity?: string; atMs?: number };
  externalEvents?: readonly { id: string; channel: string; label: string; atMs: number; urgent?: boolean }[];
}

const SPOKE_RECENTLY_MS = 60_000;

export const ONGOING_STALE_MS = 25 * 60_000;
export const ONGOING_GONE_MS = 90 * 60_000;

export function createAttentionShadow() {
  let incumbent: Incumbent | null = null;
  const history = new Map<string, number[]>();
  const seen = new Map<string, number[]>();
  const leftAt = new Map<string, number>();
  let lastKnownEnv = "";

  function note(sig: string, now: number): void {
    const a = seen.get(sig) ?? [];
    a.push(now);
    seen.set(sig, a.slice(-64));
  }

  function build(now: number, i: AttentionTickInput): AttentionCandidate[] {
    const out: AttentionCandidate[] = [];
    const push = (c: AttentionCandidate) => { note(c.signature, now); out.push({ ...c, history: history.get(c.signature) }); };

    const sinceSpoke = now - i.lastOwnerSpokeAt;
    if (sinceSpoke < SPOKE_RECENTLY_MS) {
      push({
        target: { kind: "user", id: "owner" }, source: "EVENT", signature: "user/spoke",
        stimulation: 1 - sinceSpoke / SPOKE_RECENTLY_MS,
        urgency: 0.6,
        interrupt: 1,
      });
    }

    const owner = i.ownerState;
    if (owner && owner.basis !== "none" && owner.label && owner.freshness !== "gone") {
      const ownerKey = owner.basis === "said" ? owner.label : (owner.activity || owner.label);
      push({
        target: { kind: "screen", id: ownerKey, label: owner.label }, source: "STATE",
        signature: `owner-doing/${owner.basis}/${ownerKey}`,
        stimulation: ownerStimulation(owner),
        urgency: owner.urgency,
      });
    }

    if (i.envFresh && i.envCategory) {
      if (lastKnownEnv && lastKnownEnv !== i.envCategory) {
        push({
          target: { kind: "screen", id: i.envCategory, label: i.envCategory }, source: "EVENT",
          signature: `env-changed/${i.envCategory}`,
          stimulation: 0.7, urgency: 0.2,
        });
      }
      lastKnownEnv = i.envCategory;
    }

    const ongoingAge = i.ongoing ? now - i.ongoing.updatedAt : Infinity;
    if (i.ongoing && (i.ongoing.status === "active" || i.ongoing.status === "waiting") && ongoingAge < ONGOING_GONE_MS) {
      const stale = ongoingAge > ONGOING_STALE_MS;
      push({
        target: { kind: "task", id: i.ongoing.id, label: i.ongoing.label }, source: "STATE",
        signature: `task/${i.ongoing.id}`,
        stimulation: i.ongoing.status === "active" && !stale ? 0.7 : 0.4,
        urgency: i.ongoing.urgency ?? 0.5,
      });
    }

    if (owner && owner.basis !== "none" && owner.label && owner.freshness !== "gone") {
      const detail = goalDetailOf(owner);
      for (const g of i.goals ?? []) {
        if (!relevantToNow(g, { label: owner.label, detail })) continue;
        push({
          target: { kind: "task", id: g.id, label: g.statement }, source: "GOAL",
          signature: `goal/${g.source}/${g.statement.slice(0, 24)}`,
          stimulation: 0.3 + 0.3 * g.confidence,
          urgency: g.dueAt !== undefined && g.dueAt - now < 3 * 86_400_000 ? 0.6 : 0.3,
        });
      }
    }

    for (const g of i.petGoals ?? []) {
      const promise = g.source === "答应他的";
      push({
        target: { kind: "internal", id: g.id, label: g.statement },
        source: "GOAL",
        signature: `${promise ? "pet-promise" : "pet-curious"}/${g.statement.slice(0, 24)}`,
        stimulation: (promise ? 0.25 : 0.15) * (promise ? Math.max(0.3, 1 - (now - g.at) / PROMISE_WINDOW_MS) : 1),
        urgency: promise ? 0.3 : 0.1,
      });
    }

    if ((!owner || owner.basis === "none" || owner.freshness === "gone") && i.ambient) {
      const amb = i.ambient;
      const ambLabel = amb.scene
        ? `在${amb.scene}`
        : amb.phoneApp
          ? `看手机·${amb.phoneApp}`
          : amb.watchActivity
            ? `活动·${amb.watchActivity}`
            : amb.wherePlace
              ? `在${amb.wherePlace}`
              : "";
      if (ambLabel) {
        push({
          target: { kind: "screen", id: `ambient:${ambLabel}`, label: ambLabel },
          source: "STATE",
          signature: `owner-doing/ambient/${ambLabel.slice(0, 24)}`,
          stimulation: amb.scene ? 0.8 : amb.phoneApp ? 0.45 : 0.35,
          urgency: amb.scene ? 0.5 : 0.2,
        });
      }
    }

    for (const ev of (i.externalEvents ?? []).slice(0, 5)) {
      const age = now - ev.atMs;
      if (age < 0 || age > 10 * 60_000) continue;
      push({
        target: { kind: "task", id: ev.id, label: ev.label },
        source: "EVENT",
        signature: `ext/${ev.channel}/${ev.id}`,
        stimulation: Math.max(0.25, (ev.urgent ? 0.85 : 0.55) * (1 - age / (10 * 60_000))),
        urgency: ev.urgent ? 0.75 : 0.35,
        interrupt: ev.urgent ? 0.75 : 0,
      });
    }

    for (const off of (i.pendingOffers ?? []).slice(0, 4)) {
      push({
        target: { kind: "task", id: off.id, label: off.label },
        source: "GOAL",
        signature: `pet-offer/${off.id}`,
        stimulation: 0.32,
        urgency: 0.35,
      });
    }

    for (const td of (i.urgentTodos ?? []).slice(0, 5)) {
      const leftMs = td.dueMs - now;
      if (leftMs > 2 * 3_600_000 || leftMs < -6 * 3_600_000) continue;
      const prox = leftMs <= 0 ? 1 : Math.max(0.35, 1 - leftMs / (2 * 3_600_000));
      push({
        target: { kind: "task", id: `todo:${td.id}`, label: td.what },
        source: "OBLIGATION",
        signature: `obligation/todo/${td.id}`,
        stimulation: 0.45 + 0.4 * prox,
        urgency: 0.5 + 0.45 * prox,
        validity: 1,
        interrupt: leftMs <= 15 * 60_000 && leftMs >= -10 * 60_000 ? 0.75 : 0,
      });
    }

    if (i.pendingFollowUp) {
      const waited = now - i.pendingFollowUp.askedAt;
      push({
        target: { kind: "internal", id: "follow-up", label: "没等到的回答" }, source: "OBLIGATION",
        signature: "obligation/follow-up",
        stimulation: 0.3, urgency: 0.4,
        validity: waited > 2 * 3600_000 ? 0 : 1,
      });
    }
    return out;
  }

  let lastDecision: AttentionDecision | null = null;
  let lastPresence = readPresence(Date.now());

  function tick(now: number, i: AttentionTickInput): AttentionDecision {
    const candidates = build(now, i);
    const d = decideAttention({ now, candidates, incumbent, seen, leftAt });
    lastDecision = d;

    const presence = readPresence(now);
    lastPresence = presence;
    const line = `${traceLine(d, incumbent)}｜人在不在：${presence.presence}（${presence.why}）`;

    if (incumbent) {
      const mine = d.scored.find((c) => c.signature === incumbent!.signature);
      const depth = incumbent.depth ?? 0;
      incumbent = {
        ...incumbent, focusStrength: d.incumbentAfterRent,
        depth: mine ? depth + FOCUS_FOLLOW * (mine.own - depth) : Math.max(0, depth - rentOf(depth)),
      };
    }
    if (d.switched && d.winner) {
      if (incumbent) leftAt.set(incumbent.signature, now);
      incumbent = {
        target: d.winner.target, signature: d.winner.signature,
        focusStrength: d.winner.finalScore, depth: d.winner.own, since: now,
      };
      const h = history.get(d.winner.signature) ?? [];
      h.push(now);
      history.set(d.winner.signature, h.slice(-MAX_HISTORY));
    }
    console.log(`${line}｜专注 ${incumbent?.depth !== undefined ? incumbent.depth.toFixed(2) : "—"}`);
    if (incumbent && incumbent.focusStrength <= 0.05) {
      leftAt.set(incumbent.signature, now);
      console.log(`[注意力·影子] 「${incumbent.signature}」没人喂了，自己退场`);
      incumbent = null;
    }
    return d;
  }

  return {
    tick,
    peek: () => incumbent,
    peekSummary: () => ({
      incumbent,
      winner: lastDecision?.winner ?? null,
      topObligations: (lastDecision?.scored ?? [])
        .filter((s) => s.source === "OBLIGATION" && s.finalScore > 0)
        .sort((a, b) => b.finalScore - a.finalScore)
        .slice(0, 4)
        .map((s) => ({
          id: s.target.id ?? s.signature,
          label: s.target.label ?? s.target.id ?? s.signature,
          score: s.finalScore,
        })),
      presence: lastPresence,
    }),
  };
}

export type AttentionShadow = ReturnType<typeof createAttentionShadow>;

export function registerBuiltinPresenceSources(readEnv: () => { envUpdatedAt: number; envIdleSec: number }): () => void {
  const keyboardMouse: PresenceSource = {
    name: "键鼠",
    scope: "device",
    read(now) {
      const e = readEnv();
      if (!(e.envUpdatedAt > 0) || now - e.envUpdatedAt > 2 * 60_000) return null;
      return e.envIdleSec <= PC_ACTIVE_IDLE_SEC
        ? { presence: "active", note: `${e.envIdleSec} 秒内动过键鼠` }
        : { presence: "idle", note: `${Math.round(e.envIdleSec / 60)} 分钟没动键鼠` };
    },
  };
  return registerPresenceSource(keyboardMouse);
}

export const VOICEPRINT_PRESENT_MS = 2 * 60_000;

export function registerVoiceprintPresence(readOwnerVoice: () => { lastOwnerAt: number }): () => void {
  const voiceprint: PresenceSource = {
    name: "声纹",
    scope: "person",
    read(now) {
      const { lastOwnerAt } = readOwnerVoice();
      if (!(lastOwnerAt > 0)) return null;
      const ago = now - lastOwnerAt;
      if (ago >= VOICEPRINT_PRESENT_MS) return null;
      return { presence: "active", note: `${Math.round(ago / 1000)} 秒前刚确认过是主人的声音` };
    },
  };
  return registerPresenceSource(voiceprint);
}
