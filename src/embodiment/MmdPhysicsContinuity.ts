interface MmdRuntimeLike {
  previousEvaluateSeconds?: number;
  physicsBackend?: { backend?: { pendingReset?: boolean } };
  externalPhysicsData?: unknown;
}

interface SetAnimationLike {
  setAnimation(animation: unknown): void;
  runtime?: MmdRuntimeLike;
}

export function setAnimationKeepingPhysics(
  model: unknown, animation: unknown, nextSeconds: number,
): { kept: boolean; patched: boolean } {
  const target = model as SetAnimationLike | undefined;
  const runtime = target?.runtime;
  const saved = runtime && typeof runtime === "object" ? runtime.externalPhysicsData : undefined;
  target?.setAnimation(animation);
  let kept = false;
  if (runtime && typeof runtime === "object" && saved !== undefined) {
    runtime.externalPhysicsData = saved;
    kept = true;
  }
  return { kept, patched: keepPhysicsAcrossAnimationSwap(model, nextSeconds) };
}

export function keepPhysicsAcrossAnimationSwap(model: unknown, nextSeconds: number): boolean {
  const runtime = (model as { runtime?: MmdRuntimeLike } | undefined)?.runtime;
  if (!runtime || typeof runtime !== "object") return false;

  let patched = false;
  if ("previousEvaluateSeconds" in runtime) {
    runtime.previousEvaluateSeconds = nextSeconds;
    patched = true;
  }
  const inner = runtime.physicsBackend?.backend;
  if (inner && "pendingReset" in inner) {
    inner.pendingReset = false;
    patched = true;
  }
  return patched;
}

export function keepPhysicsContinuous(model: unknown, seconds: number): boolean {
  const runtime = (model as { runtime?: MmdRuntimeLike } | undefined)?.runtime;
  if (!runtime || typeof runtime !== "object") return false;
  const previous = runtime.previousEvaluateSeconds;
  if (previous === undefined || !(previous > seconds)) return false;
  runtime.previousEvaluateSeconds = seconds;
  return true;
}

export interface MmdPhysicsState {
  pendingReset: boolean;
  previousEvaluateSeconds?: number;
  readable: boolean;
}

export function observeMmdPhysics(model: unknown): MmdPhysicsState {
  const runtime = (model as { runtime?: MmdRuntimeLike } | undefined)?.runtime;
  const inner = runtime?.physicsBackend?.backend;
  if (!runtime || typeof runtime !== "object" || !inner || !("pendingReset" in inner)) {
    return { pendingReset: false, readable: false };
  }
  return {
    pendingReset: inner.pendingReset === true,
    ...(runtime.previousEvaluateSeconds !== undefined ? { previousEvaluateSeconds: runtime.previousEvaluateSeconds } : {}),
    readable: true,
  };
}
