import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { allowedOrigin, checkAccess, isLoopback } from "../access";
import { type EventOffer } from "../goals/eventOffers";
import { dataPath } from "../paths";
import {
  type AdapterKind,
  type AdapterStrategyAxis,
  scanAdapterSafety,
} from "./safety";
import {
  adapterDirOf,
  approveAndEnableAdapter,
  dryRunAdapter,
  listAdapters,
  readAdapterManifest,
  removeAdapter,
  sanitizeAdapterId,
  startAdapter,
  stopAdapter,
} from "./supervisor";

export type WishStage =
  | "researching"
  | "choosing_route"
  | "awaiting_auth"
  | "building"
  | "verifying"
  | "awaiting_approval"
  | "active"
  | "cancelled";

export interface WishRouteOption {
  id: string;
  title: string;
  axis: AdapterStrategyAxis;
  components: readonly string[];
  needsOwnerAuth: boolean;
  authNote?: string;
  riskLevel: "low" | "medium";
  summary: string;
  recommended?: boolean;
}

export interface IntegrationWish {
  id: string;
  adapterId: string;
  kind: AdapterKind;
  target: string;
  userNote?: string;
  stage: WishStage;
  workspaceDir: string;
  briefPath: string;
  routes: WishRouteOption[];
  selectedRouteId?: string;
  ownerAuthConfirmed?: boolean;
  createdAt: number;
  updatedAt: number;
  note?: string;
}

const MAX_HTTP_BODY_BYTES = 512 * 1024;
let customWishesFile: string | null = null;
let wishesCache: IntegrationWish[] | null = null;

const wishesFilePath = () => customWishesFile ?? dataPath("adapter-wishes.json");

function loadWishes(): IntegrationWish[] {
  if (wishesCache) return wishesCache;
  try {
    const raw = JSON.parse(fs.readFileSync(wishesFilePath(), "utf8"));
    wishesCache = Array.isArray(raw) ? (raw as IntegrationWish[]) : [];
  } catch {
    wishesCache = [];
  }
  return wishesCache;
}

function saveWishes(): void {
  if (!wishesCache) return;
  try {
    const p = wishesFilePath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(`${p}.tmp`, JSON.stringify(wishesCache.slice(-50), null, 2), "utf8");
    fs.renameSync(`${p}.tmp`, p);
  } catch (e) {
    console.warn("[许愿接入] 保存接入单失败：", e instanceof Error ? e.message : e);
  }
}

export function buildWishSynthesisBrief(wish: Pick<IntegrationWish, "id" | "adapterId" | "kind" | "target" | "userNote" | "workspaceDir">, brainPort = 18765): string {
  const isChannel = wish.kind === "channel";
  const protocolDoc = isChannel
    ? "docs/PARTITA_通用消息渠道接入协议_2026-12-09.md"
    : "docs/PARTITA_通用设备自描述接入协议_2026-12-09.md";
  const endpointHint = isChannel
    ? [
        `- 推送接口：\`POST http://127.0.0.1:${brainPort}/api/channels/ingest\`（传 \`{ "messages": [MessageEnvelope] }\`）`,
        `- 或离线投递箱：往环境变量 \`PARTITA_INBOX_DIR\` 下的 \`<platform>.jsonl\` 追加单行 \`MessageEnvelope\` JSON`,
      ].join("\n")
    : [
        `- 登记自描述清单：\`POST http://127.0.0.1:${brainPort}/api/devices/register\`（传 \`DeviceManifest\`，含 \`inputs / outputs / actions\`）`,
        `- 上报心跳与读数：\`POST http://127.0.0.1:${brainPort}/api/devices/telemetry\`（传 \`{ "deviceId", "readings", "via" }\`）`,
      ].join("\n");
  const dryRunSpec = isChannel
    ? "开启 `--dry-run`（或 `PARTITA_DRY_RUN=1`）时：只做一次只读试采，把采到的标准 `MessageEnvelope` 按每行一条 JSON 打印到 stdout 后正常退出（code 0），不落库、不常驻。"
    : "开启 `--dry-run`（或 `PARTITA_DRY_RUN=1`）时：把该设备的标准 `DeviceManifest` 与一次真实只读遥测 JSON 打印到 stdout 后正常退出（code 0），不发写动作、不常驻。";

  return [
    `# 许愿式接入任务书：接入「${wish.target}」（${isChannel ? "消息渠道" : "智能/外设设备"}）`,
    "",
    `- 愿望单 ID：\`${wish.id}\``,
    `- 隔离插件目录（**所有产出必须放在此目录内，禁止改动 Partita 主体源码**）：\`${wish.workspaceDir}\``,
    `- 标准接入协议参考：\`${protocolDoc}\``,
    ...(wish.userNote ? [`- 主人补充说明：${wish.userNote}`] : []),
    "",
    "## 一、调研原则：广泛搜索，且不被单一传统方案束缚",
    "请先广泛调研「官方开放方案」与「GitHub / 社区开源方案」，但**严禁掉进传统套路死胡同**（例如传统聊天软件开源方案常默认走进程 Hook/DLL 注入，导致封号、高维护成本、与反作弊冲突）。",
    "请务必从以下 **4 条正交解空间**做全盘评估，并产出 `routes.json`（至少 2 条可行候选路线，供主人拍板）：",
    "1. **轴 ① 官方接口 / 标准协议（`official_api`）**：官方 Bot API、Webhook、OAuth、IMAP/CalDAV、Matter、Home Assistant、官方开放平台或局域网开放协议。",
    "2. **轴 ② 本地数据层只读解析（`local_storage_readonly`）**：检查目标软件/设备是否在本机存有 SQLite / LevelDB / Protobuf / 缓存 / 备份库或局域网状态接口，能否借鉴「离线只读解库 + 增量游标 + 标准信封导出」的新路径，做到零进程侵入。",
    "3. **轴 ③ 系统级无侵入旁路（`os_side_channel`）**：系统通知监听、UI Automation 无障碍只读、局域网 mDNS / BLE 广播、系统导出/共享目录监听。",
    "4. **轴 ④ 开源积木组合创新（`composable_oss`）**：**不拘泥于单个现成单体仓库**。若某个开源项目只解决前半段（如只负责协议解包/数据库解码/设备发现）或单体方案存在硬伤，请拆出其可靠的只读组件，**组合多个成熟开源积木 + 自己写薄胶水层**，拼出最稳、最轻的新路径！",
    "",
    "## 二、绝对安全红线（违反任意一条将被静态扫描硬拦截）",
    "- **严禁进程注入 / DLL 注入 / 内存 Hook / 改写目标进程内存**（禁用 Frida、pymem、WriteProcessMemory、CreateRemoteThread、SetWindowsHookEx、WeChatFerry 等）；",
    "- **严禁窃取密码、浏览器 Cookie、键盘记录**；凡需账号登录、扫码、Bot Token、配对密钥或选择本机数据目录，一律留给主人通过环境变量或配置文件亲自填写；",
    isChannel
      ? "- **消息接入强制只读**：`adapter.json` 必须声明 `\"readOnly\": true`，源码中**禁止**调用任何发送/回复消息接口；"
      : "- **设备安全边界**：只读状态采集优先；涉及门锁/燃气/总闸/断电/摄像头/支付的动作必须标 `safety: \"hard_floor\"`，且所有写动作必须支持读回校验；",
    "- **进程隔离**：启动命令只允许 `node` / `python` / `python3` / `tsx` / `uv` / `pwsh`，禁止 `shell=True` 拼接执行。",
    "",
    "## 三、交付物清单（全部落在插件目录内）",
    `1. \`${path.join(wish.workspaceDir, "routes.json")}\`：候选路线对比表（含 \`id / title / axis / components / needsOwnerAuth / authNote / riskLevel / summary / recommended\`）；`,
    `2. \`${path.join(wish.workspaceDir, "adapter.json")}\`：标准插件清单（含 \`id / name / kind / target / strategyAxis / components / command / args / dryRunArgs / requiredEnv / readOnly\`；\`approved\` 与 \`enabled\` 保持 \`false\` 等主人审批）；`,
    `3. 适配脚本源码与说明（支持增量游标防重，不把密钥写死在代码里）；`,
    "4. 对接 Partita 标准插座：",
    endpointHint,
    `5. **必须支持干跑验收**：${dryRunSpec}`,
  ].join("\n");
}

export function createIntegrationWish(input: {
  target: string;
  kind: AdapterKind;
  userNote?: string;
  adapterId?: string;
  brainPort?: number;
}, now = Date.now()): IntegrationWish {
  const target = input.target.trim().slice(0, 60);
  if (!target) throw new Error("请说明要接入的目标名称（如 QQ、飞书、米家台灯 S1）");
  const slug = sanitizeAdapterId(input.adapterId || `${input.kind}-${target.replace(/[^\w-]+/g, "") || Date.now().toString(36)}`)
    || `${input.kind}-${now.toString(36)}`;
  const wishes = loadWishes();
  let adapterId = slug;
  if (wishes.some((w) => w.adapterId === adapterId && w.stage !== "cancelled")) {
    adapterId = `${slug}-${now.toString(36).slice(-4)}`;
  }

  const workspaceDir = adapterDirOf(adapterId);
  fs.mkdirSync(workspaceDir, { recursive: true });
  const id = `wish:${adapterId}:${now}`;
  const briefPath = path.join(workspaceDir, "TASK_BRIEF.md");

  const wish: IntegrationWish = {
    id,
    adapterId,
    kind: input.kind,
    target,
    ...(input.userNote?.trim() ? { userNote: input.userNote.trim().slice(0, 400) } : {}),
    stage: "researching",
    workspaceDir,
    briefPath,
    routes: [],
    createdAt: now,
    updatedAt: now,
  };

  const brief = buildWishSynthesisBrief(wish, input.brainPort);
  fs.writeFileSync(briefPath, brief, "utf8");
  wishes.push(wish);
  saveWishes();
  return wish;
}

export function listIntegrationWishes(): IntegrationWish[] {
  return [...loadWishes()].sort((a, b) => b.updatedAt - a.updatedAt);
}

export function getIntegrationWish(id: string): IntegrationWish | undefined {
  return loadWishes().find((w) => w.id === id || w.adapterId === id);
}

export function advanceIntegrationWish(input: {
  id: string;
  routes?: WishRouteOption[];
  selectedRouteId?: string;
  ownerAuthConfirmed?: boolean;
  stage?: WishStage;
  note?: string;
}, now = Date.now()): IntegrationWish | null {
  const wish = getIntegrationWish(input.id);
  if (!wish) return null;

  if (Array.isArray(input.routes) && input.routes.length) {
    wish.routes = input.routes.slice(0, 8);
    if (wish.stage === "researching") wish.stage = "choosing_route";
  }
  if (typeof input.selectedRouteId === "string" && input.selectedRouteId.trim()) {
    const picked = wish.routes.find((r) => r.id === input.selectedRouteId);
    wish.selectedRouteId = input.selectedRouteId.trim();
    wish.stage = picked?.needsOwnerAuth && !wish.ownerAuthConfirmed ? "awaiting_auth" : "building";
  }
  if (input.ownerAuthConfirmed === true) {
    wish.ownerAuthConfirmed = true;
    if (wish.stage === "awaiting_auth") wish.stage = "building";
  }
  if (input.stage) {
    wish.stage = input.stage;
  }
  if (typeof input.note === "string") {
    wish.note = input.note.trim().slice(0, 200);
  }
  wish.updatedAt = now;
  saveWishes();
  return wish;
}

export function syncWishRoutesFromWorkspace(id: string, now = Date.now()): IntegrationWish | null {
  const wish = getIntegrationWish(id);
  if (!wish) return null;
  const p = path.join(wish.workspaceDir, "routes.json");
  if (!fs.existsSync(p)) return wish;
  try {
    const raw = JSON.parse(fs.readFileSync(p, "utf8"));
    const arr = Array.isArray(raw) ? raw : Array.isArray(raw?.routes) ? raw.routes : [];
    if (arr.length) {
      return advanceIntegrationWish({ id: wish.id, routes: arr as WishRouteOption[] }, now);
    }
  } catch {  }
  return wish;
}

export function buildWishWorkOffer(wish: IntegrationWish, now = Date.now()): EventOffer {
  const kindLabel = wish.kind === "channel" ? "消息渠道" : "智能设备";
  return {
    id: `wish-adapter:${wish.adapterId}`,
    from: "主人许愿接入",
    ask: `要我先帮你调研并起草「${wish.target}」的${kindLabel}只读接入插件吗？`,
    task: `按「${wish.briefPath}」调研「${wish.target}」的四轴接入方案（官方接口 / 本地数据只读解析 / 系统旁路 / 多开源积木组合创新），在隔离目录「${wish.workspaceDir}」写出 routes.json、adapter.json 与支持 --dry-run 的只读接入脚本，绝不使用进程注入或修改 Partita 核心源码。`,
    why: `主人希望接入「${wish.target}」`,
    at: now,
    weight: 2,
    need: "他自己要",
    use: `把「${wish.target}」接入 Partita 标准${kindLabel}总线`,
  };
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_HTTP_BODY_BYTES) { req.destroy(); reject(new Error("请求体超过 512KB 上限")); return; }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8").trim();
        resolve(text ? JSON.parse(text) : {});
      } catch { reject(new Error("请求体不是合法 JSON")); }
    });
    req.on("error", reject);
  });
}

export async function handleAdapterHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<boolean> {
  const pathname = new URL(req.url || "/", "http://127.0.0.1").pathname;
  if (!pathname.startsWith("/api/adapters/")) return false;

  const remote = req.socket?.remoteAddress;
  const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
  if (!isLoopback(remote) || !allowedOrigin(origin)) {
    sendJson(res, 403, { ok: false, error: "仅允许本机回环访问许愿式接入接口" });
    return true;
  }
  const gate = checkAccess({ remoteAddress: remote, origin, url: req.url, door: "http" });
  if (!gate.ok) {
    sendJson(res, 403, { ok: false, error: gate.why });
    return true;
  }

  if (req.method === "GET" && pathname === "/api/adapters/status") {
    sendJson(res, 200, {
      ok: true,
      wishes: listIntegrationWishes(),
      adapters: listAdapters(),
    });
    return true;
  }

  if (req.method === "POST" && pathname === "/api/adapters/wish") {
    try {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const target = String(body.target ?? "").trim();
      const kind: AdapterKind = body.kind === "device" ? "device" : "channel";
      const wish = createIntegrationWish({
        target,
        kind,
        userNote: typeof body.userNote === "string" ? body.userNote : undefined,
        adapterId: typeof body.adapterId === "string" ? body.adapterId : undefined,
      });
      sendJson(res, 200, { ok: true, wish, workOffer: buildWishWorkOffer(wish) });
    } catch (e) {
      sendJson(res, 400, { ok: false, error: e instanceof Error ? e.message : String(e) });
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/adapters/wish/advance") {
    try {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const id = String(body.id ?? "").trim();
      if (!id) { sendJson(res, 400, { ok: false, error: "缺少 id" }); return true; }
      const updated = advanceIntegrationWish({
        id,
        routes: Array.isArray(body.routes) ? (body.routes as WishRouteOption[]) : undefined,
        selectedRouteId: typeof body.selectedRouteId === "string" ? body.selectedRouteId : undefined,
        ownerAuthConfirmed: body.ownerAuthConfirmed === true,
        stage: typeof body.stage === "string" ? (body.stage as WishStage) : undefined,
        note: typeof body.note === "string" ? body.note : undefined,
      });
      if (!updated) { sendJson(res, 404, { ok: false, error: "未找到对应愿望单" }); return true; }
      sendJson(res, 200, { ok: true, wish: updated });
    } catch (e) {
      sendJson(res, 400, { ok: false, error: e instanceof Error ? e.message : String(e) });
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/adapters/scan") {
    try {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const id = String(body.id ?? body.adapterId ?? "").trim();
      if (!id) { sendJson(res, 400, { ok: false, error: "缺少 id" }); return true; }
      const m = readAdapterManifest(id);
      const report = scanAdapterSafety(adapterDirOf(id), m ?? undefined);
      sendJson(res, 200, { ok: report.ok, report });
    } catch (e) {
      sendJson(res, 400, { ok: false, error: e instanceof Error ? e.message : String(e) });
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/adapters/dry-run") {
    try {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const id = String(body.id ?? body.adapterId ?? "").trim();
      if (!id) { sendJson(res, 400, { ok: false, error: "缺少 id" }); return true; }
      const resDry = await dryRunAdapter(id);
      const wish = getIntegrationWish(id);
      if (wish) advanceIntegrationWish({ id: wish.id, stage: resDry.ok ? "awaiting_approval" : "verifying", note: resDry.dryRun?.summary ?? resDry.error });
      sendJson(res, resDry.ok ? 200 : 400, resDry);
    } catch (e) {
      sendJson(res, 400, { ok: false, error: e instanceof Error ? e.message : String(e) });
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/adapters/approve") {
    try {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const id = String(body.id ?? body.adapterId ?? "").trim();
      if (!id) { sendJson(res, 400, { ok: false, error: "缺少 id" }); return true; }
      const r = approveAndEnableAdapter(id, {
        skipDryRunCheck: body.skipDryRunCheck === true,
        startNow: body.startNow !== false,
      });
      if (r.ok) {
        const wish = getIntegrationWish(id);
        if (wish) advanceIntegrationWish({ id: wish.id, stage: "active", note: "主人已批准并启动托管" });
      }
      sendJson(res, r.ok ? 200 : 400, r);
    } catch (e) {
      sendJson(res, 400, { ok: false, error: e instanceof Error ? e.message : String(e) });
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/adapters/control") {
    try {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const id = String(body.id ?? body.adapterId ?? "").trim();
      const action = String(body.action ?? "").trim();
      if (!id || !action) { sendJson(res, 400, { ok: false, error: "缺少 id 或 action" }); return true; }
      if (action === "start") {
        const r = startAdapter(id);
        sendJson(res, r.ok ? 200 : 400, r);
        return true;
      }
      if (action === "stop") {
        sendJson(res, 200, stopAdapter(id));
        return true;
      }
      if (action === "remove") {
        const r = removeAdapter(id);
        const wish = getIntegrationWish(id);
        if (wish) advanceIntegrationWish({ id: wish.id, stage: "cancelled", note: "已卸载插件" });
        sendJson(res, 200, r);
        return true;
      }
      sendJson(res, 400, { ok: false, error: `未知动作：${action}` });
    } catch (e) {
      sendJson(res, 400, { ok: false, error: e instanceof Error ? e.message : String(e) });
    }
    return true;
  }

  sendJson(res, 404, { ok: false, error: "未知插件接口" });
  return true;
}

export function _resetWishesForTest(filePath: string | null = null): void {
  wishesCache = null;
  customWishesFile = filePath;
}
