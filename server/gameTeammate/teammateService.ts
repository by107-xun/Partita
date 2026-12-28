import type http from "node:http";
import { onPrivacyChange, privacyOn } from "../privacy";
import { broadcast } from "../ws/hub";
import { MinecraftMineflayerAdapter } from "./adapters/minecraftAdapter";
import { StardewSmapiAdapter, type StardewModTickPayload } from "./adapters/stardewAdapter";
import { GameTeammateBrainLoop, buildGameSessionRecap } from "./brainLoop";
import { probeTeammateEnvironment, resolveGameAiSolution, type GameAiSolution } from "./gameDetector";
import {
  discoverExternalGameSolution,
  provisionMinecraftPlugin,
  provisionStardewGame,
} from "./gameProvisioner";
import { StardewMcpClient } from "./stardewMcpClient";
import { parseFastInGameTacticalOrder, parseInGameTacticalOrder } from "./voiceOrders";
import type {
  GameTeammateAdapter,
  TacticalOrder,
  TeammateAdapterId,
  TeammateEnvStatus,
  TeammateRuntimeState,
} from "./types";

class GameTeammateService {
  private readonly stardew = new StardewSmapiAdapter({ mcpClient: new StardewMcpClient() });
  private readonly minecraft = new MinecraftMineflayerAdapter();
  private readonly loop: GameTeammateBrainLoop;
  private readonly sseClients = new Set<http.ServerResponse>();
  private preparingJob = false;

  constructor() {
    this.loop = new GameTeammateBrainLoop({
      onStateChange: (st) => this.pushState(st),
      onVoiceReaction: (line) => {
        broadcast({ type: "idle_thought", payload: { text: `🎮 ${line}`, emotion: "happy" } });
      },
    });
    onPrivacyChange((on) => {
      if (on && this.loop.isActive()) {
        console.log("[游戏队友] 隐私模式开启 → 立即退出联机队友");
        void this.stop();
      }
    });
  }

  getState(): TeammateRuntimeState {
    return this.loop.getState();
  }

  isActive(): boolean {
    return this.loop.isActive();
  }

  getEnvironment(force = false): TeammateEnvStatus {
    return probeTeammateEnvironment(force);
  }

  resolveSolution(gameId: string, gameName = ""): GameAiSolution {
    return resolveGameAiSolution(gameId, gameName, this.getEnvironment(false));
  }

  getLiveChatContext(): string {
    const st = this.loop.getState();
    if (!this.loop.isActive()) return "";
    if (st.state === "preparing") {
      return `【正在准备联机游戏】${st.gameName}｜进度：${st.prepareStage || "准备中"}`;
    }
    const obs = st.lastObservation;
    const parts = [
      `游戏：${st.gameName}`,
      st.connected ? "已连入存档" : "等待进存档/局域网开放",
      obs?.location ? `位置：${obs.location}` : "",
      obs?.timeText ? `游戏时间：${obs.timeText}` : "",
      st.currentOrder ? `当前分工：${st.currentOrder.label}` : "",
      st.lastCommandSummary ? `刚刚在做：${st.lastCommandSummary.slice(0, 48)}` : "",
    ].filter(Boolean);
    return `【当前正陪用户联机中】${parts.join("｜")}`;
  }

  attachSse(req: http.IncomingMessage, res: http.ServerResponse): void {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "Access-Control-Allow-Origin": "*",
    });
    res.write(`data: ${JSON.stringify(this.loop.getState())}\n\n`);
    this.sseClients.add(res);
    req.on("close", () => this.sseClients.delete(res));
  }

  private pushState(st: TeammateRuntimeState): void {
    const line = `data: ${JSON.stringify(st)}\n\n`;
    for (const res of this.sseClients) {
      try { res.write(line); } catch { this.sseClients.delete(res); }
    }
  }

  private pickAdapter(id: TeammateAdapterId): GameTeammateAdapter {
    return id === "minecraft_mineflayer" ? this.minecraft : this.stardew;
  }

  async start(params: {
    gameId: string;
    gameName: string;
    adapterId?: TeammateAdapterId | "auto";
    autoLaunch?: boolean;
    host?: string;
    port?: number;
    username?: string;
    initialOrder?: TacticalOrder;
  }): Promise<{
    ok: boolean;
    preparing?: boolean;
    detail: string;
    state: TeammateRuntimeState;
    solution?: GameAiSolution;
  }> {
    if (privacyOn()) {
      return { ok: false, detail: "当前处于隐私模式，已禁止启动联机游戏队友", state: this.loop.getState() };
    }
    const solution = this.resolveSolution(params.gameId, params.gameName);

    if (solution.status === "needs_discovery") {
      if (this.preparingJob) {
        return { ok: true, preparing: true, detail: "我已经在准备另一个游戏的能力啦，稍等一会就好~", state: this.loop.getState(), solution };
      }
      this.preparingJob = true;
      const st = this.loop.setPreparing({
        gameId: solution.gameId,
        gameName: solution.gameName,
        stage: `正在为「${solution.gameName}」检索开源 AI 队友操作能力…`,
        progress: 10,
      });
      void discoverExternalGameSolution({
        gameId: solution.gameId,
        gameName: solution.gameName,
        onProgress: (p) => {
          this.loop.setPreparing({ gameId: solution.gameId, gameName: solution.gameName, stage: p.stage, progress: p.progress });
        },
      }).then((res) => {
        this.loop.setPrepareError(solution.gameId, solution.gameName, res.detail);
        broadcast({ type: "idle_thought", payload: { text: `🎮 ${res.detail}`, emotion: "curious" } });
      }).finally(() => {
        this.preparingJob = false;
      });
      return {
        ok: true,
        preparing: true,
        detail: `好嘞！我开始准备「${solution.gameName}」啦，先帮你查一下有没有成熟的开源 AI 操作接口，查到马上告诉你~`,
        state: st,
        solution,
      };
    }

    if (solution.gameId === "minecraft" && solution.status === "needs_install") {
      if (this.preparingJob) {
        return { ok: true, preparing: true, detail: "正在后台安装 Minecraft 联机能力包，马上就好~", state: this.loop.getState(), solution };
      }
      this.preparingJob = true;
      const st = this.loop.setPreparing({
        gameId: "minecraft",
        gameName: "我的世界",
        stage: "正在自动准备并安装 Minecraft Mineflayer 联机能力…",
        progress: 10,
      });
      void provisionMinecraftPlugin({
        autoLaunch: params.autoLaunch !== false,
        onProgress: (p) => {
          this.loop.setPreparing({ gameId: "minecraft", gameName: "我的世界", stage: p.stage, progress: p.progress });
        },
      }).then(async (prov) => {
        if (!prov.ok) {
          this.loop.setPrepareError("minecraft", "我的世界", prov.detail);
          broadcast({ type: "idle_thought", payload: { text: `🎮 ${prov.detail}`, emotion: "sad" } });
          return;
        }
        const startRes = await this.loop.start({
          adapter: this.minecraft,
          gameId: "minecraft",
          gameName: "我的世界",
          host: params.host,
          port: params.port,
          username: params.username,
          initialOrder: params.initialOrder,
        });
        const readyMsg = startRes.ok
          ? `MC 准备好了！${prov.detail}，一起来玩吧！`
          : `MC 能力装好啦，但启动监听时遇到一点问题：${startRes.detail}`;
        broadcast({ type: "idle_thought", payload: { text: `🎮 ${readyMsg}`, emotion: "happy" } });
      }).finally(() => {
        this.preparingJob = false;
      });
      return {
        ok: true,
        preparing: true,
        detail: "好嘞，我开始准备 MC 啦！正在自动找到并安装 Mineflayer 操作能力，装好拉起 MC 就立刻叫你一起来玩~",
        state: st,
        solution,
      };
    }

    if (solution.gameId === "stardew_valley" && solution.status === "needs_install") {
      return {
        ok: false,
        detail: solution.reason,
        state: this.loop.getState(),
        solution,
      };
    }

    const chosenAdapterId: TeammateAdapterId =
      !params.adapterId || params.adapterId === "auto"
        ? (solution.adapterId ?? "stardew_smapi")
        : params.adapterId;
    const adapter = this.pickAdapter(chosenAdapterId);

    let launchNote = "";
    if (params.autoLaunch !== false) {
      if (chosenAdapterId === "stardew_smapi") {
        const prov = await provisionStardewGame({ autoLaunch: true });
        launchNote = prov.launchNote;
      } else if (chosenAdapterId === "minecraft_mineflayer") {
        const prov = await provisionMinecraftPlugin({ autoLaunch: true });
        launchNote = prov.launchNote;
      }
    }

    const res = await this.loop.start({
      adapter,
      gameId: solution.gameId,
      gameName: solution.gameName,
      host: params.host,
      port: params.port,
      username: params.username,
      initialOrder: params.initialOrder,
    });
    if (res.ok) {
      const notes = [launchNote, res.detail].filter(Boolean).join("；");
      console.log(`[游戏队友] 已启动「${solution.gameName}」（${adapter.name}）｜${notes}`);
      return { ...res, preparing: false, detail: notes, solution };
    }
    return { ...res, preparing: false, solution };
  }

  pause(): { ok: boolean; detail: string; state: TeammateRuntimeState } {
    if (!this.loop.isActive()) {
      return { ok: false, detail: "当前没有开启游戏队友模式", state: this.loop.getState() };
    }
    const st = this.loop.pause();
    return { ok: true, detail: "已暂停游戏队友操作，等你说继续再动", state: st };
  }

  resume(): { ok: boolean; detail: string; state: TeammateRuntimeState } {
    if (this.loop.getState().state !== "paused") {
      return { ok: false, detail: "当前不在暂停态", state: this.loop.getState() };
    }
    const st = this.loop.resume();
    return { ok: true, detail: `已恢复游戏队友操作（${st.currentOrder?.label ?? "自主配合行动"}）`, state: st };
  }

  async stop(): Promise<{ ok: boolean; detail: string; state: TeammateRuntimeState }> {
    const prev = this.loop.getState();
    const st = await this.loop.stop();
    const recap = buildGameSessionRecap(prev);
    if (recap) {
      broadcast({
        type: "idle_thought",
        payload: {
          text: recap.body,
          emotion: "happy",
          rich: { kind: "brief", badge: "联机收工", title: recap.title, body: recap.body, stayMs: 9000 },
        },
      });
    }
    console.log("[游戏队友] 已退出联机队友模式并释放控制");
    return { ok: true, detail: recap ? recap.body : "已退出游戏队友模式", state: st };
  }

  setOrder(order: TacticalOrder): { ok: boolean; detail: string; state: TeammateRuntimeState } {
    if (!this.loop.isActive()) {
      return { ok: false, detail: "请先开启游戏队友模式再下达分工口令", state: this.loop.getState() };
    }
    const st = this.loop.setOrder(order);
    console.log(`[游戏队友] 战术切换 → ${order.label}`);
    return { ok: true, detail: `收到！立刻切到「${order.label}」`, state: st };
  }

  tryVoiceOrder(raw: string): { ok: boolean; detail: string; state: TeammateRuntimeState } | null {
    if (!this.loop.isActive()) return null;
    const order = parseInGameTacticalOrder(raw);
    if (!order) return null;
    return this.setOrder(order);
  }

  handleStardewModTick(payload: StardewModTickPayload) {
    const cur = this.loop.getState();
    const order = cur.state === "playing" && cur.adapterId === "stardew_smapi" ? cur.currentOrder : null;
    return this.stardew.ingestModTick(payload, order);
  }
}

export const gameTeammate = new GameTeammateService();

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, any>> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (c: Buffer) => {
      total += c.length;
      if (total <= 128 * 1024) chunks.push(c);
    });
    req.on("end", () => {
      try {
        const txt = Buffer.concat(chunks).toString("utf8").trim();
        resolve(txt ? (JSON.parse(txt) as Record<string, any>) : {});
      } catch {
        resolve({});
      }
    });
    req.on("error", () => resolve({}));
  });
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  });
  res.end(JSON.stringify(body));
}

export async function handleGameTeammateHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<boolean> {
  const rawUrl = req.url || "";
  if (!rawUrl.startsWith("/api/game-teammate/")) return false;

  if (req.method === "OPTIONS") {
    sendJson(res, 204, {});
    return true;
  }

  const pathname = rawUrl.split("?")[0];

  if (req.method === "GET" && pathname === "/api/game-teammate/stream") {
    gameTeammate.attachSse(req, res);
    return true;
  }
  if (req.method === "GET" && pathname === "/api/game-teammate/state") {
    sendJson(res, 200, { ok: true, state: gameTeammate.getState() });
    return true;
  }
  if (req.method === "GET" && pathname === "/api/game-teammate/env") {
    const force = rawUrl.includes("force=1");
    sendJson(res, 200, { ok: true, env: gameTeammate.getEnvironment(force) });
    return true;
  }
  if (req.method === "GET" && pathname === "/api/game-teammate/solution") {
    const q = new URL(rawUrl, "http://127.0.0.1").searchParams;
    const gameId = String(q.get("gameId") || "").trim();
    const gameName = String(q.get("gameName") || "").trim();
    sendJson(res, 200, { ok: true, solution: gameTeammate.resolveSolution(gameId, gameName) });
    return true;
  }
  if (req.method === "POST" && (pathname === "/api/game-teammate/start" || pathname === "/api/game-teammate/prepare")) {
    const body = await readJsonBody(req);
    const rawAdapter = String(body.adapterId || "auto").trim();
    const adapterId: TeammateAdapterId | "auto" =
      rawAdapter === "stardew_smapi" || rawAdapter === "minecraft_mineflayer" ? rawAdapter : "auto";
    const gameId = String(body.gameId || (adapterId === "minecraft_mineflayer" ? "minecraft" : "stardew_valley")).trim();
    const gameName = String(body.gameName || (gameId === "minecraft" ? "我的世界" : gameId === "stardew_valley" ? "星露谷物语" : gameId)).trim().slice(0, 40);
    const autoLaunch = body.autoLaunch !== false;
    const host = typeof body.host === "string" && body.host.trim() ? body.host.trim() : undefined;
    const port = typeof body.port === "number" && Number.isInteger(body.port) ? body.port : undefined;
    const username = typeof body.username === "string" && body.username.trim() ? body.username.trim().slice(0, 24) : undefined;
    const r = await gameTeammate.start({ gameId, gameName, adapterId, autoLaunch, host, port, username });
    sendJson(res, r.ok ? 200 : 400, r);
    return true;
  }
  if (req.method === "POST" && pathname === "/api/game-teammate/discover") {
    const body = await readJsonBody(req);
    const gameName = String(body.gameName || "").trim().slice(0, 40);
    if (!gameName) {
      sendJson(res, 400, { ok: false, detail: "请提供要检索接入的游戏名称" });
      return true;
    }
    const r = await gameTeammate.start({ gameId: "", gameName, autoLaunch: false });
    sendJson(res, 200, r);
    return true;
  }
  if (req.method === "POST" && pathname === "/api/game-teammate/order") {
    const body = await readJsonBody(req);
    const rawText = String(body.text || "").trim();
    if (rawText) {
      const parsed = parseFastInGameTacticalOrder(rawText);
      const r = gameTeammate.setOrder(
        parsed ?? { kind: "auto_play", label: rawText.slice(0, 18), note: rawText.slice(0, 120), issuedAt: Date.now(), issuedBy: "ui" },
      );
      sendJson(res, r.ok ? 200 : 400, r);
      return true;
    }
    const kind = String(body.kind || "auto_play") as TacticalOrder["kind"];
    const label = String(body.label || kind).slice(0, 24);
    const direction = body.direction === "up" || body.direction === "down" || body.direction === "left" || body.direction === "right"
      ? body.direction
      : undefined;
    const r = gameTeammate.setOrder({ kind, label, ...(direction ? { direction } : {}), issuedAt: Date.now(), issuedBy: "ui" });
    sendJson(res, r.ok ? 200 : 400, r);
    return true;
  }
  if (req.method === "POST" && pathname === "/api/game-teammate/pause") {
    const r = gameTeammate.pause();
    sendJson(res, r.ok ? 200 : 400, r);
    return true;
  }
  if (req.method === "POST" && pathname === "/api/game-teammate/resume") {
    const r = gameTeammate.resume();
    sendJson(res, r.ok ? 200 : 400, r);
    return true;
  }
  if (req.method === "POST" && pathname === "/api/game-teammate/stop") {
    const r = await gameTeammate.stop();
    sendJson(res, 200, r);
    return true;
  }
  if (req.method === "POST" && pathname === "/api/game-teammate/stardew/tick") {
    const body = await readJsonBody(req);
    const r = gameTeammate.handleStardewModTick(body as StardewModTickPayload);
    sendJson(res, 200, r);
    return true;
  }

  sendJson(res, 404, { ok: false, error: "not_found" });
  return true;
}
