import type { CharacterRuntimeState } from "./RuntimeState";
import type { BehaviorDarkRunSnapshot } from "../behavior/BehaviorRuntime";
import { IdleBehaviorController } from "../behavior/IdleBehaviorPolicy";
import { ActionLifecycleRuntime } from "../behavior/ActionLifecycleRuntime";

export type ConversationMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

export interface ConversationRuntimeSeed {
  history: ConversationMessage[];
  memSummary?: string;
  lastActivityAt?: number;
  state: CharacterRuntimeState;
}

/** Mutable short-term state shared by every connection attached to one conversation. */
export class ConversationRuntime {
  readonly history: ConversationMessage[];
  memSummary: string;
  lastActivityAt: number;
  state: CharacterRuntimeState;
  behaviorDebug?: BehaviorDarkRunSnapshot;
  readonly idleBehavior = new IdleBehaviorController();
  readonly actionLifecycle = new ActionLifecycleRuntime();
  activeRequestGeneration = 0;
  compactionState: "idle" | "running" = "idle";

  private queueTail: Promise<void> = Promise.resolve();

  constructor(
    readonly key: string,
    readonly conversationId: string,
    seed: ConversationRuntimeSeed,
  ) {
    this.history = seed.history;
    this.memSummary = seed.memSummary ?? "";
    this.lastActivityAt = seed.lastActivityAt ?? Date.now();
    this.state = seed.state;
  }

  nextRequestGeneration(now = Date.now()): number {
    this.lastActivityAt = now;
    this.activeRequestGeneration += 1;
    return this.activeRequestGeneration;
  }

  enqueue<T>(task: (runtime: ConversationRuntime) => Promise<T> | T): Promise<T> {
    const run = this.queueTail.then(
      () => task(this),
      () => task(this),
    );
    this.queueTail = run.then(() => undefined, () => undefined);
    return run;
  }
}
