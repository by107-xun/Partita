import fs from "node:fs";
import type http from "node:http";
import { dataPath } from "../paths";

export type GameSpectateMode = "quiet" | "companion" | "coach";

export interface GameCatalogEntry {
  id: string;
  name: string;
  genre: string;
  matchRe: RegExp;
  coPlayTier: "L1_spectate" | "L2_agent_bridge" | "VR_osc";
  companionStyle: string;
  whyGreatForPet: string;
}

export const GAME_CATALOG: readonly GameCatalogEntry[] = [
  {
    id: "minecraft",
    name: "Minecraft（我的世界）",
    genre: "沙盒生存 / 联机共玩",
    matchRe: /minecraft|javaw.*minecraft|hmcl|pcl2|lunar/i,
    coPlayTier: "L2_agent_bridge",
    companionStyle: "像一起联机的搭子：帮你盯天黑、规划盖房与探矿",
    whyGreatForPet: "最适合 L2 深度接入：开源 Mineflayer 协议成熟，Partita 可直接化身队友一起撸树建家聊语音",
  },
  {
    id: "balatro",
    name: "Balatro（小丑牌）",
    genre: "肉鸽卡牌 / 构筑",
    matchRe: /balatro|小丑牌/i,
    coPlayTier: "L1_spectate",
    companionStyle: "算倍率、起哄赌牌、帮你看清小丑牌协同和 Boss 盲注坑",
    whyGreatForPet: "回合制零操作延迟压力，最适合测试视觉识屏 + 实时策略吐槽",
  },
  {
    id: "slay_the_spire",
    name: "Slay the Spire（杀戮尖塔）",
    genre: "肉鸽卡牌 / 策略",
    matchRe: /slay\s*the\s*spire|杀戮尖塔/i,
    coPlayTier: "L1_spectate",
    companionStyle: "帮你算斩杀、提醒别忘吃药水和遗物触发计数",
    whyGreatForPet: "界面文字清晰、决策密集，L1 战术搭档模式体验极佳",
  },
  {
    id: "stardew",
    name: "Stardew Valley（星露谷物语）",
    genre: "种田经营 / 治愈陪伴",
    matchRe: /stardew|星露谷/i,
    coPlayTier: "L1_spectate",
    companionStyle: "温柔闲聊、记着换季作物日期、村民生日和社区中心献祭清单",
    whyGreatForPet: "慢节奏、长陪伴，非常适合测试桌宠日常聊天与虚拟生活联动",
  },
  {
    id: "vrchat",
    name: "VRChat（PC 桌面/VR 双模）",
    genre: "社交空间 / 3D 具身",
    matchRe: /vrchat/i,
    coPlayTier: "VR_osc",
    companionStyle: "通过本地 OSC 9000/9001 端口直接驱动角色表情、动作与头顶对话框",
    whyGreatForPet: "免费、无头显也能 PC 桌面版直跑，是验证 VR 具身桥接的最佳沙盒",
  },
  {
    id: "competitive",
    name: "MOBA / 战术射击（LOL / Valorant / CS2 等）",
    genre: "高强度竞技",
    matchRe: /league of legends|valorant|cs2|csgo|dota2|overwatch|naraka|apex/i,
    coPlayTier: "L1_spectate",
    companionStyle: "团战静音不干扰，局间/阵亡间隙短句捧场或轻吐槽",
    whyGreatForPet: "检验高节奏下的打扰抑制与赛后复盘陪伴感",
  },
];

export interface DetectedGameInfo {
  id: string;
  name: string;
  genre: string;
  coPlayTier: GameCatalogEntry["coPlayTier"];
  companionStyle: string;
}

export function identifyGameFromWindow(processName: string, windowTitle: string): DetectedGameInfo | null {
  const blob = `${processName} ${windowTitle}`.trim();
  if (!blob) return null;
  for (const g of GAME_CATALOG) {
    if (g.matchRe.test(blob)) {
      return {
        id: g.id,
        name: g.name,
        genre: g.genre,
        coPlayTier: g.coPlayTier,
        companionStyle: g.companionStyle,
      };
    }
  }
  return null;
}

export const GOMOKU_SIZE = 9;
export type CellVal = 0 | 1 | 2;

export interface GomokuState {
  board: CellVal[][];
  winner: 0 | 1 | 2 | 3;
  moves: number;
  lastOwnerMove: { row: number; col: number } | null;
  lastPetMove: { row: number; col: number } | null;
  petLine: string;
}

function emptyBoard(): CellVal[][] {
  return Array.from({ length: GOMOKU_SIZE }, () => Array<CellVal>(GOMOKU_SIZE).fill(0));
}

export function checkGomokuWin(board: readonly (readonly CellVal[])[], r: number, c: number, who: 1 | 2): boolean {
  const dirs: ReadonlyArray<[number, number]> = [[1, 0], [0, 1], [1, 1], [1, -1]];
  for (const [dr, dc] of dirs) {
    let count = 1;
    for (const sign of [1, -1]) {
      let nr = r + dr * sign;
      let nc = c + dc * sign;
      while (nr >= 0 && nr < GOMOKU_SIZE && nc >= 0 && nc < GOMOKU_SIZE && board[nr][nc] === who) {
        count++;
        nr += dr * sign;
        nc += dc * sign;
      }
    }
    if (count >= 5) return true;
  }
  return false;
}

function lineScore(board: readonly (readonly CellVal[])[], r: number, c: number, who: 1 | 2): number {
  const dirs: ReadonlyArray<[number, number]> = [[1, 0], [0, 1], [1, 1], [1, -1]];
  let total = 0;
  for (const [dr, dc] of dirs) {
    let len = 1;
    let openEnds = 0;
    for (const sign of [1, -1]) {
      let nr = r + dr * sign;
      let nc = c + dc * sign;
      while (nr >= 0 && nr < GOMOKU_SIZE && nc >= 0 && nc < GOMOKU_SIZE && board[nr][nc] === who) {
        len++;
        nr += dr * sign;
        nc += dc * sign;
      }
      if (nr >= 0 && nr < GOMOKU_SIZE && nc >= 0 && nc < GOMOKU_SIZE && board[nr][nc] === 0) openEnds++;
    }
    if (len >= 5) total += 100_000;
    else if (len === 4 && openEnds === 2) total += 12_000;
    else if (len === 4 && openEnds === 1) total += 3_000;
    else if (len === 3 && openEnds === 2) total += 1_500;
    else if (len === 3 && openEnds === 1) total += 250;
    else if (len === 2 && openEnds === 2) total += 120;
    else if (len === 2) total += 30;
  }
  return total;
}

export function pickPetGomokuMove(board: readonly (readonly CellVal[])[]): { row: number; col: number } | null {
  let best: { row: number; col: number; score: number } | null = null;
  const center = (GOMOKU_SIZE - 1) / 2;
  for (let r = 0; r < GOMOKU_SIZE; r++) {
    for (let c = 0; c < GOMOKU_SIZE; c++) {
      if (board[r][c] !== 0) continue;
      const atk = lineScore(board, r, c, 2);
      const def = lineScore(board, r, c, 1);
      const centerBonus = 10 - (Math.abs(r - center) + Math.abs(c - center));
      const score = atk * 1.08 + def + centerBonus;
      if (!best || score > best.score) best = { row: r, col: c, score };
    }
  }
  return best ? { row: best.row, col: best.col } : null;
}

interface CompanionConfig {
  mode: GameSpectateMode;
  mineflayerWsUrl: string;
}

let cfgOverride: string | null = null;
let cfgCache: CompanionConfig | null = null;
let currentGame: DetectedGameInfo | null = null;
let gameSessionStartedAt = 0;
let gomoku: GomokuState = {
  board: emptyBoard(),
  winner: 0,
  moves: 0,
  lastOwnerMove: null,
  lastPetMove: null,
  petLine: "来一局 9×9 五子棋吧，你执黑先手！",
};

export function _setGameCompanionConfigFileForTest(p: string | null): void {
  cfgOverride = p;
  cfgCache = null;
}

function cfgPath(): string {
  return cfgOverride ?? dataPath("game-companion.json");
}

function loadCfg(): CompanionConfig {
  if (cfgCache) return cfgCache;
  try {
    const j = JSON.parse(fs.readFileSync(cfgPath(), "utf8")) as Partial<CompanionConfig>;
    const m = j.mode === "companion" || j.mode === "coach" ? j.mode : "quiet";
    cfgCache = {
      mode: m,
      mineflayerWsUrl: typeof j.mineflayerWsUrl === "string" && j.mineflayerWsUrl.trim()
        ? j.mineflayerWsUrl.trim()
        : "ws://127.0.0.1:18770",
    };
  } catch {
    cfgCache = { mode: "quiet", mineflayerWsUrl: "ws://127.0.0.1:18770" };
  }
  return cfgCache;
}

function saveCfg(): void {
  if (!cfgCache) return;
  try {
    fs.writeFileSync(cfgPath(), JSON.stringify(cfgCache, null, 2), "utf8");
  } catch {  }
}

export function getGameSpectateMode(): GameSpectateMode {
  return loadCfg().mode;
}

export function setGameSpectateMode(mode: GameSpectateMode): CompanionConfig {
  const c = loadCfg();
  c.mode = mode;
  saveCfg();
  return c;
}

export function noteForegroundGameWindow(processName: string, windowTitle: string, now = Date.now()): DetectedGameInfo | null {
  const hit = identifyGameFromWindow(processName, windowTitle);
  if (hit && (!currentGame || currentGame.id !== hit.id)) {
    currentGame = hit;
    gameSessionStartedAt = now;
  } else if (!hit) {
    currentGame = null;
    gameSessionStartedAt = 0;
  }
  return currentGame;
}

export function resetGomoku(): GomokuState {
  gomoku = {
    board: emptyBoard(),
    winner: 0,
    moves: 0,
    lastOwnerMove: null,
    lastPetMove: null,
    petLine: "新开一盘啦，你执黑先手，我可不会放水哦～",
  };
  return gomoku;
}

export function playGomokuMove(row: number, col: number): { ok: boolean; error?: string; state: GomokuState } {
  if (gomoku.winner !== 0) {
    return { ok: false, error: "这盘已经分出胜负了，点「新开一盘」再来", state: gomoku };
  }
  if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row >= GOMOKU_SIZE || col < 0 || col >= GOMOKU_SIZE) {
    return { ok: false, error: "落子坐标越界", state: gomoku };
  }
  if (gomoku.board[row][col] !== 0) {
    return { ok: false, error: "这格已经有棋子了", state: gomoku };
  }

  gomoku.board[row][col] = 1;
  gomoku.moves++;
  gomoku.lastOwnerMove = { row, col };

  if (checkGomokuWin(gomoku.board, row, col, 1)) {
    gomoku.winner = 1;
    gomoku.petLine = "呜哇被你连成五子了！这手布局太狠了，再来一盘？";
    return { ok: true, state: gomoku };
  }

  const pet = pickPetGomokuMove(gomoku.board);
  if (!pet) {
    gomoku.winner = 3;
    gomoku.petLine = "棋盘下满打平啦，旗鼓相当！";
    return { ok: true, state: gomoku };
  }

  const defThreat = lineScore(gomoku.board, pet.row, pet.col, 1);
  gomoku.board[pet.row][pet.col] = 2;
  gomoku.moves++;
  gomoku.lastPetMove = pet;

  if (checkGomokuWin(gomoku.board, pet.row, pet.col, 2)) {
    gomoku.winner = 2;
    gomoku.petLine = "嘿嘿，我赢啦！五子连珠，不服可以立刻再来一局～";
  } else if (defThreat >= 1500) {
    gomoku.petLine = "差点被你得手！先在这里卡你一手。";
  } else {
    const lines = [
      "这步下在这里，看你怎么拆～",
      "嗯哼，我跟一手。",
      "稳住中路，慢慢围你。",
      "你这手有点东西，我也认真了。",
    ];
    gomoku.petLine = lines[gomoku.moves % lines.length];
  }
  return { ok: true, state: gomoku };
}

export function getGameCompanionSnapshot() {
  const cfg = loadCfg();
  return {
    ok: true,
    mode: cfg.mode,
    mineflayerWsUrl: cfg.mineflayerWsUrl,
    currentGame,
    sessionMinutes: currentGame && gameSessionStartedAt ? Math.max(0, Math.round((Date.now() - gameSessionStartedAt) / 60_000)) : 0,
    catalog: GAME_CATALOG.map((g) => ({
      id: g.id,
      name: g.name,
      genre: g.genre,
      coPlayTier: g.coPlayTier,
      companionStyle: g.companionStyle,
      whyGreatForPet: g.whyGreatForPet,
    })),
    gomoku,
  };
}

function readJsonBody(req: http.IncomingMessage, maxBytes = 64 * 1024): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (c: Buffer) => {
      total += c.length;
      if (total <= maxBytes) chunks.push(c);
    });
    req.on("end", () => {
      if (total > maxBytes) { resolve({}); return; }
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>); }
      catch { resolve({}); }
    });
    req.on("error", () => resolve({}));
  });
}

function sendJson(res: http.ServerResponse, code: number, payload: unknown): void {
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  });
  res.end(JSON.stringify(payload));
}

export async function handleGameCompanionHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<boolean> {
  const url = (req.url ?? "").split("?")[0];
  if (!url.startsWith("/api/games/")) return false;
  if (req.method === "OPTIONS") { sendJson(res, 204, {}); return true; }
  if (req.method === "GET" && url === "/api/games/companion") {
    sendJson(res, 200, getGameCompanionSnapshot());
    return true;
  }
  if (req.method === "POST" && url === "/api/games/companion/mode") {
    const body = await readJsonBody(req);
    const mode = body.mode === "companion" || body.mode === "coach" ? body.mode : "quiet";
    setGameSpectateMode(mode);
    sendJson(res, 200, getGameCompanionSnapshot());
    return true;
  }
  if (req.method === "POST" && url === "/api/games/minigame/reset") {
    resetGomoku();
    sendJson(res, 200, { ok: true, gomoku });
    return true;
  }
  if (req.method === "POST" && url === "/api/games/minigame/move") {
    const body = await readJsonBody(req);
    const out = playGomokuMove(Number(body.row), Number(body.col));
    sendJson(res, out.ok ? 200 : 400, { ...out, gomoku: out.state });
    return true;
  }
  return false;
}
