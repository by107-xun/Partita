import type { RuntimeBehaviorChannel } from "../../../../shared/protocol";
import {
  facadeCommand,
  finalizeFacadePlan,
  idleContinuityCommands,
  type PetLifeSpriteContext,
  type RendererBehaviorCommand,
  type RendererBehaviorFacade,
  type RendererBehaviorFacadeInput,
  type WorkSpriteContext,
} from "./RendererBehaviorFacade";

interface SpriteStateCandidate {
  channel: RuntimeBehaviorChannel;
  state: string;
  rank: number;
  status: "resolved" | "fallback";
  reason: string[];
}

export const WORK_RHYTHM_WARMUP_MS = 25_000;
export const WORK_RHYTHM_WORK_MS = 32_000;
export const WORK_RHYTHM_THINK_MS = 16_000;
export const WORK_RHYTHM_BREAK_MS = 12_000;
export const WORK_RHYTHM_RESUME_MS = 5_000;
export const WORK_RHYTHM_CYCLE_MS =
  WORK_RHYTHM_WORK_MS + WORK_RHYTHM_THINK_MS + WORK_RHYTHM_BREAK_MS + WORK_RHYTHM_RESUME_MS;

const WORK_BREAK_POOL_NORMAL = ["drink", "stretch", "phone", "eat", "sit", "sigh", "idle", "happy", "sleepy"] as const;
const WORK_BREAK_POOL_LOW_ENERGY = ["sleepy", "sigh", "stretch", "drink", "nap", "idle", "phone"] as const;

export type WorkingRhythmPhaseKind = "warmup" | "work" | "think" | "break" | "resume";

export function workingRhythmPhase(
  startedAt: number,
  nowMs: number,
): { phase: WorkingRhythmPhaseKind; cycle: number; nextAt: number } {
  const elapsed = Math.max(0, nowMs - startedAt);
  if (elapsed < WORK_RHYTHM_WARMUP_MS) {
    return { phase: "warmup", cycle: 0, nextAt: startedAt + WORK_RHYTHM_WARMUP_MS };
  }
  const afterWarmup = elapsed - WORK_RHYTHM_WARMUP_MS;
  const cycle = Math.floor(afterWarmup / WORK_RHYTHM_CYCLE_MS);
  const cycleStart = startedAt + WORK_RHYTHM_WARMUP_MS + cycle * WORK_RHYTHM_CYCLE_MS;
  const inCycle = afterWarmup - cycle * WORK_RHYTHM_CYCLE_MS;
  const thinkStart = WORK_RHYTHM_WORK_MS;
  const breakStart = thinkStart + WORK_RHYTHM_THINK_MS;
  const resumeStart = breakStart + WORK_RHYTHM_BREAK_MS;
  if (inCycle < thinkStart) return { phase: "work", cycle, nextAt: cycleStart + thinkStart };
  if (inCycle < breakStart) return { phase: "think", cycle, nextAt: cycleStart + breakStart };
  if (inCycle < resumeStart) return { phase: "break", cycle, nextAt: cycleStart + resumeStart };
  return { phase: "resume", cycle, nextAt: cycleStart + WORK_RHYTHM_CYCLE_MS };
}

export function nextWorkingRhythmBoundaryMs(startedAt: number | undefined, nowMs: number): number | undefined {
  if (typeof startedAt !== "number" || !Number.isFinite(startedAt)) return undefined;
  return workingRhythmPhase(startedAt, nowMs).nextAt;
}

export function workingRhythmSpriteCandidates(
  work: WorkSpriteContext | undefined,
  nowMs: number,
  available: ReadonlySet<string>,
  life?: PetLifeSpriteContext,
  postureResolved = true,
): SpriteStateCandidate[] {
  const startedAt = work?.startedAt;
  const baseStatus = postureResolved ? "resolved" : "fallback";
  if (typeof startedAt !== "number" || !Number.isFinite(startedAt)) {
    return [{
      channel: "posture",
      state: "working",
      rank: 500,
      status: baseStatus,
      reason: ["posture follows the Sprite cognition tier (pet own task/thinking)"],
    }];
  }
  const { phase, cycle } = workingRhythmPhase(startedAt, nowMs);
  if (phase === "warmup" || phase === "work" || phase === "resume") {
    return [
      {
        channel: "posture",
        state: "working",
        rank: 500,
        status: baseStatus,
        reason: [`working_rhythm:${phase}`],
      },
      {
        channel: "posture",
        state: "thinking",
        rank: 492,
        status: "fallback",
        reason: [`working_rhythm:${phase}:fallback_thinking`],
      },
    ];
  }
  if (phase === "think") {
    return [
      {
        channel: "posture",
        state: "thinking",
        rank: 500,
        status: baseStatus,
        reason: [`working_rhythm:think:cycle_${cycle}`],
      },
      {
        channel: "posture",
        state: "working",
        rank: 492,
        status: "fallback",
        reason: [`working_rhythm:think:fallback_working`],
      },
    ];
  }
  const lowEnergy = typeof life?.energy === "number" && life.energy < 0.35;
  const basePool = lowEnergy ? WORK_BREAK_POOL_LOW_ENERGY : WORK_BREAK_POOL_NORMAL;
  const present = basePool.filter((state) => available.has(state));
  const out: SpriteStateCandidate[] = [];
  if (present.length > 0) {
    const pickIdx = cycle % present.length;
    const rotated = [...present.slice(pickIdx), ...present.slice(0, pickIdx)];
    rotated.forEach((state, offset) => {
      out.push({
        channel: "posture",
        state,
        rank: 500 - offset,
        status: offset === 0 ? "resolved" : "fallback",
        reason: [`working_rhythm:micro_break:cycle_${cycle}`],
      });
    });
  }
  out.push({
    channel: "posture",
    state: "default",
    rank: 485,
    status: "fallback",
    reason: [`working_rhythm:micro_break:fallback_default`],
  });
  out.push({
    channel: "posture",
    state: "working",
    rank: 480,
    status: "fallback",
    reason: [`working_rhythm:micro_break:fallback_working`],
  });
  return out;
}

const LIFE_SLEEPY_RE = /打盹|犯困|小憩|打瞌睡|闭眼歇|发困|困意|睡意|想睡|蜷在/;
const LIFE_DRINK_RE = /喝水|奶茶|咖啡|热茶|泡茶|喝茶|饮品|果汁|水杯|喝点/;
const LIFE_EAT_RE = /(?:吃(?:零食|水果|苹果|点心|东西|甜点|顿|口|早饭|午饭|晚饭|夜宵|饭)|啃(?:苹果|零食|着)|嚼着|尝了?口|咬了?一口)/;
const LIFE_PHONE_RE = /刷手机|刷动态|摸鱼|玩手机|逛论坛|刷帖/;
const LIFE_MUSIC_RE = /哼着|节拍|音乐|听歌|摇摆|跳舞|打着拍子|节奏/;
const LIFE_OWN_DESK_RE = /写手账|记手账|写日记|写笔记|记笔记|做计划|画画|写代码|敲键盘|备考|做课件|做表格/;
const LIFE_THINK_RE = /琢磨|思考|理一理|整理|复盘|好奇|冷门|小问题|发呆想|研究|线索/;
const LIFE_TENDER_RE = /旧记忆|想你|惦记|书签|暖暖|发亮|回味|心意/;

export function petLifeSpriteCandidates(
  life: PetLifeSpriteContext | undefined,
  opts?: { idleGestureActive?: boolean; sleepiness?: number },
): SpriteStateCandidate[] {
  if (!life) return [];
  const out: SpriteStateCandidate[] = [];
  const push = (state: string, rank: number, why: string) => {
    if (!state || out.some((x) => x.state === state)) return;
    out.push({ channel: "expression", state, rank, status: "fallback", reason: [why] });
  };

  const lowEnergy = (typeof life.energy === "number" && life.energy < 0.3) || (opts?.sleepiness ?? 0) >= 0.45;
  if (lowEnergy || life.vibe === "犯困") {
    push("nap", 265, "pet low energy / sleepy vibe");
    push("sleepy", 260, "pet low energy / sleepy vibe");
  }

  if (life.vibe && life.vibe !== "安静发呆") {
    if (life.vibe === "心情好") {
      push("happy", 252, `idle_vibe:${life.vibe}`);
      push("drink", 244, `idle_vibe:${life.vibe}`);
    } else if (life.vibe === "蔫蔫的" || life.vibe === "有点想你") {
      push("sad", 252, `idle_vibe:${life.vibe}`);
      push("sigh", 246, `idle_vibe:${life.vibe}`);
      push("sleepy", 240, `idle_vibe:${life.vibe}`);
    } else if (life.vibe === "回味旧事") {
      if (life.vibeEmotion && life.vibeEmotion !== "neutral") {
        push(life.vibeEmotion, 252, `idle_vibe:${life.vibe}`);
      }
      push("tender", 244, `idle_vibe:${life.vibe}`);
      push("shy", 238, `idle_vibe:${life.vibe}`);
    } else if (life.vibeEmotion && life.vibeEmotion !== "neutral") {
      push(life.vibeEmotion, 248, `idle_vibe:${life.vibe}`);
    }
  }

  const blob = `${life.activity ?? ""} ${life.detail ?? ""}`.trim();
  const tag = (life.moodTag ?? "").toLowerCase();
  const emo = (life.emotion ?? "").toLowerCase();

  if (tag === "sleepy" || life.needDriven === "rest" || LIFE_SLEEPY_RE.test(blob)) {
    push("nap", 236, "pet_life:rest");
    push("sleepy", 232, "pet_life:rest");
    push("sigh", 224, "pet_life:rest");
  }
  if (LIFE_DRINK_RE.test(blob)) {
    push("drink", 234, "pet_life:drink");
    push("content", 226, "pet_life:drink");
    push("happy", 220, "pet_life:drink");
  }
  if (LIFE_EAT_RE.test(blob)) {
    push("eat", 234, "pet_life:eat");
    push("drink", 224, "pet_life:eat");
    push("happy", 220, "pet_life:eat");
  }
  if (LIFE_PHONE_RE.test(blob)) {
    push("phone", 232, "pet_life:leisure_phone");
    push("idle", 222, "pet_life:leisure_phone");
  }
  if (LIFE_MUSIC_RE.test(blob)) {
    push("dance", 232, "pet_life:music");
    push("happy", 226, "pet_life:music");
    push("drink", 218, "pet_life:music");
  }
  if (LIFE_OWN_DESK_RE.test(blob)) {
    push("working", 230, "pet_life:own_desk_activity");
    push("thinking", 224, "pet_life:own_desk_activity");
  } else if (emo === "curious" || tag === "curious" || LIFE_THINK_RE.test(blob)) {
    push("curious", 230, "pet_life:curious_ponder");
    push("thinking", 224, "pet_life:curious_ponder");
  }
  if (tag === "tender" || LIFE_TENDER_RE.test(blob)) {
    push("tender", 228, "pet_life:tender");
    push("shy", 222, "pet_life:tender");
    push("happy", 216, "pet_life:tender");
  }

  if (emo === "happy") {
    push("happy", 214, "pet_life:emotion_happy");
    if (opts?.idleGestureActive) push("drink", 218, "pet_life:happy_idle_break");
  } else if (emo === "surprised") {
    push("surprised", 214, "pet_life:emotion_surprised");
    push("curious", 210, "pet_life:emotion_surprised");
  } else if (emo === "sad") {
    push("sad", 214, "pet_life:emotion_sad");
    push("sigh", 210, "pet_life:emotion_sad");
    push("sleepy", 206, "pet_life:emotion_sad");
  } else if (emo === "neutral" && opts?.idleGestureActive) {
    push("idle", 190, "pet_life:calm_idle_window");
    push("drink", 185, "pet_life:calm_idle_window");
  }

  return out;
}

function availableStates(input: RendererBehaviorFacadeInput): Set<string> {
  return new Set(input.plan.profile.resources.map((resource) => resource.name.toLowerCase()));
}

function stateCandidates(input: RendererBehaviorFacadeInput, states: ReadonlySet<string>): SpriteStateCandidate[] {
  const candidates: SpriteStateCandidate[] = [];
  const gesture = input.plan.channels.gesture;
  if (gesture.status === "resolved" || gesture.status === "fallback") {
    const claims = input.plan.channelOwnership.action?.claims;
    const isGestureState = claims?.gesture !== "none";
    const gestureTarget = gesture.resourceName ?? gesture.target;
    const isLowPriorityIdleGesture = input.intent.gesture?.source === "idle" && gestureTarget === "idle";
    if (!isLowPriorityIdleGesture) {
      candidates.push({
        channel: isGestureState ? "gesture" : "expression",
        state: gestureTarget,
        rank: isGestureState ? 600 : 300,
        status: gesture.status,
        reason: [
          isGestureState
            ? "gesture follows the Sprite interaction tier"
            : "semantic fallback is expression-only and follows the Sprite expression tier",
          ...gesture.reason,
        ],
      });
    }
  }
  const outcome = input.work?.outcome;
  if (outcome && input.generatedAt < outcome.until) {
    candidates.push({
      channel: "posture",
      state: outcome.state,
      rank: 540,
      status: "resolved",
      reason: [`work_outcome:${outcome.state}`],
    });
    if (outcome.state === "done") {
      candidates.push({
        channel: "expression",
        state: "happy",
        rank: 530,
        status: "fallback",
        reason: ["work_outcome:done:fallback_happy"],
      });
    } else {
      candidates.push({
        channel: "expression",
        state: "sad",
        rank: 530,
        status: "fallback",
        reason: ["work_outcome:failed:fallback_sad"],
      });
      candidates.push({
        channel: "expression",
        state: "sigh",
        rank: 525,
        status: "fallback",
        reason: ["work_outcome:failed:fallback_sigh"],
      });
    }
  }
  const postureDecision = input.intent.posture;
  const posture = postureDecision?.value.stance;
  const isPetOwnCognitionPosture =
    (posture === "focused" || posture === "thinking")
    && postureDecision?.source !== "owner_state";
  if (isPetOwnCognitionPosture) {
    if (posture === "focused" && postureDecision?.source === "ongoing") {
      candidates.push(
        ...workingRhythmSpriteCandidates(
          input.work,
          input.generatedAt,
          states,
          input.petLife,
          input.plan.channels.posture.status === "resolved",
        ),
      );
    } else {
      candidates.push({
        channel: "posture",
        state: posture === "focused" ? "working" : posture,
        rank: 500,
        status: input.plan.channels.posture.status === "resolved" ? "resolved" : "fallback",
        reason: ["posture follows the Sprite cognition tier (pet own task/thinking)", ...input.plan.channels.posture.reason],
      });
    }
  } else if (posture && postureDecision?.source !== "owner_state" && posture !== "focused" && posture !== "relaxed") {
    candidates.push({
      channel: "posture",
      state: posture,
      rank: 160,
      status: input.plan.channels.posture.status === "resolved" ? "resolved" : "fallback",
      reason: ["posture follows the Sprite posture tier", ...input.plan.channels.posture.reason],
    });
  }
  const speechMode = input.intent.speech?.value.mode;
  if (speechMode === "speaking") candidates.push({
    channel: "speech", state: "speaking", rank: 400,
    status: input.plan.channels.speech.status === "resolved" ? "resolved" : "fallback",
    reason: ["speaking follows the Sprite expression tier", ...input.plan.channels.speech.reason],
  });
  const exprDecision = input.intent.expression;
  const emotion = exprDecision?.value.emotion;
  const isTransientOrStrongEmotion =
    exprDecision?.source === "reflex" || exprDecision?.source === "event_accent";
  if (emotion && emotion !== "neutral" && emotion !== "calm" && emotion !== "focused" && emotion !== "engaged") {
    const mappedEmotion = emotion === "tired" ? "sleepy" : emotion;
    candidates.push({
      channel: "expression",
      state: mappedEmotion,
      rank: isTransientOrStrongEmotion ? 340 : 280,
      status: input.plan.channels.expression.status === "resolved" ? "resolved" : "fallback",
      reason: ["emotion follows the Sprite expression tier", ...input.plan.channels.expression.reason],
    });
  }
  if (speechMode === "listening") candidates.push({
    channel: "speech", state: "listening", rank: 270,
    status: input.plan.channels.speech.status === "resolved" ? "resolved" : "fallback",
    reason: ["listening follows the Sprite perception tier", ...input.plan.channels.speech.reason],
  });

  const lifeCandidates = petLifeSpriteCandidates(input.petLife, {
    idleGestureActive: input.idle?.gesture.phase === "active",
    sleepiness: input.idle?.eye.sleepiness,
  });
  candidates.push(...lifeCandidates);

  if (input.idle?.gesture.phase === "active") {
    candidates.push({ channel: "posture", state: "idle", rank: 120, status: "fallback", reason: ["idle gesture window fallback"] });
  }
  candidates.push({ channel: "posture", state: "default", rank: 100, status: "fallback", reason: ["calm default sprite baseline"] });
  candidates.push({ channel: "posture", state: "idle", rank: 50, status: "fallback", reason: ["idle life fallback"] });
  return candidates.sort((left, right) => right.rank - left.rank);
}

export const SpriteBehaviorAdapter: RendererBehaviorFacade = {
  kind: "sprite",
  adapt(input) {
    const states = availableStates(input);
    const candidates = stateCandidates(input, states);
    const selected = candidates.find((candidate) => states.has(candidate.state.toLowerCase()));
    const stateCommand: RendererBehaviorCommand = selected
      ? {
          commandId: `${input.intent.intentId}:sprite_state`,
          channel: selected.channel,
          status: selected === candidates[0] ? selected.status : "fallback",
          mode: "replace",
          operation: "sprite.state.select",
          target: selected.state,
          priority: selected.rank,
          reason: [
            ...selected.reason,
            ...(selected === candidates[0] ? [] : [`higher-priority states unavailable: ${candidates.slice(0, candidates.indexOf(selected)).map((item) => item.state).join(", ")}`]),
          ],
        }
      : {
          commandId: `${input.intent.intentId}:sprite_state`,
          channel: "posture",
          status: "unsupported",
          mode: "noop",
          operation: "sprite.state.select",
          target: "none",
          reason: ["sprite capability report contains no usable state"],
        };
    const diagnostics = [
      facadeCommand(input, "attention", "sprite.attention.retain", "observe"),
      ...idleContinuityCommands(input, {
        baseline: "sprite.css.baseline.apply",
        micro: "sprite.css.micro_idle.apply",
        eye: "sprite.eye.noop",
        eyeSupported: false,
      }),
      facadeCommand(input, "gaze", "sprite.gaze.noop", "noop"),
      stateCommand,
      {
        commandId: `${input.intent.intentId}:sprite_blink`,
        channel: "blink" as const,
        status: "unsupported" as const,
        mode: "noop" as const,
        operation: "sprite.blink.noop",
        target: "none",
        reason: ["Sprite states have no independent blink channel"],
      },
      facadeCommand(input, "spatial", "desktop.window.keep_anchor", "replace"),
    ];
    return finalizeFacadePlan(input, "sprite", diagnostics, [
      "independent semantic channels collapse through the existing Sprite state priority chain",
      "missing state images fall through to the next available tier",
      "facade is diagnostic only and does not call SpriteStage",
    ]);
  },
};
