import type {
  AttentionState,
  BehaviorChannelDecision,
  BehaviorDecisionSource,
  BehaviorIntent,
  BehaviorIntentDraft,
  BehaviorIntentLayer,
  ExpressionIntent,
  GazeIntent,
  GestureIntent,
  PostureIntent,
  SpatialIntent,
  SpeechIntent,
} from "../../../shared/behavior/BehaviorTypes";

export const BEHAVIOR_CHANNELS = [
  "attention",
  "gaze",
  "expression",
  "posture",
  "gesture",
  "speech",
  "spatial",
] as const;

export type BehaviorChannel = (typeof BEHAVIOR_CHANNELS)[number];

export const BEHAVIOR_INTENT_LAYERS = [
  "safety",
  "reflex",
  "interaction",
  "ongoing",
  "activity",
  "event_accent",
  "base",
  "idle",
] as const satisfies readonly BehaviorIntentLayer[];

export interface BehaviorChannelValues {
  attention: AttentionState;
  gaze: GazeIntent;
  expression: ExpressionIntent;
  posture: PostureIntent;
  gesture: GestureIntent;
  speech: SpeechIntent;
  spatial: SpatialIntent;
}

export type BehaviorCandidateSet = {
  [K in BehaviorChannel]: Array<BehaviorChannelDecision<BehaviorChannelValues[K]>>;
};

export interface BehaviorChannelTrace {
  winner?: {
    priority: number;
    source: BehaviorDecisionSource;
    reason: string[];
    expiresAt?: number;
    layer?: BehaviorIntentLayer;
    candidateId?: string;
    createdAt?: number;
  };
  rejected: Array<{
    priority: number;
    source: BehaviorDecisionSource;
    reason: string[];
    expired: boolean;
    layer?: BehaviorIntentLayer;
    candidateId?: string;
    createdAt?: number;
  }>;
}

export interface BehaviorArbitrationTrace {
  generatedAt: number;
  draftId?: string;
  channels: Record<BehaviorChannel, BehaviorChannelTrace>;
}

export interface BehaviorArbitrationResult {
  intent: BehaviorIntent;
  trace: BehaviorArbitrationTrace;
}

const SOURCE_RANK: Readonly<Record<BehaviorDecisionSource, number>> = Object.freeze({
  safety: 8,
  reflex: 7,
  ongoing: 6,
  owner_state: 6,
  attention: 5,
  activity: 4,
  event_accent: 3,
  base_affect: 2,
  idle: 1,
});

const LAYER_RANK: Readonly<Record<BehaviorIntentLayer, number>> = Object.freeze({
  safety: 8,
  reflex: 7,
  interaction: 6,
  ongoing: 5,
  activity: 4,
  event_accent: 3,
  base: 2,
  idle: 1,
});

export function createBehaviorCandidateSet(): BehaviorCandidateSet {
  return {
    attention: [], gaze: [], expression: [], posture: [],
    gesture: [], speech: [], spatial: [],
  };
}

export function createBehaviorIntentDraft(options: {
  draftId: string;
  generatedAt: number;
  stateRevision: number;
}): BehaviorIntentDraft {
  return {
    schemaVersion: 1,
    draftId: options.draftId,
    generatedAt: options.generatedAt,
    stateRevision: options.stateRevision,
    layers: [],
  };
}

export function addBehaviorDraftCandidate<K extends BehaviorChannel>(
  draft: BehaviorIntentDraft,
  layer: BehaviorIntentLayer,
  channel: K,
  decision: BehaviorChannelDecision<BehaviorChannelValues[K]>,
): void {
  let draftLayer = draft.layers.find((current) => current.layer === layer);
  if (!draftLayer) {
    draftLayer = { layer, channels: {} };
    draft.layers.push(draftLayer);
    draft.layers.sort((left, right) => LAYER_RANK[right.layer] - LAYER_RANK[left.layer]);
  }
  const channels = draftLayer.channels as Record<
    BehaviorChannel,
    Array<BehaviorChannelDecision<unknown>> | undefined
  >;
  const channelCandidates = (channels[channel] ?? []) as Array<BehaviorChannelDecision<unknown>>;
  channelCandidates.push({
    ...decision,
    layer,
    candidateId: decision.candidateId
      ?? `${draft.draftId}:${layer}:${channel}:${channelCandidates.length}`,
    createdAt: decision.createdAt ?? draft.generatedAt,
  } as BehaviorChannelDecision<unknown>);
  channels[channel] = channelCandidates;
}

export function flattenBehaviorIntentDraft(draft: BehaviorIntentDraft): BehaviorCandidateSet {
  const candidates = createBehaviorCandidateSet();
  for (const layer of draft.layers) {
    for (const channel of BEHAVIOR_CHANNELS) {
      const layerCandidates = layer.channels[channel] as Array<BehaviorChannelDecision<unknown>> | undefined;
      if (!layerCandidates?.length) continue;
      const channelCandidates = candidates[channel] as Array<BehaviorChannelDecision<unknown>>;
      channelCandidates.push(...layerCandidates);
    }
  }
  return candidates;
}

function decisionRank<T>(decision: BehaviorChannelDecision<T>): [number, number, number] {
  return [
    decision.priority,
    SOURCE_RANK[decision.source],
    decision.createdAt ?? Number.NEGATIVE_INFINITY,
  ];
}

function outranks<T>(
  candidate: BehaviorChannelDecision<T>,
  candidateIndex: number,
  winner: BehaviorChannelDecision<T>,
  winnerIndex: number,
): boolean {
  const candidateRank = decisionRank(candidate);
  const winnerRank = decisionRank(winner);
  for (let index = 0; index < candidateRank.length; index += 1) {
    if (candidateRank[index] !== winnerRank[index]) return candidateRank[index] > winnerRank[index];
  }
  return candidateIndex > winnerIndex;
}

function selectWinner<T>(
  candidates: Array<BehaviorChannelDecision<T>>,
  now: number,
): { winner?: BehaviorChannelDecision<T>; active: Array<BehaviorChannelDecision<T>>; trace: BehaviorChannelTrace } {
  const active = candidates.filter((candidate) => candidate.expiresAt === undefined || candidate.expiresAt > now);
  let winner: BehaviorChannelDecision<T> | undefined;
  let winnerIndex = -1;
  for (let index = 0; index < active.length; index += 1) {
    const candidate = active[index];
    if (!winner || outranks(candidate, index, winner, winnerIndex)) {
      winner = candidate;
      winnerIndex = index;
    }
  }
  return {
    winner,
    active,
    trace: {
      ...(winner ? {
        winner: {
          priority: winner.priority,
          source: winner.source,
          reason: [...winner.reason],
          ...(winner.expiresAt !== undefined ? { expiresAt: winner.expiresAt } : {}),
          ...(winner.layer ? { layer: winner.layer } : {}),
          ...(winner.candidateId ? { candidateId: winner.candidateId } : {}),
          ...(winner.createdAt !== undefined ? { createdAt: winner.createdAt } : {}),
        },
      } : {}),
      rejected: candidates
        .filter((candidate) => candidate !== winner)
        .map((candidate) => ({
          priority: candidate.priority,
          source: candidate.source,
          reason: [...candidate.reason],
          expired: candidate.expiresAt !== undefined && candidate.expiresAt <= now,
          ...(candidate.layer ? { layer: candidate.layer } : {}),
          ...(candidate.candidateId ? { candidateId: candidate.candidateId } : {}),
          ...(candidate.createdAt !== undefined ? { createdAt: candidate.createdAt } : {}),
        })),
    },
  };
}

function expressionLayerValue(decision: BehaviorChannelDecision<ExpressionIntent>) {
  return {
    emotion: decision.value.emotion,
    intensity: decision.value.intensity,
    source: decision.source,
    reason: [...decision.reason],
    ...(decision.expiresAt !== undefined ? { expiresAt: decision.expiresAt } : {}),
    ...(decision.candidateId ? { candidateId: decision.candidateId } : {}),
    ...(decision.createdAt !== undefined ? { createdAt: decision.createdAt } : {}),
  };
}

function composeExpression(
  result: ReturnType<typeof selectWinner<ExpressionIntent>>,
): BehaviorChannelDecision<ExpressionIntent> | undefined {
  if (!result.winner) return undefined;
  const base = selectWinner(
    result.active.filter((candidate) => candidate.source === "base_affect"),
    Number.NEGATIVE_INFINITY,
  ).winner;
  const activityModifier = selectWinner(
    result.active.filter((candidate) => candidate.source === "activity"),
    Number.NEGATIVE_INFINITY,
  ).winner;
  const accents = result.active
    .filter((candidate) => (
      candidate.source === "event_accent"
      || candidate.source === "reflex"
      || candidate.source === "safety"
    ))
    .map(expressionLayerValue);
  return {
    ...result.winner,
    value: {
      ...result.winner.value,
      composition: {
        ...(base ? { base: expressionLayerValue(base) } : {}),
        ...(activityModifier ? { activityModifier: expressionLayerValue(activityModifier) } : {}),
        accents,
      },
    },
  };
}

export function arbitrateBehavior(
  candidates: BehaviorCandidateSet,
  options: { generatedAt: number; stateRevision: number; intentId: string; draftId?: string },
): BehaviorArbitrationResult {
  const attention = selectWinner(candidates.attention, options.generatedAt);
  const gaze = selectWinner(candidates.gaze, options.generatedAt);
  const expression = selectWinner(candidates.expression, options.generatedAt);
  const posture = selectWinner(candidates.posture, options.generatedAt);
  const gesture = selectWinner(candidates.gesture, options.generatedAt);
  const speech = selectWinner(candidates.speech, options.generatedAt);
  const spatial = selectWinner(candidates.spatial, options.generatedAt);
  const intent: BehaviorIntent = {
    schemaVersion: 1,
    intentId: options.intentId,
    generatedAt: options.generatedAt,
    stateRevision: options.stateRevision,
    ...(attention.winner ? { attention: attention.winner } : {}),
    ...(gaze.winner ? { gaze: gaze.winner } : {}),
    ...(expression.winner ? { expression: composeExpression(expression) } : {}),
    ...(posture.winner ? { posture: posture.winner } : {}),
    ...(gesture.winner ? { gesture: gesture.winner } : {}),
    ...(speech.winner ? { speech: speech.winner } : {}),
    ...(spatial.winner ? { spatial: spatial.winner } : {}),
  };
  return {
    intent,
    trace: {
      generatedAt: options.generatedAt,
      ...(options.draftId ? { draftId: options.draftId } : {}),
      channels: {
        attention: attention.trace,
        gaze: gaze.trace,
        expression: expression.trace,
        posture: posture.trace,
        gesture: gesture.trace,
        speech: speech.trace,
        spatial: spatial.trace,
      },
    },
  };
}

export function arbitrateBehaviorDraft(
  draft: BehaviorIntentDraft,
  options: { intentId?: string } = {},
): BehaviorArbitrationResult {
  return arbitrateBehavior(flattenBehaviorIntentDraft(draft), {
    generatedAt: draft.generatedAt,
    stateRevision: draft.stateRevision,
    intentId: options.intentId ?? draft.draftId.replace(/:draft$/, ""),
    draftId: draft.draftId,
  });
}
