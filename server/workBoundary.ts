import { GUEST_TAG, OWNER_TAG, STRANGER_TAG, isGuestSpeakerTag, isStrangerSpeakerTag } from "./provenance";

export interface WorkCallerInput {
  learnOwner: boolean;
  speakerTag?: string;
}

export function mayTriggerWork(input: WorkCallerInput): boolean {
  const tag = (input.speakerTag ?? "").trim();
  if (tag === GUEST_TAG || isGuestSpeakerTag(tag)) return false;
  if (tag.startsWith(STRANGER_TAG) || isStrangerSpeakerTag(tag)) return false;
  if (tag && tag !== OWNER_TAG) return false;
  return input.learnOwner;
}

export function evaluateWorkExecution(input: {
  decisionDo: string;
  forcedWork: boolean;
  callerAllowed: boolean;
  hasNoneSideEffect: boolean;
  hasGate: boolean;
}): { run: boolean; needGate: boolean } {
  if (input.decisionDo === "cancel") return { run: true, needGate: false };
  if (!input.forcedWork && !input.callerAllowed) return { run: false, needGate: false };
  if (input.decisionDo === "none" && !input.hasNoneSideEffect) return { run: false, needGate: false };
  return { run: true, needGate: input.hasGate };
}
