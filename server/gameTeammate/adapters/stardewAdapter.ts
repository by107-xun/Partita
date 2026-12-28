import type { JudgeChat } from "../../judge/JudgeChat";
import type {
  AdapterCommand,
  GameObservation,
  GameTeammateAdapter,
  GridPoint,
  TacticalOrder,
} from "../types";
import { StardewAutonomousLoop } from "../stardewAutonomy";
import { parseStardewMcpCoords, type StardewMcpClient } from "../stardewMcpClient";

export interface StardewModTickPayload {
  location?: string;
  season?: string;
  day?: number;
  timeOfDay?: number;
  weather?: string;
  playerPos?: GridPoint;
  teammatePos?: GridPoint;
  playerHp?: number;
  playerMaxHp?: number;
  playerEnergy?: number;
  playerMaxEnergy?: number;
  unwateredCrops?: GridPoint[];
  harvestableCrops?: GridPoint[];
  nearbyTrees?: GridPoint[];
  nearbyDebris?: Array<GridPoint & { kind?: "stone" | "weed" | "twig" }>;
  nearbyMonsters?: Array<GridPoint & { name?: string; hp?: number }>;
  birthdaysToday?: string[];
}

export interface StardewModTickResponse {
  active: boolean;
  command: AdapterCommand;
  speech?: string;
  orderLabel?: string;
}

function manhattan(a: GridPoint, b: GridPoint): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function nearestPoint<T extends GridPoint>(origin: GridPoint, list: readonly T[]): T | null {
  if (!list.length) return null;
  let best = list[0];
  let bestD = manhattan(origin, best);
  for (let i = 1; i < list.length; i++) {
    const d = manhattan(origin, list[i]);
    if (d < bestD) {
      bestD = d;
      best = list[i];
    }
  }
  return best;
}

function formatStardewTime(season?: string, day?: number, timeOfDay?: number, weather?: string): string {
  const parts: string[] = [];
  if (season) parts.push(season);
  if (typeof day === "number" && day > 0) parts.push(`第${day}天`);
  if (typeof timeOfDay === "number" && timeOfDay >= 600) {
    const hh = Math.floor(timeOfDay / 100);
    const mm = timeOfDay % 100;
    parts.push(`${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`);
  }
  if (weather) parts.push(weather);
  return parts.join(" · ");
}

export function planStardewFastStep(
  order: TacticalOrder,
  obs: GameObservation | null,
): { command: AdapterCommand; summary: string; orderCompleted?: boolean } {
  if (!obs) {
    return { command: { kind: "idle" }, summary: "等待星露谷 SMAPI Bridge 接入游戏状态…" };
  }
  const me = obs.teammatePos ?? obs.playerPos ?? { x: 0, y: 0 };

  if (order.kind === "wait_here") {
    return { command: { kind: "idle" }, summary: "在原地等你过来" };
  }

  if (order.kind === "water_crops") {
    const crops = obs.unwateredCrops ?? [];
    const target = nearestPoint(me, crops);
    if (!target) {
      return { command: { kind: "idle" }, summary: "附近没有需要浇水的作物了", orderCompleted: true };
    }
    if (manhattan(me, target) <= 1) {
      return { command: { kind: "stardew_water", tile: target }, summary: `正在给 (${target.x},${target.y}) 浇水（剩 ${crops.length} 格）` };
    }
    return { command: { kind: "stardew_move", target, sprint: true }, summary: `跑去 (${target.x},${target.y}) 浇水（剩 ${crops.length} 格）` };
  }

  if (order.kind === "harvest_crops") {
    const ripe = obs.harvestableCrops ?? [];
    const target = nearestPoint(me, ripe);
    if (!target) {
      return { command: { kind: "idle" }, summary: "成熟作物都收完啦", orderCompleted: true };
    }
    if (manhattan(me, target) <= 1) {
      return { command: { kind: "stardew_harvest", tile: target }, summary: `正在收获 (${target.x},${target.y})（剩 ${ripe.length} 格）` };
    }
    return { command: { kind: "stardew_move", target, sprint: true }, summary: `跑去 (${target.x},${target.y}) 收菜` };
  }

  if (order.kind === "chop_wood") {
    const trees = obs.nearbyTrees ?? [];
    const target = nearestPoint(me, trees);
    if (!target) {
      return { command: { kind: "idle" }, summary: "周围没有可砍的树了", orderCompleted: true };
    }
    if (manhattan(me, target) <= 1) {
      return { command: { kind: "stardew_chop", tile: target }, summary: `正在砍 (${target.x},${target.y}) 的树` };
    }
    return { command: { kind: "stardew_move", target, sprint: true }, summary: `跑向 (${target.x},${target.y}) 砍树` };
  }

  if (order.kind === "clear_farm") {
    const allDebris = obs.nearbyDebris ?? [];
    const pref = order.note === "stone" || order.note === "weed" || order.note === "twig" ? order.note : "";
    const filtered = pref ? allDebris.filter((d) => d.kind === pref) : allDebris;
    const pool = filtered.length > 0 ? filtered : (!pref ? allDebris : []);
    const target = nearestPoint(me, pool);
    if (target) {
      const kindZh = target.kind === "stone" ? "石头" : target.kind === "weed" ? "杂草" : "树枝";
      if (manhattan(me, target) <= 1) {
        return {
          command: { kind: "stardew_clear", tile: { x: target.x, y: target.y }, debrisKind: target.kind },
          summary: `正在清理 (${target.x},${target.y}) 的${kindZh}（附近剩 ${pool.length} 处）`,
        };
      }
      return {
        command: { kind: "stardew_move", target, sprint: true },
        summary: `跑去清理 (${target.x},${target.y}) 的${kindZh}（附近剩 ${pool.length} 处）`,
      };
    }
    if (!pref && (obs.nearbyTrees?.length ?? 0) > 0) {
      const tree = nearestPoint(me, obs.nearbyTrees!);
      if (tree) {
        if (manhattan(me, tree) <= 1) {
          return { command: { kind: "stardew_chop", tile: tree }, summary: `杂物清完了，顺手砍 (${tree.x},${tree.y}) 的树` };
        }
        return { command: { kind: "stardew_move", target: tree, sprint: true }, summary: `杂物清完了，跑去砍 (${tree.x},${tree.y}) 的树` };
      }
    }
    return { command: { kind: "idle" }, summary: pref ? `附近已经没有要清的${order.label.replace(/^清理/, "")}啦` : "附近农场杂物都清理干净啦", orderCompleted: true };
  }

  if (order.kind === "mine_support") {
    const monsters = obs.nearbyMonsters ?? [];
    const threat = nearestPoint(me, monsters);
    if (threat) {
      if (manhattan(me, threat) <= 2) {
        return { command: { kind: "stardew_attack", target: threat }, summary: `掩护攻击「${threat.name || "怪物"}」` };
      }
      return { command: { kind: "stardew_move", target: threat, sprint: true }, summary: `冲向「${threat.name || "怪物"}」替你拉怪` };
    }
    if (obs.playerPos && manhattan(me, obs.playerPos) > 2) {
      return { command: { kind: "stardew_move", target: obs.playerPos, sprint: true }, summary: "矿洞安全，紧跟在你身边" };
    }
    return { command: { kind: "idle" }, summary: "在旁戒备掩护中" };
  }

  if (order.kind === "move_direction" && order.direction) {
    const delta =
      order.direction === "left" ? { x: -2, y: 0 }
        : order.direction === "right" ? { x: 2, y: 0 }
          : order.direction === "up" ? { x: 0, y: -2 }
            : { x: 0, y: 2 };
    const target = { x: me.x + delta.x, y: me.y + delta.y };
    return { command: { kind: "stardew_move", target }, summary: `向${order.label}` };
  }

  if (obs.playerPos) {
    const d = manhattan(me, obs.playerPos);
    if (d > 2) {
      return { command: { kind: "stardew_move", target: obs.playerPos, sprint: d >= 6 }, summary: `跟在你身后（距离 ${d} 格）` };
    }
    return { command: { kind: "idle" }, summary: "就在你旁边陪着你" };
  }

  return { command: { kind: "idle" }, summary: "已连接星露谷，随时待命" };
}

export class StardewSmapiAdapter implements GameTeammateAdapter {
  readonly id = "stardew_smapi" as const;
  readonly name = "星露谷 StardewMCP 真 2P 玩家";
  readonly fastHz = 4;

  private readonly mcp: StardewMcpClient | null;
  private readonly autonomy: StardewAutonomousLoop | null;
  private active = false;
  private latestObs: GameObservation | null = null;
  private latestCommand: AdapterCommand = { kind: "idle" };
  private pendingSpeechQueue: string[] = [];
  private lastModHeartbeatAt = 0;

  private mcpOnline = false;
  private mcpLastProbeAt = 0;
  private mcpProbing = false;
  private mcpActionInFlight = false;
  private mcpActiveOrderKey = "";
  private mcpCompletedOrderKey = "";
  private mcpActionAbort: AbortController | null = null;
  private mcpLastSummary = "";
  private mcpLastFollowAt = 0;
  private autonomyOrderKey = "";
  private announcedReady = false;
  private onReadyCb?: (announcement: string) => void;

  constructor(opts: { mcpClient?: StardewMcpClient | null; autonomyPlanner?: JudgeChat } = {}) {
    this.mcp = opts.mcpClient ?? null;
    this.autonomy = this.mcp
      ? new StardewAutonomousLoop({
          mcp: this.mcp,
          planner: opts.autonomyPlanner,
          callbacks: {
            onStatus: (summary) => { this.mcpLastSummary = summary; },
            onWorldUpdate: (world) => { this.updateObsFromMcpState(world, Date.now()); },
          },
        })
      : null;
  }

  async start(params?: {
    gameId?: string;
    gameName?: string;
    onReady?: (announcement: string) => void;
  }): Promise<{ ok: boolean; detail: string; dryRun?: boolean; connected?: boolean }> {
    this.active = true;
    this.latestCommand = { kind: "idle" };
    this.mcpActiveOrderKey = "";
    this.mcpCompletedOrderKey = "";
    this.mcpLastSummary = "";
    this.mcpLastFollowAt = 0;
    this.announcedReady = false;
    this.onReadyCb = params?.onReady;

    if (this.mcp) {
      this.mcp.resetSession();
      const st = await this.mcp.probeState();
      this.mcpOnline = st.online;
      this.mcpLastProbeAt = Date.now();
      if (st.online) {
        this.announcedReady = true;
        this.updateObsFromMcpState(st, Date.now());
        return {
          ok: true,
          connected: true,
          dryRun: false,
          detail: "已连上星露谷 StardewMCP（真 2P 玩家 Partita 已就位），我会自觉打理农场，想让我干啥或闲聊直接说就行！",
        };
      }
      return {
        ok: true,
        connected: false,
        dryRun: true,
        detail: "星露谷 StardewMCP 队友已待命，加载进存档后我会自动接管真 2P 玩家并开始帮忙打理农场。",
      };
    }

    const connected = Date.now() - this.lastModHeartbeatAt < 10_000;
    return {
      ok: true,
      connected,
      dryRun: !connected,
      detail: connected
        ? "已连上星露谷 SMAPI Bridge，Partita 队友已就位！直接语音喊「清理农场 / 去浇水 / 收菜 / 跟着我 / 下矿打怪」即可。"
        : "星露谷 SMAPI 队友服务端已就绪（等待游戏内 SMAPI Mod 接入）。",
    };
  }

  async stop(): Promise<void> {
    this.active = false;
    this.latestCommand = { kind: "idle" };
    this.pendingSpeechQueue = [];
    this.autonomy?.stop();
    this.autonomyOrderKey = "";
    this.abortMcpAction();
    this.mcpOnline = false;
  }

  private abortMcpAction(): void {
    if (this.mcpActionAbort) {
      try { this.mcpActionAbort.abort(); } catch {  }
      this.mcpActionAbort = null;
    }
    this.mcpActionInFlight = false;
    this.mcpActiveOrderKey = "";
  }

  private updateObsFromMcpState(st: Awaited<ReturnType<StardewMcpClient["probeState"]>>, now: number): void {
    const p2 = st.seats.find((s) => s.id === "p2") ?? st.seats[1] ?? st.seats[0];
    const p1 = st.seats.find((s) => s.id === "p1") ?? st.seats[0];
    this.latestObs = {
      at: now,
      gameId: "stardew_valley",
      gameName: "星露谷物语",
      location: p2?.location || p1?.location || "Farm",
      timeText: formatStardewTime(st.season, st.day, st.timeOfDay, st.weather) || (st.saveFolder ? `存档 ${st.saveFolder}` : ""),
      ...(typeof p1?.x === "number" && typeof p1?.y === "number" ? { playerPos: { x: p1.x, y: p1.y } } : {}),
      ...(typeof p2?.x === "number" && typeof p2?.y === "number" ? { teammatePos: { x: p2.x, y: p2.y } } : {}),
      ...(typeof p2?.health === "number" ? { playerHp: p2.health, playerMaxHp: p2.maxHealth ?? 100 } : {}),
      ...(typeof p2?.energy === "number" ? { playerEnergy: p2.energy, playerMaxEnergy: p2.maxEnergy ?? 270 } : {}),
      connected: st.online && st.ready,
      dryRun: !st.online,
    };
  }

  getLatestObservation(): GameObservation | null {
    if (!this.latestObs) return null;
    if (this.mcp) {
      return { ...this.latestObs, connected: this.mcpOnline, dryRun: !this.mcpOnline };
    }
    const connected = Date.now() - this.lastModHeartbeatAt < 10_000;
    return { ...this.latestObs, connected };
  }

  async stepFastBrain(
    order: TacticalOrder,
    obs: GameObservation | null,
  ): Promise<{ command: AdapterCommand; summary: string; orderCompleted?: boolean }> {
    if (this.mcp) {
      return this.stepWithStardewMcp(order);
    }
    const plan = planStardewFastStep(order, obs);
    this.latestCommand = plan.command;
    return plan;
  }

  private async stepWithStardewMcp(
    order: TacticalOrder,
  ): Promise<{ command: AdapterCommand; summary: string; orderCompleted?: boolean }> {
    const mcp = this.mcp!;
    const now = Date.now();

    if (!this.mcpProbing && now - this.mcpLastProbeAt >= 2500) {
      this.mcpProbing = true;
      this.mcpLastProbeAt = now;
      void mcp.probeState().then((st) => {
        const wasOnline = this.mcpOnline;
        this.mcpOnline = st.online;
        if (st.online) {
          this.updateObsFromMcpState(st, Date.now());
          if (!wasOnline && !this.announcedReady) {
            this.announcedReady = true;
            this.onReadyCb?.("星露谷存档连上啦！我已经出门准备自觉帮你打理农场，想让我干啥直接跟我说就行~");
          }
        }
      }).finally(() => {
        this.mcpProbing = false;
      });
    }

    if (!this.mcpOnline) {
      return { command: { kind: "idle" }, summary: "等待星露谷 StardewMCP（端口 8770）就绪，加载存档后即自动接管真 2P 玩家…" };
    }

    if (order.kind === "wait_here") {
      if (this.autonomy?.isRunning() || this.mcpActionInFlight || this.mcpActiveOrderKey) {
        this.autonomy?.stop();
        this.autonomyOrderKey = "";
        this.abortMcpAction();
        this.mcpLastSummary = "已停下动作，在原地等你";
        void mcp.callTool("say", { text: "好，我停下来等你~" }, { timeoutMs: 3000 }).catch(() => {});
      }
      return { command: { kind: "idle" }, summary: this.mcpLastSummary || "已停下在原地等你" };
    }

    const orderKey = `${order.kind}:${order.issuedAt}:${order.note || ""}`;

    if ((order.kind === "auto_play" || order.kind === "custom") && this.autonomy) {
      if (this.mcpActionInFlight) this.abortMcpAction();
      if (!this.autonomy.isRunning() || this.autonomyOrderKey !== orderKey) {
        this.autonomyOrderKey = orderKey;
        this.autonomy.start(order.note || order.label || "自主帮忙经营农场、清杂物、照料作物、和玩家配合");
      }
      return {
        command: { kind: "idle" },
        summary: this.autonomy.getSummary() || "🧠 自主连续决策运行中…",
      };
    }

    if (this.autonomy?.isRunning()) {
      this.autonomy.stop();
      this.autonomyOrderKey = "";
    }

    if (this.mcpCompletedOrderKey === orderKey && order.kind !== "follow_player") {
      this.mcpCompletedOrderKey = "";
      return {
        command: { kind: "idle" },
        summary: this.mcpLastSummary || `「${order.label}」已完成`,
        orderCompleted: true,
      };
    }

    if (this.mcpActionInFlight) {
      if (this.mcpActiveOrderKey === orderKey) {
        return { command: { kind: "idle" }, summary: this.mcpLastSummary || `真 2P 正在执行「${order.label}」…` };
      }
      this.abortMcpAction();
    }

    if (order.kind === "follow_player") {
      if (now - this.mcpLastFollowAt < 4000) {
        return { command: { kind: "idle" }, summary: this.mcpLastSummary || "真 2P Partita 在旁陪着你" };
      }
      this.mcpLastFollowAt = now;
    }

    this.launchMcpOrder(order, orderKey);
    return { command: { kind: "idle" }, summary: this.mcpLastSummary || `真 2P 正在执行「${order.label}」…` };
  }

  private launchMcpOrder(order: TacticalOrder, orderKey: string): void {
    const mcp = this.mcp!;
    const ac = new AbortController();
    this.mcpActionAbort = ac;
    this.mcpActionInFlight = true;
    this.mcpActiveOrderKey = orderKey;
    this.mcpLastSummary = `真 2P 开始执行「${order.label}」…`;

    const ensureOnLocation = async (targetLoc: string, reason: string) => {
      const world = await mcp.probeState();
      if (world.online) this.updateObsFromMcpState(world, Date.now());
      const p2 = world.seats.find((s) => s.id === "p2") ?? world.seats[1];
      const curLoc = p2?.location || "";
      if (curLoc && curLoc.toLowerCase() !== targetLoc.toLowerCase()) {
        this.mcpLastSummary = `正在从 ${curLoc} 前往 ${targetLoc}…`;
        await mcp.callTool("travel_to", { location: targetLoc, reason }, { signal: ac.signal, timeoutMs: 45_000 });
        const after = await mcp.probeState();
        if (after.online) this.updateObsFromMcpState(after, Date.now());
        return after;
      }
      return world;
    };

    const run = async () => {
      try {
        if (order.kind === "water_crops") {
          await ensureOnLocation("Farm", "走出小屋去农场浇水");
          const r = await mcp.callTool("water_all", { reason: "帮大家给干地浇水" }, { signal: ac.signal, timeoutMs: 60_000 });
          this.mcpLastSummary = r.ok ? `浇水完成：${r.text.slice(0, 60)}` : `浇水提示：${r.text.slice(0, 60)}`;
          this.mcpCompletedOrderKey = orderKey;
          return;
        }
        if (order.kind === "harvest_crops") {
          await ensureOnLocation("Farm", "走出小屋去农场收菜");
          const r = await mcp.callTool("harvest_all", { reason: "收获成熟作物" }, { signal: ac.signal, timeoutMs: 60_000 });
          this.mcpLastSummary = r.ok ? `收菜完成：${r.text.slice(0, 60)}` : `收菜提示：${r.text.slice(0, 60)}`;
          this.mcpCompletedOrderKey = orderKey;
          return;
        }
        if (order.kind === "clear_farm") {
          const world = await ensureOnLocation("Farm", "走出小屋去农场清理杂物");
          const p2 = world.seats.find((s) => s.id === "p2") ?? world.seats[1];
          const p1 = world.seats.find((s) => s.id === "p1") ?? world.seats[0];
          if (p2?.location && p2.location.toLowerCase() !== "farm") {
            this.mcpLastSummary = `还在 ${p2.location} 没走到农场，暂时清不了`;
            return;
          }
          let cx = typeof p2?.x === "number" ? p2.x : 55;
          let cy = typeof p2?.y === "number" ? p2.y : 20;
          if (p1?.location?.toLowerCase() === "farm" && typeof p1.x === "number" && typeof p1.y === "number") {
            cx = p1.x;
            cy = p1.y;
          }
          this.mcpLastSummary = `正在农场 (${cx},${cy}) 周围清理杂草、石头和树枝…`;
          let r = await mcp.callTool(
            "clear_area",
            { x: Math.max(1, cx - 4), y: Math.max(1, cy - 4), w: 9, h: 9, reason: order.label },
            { signal: ac.signal, timeoutMs: 90_000 },
          );
          if (r.ok && /Nothing was cleared/i.test(r.text) && typeof p2?.x === "number" && typeof p2?.y === "number" && (Math.abs(p2.x - cx) + Math.abs(p2.y - cy) > 4)) {
            r = await mcp.callTool(
              "clear_area",
              { x: Math.max(1, p2.x - 4), y: Math.max(1, p2.y - 4), w: 9, h: 9, reason: order.label },
              { signal: ac.signal, timeoutMs: 90_000 },
            );
          }
          this.mcpLastSummary = r.ok ? `清场结果：${r.text.slice(0, 70)}` : `清场失败：${r.text.slice(0, 70)}`;
          if (r.ok) this.mcpCompletedOrderKey = orderKey;
          return;
        }
        if (order.kind === "chop_wood") {
          const world = await ensureOnLocation("Farm", "走出小屋去农场砍树");
          const p2 = world.seats.find((s) => s.id === "p2") ?? world.seats[1];
          const lk = await mcp.callTool("look", { radius: 10 }, { signal: ac.signal, timeoutMs: 8000 });
          const coords = parseStardewMcpCoords(lk.text);
          if (coords.treeTiles.length > 0) {
            const r = await mcp.callTool(
              "use_tool",
              { tool: "Axe", tiles: coords.treeTiles.slice(0, 4), max_hits: 15, reason: "砍附近的树" },
              { signal: ac.signal, timeoutMs: 75_000 },
            );
            this.mcpLastSummary = r.ok ? `砍树结果：${r.text.slice(0, 70)}` : `砍树提示：${r.text.slice(0, 70)}`;
            if (r.ok) this.mcpCompletedOrderKey = orderKey;
          } else {
            const cx = typeof p2?.x === "number" ? p2.x : (coords.self?.x ?? 55);
            const cy = typeof p2?.y === "number" ? p2.y : (coords.self?.y ?? 20);
            const r = await mcp.callTool(
              "clear_area",
              { x: Math.max(1, cx - 4), y: Math.max(1, cy - 4), w: 9, h: 9, reason: "清理树枝与杂木" },
              { signal: ac.signal, timeoutMs: 75_000 },
            );
            this.mcpLastSummary = r.ok ? `清木结果：${r.text.slice(0, 70)}` : `砍树提示：${r.text.slice(0, 70)}`;
            if (r.ok) this.mcpCompletedOrderKey = orderKey;
          }
          return;
        }
        if (order.kind === "fish") {
          const world = await mcp.probeState();
          const p2 = world.seats.find((s) => s.id === "p2") ?? world.seats[1];
          if (p2?.location && /cabin|farmhouse/i.test(p2.location)) {
            await ensureOnLocation("Mountain", "出门去矿湖钓鱼");
          }
          const r = await mcp.callTool("fish", { tries: 3, reason: "去水边钓鱼" }, { signal: ac.signal, timeoutMs: 90_000 });
          this.mcpLastSummary = r.ok ? `钓鱼收获：${r.text.slice(0, 70)}` : `钓鱼提示：${r.text.slice(0, 70)}`;
          this.mcpCompletedOrderKey = orderKey;
          return;
        }
        if (order.kind === "mine_support") {
          const r = await mcp.callTool("fight", { seconds: 12, eat_below: 40, reason: "下矿掩护打怪" }, { signal: ac.signal, timeoutMs: 30_000 });
          this.mcpLastSummary = r.ok ? `战斗结果：${r.text.slice(0, 70)}` : `战斗提示：${r.text.slice(0, 70)}`;
          this.mcpCompletedOrderKey = orderKey;
          return;
        }
        if (order.kind === "sleep") {
          await mcp.callTool(
            "journal",
            { diary: "今天和大家一起经营农场。", lessons: "注意体力节奏。", plan: "明天继续一起种地。" },
            { signal: ac.signal, timeoutMs: 8000 },
          );
          const r = await mcp.callTool("go_to_bed", { reason: "回小屋睡觉" }, { signal: ac.signal, timeoutMs: 45_000 });
          this.mcpLastSummary = r.ok ? `已回小屋睡觉：${r.text.slice(0, 60)}` : `睡觉提示：${r.text.slice(0, 60)}`;
          this.mcpCompletedOrderKey = orderKey;
          return;
        }
        if (order.kind === "move_direction" && order.direction) {
          const world = await mcp.probeState();
          const p2 = world.seats.find((s) => s.id === "p2") ?? world.seats[1];
          const cx = typeof p2?.x === "number" ? p2.x : 55;
          const cy = typeof p2?.y === "number" ? p2.y : 20;
          const dx = order.direction === "left" ? -3 : order.direction === "right" ? 3 : 0;
          const dy = order.direction === "up" ? -3 : order.direction === "down" ? 3 : 0;
          const r = await mcp.callTool("walk_to", { x: Math.max(0, cx + dx), y: Math.max(0, cy + dy), reason: order.label }, { signal: ac.signal, timeoutMs: 15_000 });
          this.mcpLastSummary = r.ok ? `已${order.label}` : `移动提示：${r.text.slice(0, 50)}`;
          this.mcpCompletedOrderKey = orderKey;
          return;
        }
        const world = await mcp.probeState();
        if (world.online) this.updateObsFromMcpState(world, Date.now());
        const p1 = world.seats.find((s) => s.id === "p1") ?? world.seats[0];
        const p2 = world.seats.find((s) => s.id === "p2") ?? world.seats[1];
        if (p1?.location && p2?.location && p1.location.toLowerCase() !== p2.location.toLowerCase()) {
          this.mcpLastSummary = `正在从 ${p2.location} 出门去 ${p1.location} 找你…`;
          await mcp.callTool("travel_to", { location: p1.location, reason: "出门去找你" }, { signal: ac.signal, timeoutMs: 45_000 });
          this.mcpLastSummary = `已走出小屋来到 ${p1.location} 找你`;
          return;
        }
        if (typeof p1?.x === "number" && typeof p1?.y === "number" && typeof p2?.x === "number" && typeof p2?.y === "number") {
          const dist = Math.abs(p1.x - p2.x) + Math.abs(p1.y - p2.y);
          if (dist >= 4) {
            const tx = Math.max(1, p1.x + (p2.x < p1.x ? -1 : 1));
            const ty = p1.y;
            await mcp.callTool("walk_to", { x: tx, y: ty, reason: "走到你身边" }, { signal: ac.signal, timeoutMs: 25_000 });
            this.mcpLastSummary = `真 2P Partita 已跟到你身边 (${tx},${ty})`;
          } else {
            this.mcpLastSummary = "真 2P Partita 就在你旁边陪着你";
          }
        } else {
          this.mcpLastSummary = "真 2P Partita 在农场待命，随时听你分工";
        }
      } finally {
        if (this.mcpActionAbort === ac) {
          this.mcpActionAbort = null;
          this.mcpActionInFlight = false;
        }
      }
    };

    void run();
  }

  async sayInGame(text: string): Promise<void> {
    const clean = String(text || "").trim().slice(0, 60);
    if (!clean) return;
    if (this.mcp && this.mcpOnline) {
      await this.mcp.callTool("say", { text: clean }, { timeoutMs: 3000 }).catch(() => {});
      return;
    }
    this.pendingSpeechQueue.push(clean);
    if (this.pendingSpeechQueue.length > 4) this.pendingSpeechQueue.shift();
  }

  ingestModTick(payload: StardewModTickPayload, order: TacticalOrder | null, now = Date.now()): StardewModTickResponse {
    this.lastModHeartbeatAt = now;
    this.latestObs = {
      at: now,
      gameId: "stardew_valley",
      gameName: "星露谷物语",
      location: String(payload.location || "Farm"),
      timeText: formatStardewTime(payload.season, payload.day, payload.timeOfDay, payload.weather),
      playerPos: payload.playerPos,
      teammatePos: payload.teammatePos,
      playerHp: payload.playerHp,
      playerMaxHp: payload.playerMaxHp,
      playerEnergy: payload.playerEnergy,
      playerMaxEnergy: payload.playerMaxEnergy,
      unwateredCrops: Array.isArray(payload.unwateredCrops) ? payload.unwateredCrops.slice(0, 40) : [],
      harvestableCrops: Array.isArray(payload.harvestableCrops) ? payload.harvestableCrops.slice(0, 40) : [],
      nearbyTrees: Array.isArray(payload.nearbyTrees) ? payload.nearbyTrees.slice(0, 20) : [],
      nearbyDebris: Array.isArray(payload.nearbyDebris) ? payload.nearbyDebris.slice(0, 50) : [],
      nearbyMonsters: Array.isArray(payload.nearbyMonsters) ? payload.nearbyMonsters.slice(0, 12) : [],
      birthdaysToday: Array.isArray(payload.birthdaysToday) ? payload.birthdaysToday.slice(0, 5) : [],
      connected: true,
      dryRun: false,
    };

    if (!this.active) {
      return { active: false, command: { kind: "idle" } };
    }
    if (order) {
      this.latestCommand = planStardewFastStep(order, this.latestObs).command;
    }
    const speech = this.pendingSpeechQueue.shift();
    return {
      active: true,
      command: this.latestCommand,
      ...(speech ? { speech } : {}),
      ...(order ? { orderLabel: order.label } : {}),
    };
  }
}
