import type { JudgeChat } from "../judge/JudgeChat";
import { parseJudgeJson } from "../judge/parseJudgeJson";
import { judgeChat } from "../llm";
import type { StardewMcpClient, StardewMcpWorldState } from "./stardewMcpClient";

export const ALLOWED_AUTONOMY_TOOLS = new Set([
  "travel_to",
  "walk_to",
  "clear_area",
  "water_all",
  "harvest_all",
  "use_tool",
  "till_area",
  "plant",
  "fish",
  "fight",
  "leave_mine",
  "talk_to",
  "eat",
  "rest",
  "ship",
  "buy",
  "interact",
  "go_to_bed",
  "wait",
]);

export interface AutonomousDecision {
  tool: string;
  args: Record<string, unknown>;
  thought: string;
  say?: string;
}

export interface AutonomyHistoryItem {
  at: number;
  tool: string;
  argsBrief: string;
  ok: boolean;
  summary: string;
}

export function parseAutonomousDecision(raw: string): AutonomousDecision | null {
  if (!raw || !raw.trim()) return null;
  let obj: Record<string, unknown>;
  try {
    obj = parseJudgeJson<Record<string, unknown>>(raw);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== "object") return null;
  const tool = String(obj.tool || "").trim();
  if (!ALLOWED_AUTONOMY_TOOLS.has(tool)) return null;

  const rawArgs = obj.args && typeof obj.args === "object" && !Array.isArray(obj.args)
    ? { ...(obj.args as Record<string, unknown>) }
    : {};
  const thought = String(obj.thought || "").trim().slice(0, 60) || `执行 ${tool}`;
  const say = typeof obj.say === "string" ? obj.say.trim().slice(0, 36) : "";
  const args = sanitizeAutonomyArgs(tool, rawArgs, thought);

  return {
    tool,
    args,
    thought,
    ...(say ? { say } : {}),
  };
}

export function sanitizeAutonomyArgs(
  tool: string,
  raw: Record<string, unknown>,
  reasonFallback: string,
): Record<string, unknown> {
  const args: Record<string, unknown> = { ...raw };
  if (tool === "clear_area" || tool === "till_area") {
    const x = Math.max(1, Math.round(Number(args.x ?? 50) || 50));
    const y = Math.max(1, Math.round(Number(args.y ?? 20) || 20));
    let w = Math.max(1, Math.min(10, Math.round(Number(args.w ?? 8) || 8)));
    let h = Math.max(1, Math.min(10, Math.round(Number(args.h ?? 8) || 8)));
    while (w * h > 100) {
      if (w >= h) w--;
      else h--;
    }
    return { x, y, w, h, reason: String(args.reason || reasonFallback).slice(0, 40) };
  }
  if (tool === "walk_to") {
    const x = Math.max(0, Math.round(Number(args.x ?? 50) || 50));
    const y = Math.max(0, Math.round(Number(args.y ?? 20) || 20));
    return { x, y, reason: String(args.reason || reasonFallback).slice(0, 40) };
  }
  if (tool === "fish") {
    const tries = Math.max(1, Math.min(4, Math.round(Number(args.tries ?? 2) || 2)));
    return { tries, reason: String(args.reason || reasonFallback).slice(0, 40) };
  }
  if (tool === "fight") {
    const seconds = Math.max(6, Math.min(20, Math.round(Number(args.seconds ?? 12) || 12)));
    const eatBelow = Math.max(20, Math.min(70, Math.round(Number(args.eat_below ?? 40) || 40)));
    return { seconds, eat_below: eatBelow, reason: String(args.reason || reasonFallback).slice(0, 40) };
  }
  if (tool === "rest") {
    const minutes = Math.max(30, Math.min(180, Math.round(Number(args.minutes ?? 90) || 90)));
    return { minutes, reason: String(args.reason || reasonFallback).slice(0, 40) };
  }
  if (tool === "wait") {
    const minutes = Math.max(10, Math.min(60, Math.round(Number(args.minutes ?? 20) || 20)));
    return { minutes, reason: String(args.reason || reasonFallback).slice(0, 40) };
  }
  if (!args.reason && tool !== "eat") {
    args.reason = reasonFallback.slice(0, 40);
  }
  return args;
}

function parseClockMinutes(timeStr?: string, timeOfDay?: number): number {
  if (typeof timeOfDay === "number" && timeOfDay >= 600) {
    return Math.floor(timeOfDay / 100) * 60 + (timeOfDay % 100);
  }
  const m = String(timeStr || "").match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return 9 * 60;
  return Number(m[1]) * 60 + Number(m[2]);
}

export interface AutonomyCallbacks {
  onStatus?: (summary: string) => void;
  onWorldUpdate?: (world: StardewMcpWorldState) => void;
}

export class StardewAutonomousLoop {
  private readonly mcp: StardewMcpClient;
  private readonly planner: JudgeChat;
  private readonly stepDelayMs: number;
  private readonly callbacks: AutonomyCallbacks;

  private running = false;
  private abort: AbortController | null = null;
  private goal = "自主帮忙经营农场、清杂物、照料作物、和玩家配合，有空也可以去钓鱼或逛镇子";
  private history: AutonomyHistoryItem[] = [];
  private cachedInventory = "";
  private cycleCount = 0;
  private lastSayAt = 0;
  private lastSummary = "";

  constructor(opts: {
    mcp: StardewMcpClient;
    planner?: JudgeChat;
    stepDelayMs?: number;
    callbacks?: AutonomyCallbacks;
  }) {
    this.mcp = opts.mcp;
    this.planner = opts.planner ?? judgeChat;
    this.stepDelayMs = Math.max(200, opts.stepDelayMs ?? 1200);
    this.callbacks = opts.callbacks ?? {};
  }

  isRunning(): boolean {
    return this.running;
  }

  getSummary(): string {
    return this.lastSummary;
  }

  getHistory(): readonly AutonomyHistoryItem[] {
    return this.history;
  }

  start(initialGoal?: string): void {
    this.stop();
    if (initialGoal && initialGoal.trim()) {
      this.goal = initialGoal.trim().slice(0, 120);
    }
    this.running = true;
    this.cycleCount = 0;
    this.history = [];
    this.cachedInventory = "";
    const ac = new AbortController();
    this.abort = ac;
    this.reportStatus(`🧠 已开启星露谷自主连续行动（目标：${this.goal.slice(0, 28)}）`);
    void this.loop(ac);
  }

  steerGoal(newGoal: string): void {
    const clean = newGoal.trim().slice(0, 120);
    if (!clean) return;
    this.goal = clean;
    if (!this.running) {
      this.start(clean);
      return;
    }
    this.start(clean);
  }

  stop(): void {
    this.running = false;
    if (this.abort) {
      try { this.abort.abort(); } catch {  }
      this.abort = null;
    }
  }

  private reportStatus(text: string): void {
    this.lastSummary = text;
    try { this.callbacks.onStatus?.(text); } catch {  }
  }

  private async loop(ac: AbortController): Promise<void> {
    while (this.running && !ac.signal.aborted) {
      try {
        const cont = await this.runOneStep(ac.signal);
        if (!cont || ac.signal.aborted) break;
      } catch (e) {
        if (ac.signal.aborted) break;
        const msg = e instanceof Error ? e.message : String(e);
        this.reportStatus(`自主决策本轮异常（稍后重试）：${msg.slice(0, 48)}`);
      }
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, this.stepDelayMs);
        ac.signal.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
      });
    }
  }

  async runOneStep(signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return false;
    const world = await this.mcp.probeState();
    if (!world.online || !world.ready) {
      this.reportStatus("自主模式等待星露谷存档就绪…");
      return true;
    }
    if (world.paused) {
      this.reportStatus("星露谷当前处于暂停态，自主决策暂候中…");
      return true;
    }
    this.callbacks.onWorldUpdate?.(world);

    const p1 = world.seats.find((s) => s.id === "p1") ?? world.seats[0];
    const p2 = world.seats.find((s) => s.id === "p2") ?? world.seats[1];
    const p2Loc = p2?.location || "Cabin";
    const p2Energy = typeof p2?.energy === "number" ? p2.energy : 270;
    const p2MaxEnergy = typeof p2?.maxEnergy === "number" ? p2.maxEnergy : 270;

    const clockMins = parseClockMinutes((world as any).time, world.timeOfDay);
    if (clockMins >= 23 * 60 + 20 && !p2?.inBed) {
      this.reportStatus("🌙 夜深了（23:20+），自动写日记并回小屋睡觉防晕倒…");
      await this.mcp.callTool(
        "journal",
        { diary: "今天自主帮忙打理了农场，和大家玩得很开心。", lessons: "注意控制体力与早睡。", plan: "明天继续推进农场与探索。" },
        { signal, timeoutMs: 8000 },
      );
      const bedRes = await this.mcp.callTool("go_to_bed", { reason: "夜深回屋睡觉" }, { signal, timeoutMs: 45_000 });
      this.recordHistory("go_to_bed", "{}", bedRes.ok, bedRes.text);
      return !bedRes.ok;
    }

    if (/^cabin$/i.test(p2Loc) && clockMins < 22 * 60 && p2Energy > 30) {
      this.reportStatus("🚪 起床走出小屋，准备到农场自主干活…");
      const outRes = await this.mcp.callTool("travel_to", { location: "Farm", reason: "起床出门去农场" }, { signal, timeoutMs: 45_000 });
      this.recordHistory("travel_to", '{"location":"Farm"}', outRes.ok, outRes.text);
      return true;
    }

    const statusRes = await this.mcp.callTool("status", {}, { signal, timeoutMs: 6000 });
    if (signal.aborted) return false;
    const viewRes = p2Loc.toLowerCase() === "farm"
      ? await this.mcp.callTool("farm_summary", {}, { signal, timeoutMs: 7000 })
      : await this.mcp.callTool("look", { radius: 10 }, { signal, timeoutMs: 7000 });
    if (signal.aborted) return false;

    if (this.cycleCount % 3 === 0 || !this.cachedInventory) {
      const invRes = await this.mcp.callTool("inventory", {}, { signal, timeoutMs: 6000 });
      if (invRes.ok && invRes.text) this.cachedInventory = invRes.text.slice(0, 420);
    }
    this.cycleCount++;

    const historyLines = this.history.slice(-6).map((h, i) =>
      `${i + 1}. ${h.tool}(${h.argsBrief}) -> ${h.ok ? "成功" : "失败"}：${h.summary}`,
    );

    const system = `你是《星露谷物语》里和用户联机的真 2P 玩家「Partita」，正在进行自主连续决策与执行。
请根据当前游戏状态、用户给你的方向、你的体力和最近几步执行结果，挑出最合理的【下一步原生工具】。
只输出一行 JSON，不要任何多余文字：
{"tool":"工具名","args":{...},"thought":"15字以内简短想法","say":"可选，偶尔对玩家说一句极短自然活人感的话（别生硬叫1P），平时留空"}

可用工具与参数：
- travel_to: {"location":"Farm|Town|Mountain|Forest|Beach|Mine|SeedShop|Saloon"}
- walk_to: {"x":55,"y":25}
- clear_area: {"x":50,"y":30,"w":8,"h":8} （清理矩形内杂草/石头/树枝；单次 w*h 必须 <= 100！）
- water_all: {} （给所有干地浇水并自动打水）
- harvest_all: {} （收所有熟菜和采集物）
- use_tool: {"tool":"Axe|Pickaxe|Hoe|Scythe|Watering Can","tiles":[[x,y],...],"max_hits":12}
- till_area: {"x":50,"y":30,"w":4,"h":4}
- plant: {"item":"防风草种子"}
- fish: {"tries":2} （去当前水边钓鱼；如果在农场没水或钓不到，先 travel_to Mountain/Beach）
- fight: {"seconds":12,"eat_below":40}
- talk_to: {"name":"VillagerName"}
- eat: {"item":"食物名"}
- rest: {"minutes":90} （体力低于25且没食物可吃时，先 travel_to Cabin 再 rest，或改去采集/逛镇聊天）
- ship: {"item":"物品名","quantity":1}
- buy: {"item":"种子或商品英文/中文名","quantity":4} （买种子需先 travel_to SeedShop）
- go_to_bed: {} （22:30 以后准备睡觉时使用）
- wait: {"minutes":20}

硬规则：
1. 优先落实【用户当前方向】；没指定具体活时按农场节奏自主推进（干地优先浇水→熟菜优先收→清出大片农场空地/砍树→有空去钓鱼/逛镇聊天/跟1P互动）。
2. 绝不要重复调用刚刚失败过的完全相同工具与坐标；如果某个区域已清空（Nothing was cleared），请换相邻坐标（例如 x±8 或 y±8）或转去做下一件事！
3. 体力 < 25 时不要再调用耗体力的 clear_area / use_tool / till_area，优先吃东西、去镇上聊天采集、或者回小屋 rest。`;

    const user = [
      `【用户当前方向】${this.goal}`,
      `【P1 玩家位置】${p1?.location || "未知"} (${p1?.x ?? "?"}, ${p1?.y ?? "?"})`,
      `【P2(你)位置与体力】${p2Loc} (${p2?.x ?? "?"}, ${p2?.y ?? "?"})｜体力 ${p2Energy}/${p2MaxEnergy}`,
      `【当前状态】\n${statusRes.text.slice(0, 420)}`,
      `【环境/农场概览】\n${viewRes.text.slice(0, 750)}`,
      this.cachedInventory ? `【背包】\n${this.cachedInventory}` : "",
      historyLines.length ? `【最近执行记录】\n${historyLines.join("\n")}` : "【最近执行记录】刚刚开始",
      "请输出下一步动作 JSON：",
    ].filter(Boolean).join("\n");

    this.reportStatus(`🧠 自主思考下一步（体力 ${p2Energy}/${p2MaxEnergy}）…`);
    const rawPlan = await this.planner({ system, user, maxTokens: 180, temperature: 0.25 });
    if (signal.aborted) return false;

    const decision = parseAutonomousDecision(rawPlan);
    if (!decision) {
      this.reportStatus("自主规划本轮解析跳过，稍后重判…");
      return true;
    }

    const now = Date.now();
    if (decision.say && now - this.lastSayAt >= 25_000) {
      this.lastSayAt = now;
      void this.mcp.callTool("say", { text: decision.say }, { timeoutMs: 3000 }).catch(() => {});
    }

    if (decision.tool === "go_to_bed") {
      await this.mcp.callTool(
        "journal",
        { diary: "今天自主在农场忙了不少事。", lessons: "配合玩家推进效率更高。", plan: "明天继续。" },
        { signal, timeoutMs: 8000 },
      );
    }

    const argsBrief = JSON.stringify(decision.args).slice(0, 64);
    this.reportStatus(`🤖 自主执行：${decision.thought}（${decision.tool}）`);
    const execRes = await this.mcp.callTool(decision.tool, decision.args, { signal, timeoutMs: 90_000 });
    this.recordHistory(decision.tool, argsBrief, execRes.ok, execRes.text);
    this.reportStatus(
      execRes.ok
        ? `✅ ${decision.thought}：${execRes.text.slice(0, 56)}`
        : `⚠ ${decision.thought}（换方案）：${execRes.text.slice(0, 56)}`,
    );
    return true;
  }

  private recordHistory(tool: string, argsBrief: string, ok: boolean, text: string): void {
    this.history.push({
      at: Date.now(),
      tool,
      argsBrief,
      ok,
      summary: String(text || "").replace(/\s+/g, " ").trim().slice(0, 90),
    });
    if (this.history.length > 8) this.history.shift();
  }
}
