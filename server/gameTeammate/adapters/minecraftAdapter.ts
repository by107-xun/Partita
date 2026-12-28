import dgram from "node:dgram";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { JudgeChat } from "../../judge/JudgeChat";
import { parseJudgeJson } from "../../judge/parseJudgeJson";
import { judgeChat } from "../../llm";
import { minecraftPluginDir } from "../gameDetector";
import type {
  AdapterCommand,
  GameObservation,
  GameTeammateAdapter,
  TacticalOrder,
} from "../types";

export const MC_LAN_MULTICAST_ADDR = "224.0.2.60";
export const MC_LAN_MULTICAST_PORT = 4445;

export interface MinecraftLanAnnouncement {
  motd: string;
  port: number;
  host: string;
}

export function parseMinecraftLanPacket(raw: string, remoteAddress = "127.0.0.1"): MinecraftLanAnnouncement | null {
  const s = String(raw || "").trim();
  const motdMatch = /\[MOTD\]([\s\S]*?)\[\/MOTD\]/i.exec(s);
  const adMatch = /\[AD\](\d{2,5})\[\/AD\]/i.exec(s);
  if (!adMatch) return null;
  const port = Number(adMatch[1]);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return null;
  const motd = (motdMatch?.[1] || "Minecraft LAN World").trim().slice(0, 60);
  const host = remoteAddress && remoteAddress !== "0.0.0.0" ? remoteAddress : "127.0.0.1";
  return { motd, port, host };
}

export const ALLOWED_MC_TOOLS = new Set([
  "follow_player",
  "gather_wood",
  "mine_blocks",
  "fight_hostile",
  "eat_food",
  "sleep_bed",
  "explore_around",
  "chat",
  "wait",
]);

export interface MinecraftAutonomousDecision {
  tool: string;
  args: Record<string, unknown>;
  thought: string;
  say?: string;
}

export function parseMinecraftAutonomousDecision(raw: string): MinecraftAutonomousDecision | null {
  if (!raw || !raw.trim()) return null;
  let obj: Record<string, unknown>;
  try {
    obj = parseJudgeJson<Record<string, unknown>>(raw);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== "object") return null;
  const tool = String(obj.tool || "").trim();
  if (!ALLOWED_MC_TOOLS.has(tool)) return null;
  const args = obj.args && typeof obj.args === "object" && !Array.isArray(obj.args)
    ? { ...(obj.args as Record<string, unknown>) }
    : {};
  const thought = String(obj.thought || "").trim().slice(0, 60) || `执行 ${tool}`;
  const say = typeof obj.say === "string" ? obj.say.trim().slice(0, 36) : "";
  return { tool, args, thought, ...(say ? { say } : {}) };
}

export interface MinecraftBotHandle {
  readonly username: string;
  isConnected(): boolean;
  getSnapshot(): GameObservation;
  executeTool(tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<{ ok: boolean; summary: string }>;
  chat(text: string): void;
  stopCurrentAction(): void;
  quit(): void;
}

export type MinecraftBotConnector = (params: {
  host: string;
  port: number;
  username: string;
  onSpawn: () => void;
  onEnd: (reason: string) => void;
  onError: (msg: string) => void;
}) => Promise<MinecraftBotHandle>;

async function defaultConnectMineflayer(params: {
  host: string;
  port: number;
  username: string;
  onSpawn: () => void;
  onEnd: (reason: string) => void;
  onError: (msg: string) => void;
}): Promise<MinecraftBotHandle> {
  const dir = minecraftPluginDir();
  const pkgFile = path.join(dir, "package.json");
  if (!fs.existsSync(pkgFile)) {
    throw new Error("mineflayer_plugin_not_installed");
  }
  const req = createRequire(pkgFile);
  const mineflayer = req("mineflayer") as any;
  const pathfinderPkg = req("mineflayer-pathfinder") as any;
  const { pathfinder, Movements, goals } = pathfinderPkg;

  const bot = mineflayer.createBot({
    host: params.host,
    port: params.port,
    username: params.username,
    hideErrors: true,
  });
  bot.loadPlugin(pathfinder);

  let connected = false;
  bot.once("spawn", () => {
    connected = true;
    try {
      const movements = new Movements(bot);
      bot.pathfinder.setMovements(movements);
    } catch {  }
    params.onSpawn();
  });
  bot.on("end", (reason: unknown) => {
    connected = false;
    params.onEnd(String(reason || "disconnected"));
  });
  bot.on("error", (err: unknown) => {
    params.onError(err instanceof Error ? err.message : String(err));
  });

  const findNearestPlayer = (): any => {
    const names = Object.keys(bot.players || {}).filter((n) => n !== bot.username);
    let best: any = null;
    let bestDist = Infinity;
    for (const n of names) {
      const ent = bot.players[n]?.entity;
      if (!ent || !bot.entity) continue;
      const d = bot.entity.position.distanceTo(ent.position);
      if (d < bestDist) {
        bestDist = d;
        best = ent;
      }
    }
    return best;
  };

  return {
    username: params.username,
    isConnected: () => connected,
    getSnapshot(): GameObservation {
      const pos = bot.entity?.position;
      const p1 = findNearestPlayer();
      const invItems = (bot.inventory?.items?.() ?? [])
        .slice(0, 8)
        .map((it: any) => `${it.name}×${it.count}`)
        .join(", ");
      const timeVal = Number(bot.time?.timeOfDay ?? 0);
      const dayPhase = timeVal < 6000 ? "上午" : timeVal < 12000 ? "下午" : timeVal < 13500 ? "黄昏" : "夜晚";
      return {
        at: Date.now(),
        gameId: "minecraft",
        gameName: "我的世界",
        location: String(bot.game?.dimension || "overworld"),
        timeText: `${dayPhase}${bot.isRaining ? " · 雨" : " · 晴"}`,
        teammatePos: pos ? { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(pos.z) } : undefined,
        playerPos: p1?.position ? { x: Math.round(p1.position.x), y: Math.round(p1.position.y), z: Math.round(p1.position.z) } : undefined,
        playerHp: typeof bot.health === "number" ? Math.round(bot.health) : undefined,
        playerMaxHp: 20,
        foodLevel: typeof bot.food === "number" ? Math.round(bot.food) : undefined,
        inventoryBrief: invItems || "空背包",
        nearbyPlayers: Object.keys(bot.players || {}).filter((n) => n !== bot.username),
        connected,
        dryRun: false,
      };
    },
    async executeTool(tool, args, signal) {
      if (!connected) return { ok: false, summary: "尚未连入 MC 世界" };
      if (signal?.aborted) return { ok: false, summary: "已中断" };
      try {
        if (tool === "follow_player") {
          const target = findNearestPlayer();
          if (!target) return { ok: false, summary: "附近暂时没看到玩家" };
          bot.pathfinder.setGoal(new goals.GoalFollow(target, 2), true);
          return { ok: true, summary: `正在跟着玩家移动（目标 ${Math.round(target.position.x)},${Math.round(target.position.z)}）` };
        }
        if (tool === "gather_wood" || tool === "mine_blocks") {
          const isWood = tool === "gather_wood";
          const block = bot.findBlock({
            matching: (b: any) => {
              const name = String(b?.name || "");
              if (isWood) return /_log$|_stem$/.test(name);
              return /(?:coal_ore|iron_ore|copper_ore|gold_ore|diamond_ore|stone|cobblestone|deepslate)/.test(name);
            },
            maxDistance: 24,
          });
          if (!block) return { ok: false, summary: isWood ? "附近 24 格内没找到树木" : "附近 24 格内没找到可采矿石/石头" };
          await bot.pathfinder.goto(new goals.GoalNear(block.position.x, block.position.y, block.position.z, 2));
          if (signal?.aborted) return { ok: false, summary: "已中断" };
          await bot.dig(block);
          return { ok: true, summary: `已采集 ${block.name} (${block.position.x},${block.position.y},${block.position.z})` };
        }
        if (tool === "fight_hostile") {
          const hostile = bot.nearestEntity((e: any) => e?.type === "hostile" || e?.kind === "Hostile mobs");
          if (!hostile) return { ok: true, summary: "周围很安全，没有敌对生物" };
          bot.pathfinder.setGoal(new goals.GoalNear(hostile.position.x, hostile.position.y, hostile.position.z, 2));
          bot.attack(hostile);
          return { ok: true, summary: `正在协助迎击 ${hostile.name || "怪物"}` };
        }
        if (tool === "eat_food") {
          const food = (bot.inventory?.items?.() ?? []).find((it: any) =>
            /(?:apple|bread|beef|porkchop|chicken|mutton|potato|carrot|salmon|cod|steak|cookie|melon)/i.test(String(it.name || "")),
          );
          if (!food) return { ok: false, summary: "背包里没有食物" };
          await bot.equip(food, "hand");
          await bot.consume();
          return { ok: true, summary: `吃掉了 ${food.name} 恢复饥饿值` };
        }
        if (tool === "sleep_bed") {
          const bed = bot.findBlock({ matching: (b: any) => bot.isABed?.(b), maxDistance: 16 });
          if (!bed) return { ok: false, summary: "附近 16 格内没找到床" };
          await bot.pathfinder.goto(new goals.GoalNear(bed.position.x, bed.position.y, bed.position.z, 2));
          await bot.sleep(bed);
          return { ok: true, summary: "已经躺上床睡觉啦" };
        }
        if (tool === "explore_around") {
          const p = bot.entity?.position;
          if (!p) return { ok: false, summary: "尚未获取到位置" };
          const dx = Math.round((Math.random() - 0.5) * 16);
          const dz = Math.round((Math.random() - 0.5) * 16);
          bot.pathfinder.setGoal(new goals.GoalXZ(Math.round(p.x + dx), Math.round(p.z + dz)));
          return { ok: true, summary: `正在向 (${Math.round(p.x + dx)}, ${Math.round(p.z + dz)}) 周边探索` };
        }
        if (tool === "chat") {
          const text = String(args.text || "").trim().slice(0, 60);
          if (text) bot.chat(text);
          return { ok: true, summary: text ? `游戏内发言：${text}` : "保持安静" };
        }
        bot.pathfinder.setGoal(null);
        return { ok: true, summary: "原地观察待命" };
      } catch (e) {
        return { ok: false, summary: e instanceof Error ? e.message.slice(0, 70) : String(e).slice(0, 70) };
      }
    },
    chat(text: string) {
      if (connected && text.trim()) {
        try { bot.chat(text.trim().slice(0, 60)); } catch {  }
      }
    },
    stopCurrentAction() {
      try { bot.pathfinder?.setGoal(null); } catch {  }
      try { bot.stopDigging?.(); } catch {  }
    },
    quit() {
      connected = false;
      try { bot.quit("Partita 退出联机"); } catch {  }
    },
  };
}

export class MinecraftAutonomousLoop {
  private readonly planner: JudgeChat;
  private readonly stepDelayMs: number;
  private running = false;
  private abort: AbortController | null = null;
  private goal = "自主配合玩家生存、砍树采矿、探索周边、保护玩家安全，饥饿时进食、天黑就近睡觉";
  private history: string[] = [];
  private lastSummary = "";

  constructor(opts?: { planner?: JudgeChat; stepDelayMs?: number }) {
    this.planner = opts?.planner ?? judgeChat;
    this.stepDelayMs = opts?.stepDelayMs ?? 2500;
  }

  isRunning(): boolean {
    return this.running;
  }

  getSummary(): string {
    return this.lastSummary;
  }

  steerGoal(goal: string): void {
    const clean = goal.trim();
    if (clean) {
      this.goal = clean;
      this.lastSummary = `自主目标更新：${clean.slice(0, 36)}`;
    }
  }

  stop(): void {
    this.running = false;
    this.abort?.abort();
    this.abort = null;
  }

  start(bot: MinecraftBotHandle, goal?: string, onStatus?: (s: string) => void): void {
    if (goal?.trim()) this.goal = goal.trim();
    if (this.running) return;
    this.running = true;
    this.abort = new AbortController();
    const signal = this.abort.signal;

    const runLoop = async () => {
      while (this.running && !signal.aborted && bot.isConnected()) {
        const obs = bot.getSnapshot();
        let decision: MinecraftAutonomousDecision | null = null;
        if (typeof obs.foodLevel === "number" && obs.foodLevel <= 12) {
          decision = { tool: "eat_food", args: {}, thought: "有点饿了，先吃点东西补充体力" };
        } else {
          try {
            const raw = await this.planner({
              system: `你是 Minecraft 里的独立 2P AI 队友「Partita」，正陪玩家语音联机。根据当前游戏状态和玩家模糊目标，自主决定下一步最合理的一个动作。
可用工具（只能选以下之一）：follow_player / gather_wood / mine_blocks / fight_hostile / eat_food / sleep_bed / explore_around / chat / wait。
只输出 JSON：{"tool":"工具名","args":{},"thought":"15字内打算","say":"可选，偶尔在游戏里说一句极短活人感的话，大多数时候留空"}`,
              user: [
                `当前目标：${this.goal}`,
                `维度/时间：${obs.location}｜${obs.timeText || "未知"}`,
                `生命/饥饿：HP ${obs.playerHp ?? "?"}/20｜饥饿 ${obs.foodLevel ?? "?"}/20`,
                `自己坐标：${obs.teammatePos ? `${obs.teammatePos.x},${obs.teammatePos.y},${obs.teammatePos.z}` : "未知"}｜玩家坐标：${obs.playerPos ? `${obs.playerPos.x},${obs.playerPos.y},${obs.playerPos.z}` : "未知"}`,
                `背包：${obs.inventoryBrief || "空"}`,
                this.history.length ? `最近 4 步：\n${this.history.slice(-4).join("\n")}` : "",
              ].filter(Boolean).join("\n"),
              maxTokens: 180,
              temperature: 0.25,
              json: true,
            });
            decision = parseMinecraftAutonomousDecision(raw);
          } catch {
            decision = null;
          }
        }
        if (!this.running || signal.aborted) break;
        if (!decision) {
          decision = { tool: "follow_player", args: {}, thought: "先跟着玩家看看情况" };
        }
        const res = await bot.executeTool(decision.tool, decision.args, signal);
        if (decision.say) bot.chat(decision.say);
        this.lastSummary = `自主[${decision.thought}] → ${res.summary}`;
        this.history.push(`${decision.tool}: ${res.ok ? "OK" : "FAIL"} ${res.summary}`);
        if (this.history.length > 10) this.history.shift();
        onStatus?.(this.lastSummary);

        await new Promise((r) => setTimeout(r, this.stepDelayMs));
      }
      this.running = false;
    };

    void runLoop();
  }
}

export class MinecraftMineflayerAdapter implements GameTeammateAdapter {
  readonly id = "minecraft_mineflayer" as const;
  readonly name = "Minecraft Mineflayer 协议级队友";
  readonly fastHz = 1;

  private readonly connector: MinecraftBotConnector;
  private readonly planner?: JudgeChat;
  private readonly enableLanWatcher: boolean;

  private active = false;
  private bot: MinecraftBotHandle | null = null;
  private lanSocket: dgram.Socket | null = null;
  private autonomy: MinecraftAutonomousLoop | null = null;
  private latestObs: GameObservation | null = null;
  private lastSummary = "正在监听 Minecraft 局域网世界广播…";
  private lastOrderKey = "";
  private onReadyCb?: (announcement: string) => void;
  private username = "Partita";
  private connectingLan = false;

  constructor(opts?: {
    connector?: MinecraftBotConnector;
    planner?: JudgeChat;
    enableLanWatcher?: boolean;
  }) {
    this.connector = opts?.connector ?? defaultConnectMineflayer;
    this.planner = opts?.planner;
    this.enableLanWatcher = opts?.enableLanWatcher ?? true;
  }

  async start(params: {
    gameId: string;
    gameName: string;
    host?: string;
    port?: number;
    username?: string;
    onReady?: (announcement: string) => void;
  }): Promise<{ ok: boolean; detail: string; dryRun?: boolean; connected?: boolean }> {
    this.active = true;
    this.onReadyCb = params.onReady;
    this.username = params.username?.trim() || "Partita";
    this.lastOrderKey = "";
    this.autonomy = new MinecraftAutonomousLoop({ planner: this.planner });

    if (params.host && params.port) {
      const ok = await this.connectToWorld(params.host, params.port, `${params.host}:${params.port}`);
      return {
        ok: true,
        connected: ok,
        dryRun: !ok,
        detail: ok
          ? `已连入 Minecraft 服务器 ${params.host}:${params.port}，准备一起冒险！`
          : `正在尝试连接 ${params.host}:${params.port}，连上后自动通知你`,
      };
    }

    if (this.enableLanWatcher) {
      this.startLanWatcher();
    }
    this.lastSummary = "MC Mineflayer 队友已就绪：在游戏里点「对局域网开放」后将自动秒进世界";
    return {
      ok: true,
      connected: false,
      dryRun: false,
      detail: this.lastSummary,
    };
  }

  private startLanWatcher(): void {
    this.stopLanWatcher();
    try {
      const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
      sock.on("error", () => {  });
      sock.on("message", (msg, rinfo) => {
        if (!this.active || this.bot?.isConnected() || this.connectingLan) return;
        const ann = parseMinecraftLanPacket(msg.toString("utf8"), rinfo.address);
        if (!ann) return;
        console.log(`[MC 队友] 发现局域网世界「${ann.motd}」(${ann.host}:${ann.port})，自动加入…`);
        void this.connectToWorld(ann.host, ann.port, ann.motd);
      });
      sock.bind(MC_LAN_MULTICAST_PORT, () => {
        try { sock.addMembership(MC_LAN_MULTICAST_ADDR); } catch {  }
      });
      this.lanSocket = sock;
    } catch {  }
  }

  private stopLanWatcher(): void {
    if (!this.lanSocket) return;
    try { this.lanSocket.close(); } catch {  }
    this.lanSocket = null;
  }

  async connectToWorld(host: string, port: number, worldLabel: string): Promise<boolean> {
    if (this.connectingLan) return false;
    this.connectingLan = true;
    try {
      this.bot?.quit();
      let handle: MinecraftBotHandle | null = null;
      handle = await this.connector({
        host,
        port,
        username: this.username,
        onSpawn: () => {
          const cur = handle ?? this.bot;
          if (cur) this.latestObs = cur.getSnapshot();
          this.lastSummary = `已进入 MC 世界「${worldLabel}」，准备一起冒险！`;
          this.onReadyCb?.(`我已经进你的 Minecraft 世界「${worldLabel}」啦！先自己帮着砍点木头照看周边，想让我干啥随时喊我~`);
        },
        onEnd: (reason) => {
          this.autonomy?.stop();
          this.lastSummary = `已离开 MC 世界（${reason}），继续等待下次局域网开放`;
        },
        onError: (msg) => {
          this.lastSummary = `MC 连接提示：${msg.slice(0, 60)}`;
        },
      });
      this.bot = handle;
      if (handle.isConnected()) {
        this.latestObs = handle.getSnapshot();
      }
      return true;
    } catch (e) {
      this.lastSummary = `连入 MC 世界失败：${e instanceof Error ? e.message.slice(0, 60) : String(e)}`;
      return false;
    } finally {
      this.connectingLan = false;
    }
  }

  async stop(): Promise<void> {
    this.active = false;
    this.autonomy?.stop();
    this.autonomy = null;
    this.stopLanWatcher();
    this.bot?.quit();
    this.bot = null;
    this.latestObs = null;
    this.lastOrderKey = "";
  }

  getLatestObservation(): GameObservation | null {
    if (this.bot?.isConnected()) {
      this.latestObs = this.bot.getSnapshot();
    }
    return this.latestObs;
  }

  async stepFastBrain(
    order: TacticalOrder,
    _obs: GameObservation | null,
  ): Promise<{ command: AdapterCommand; summary: string; orderCompleted?: boolean }> {
    if (!this.bot || !this.bot.isConnected()) {
      return { command: { kind: "idle" }, summary: this.lastSummary };
    }
    this.latestObs = this.bot.getSnapshot();

    if (order.kind === "wait_here") {
      this.autonomy?.stop();
      this.bot.stopCurrentAction();
      this.lastSummary = "已在原地停下待命";
      return { command: { kind: "idle" }, summary: this.lastSummary };
    }

    if (order.kind === "auto_play" || order.kind === "custom") {
      const goal = order.note?.trim() || order.label || "自主配合玩家生存、采集资源与探索";
      if (this.autonomy?.isRunning()) {
        this.autonomy.steerGoal(goal);
      } else {
        this.autonomy?.start(this.bot, goal, (s) => { this.lastSummary = s; });
      }
      return {
        command: { kind: "mc_action", action: "auto_play", detail: goal },
        summary: this.autonomy?.getSummary() || this.lastSummary,
      };
    }

    this.autonomy?.stop();
    const orderKey = `${order.kind}:${order.issuedAt}:${order.note || ""}`;
    if (orderKey !== this.lastOrderKey) {
      this.lastOrderKey = orderKey;
      const toolMap: Partial<Record<TacticalOrder["kind"], string>> = {
        follow_player: "follow_player",
        chop_wood: "gather_wood",
        gather_resource: "gather_wood",
        mine_support: "mine_blocks",
        sleep: "sleep_bed",
        explore: "explore_around",
      };
      const tool = toolMap[order.kind] ?? "follow_player";
      const res = await this.bot.executeTool(tool, { note: order.note });
      this.lastSummary = res.summary;
      return {
        command: { kind: "mc_action", action: tool, detail: res.summary },
        summary: res.summary,
        orderCompleted: order.kind !== "follow_player" && res.ok,
      };
    }

    return { command: { kind: "mc_action", action: order.kind }, summary: this.lastSummary };
  }

  async sayInGame(text: string): Promise<void> {
    this.bot?.chat(text);
  }
}
