import type {
  GameObservation,
  GameTeammateAdapter,
  TacticalOrder,
  TeammateRuntimeState,
} from "./types";

const SLOW_BRAIN_COOLDOWN_MS = 10_000;

export interface BrainLoopHooks {
  onStateChange?: (state: TeammateRuntimeState) => void;
  onVoiceReaction?: (line: string) => void;
  slowBrainJudge?: (prompt: string) => Promise<string | null>;
}

function pickVariant(lines: readonly string[], seed: number): string {
  if (!lines.length) return "";
  return lines[Math.abs(Math.floor(seed)) % lines.length];
}

export function evaluateLocalSlowBrainCue(
  obs: GameObservation | null,
  order: TacticalOrder | null,
  orderCompleted: boolean,
): string | null {
  if (!obs) return null;
  const seed = Math.floor((obs.at || 0) / 1000);
  const isStardew = /stardew|星露谷/i.test(`${obs.gameId} ${obs.gameName}`);
  const isMc = /minecraft|我的世界/i.test(`${obs.gameId} ${obs.gameName}`);
  const timeText = String(obs.timeText || "");

  if (typeof obs.playerHp === "number" && typeof obs.playerMaxHp === "number" && obs.playerMaxHp > 0) {
    if (obs.playerHp / obs.playerMaxHp <= 0.3) {
      return pickVariant(
        [
          "血量快见底啦！赶紧退后吃点东西补一口，我先帮你顶着~",
          "小心！血条都红了，先拉远吃口补给，别硬扛！",
        ],
        seed,
      );
    }
  }
  if (obs.nearbyMonsters?.length) {
    const firstMob = obs.nearbyMonsters[0]?.name || "怪物";
    const mobCount = obs.nearbyMonsters.length;
    if (mobCount >= 2 || (typeof obs.playerHp === "number" && typeof obs.playerMaxHp === "number" && obs.playerMaxHp > 0 && obs.playerHp / obs.playerMaxHp <= 0.6)) {
      return isMc
        ? `旁边刷了 ${mobCount} 只怪（${firstMob}在附近），注意走位举盾，别被偷袭背刺啦！`
        : `周围有 ${mobCount} 只${firstMob}围过来了，小心走位，我贴着你掩护！`;
    }
  }
  if (typeof obs.playerEnergy === "number" && typeof obs.playerMaxEnergy === "number" && obs.playerMaxEnergy > 0) {
    if (obs.playerEnergy / obs.playerMaxEnergy <= 0.15) {
      return pickVariant(
        [
          "体力快空啦，别挥晕过去了，快啃点食物回点力气！",
          "体力见底预警！再挥一下要累趴了，快塞口沙拉或浆果~",
        ],
        seed,
      );
    }
  }
  if (isMc && typeof obs.foodLevel === "number" && obs.foodLevel <= 6) {
    return "饱食度快掉光跑不动也回不了血啦，赶紧吃口熟肉或面包！";
  }

  if (isStardew) {
    const hm = /(\d{1,2}):(\d{2})/.exec(timeText);
    if (hm) {
      const h = Number(hm[1]);
      const m = Number(hm[2]);
      const mins = h * 60 + m;
      if ((h === 0 && m >= 30) || (h === 1 && m <= 50) || mins >= 24 * 60 + 30) {
        return "快凌晨两点啦！赶紧往回冲回床上睡觉，别晕在外面被扣钱哦~";
      }
    }
    if (/雨|雷雨|rain|storm/i.test(timeText) && order?.kind === "water_crops") {
      return "今天外面下着雨呢，地都自动浇透啦！要不咱们改去下矿、钓鱼，或者去林子里砍树？";
    }
  }

  if (isMc && /黑夜|夜晚|入夜|night|midnight/i.test(timeText) && order?.kind === "explore") {
    return "天黑下来啦，外面刷怪会变多，咱们找地方插火把搭个临时庇护所还是直接回基地？";
  }

  if (orderCompleted && order) {
    if (order.kind === "water_crops") {
      return pickVariant(
        [
          "这片地都浇完啦！接下来我去收菜、砍树，还是跟着你走？",
          "浇水收工～水壶还没干，还要我去顺手收一波成熟作物吗？",
        ],
        seed,
      );
    }
    if (order.kind === "harvest_crops") {
      return pickVariant(
        [
          "熟的菜都收干净啦！还让我干点啥？",
          "成熟作物全收干净装包里啦，接下来去浇水还是去砍点木头？",
        ],
        seed,
      );
    }
    if (order.kind === "chop_wood") return "附近树砍得差不多啦，要继续往深处砍还是跟着你？";
    if (order.kind === "clear_farm") return "这片农场的杂草石头都清理干净啦！接下来要我砍树、浇水，还是跟着你？";
    if (order.kind === "fish") return "刚钓完这一轮鱼啦，还要继续钓还是回来帮你？";
    if (order.kind === "mine_support") return "这一层附近清得差不多啦，要继续往下找梯子还是先回地面整理背包？";
    if (order.kind === "gather_resource") return "周围能挖的材料都收了一轮啦，还要继续采还是带回来给你？";
    if (order.kind === "sleep") return "我已经回小屋躺好啦，你也早点回来睡哦~";
    return `「${order.label}」已经弄完啦，随时喊我下一件事~`;
  }

  if (isStardew && order?.kind === "auto_play" && (obs.harvestableCrops?.length ?? 0) >= 8) {
    return `农场里有 ${obs.harvestableCrops!.length} 株熟透的菜在招手啦，我这就过去帮你先收一批！`;
  }

  return null;
}

export function buildGameSessionRecap(
  state: Pick<TeammateRuntimeState, "gameName" | "gameId" | "startedAt" | "fastTicks" | "slowBrainCalls" | "currentOrder" | "lastObservation">,
  nowMs = Date.now(),
): { title: string; body: string; minutes: number } | null {
  if (!state.startedAt || nowMs <= state.startedAt) return null;
  const elapsedSec = Math.round((nowMs - state.startedAt) / 1000);
  if (elapsedSec < 30) return null;
  const minutes = Math.max(1, Math.round(elapsedSec / 60));
  const game = state.gameName || state.gameId || "联机游戏";
  const loc = state.lastObservation?.location ? `（最后停在 ${state.lastObservation.location}）` : "";
  const extra = state.slowBrainCalls > 0 ? `，中途配合提醒了 ${state.slowBrainCalls} 次` : "";
  return {
    title: `🎮 ${game} 联机收工`,
    body: `刚才一起玩了约 ${minutes} 分钟${loc}${extra}，歇歇眼睛喝口水吧，下次想玩随时再喊我~`,
    minutes,
  };
}

export function evaluateGenericGameBanter(params: {
  gameTitle: string;
  elapsedMinutes: number;
  seed?: number;
}): string | null {
  const title = String(params.gameTitle || "").trim();
  if (!title) return null;
  const mins = Math.max(0, Math.floor(params.elapsedMinutes));
  const seed = params.seed ?? mins;
  if (mins >= 90 && mins % 45 < 5) {
    return pickVariant(
      [
        `已经在「${title}」里肝了 ${mins} 分钟啦，眨眨眼伸个懒腰再继续吧~`,
        `玩「${title}」满 ${mins} 分钟咯，喝口水活动下手腕，我在旁边看着呢~`,
      ],
      seed,
    );
  }
  if (mins >= 25 && mins <= 30) {
    return pickVariant(
      [
        `「${title}」开打半小时啦，手感热起来没？`,
        `在「${title}」里推进得还顺吗？需要查攻略随时开口喊我~`,
      ],
      seed,
    );
  }
  return null;
}

export class GameTeammateBrainLoop {
  private adapter: GameTeammateAdapter | null = null;
  private hooks: BrainLoopHooks;
  private fastTimer: ReturnType<typeof setInterval> | null = null;
  private stepping = false;
  private lastSlowAt = 0;
  private announcedBirthdaysKey = "";

  private state: TeammateRuntimeState = {
    state: "idle",
    adapterId: null,
    gameId: "",
    gameName: "",
    currentOrder: null,
    fastBrainHz: 0,
    fastTicks: 0,
    slowBrainCalls: 0,
    dryRun: false,
    connected: false,
    lastObservation: null,
    lastCommandSummary: "",
    lastVoiceLine: "",
    lastError: "",
    startedAt: null,
    updatedAt: 0,
  };

  constructor(hooks: BrainLoopHooks = {}) {
    this.hooks = hooks;
  }

  getState(): TeammateRuntimeState {
    return { ...this.state };
  }

  isActive(): boolean {
    return (
      this.state.state === "preparing"
      || this.state.state === "playing"
      || this.state.state === "paused"
      || this.state.state === "connecting"
    );
  }

  setPreparing(params: { gameId: string; gameName: string; stage: string; progress: number }): TeammateRuntimeState {
    const now = Date.now();
    this.state = {
      ...this.state,
      state: "preparing",
      gameId: params.gameId,
      gameName: params.gameName,
      prepareStage: params.stage,
      prepareProgress: params.progress,
      lastCommandSummary: params.stage,
      lastError: "",
      updatedAt: now,
    };
    this.emitState();
    return this.getState();
  }

  setPrepareError(gameId: string, gameName: string, errMsg: string): TeammateRuntimeState {
    this.state = {
      ...this.state,
      state: "error",
      gameId,
      gameName,
      prepareStage: undefined,
      prepareProgress: undefined,
      lastError: errMsg,
      lastCommandSummary: errMsg,
      updatedAt: Date.now(),
    };
    this.emitState();
    return this.getState();
  }

  async start(params: {
    adapter: GameTeammateAdapter;
    gameId: string;
    gameName: string;
    host?: string;
    port?: number;
    username?: string;
    initialOrder?: TacticalOrder;
  }): Promise<{ ok: boolean; detail: string; state: TeammateRuntimeState }> {
    await this.stop();

    const now = Date.now();
    this.adapter = params.adapter;
    this.lastSlowAt = 0;
    this.announcedBirthdaysKey = "";
    this.state = {
      state: "connecting",
      adapterId: params.adapter.id,
      gameId: params.gameId,
      gameName: params.gameName,
      currentOrder: params.initialOrder ?? {
        kind: "auto_play",
        label: "自主配合行动",
        note: "自觉观察周围环境帮忙干活，随时响应玩家指令",
        issuedAt: now,
        issuedBy: "default",
      },
      fastBrainHz: params.adapter.fastHz,
      fastTicks: 0,
      slowBrainCalls: 0,
      dryRun: false,
      connected: false,
      prepareStage: undefined,
      prepareProgress: undefined,
      lastObservation: null,
      lastCommandSummary: "正在连接游戏队友适配器…",
      lastVoiceLine: "",
      lastError: "",
      startedAt: now,
      updatedAt: now,
    };
    this.emitState();

    const res = await params.adapter.start({
      gameId: params.gameId,
      gameName: params.gameName,
      host: params.host,
      port: params.port,
      username: params.username,
      onReady: (announcement) => {
        this.state = {
          ...this.state,
          connected: true,
          dryRun: false,
          lastVoiceLine: announcement,
          updatedAt: Date.now(),
        };
        this.emitState();
        this.hooks.onVoiceReaction?.(announcement);
      },
    });
    if (!res.ok) {
      this.state = {
        ...this.state,
        state: "error",
        lastError: res.detail,
        updatedAt: Date.now(),
      };
      this.adapter = null;
      this.emitState();
      return { ok: false, detail: res.detail, state: this.getState() };
    }

    this.state = {
      ...this.state,
      state: "playing",
      dryRun: Boolean(res.dryRun),
      connected: res.connected ?? !res.dryRun,
      lastCommandSummary: res.detail,
      updatedAt: Date.now(),
    };
    this.emitState();
    this.startFastLoop();
    return { ok: true, detail: res.detail, state: this.getState() };
  }

  setOrder(order: TacticalOrder): TeammateRuntimeState {
    if (!this.isActive()) return this.getState();
    this.state = {
      ...this.state,
      state: this.state.state === "paused" && order.kind !== "wait_here" ? "playing" : this.state.state,
      currentOrder: order,
      lastCommandSummary: `切换分工：${order.label}`,
      updatedAt: Date.now(),
    };
    if (order.kind === "wait_here" && this.adapter) {
      void this.adapter.stepFastBrain(order, this.adapter.getLatestObservation()).catch(() => {});
    }
    this.emitState();
    return this.getState();
  }

  pause(): TeammateRuntimeState {
    if (this.state.state !== "playing") return this.getState();
    this.state = {
      ...this.state,
      state: "paused",
      lastCommandSummary: "已暂停队友操作（按键已回中）",
      updatedAt: Date.now(),
    };
    if (this.adapter) {
      void this.adapter.stepFastBrain(
        { kind: "wait_here", label: "暂停待命", issuedAt: Date.now(), issuedBy: "ui" },
        this.adapter.getLatestObservation(),
      ).catch(() => {});
    }
    this.emitState();
    return this.getState();
  }

  resume(): TeammateRuntimeState {
    if (this.state.state !== "paused") return this.getState();
    this.state = {
      ...this.state,
      state: "playing",
      lastCommandSummary: `继续执行：${this.state.currentOrder?.label ?? "跟着你"}`,
      updatedAt: Date.now(),
    };
    this.emitState();
    return this.getState();
  }

  async stop(): Promise<TeammateRuntimeState> {
    if (this.fastTimer) {
      clearInterval(this.fastTimer);
      this.fastTimer = null;
    }
    const prev = this.adapter;
    this.adapter = null;
    if (prev) {
      try { await prev.stop(); } catch {  }
    }
    this.state = {
      ...this.state,
      state: "idle",
      adapterId: null,
      currentOrder: null,
      fastBrainHz: 0,
      connected: false,
      dryRun: false,
      lastCommandSummary: "已退出游戏队友模式，控制已完全释放",
      updatedAt: Date.now(),
    };
    this.emitState();
    return this.getState();
  }

  async runOneTick(now = Date.now()): Promise<void> {
    if (this.stepping || this.state.state !== "playing" || !this.adapter || !this.state.currentOrder) return;
    this.stepping = true;
    try {
      const obs = this.adapter.getLatestObservation();
      const stepRes = await this.adapter.stepFastBrain(this.state.currentOrder, obs);
      this.state.fastTicks++;
      this.state.lastObservation = obs;
      this.state.connected = obs?.connected ?? this.state.connected;
      if (typeof obs?.dryRun === "boolean") this.state.dryRun = obs.dryRun;
      this.state.lastCommandSummary = stepRes.summary;
      this.state.updatedAt = now;

      if (obs?.birthdaysToday?.length) {
        const bKey = `${obs.timeText || ""}:${obs.birthdaysToday.join(",")}`;
        if (bKey !== this.announcedBirthdaysKey) {
          this.announcedBirthdaysKey = bKey;
          this.emitVoice(`对了，今天是 ${obs.birthdaysToday.join("、")} 的生日，记得顺路送个礼呀！`, now);
        }
      }
      if (now - this.lastSlowAt >= SLOW_BRAIN_COOLDOWN_MS) {
        const cue = evaluateLocalSlowBrainCue(obs, this.state.currentOrder, Boolean(stepRes.orderCompleted));
        if (cue) {
          this.state.slowBrainCalls++;
          this.emitVoice(cue, now);
        }
      }

      if (stepRes.orderCompleted && this.state.currentOrder.kind !== "follow_player") {
        this.state.currentOrder = {
          kind: "follow_player",
          label: "跟着你",
          issuedAt: now,
          issuedBy: "slow_brain",
        };
      }

      this.emitState();
    } catch (e) {
      this.state.lastError = e instanceof Error ? e.message : String(e);
      this.state.updatedAt = now;
      this.emitState();
    } finally {
      this.stepping = false;
    }
  }

  private emitVoice(line: string, now: number): void {
    this.lastSlowAt = now;
    this.state.lastVoiceLine = line;
    try { this.hooks.onVoiceReaction?.(line); } catch {  }
    if (this.adapter?.sayInGame) {
      void this.adapter.sayInGame(line).catch(() => {});
    }
  }

  private startFastLoop(): void {
    if (this.fastTimer) clearInterval(this.fastTimer);
    const hz = Math.max(1, Math.min(10, this.adapter?.fastHz ?? 5));
    const intervalMs = Math.round(1000 / hz);
    this.fastTimer = setInterval(() => {
      void this.runOneTick();
    }, intervalMs);
    this.fastTimer.unref();
  }

  private emitState(): void {
    try { this.hooks.onStateChange?.(this.getState()); } catch {  }
  }
}
