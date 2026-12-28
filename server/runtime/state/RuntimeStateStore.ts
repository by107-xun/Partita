import { ConversationRuntime, type ConversationRuntimeSeed } from "./ConversationRuntime";
import type { RuntimeIdentity } from "./RuntimeIdentity";

export type ConversationRuntimeInitializer = (
  identity: RuntimeIdentity,
  key: string,
) => ConversationRuntimeSeed;

export function conversationRuntimeKey(identity: Pick<RuntimeIdentity, "userId" | "companionId" | "conversationId">): string {
  return `${identity.userId}\u0000${identity.companionId}\u0000${identity.conversationId}`;
}

/** Process-local registry for canonical conversation state. */
export class RuntimeStateStore {
  private readonly runtimes = new Map<string, ConversationRuntime>();
  private readonly sessionsByRuntime = new Map<string, Set<string>>();

  attach(identity: RuntimeIdentity, initialize: ConversationRuntimeInitializer): ConversationRuntime {
    const key = conversationRuntimeKey(identity);
    let runtime = this.runtimes.get(key);
    if (!runtime) {
      runtime = new ConversationRuntime(key, identity.conversationId, initialize(identity, key));
      this.runtimes.set(key, runtime);
    }
    let sessions = this.sessionsByRuntime.get(key);
    if (!sessions) {
      sessions = new Set<string>();
      this.sessionsByRuntime.set(key, sessions);
    }
    sessions.add(identity.sessionId);
    return runtime;
  }

  detach(identity: RuntimeIdentity): void {
    const key = conversationRuntimeKey(identity);
    const sessions = this.sessionsByRuntime.get(key);
    sessions?.delete(identity.sessionId);
    if (sessions?.size === 0) this.sessionsByRuntime.delete(key);
  }

  get(identity: Pick<RuntimeIdentity, "userId" | "companionId" | "conversationId">): ConversationRuntime | undefined {
    return this.runtimes.get(conversationRuntimeKey(identity));
  }

  getByKey(key: string): ConversationRuntime | undefined {
    return this.runtimes.get(key);
  }

  attachedSessionCount(identity: Pick<RuntimeIdentity, "userId" | "companionId" | "conversationId">): number {
    return this.sessionsByRuntime.get(conversationRuntimeKey(identity))?.size ?? 0;
  }

  clear(): void {
    this.runtimes.clear();
    this.sessionsByRuntime.clear();
  }
}
