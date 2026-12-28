export const rhythm = {
  lastVisionPrewarmAt: 0,
  lastRoundupAt: 0,
  lastUserAt: Date.now(),
  lastOwnerSpokeAt: 0,
  lastProactiveAt: 0,
  lastProactiveLine: "",
  pendingProactiveTopic: null as null | { kind: string; detail: string },
  lastProactiveContext: null as null | { at: number; kind: string; topic: string; spoken: string },
  lastInnerAt: 0,
  lastInnerSharedAt: Date.now(),
  innerMomentsThisIdle: 0,
  proactiveMisses: 0,
  pendingFollowUp: null as null | {
    line: string;
    askedAt: number;
    dueAt: number;
  },
};
