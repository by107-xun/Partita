import fs from "node:fs";
import path from "node:path";
import QRCode from "qrcode";
import { dataPath } from "../paths";

export type UniversalFlowMode = "qr_scan" | "oauth_link" | "form" | "auto";

export interface FeaturedIntegrationInfo {
  handler: string;
  name: string;
  aliases: string[];
  mode: UniversalFlowMode;
  modeLabel: string;
  summary: string;
  examples: string;
}

export const FEATURED_INTEGRATIONS: ReadonlyArray<FeaturedIntegrationInfo> = [
  {
    handler: "tuya",
    name: "涂鸦智能 / Smart Life",
    aliases: ["涂鸦", "涂鸦智能", "tuya", "smart life", "smartlife", "涂鸦pir", "涂鸦传感器"],
    mode: "qr_scan",
    modeLabel: "App 扫码授权",
    summary: "填涂鸦 App「用户代码」后生成二维码，手机扫码即可同步全部涂鸦设备",
    examples: "PIR 人体传感器、开关、插座、灯具、温湿度计",
  },
  {
    handler: "xiaomi_home",
    name: "小米米家",
    aliases: ["米家", "小米", "小米米家", "xiaomi", "xiaomi_home", "mijia", "酷态科"],
    mode: "oauth_link",
    modeLabel: "浏览器登录授权",
    summary: "米家 App 不支持扫 HA 码，走小米官方网页登录后粘贴跳转网址完成接入",
    examples: "台灯/床头灯、充电站、插座、传感器、空调",
  },
  {
    handler: "homekit_controller",
    name: "HomeKit / Aqara 局域网",
    aliases: ["homekit", "homekit_controller", "aqara", "绿米", "苹果家居"],
    mode: "form",
    modeLabel: "8 位配对码直连",
    summary: "纯局域网本地控制，无需云端，输入设备机身上的 8 位 HomeKit 配对码",
    examples: "Aqara 网关/传感器、支持 HomeKit 的灯具与插座",
  },
  {
    handler: "matter",
    name: "Matter 跨生态设备",
    aliases: ["matter", "马特"],
    mode: "form",
    modeLabel: "配对码直连",
    summary: "跨品牌统一标准，支持多平台共享控制，输入 11 位 Matter 配对码",
    examples: "新一代 Matter 插座、灯带、门磁与人体传感器",
  },
  {
    handler: "yeelight",
    name: "易来 Yeelight",
    aliases: ["易来", "yeelight", "叶莱"],
    mode: "form",
    modeLabel: "局域网直连",
    summary: "在 Yeelight App 打开局域网控制后填 IP（或留空自动搜索）",
    examples: "吸顶灯、床头灯、彩光灯带、屏幕挂灯",
  },
  {
    handler: "hue",
    name: "飞利浦 Hue",
    aliases: ["hue", "飞利浦", "飞利浦hue", "philips hue"],
    mode: "form",
    modeLabel: "桥接器按键配对",
    summary: "局域网直连 Hue Bridge，按一下桥接器顶部圆钮即可完成配对",
    examples: "Hue 彩灯、灯带、人体感应器、调光开关",
  },
  {
    handler: "switchbot",
    name: "SwitchBot",
    aliases: ["switchbot", "指bot", "开关机器人"],
    mode: "form",
    modeLabel: "蓝牙 / 账号配对",
    summary: "支持机械按开关机器人、窗帘电机与温湿度计",
    examples: "开关机器人、窗帘机器人、蓝牙传感",
  },
  {
    handler: "tplink",
    name: "TP-Link / Tapo / Kasa",
    aliases: ["tplink", "tp-link", "tapo", "kasa", "普联"],
    mode: "form",
    modeLabel: "局域网 IP / 账号",
    summary: "支持 Tapo 与 Kasa 系列智能插座、灯具和传感器",
    examples: "智能插座、灯泡、灯带、监控",
  },
  {
    handler: "wiz",
    name: "WiZ 灯具",
    aliases: ["wiz", "飞利浦wiz"],
    mode: "form",
    modeLabel: "局域网直连",
    summary: "填写灯具局域网 IP 即可纯本地毫秒级调光调色",
    examples: "WiZ 彩光灯泡、桌面灯带",
  },
  {
    handler: "esphome",
    name: "ESPHome DIY 硬件",
    aliases: ["esphome", "esp32", "esp8266", "diy传感器", "毫米波"],
    mode: "form",
    modeLabel: "主机 IP 直连",
    summary: "支持自制 ESP32 毫米波雷达、红外/温湿度/桌面屏等开源硬件",
    examples: "毫米波人体存在雷达、环境传感器、继电器",
  },
  {
    handler: "shelly",
    name: "Shelly 局域网通断器",
    aliases: ["shelly"],
    mode: "form",
    modeLabel: "局域网 IP 直连",
    summary: "输入设备 IP 本地接入，响应极快且不依赖外网",
    examples: "功率计量插座、通断模块、人体传感",
  },
  {
    handler: "broadlink",
    name: "博联 Broadlink",
    aliases: ["博联", "broadlink", "红外遥控"],
    mode: "form",
    modeLabel: "局域网 IP 直连",
    summary: "接管传统红外/射频遥控家电（空调、电视、风扇、投影）",
    examples: "万能红外遥控、射频开关",
  },
  {
    handler: "mqtt",
    name: "MQTT / Zigbee2MQTT",
    aliases: ["mqtt", "zigbee2mqtt", "z2m", "zigbee"],
    mode: "form",
    modeLabel: "Broker 连接",
    summary: "接入 Zigbee2MQTT 或任意自定义 MQTT 协议的传感器与执行器",
    examples: "全品牌 Zigbee 传感器、自研硬件",
  },
  {
    handler: "bluetooth",
    name: "蓝牙 BLE 传感器",
    aliases: ["蓝牙", "bluetooth", "ble"],
    mode: "auto",
    modeLabel: "本机蓝牙发现",
    summary: "自动扫描附近低功耗蓝牙温湿度计、门磁与人体传感",
    examples: "蓝牙温湿度计、BLE 开关与传感器",
  },
];

export interface UniversalFlowField {
  name: string;
  label: string;
  hint?: string;
  inputType: "text" | "password" | "number" | "boolean" | "select" | "multi_select";
  required: boolean;
  defaultValue?: unknown;
  options?: Array<{ value: string; label: string }>;
}

export interface UniversalFlowStepView {
  flowId: string;
  handler: string;
  integrationName: string;
  stepId: string;
  stepKind: "form" | "qr_scan" | "oauth_link" | "menu" | "progress" | "done" | "aborted";
  title: string;
  helpTip: string;
  fields: UniversalFlowField[];
  qrDataUrl?: string;
  qrImagePath?: string;
  authUrl?: string;
  needsCallbackUrl?: boolean;
  menuOptions?: Array<{ id: string; label: string }>;
  errorText?: string;
  abortReason?: string;
  entryTitle?: string;
  createdAt: number;
}

export interface HaHttpAdapter {
  request: (method: "GET" | "POST" | "DELETE", apiPath: string, body?: unknown) => Promise<{
    status: number;
    json: unknown;
    text: string;
  }>;
}

interface RawHaFlowResponse {
  flow_id?: string;
  handler?: string;
  type?: string;
  step_id?: string;
  title?: string;
  reason?: string;
  url?: string;
  data_schema?: Array<Record<string, unknown>>;
  errors?: Record<string, string>;
  description_placeholders?: Record<string, unknown>;
  menu_options?: string[] | Record<string, string>;
}

const FIELD_LABEL_MAP: Record<string, { label: string; hint?: string; password?: boolean }> = {
  user_code: {
    label: "涂鸦 App 用户代码（User Code）",
    hint: "打开手机「涂鸦智能 / Smart Life」App → 我的 → 右上角设置 → 账号与安全 → 用户代码",
  },
  host: { label: "设备局域网 IP 或主机名", hint: "例如 192.168.1.50（部分设备留空可自动发现）" },
  ip_address: { label: "设备 IP 地址", hint: "在路由器或设备 App 里查看局域网 IP" },
  port: { label: "端口号" },
  username: { label: "账号 / 用户名" },
  email: { label: "邮箱账号" },
  password: { label: "密码", password: true },
  api_key: { label: "API Key / 密钥", password: true },
  access_token: { label: "访问令牌（Token）", password: true },
  token: { label: "设备令牌（Token）", password: true },
  pairing_code: { label: "设备配对码", hint: "通常贴在设备机身或说明书上（如 123-45-678）" },
  code: { label: "配对码 / 验证码" },
  pin: { label: "PIN 码" },
  broker: { label: "MQTT Broker 地址", hint: "例如 127.0.0.1 或局域网 IP" },
  country_code: { label: "国家/地区代码", hint: "中国大陆通常填 86" },
  area_name: { label: "房间 / 区域" },
  name: { label: "名称" },
};

const ERROR_TEXT_MAP: Record<string, string> = {
  login_error: "授权校验未通过，请确认已在手机 App 里确认登录或重新扫码",
  invalid_auth: "账号、令牌或用户代码不正确，请核对后再试",
  cannot_connect: "连不上目标设备或服务器，请检查设备是否开机且与电脑在同一局域网",
  unknown: "连接过程出现未知错误，请稍后重试",
  qr_code_expired: "二维码已过期，请点击重新发起获取新二维码",
  already_configured: "这个账号或设备已经在本地中枢里配置过了",
  no_devices_found: "局域网里暂时没搜到对应设备，请确认设备已开机并开启局域网控制",
};

const ABORT_TEXT_MAP: Record<string, string> = {
  already_configured: "该生态或设备已经接入过本地中枢了，直接点「扫描发现新设备」即可查看最新设备。",
  reauth_successful: "重新授权已成功完成。",
  no_devices_found: "当前局域网里未发现对应设备，请确认设备已通电且与电脑处于同一局域网。",
  user_cancelled: "已取消本次接入流程。",
};

export function findFeaturedIntegration(handler: string): FeaturedIntegrationInfo | undefined {
  const key = handler.trim().toLowerCase();
  return FEATURED_INTEGRATIONS.find((i) => i.handler === key);
}

export function matchIntegrationFromText(
  rawText: string,
  availableHandlers: readonly string[] = [],
): { handler: string; name: string; featured?: FeaturedIntegrationInfo } | null {
  const text = String(rawText || "").trim().toLowerCase();
  if (!text) return null;

  for (const item of FEATURED_INTEGRATIONS) {
    if (item.aliases.some((alias) => text.includes(alias.toLowerCase()))) {
      return { handler: item.handler, name: item.name, featured: item };
    }
  }

  const tokens = text.match(/[a-z][a-z0-9_]{2,}/g) ?? [];
  if (tokens.length && availableHandlers.length) {
    const availSet = new Set(availableHandlers.map((h) => h.toLowerCase()));
    const stop = new Set(["pir", "app", "usb", "adb", "wifi", "lan", "hub", "home", "iot", "led", "rgb"]);
    for (const tok of tokens) {
      if (stop.has(tok)) continue;
      if (availSet.has(tok)) {
        return { handler: tok, name: tok };
      }
    }
  }
  return null;
}

function extractAuthUrlFromPlaceholders(placeholders: Record<string, unknown> | undefined): string {
  if (!placeholders || typeof placeholders !== "object") return "";
  for (const val of Object.values(placeholders)) {
    if (typeof val !== "string") continue;
    const m = /href=["'](https?:\/\/[^"']+)["']/i.exec(val) || /(https?:\/\/[^\s"'<>]+)/i.exec(val);
    if (m) return m[1];
  }
  return "";
}

async function extractQrFromFlow(
  schema: Array<Record<string, unknown>> | undefined,
  placeholders: Record<string, unknown> | undefined,
): Promise<{ dataUrl?: string; pngBuf?: Buffer }> {
  if (Array.isArray(schema)) {
    for (const item of schema) {
      const sel = item?.selector as { qr_code?: { data?: unknown; error_correction_level?: unknown } } | undefined;
      const qrData = typeof sel?.qr_code?.data === "string" ? sel.qr_code.data.trim() : "";
      if (!qrData) continue;
      const eclRaw = String(sel?.qr_code?.error_correction_level ?? "").toLowerCase();
      const errorCorrectionLevel = eclRaw === "high" ? "H" : eclRaw === "quartile" ? "Q" : eclRaw === "low" ? "L" : "M";
      const pngBuf = await QRCode.toBuffer(qrData, {
        type: "png",
        width: 280,
        margin: 2,
        errorCorrectionLevel,
        color: { dark: "#111318", light: "#ffffff" },
      });
      return {
        dataUrl: `data:image/png;base64,${pngBuf.toString("base64")}`,
        pngBuf,
      };
    }
  }

  if (!placeholders || typeof placeholders !== "object") return {};
  for (const [k, rawVal] of Object.entries(placeholders)) {
    if (typeof rawVal !== "string") continue;
    const val = rawVal.trim();
    if (!val) continue;

    const imgSrc = /src=["'](data:image\/[^"']+)["']/i.exec(val)?.[1] || (val.startsWith("data:image/") ? val : "");
    if (imgSrc) {
      const b64 = imgSrc.split(",")[1] || "";
      return {
        dataUrl: imgSrc,
        ...(b64 ? { pngBuf: Buffer.from(b64, "base64") } : {}),
      };
    }

    if (/qr/i.test(k) || /tuyasmart--qrlogin|qrlogin/i.test(val)) {
      const pngBuf = await QRCode.toBuffer(val, {
        type: "png",
        width: 280,
        margin: 2,
        color: { dark: "#111318", light: "#ffffff" },
      });
      return {
        dataUrl: `data:image/png;base64,${pngBuf.toString("base64")}`,
        pngBuf,
      };
    }
  }
  return {};
}

function mapSchemaToFields(schema: Array<Record<string, unknown>> | undefined): UniversalFlowField[] {
  if (!Array.isArray(schema)) return [];
  const fields: UniversalFlowField[] = [];
  for (const raw of schema) {
    const name = typeof raw.name === "string" ? raw.name : "";
    if (!name) continue;
    const selector = raw.selector as Record<string, unknown> | undefined;
    if (selector?.qr_code !== undefined) continue;
    const meta = FIELD_LABEL_MAP[name] ?? FIELD_LABEL_MAP[name.toLowerCase()];
    const rawType = String(raw.type || "string").toLowerCase();

    let inputType: UniversalFlowField["inputType"] = "text";
    let options: Array<{ value: string; label: string }> | undefined;

    if (rawType === "boolean" || selector?.boolean !== undefined) {
      inputType = "boolean";
    } else if (rawType === "integer" || rawType === "float" || rawType === "number" || selector?.number !== undefined) {
      inputType = "number";
    } else if (rawType === "multi_select") {
      inputType = "multi_select";
    } else if (rawType === "select" || selector?.select !== undefined) {
      inputType = "select";
    } else if (meta?.password || /password|secret|token|key/i.test(name)) {
      inputType = "password";
    }

    const rawOpts = raw.options ?? (selector?.select as { options?: unknown } | undefined)?.options;
    if (Array.isArray(rawOpts)) {
      options = rawOpts.map((o) => {
        if (Array.isArray(o)) return { value: String(o[0] ?? ""), label: String(o[1] ?? o[0] ?? "") };
        if (o && typeof o === "object") {
          const obj = o as { value?: unknown; label?: unknown };
          return { value: String(obj.value ?? ""), label: String(obj.label ?? obj.value ?? "") };
        }
        return { value: String(o), label: String(o) };
      });
    } else if (rawOpts && typeof rawOpts === "object") {
      options = Object.entries(rawOpts as Record<string, unknown>).map(([value, label]) => ({
        value,
        label: String(label ?? value),
      }));
    }

    fields.push({
      name,
      label: meta?.label ?? name,
      ...(meta?.hint ? { hint: meta.hint } : {}),
      inputType,
      required: raw.required === true || raw.optional !== true,
      ...(raw.default !== undefined ? { defaultValue: raw.default } : {}),
      ...(options?.length ? { options } : {}),
    });
  }
  return fields;
}

function formatFlowErrors(errors: Record<string, string> | undefined): string | undefined {
  if (!errors || typeof errors !== "object") return undefined;
  const msgs = Object.entries(errors)
    .map(([, code]) => ERROR_TEXT_MAP[code] ?? code)
    .filter(Boolean);
  return msgs.length ? msgs.join("；") : undefined;
}

function buildStepHelpTip(
  handler: string,
  stepId: string,
  stepKind: UniversalFlowStepView["stepKind"],
  fields: UniversalFlowField[],
): string {
  if (handler === "tuya") {
    if (stepKind === "qr_scan" || stepId === "scan") {
      return "请打开手机「涂鸦智能 / Smart Life」App → 首页右上角「+」→「扫一扫」扫描下方二维码并确认登录，完成后点「我已扫码完成」（或在聊天里直接跟我说「扫好了」）。";
    }
    if (fields.some((f) => f.name === "user_code")) {
      return "打开手机「涂鸦智能 / Smart Life」App → 我的 → 右上角设置 → 账号与安全 → 复制「用户代码（User Code）」填进来（或直接发在聊天里）。";
    }
  }
  if (handler === "xiaomi_home" && stepKind === "oauth_link") {
    return "米家 App 不支持直接扫 HA 二维码。请点链接在浏览器登录小米账号并同意授权，页面跳转到无法打开的地址后，复制浏览器地址栏完整网址贴回来即可。";
  }
  if (stepKind === "qr_scan") {
    return "请用对应的官方手机 App 扫描这个二维码并确认授权，完成后点击「已完成扫码」或在聊天里告诉我「扫好了」。";
  }
  if (stepKind === "oauth_link") {
    return "请打开官方授权链接完成登录，系统会自动完成后续接入。";
  }
  if (stepKind === "menu") {
    return "请选择一种接入方式继续。";
  }
  if (stepKind === "progress") {
    return "正在与设备/云端握手同步，请稍候片刻。";
  }
  if (stepKind === "form" && fields.length === 0) {
    return "如果设备有实体配对按钮（如飞利浦 Hue 桥接器），先按一下设备按钮，再点击「继续」。";
  }
  return "请填写下方信息并点击「下一步」。";
}

function buildAutoStepPayload(schema: Array<Record<string, unknown>> | undefined): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  if (!Array.isArray(schema)) return payload;
  for (const raw of schema) {
    const name = typeof raw.name === "string" ? raw.name : "";
    if (!name) continue;
    if (raw.default !== undefined && raw.default !== null && !(Array.isArray(raw.default) && raw.default.length === 0)) {
      payload[name] = raw.default;
      continue;
    }
    if (raw.type === "multi_select" && raw.options && typeof raw.options === "object") {
      payload[name] = Array.isArray(raw.options)
        ? raw.options.map((o) => (Array.isArray(o) ? o[0] : o))
        : Object.keys(raw.options as Record<string, unknown>);
      continue;
    }
    if (raw.type === "select" && Array.isArray(raw.options) && raw.options.length > 0) {
      const first = raw.options[0];
      payload[name] = Array.isArray(first) ? first[0] : first;
      continue;
    }
    if (raw.type === "boolean") {
      payload[name] = Boolean(raw.default ?? false);
    }
  }
  return payload;
}

interface ActiveUniversalFlowRecord {
  view: UniversalFlowStepView;
  qrPngBuf?: Buffer;
  updatedAt: number;
}

const FLOW_TTL_MS = 15 * 60_000;
const activeFlows = new Map<string, ActiveUniversalFlowRecord>();
let latestActiveFlowId = "";

let cachedHandlers: { at: number; list: string[] } | null = null;
const HANDLERS_CACHE_MS = 5 * 60_000;

interface FlowCacheFile {
  lastHandler?: string;
  lastInputs?: Record<string, { input: Record<string, unknown>; at: number }>;
}

const FLOW_INPUT_CACHE_TTL_MS = 60 * 60_000;

function flowCachePath(): string {
  return dataPath("smarthome-flow-cache.json");
}

function readFlowCache(): FlowCacheFile {
  if (process.env.NODE_TEST_CONTEXT) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(flowCachePath(), "utf8")) as FlowCacheFile;
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

function writeFlowCache(patch: FlowCacheFile): void {
  if (process.env.NODE_TEST_CONTEXT) return;
  try {
    const cur = readFlowCache();
    const next: FlowCacheFile = {
      lastHandler: patch.lastHandler ?? cur.lastHandler,
      lastInputs: { ...(cur.lastInputs ?? {}), ...(patch.lastInputs ?? {}) },
    };
    const p = flowCachePath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(next, null, 2), "utf8");
  } catch {  }
}

export function getCachedFlowHandler(): string {
  return readFlowCache().lastHandler || "";
}

export function getCachedFlowInput(handler: string, now = Date.now()): Record<string, unknown> | null {
  const rec = readFlowCache().lastInputs?.[handler.toLowerCase()];
  if (!rec || now - rec.at > FLOW_INPUT_CACHE_TTL_MS) return null;
  return rec.input;
}

export function rememberFlowInput(handler: string, input: Record<string, unknown>, now = Date.now()): void {
  const h = handler.trim().toLowerCase();
  if (!h) return;
  const safe: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (/password|secret|token|key/i.test(k)) continue;
    if (v !== undefined && v !== null && String(v).trim() !== "") safe[k] = v;
  }
  if (!Object.keys(safe).length) return;
  writeFlowCache({ lastHandler: h, lastInputs: { [h]: { input: safe, at: now } } });
}

export function _resetUniversalFlowsForTest(): void {
  activeFlows.clear();
  latestActiveFlowId = "";
  cachedHandlers = null;
}

export function getActiveUniversalFlow(now = Date.now()): UniversalFlowStepView | null {
  if (!latestActiveFlowId) return null;
  const rec = activeFlows.get(latestActiveFlowId);
  if (!rec || now - rec.updatedAt > FLOW_TTL_MS) {
    activeFlows.delete(latestActiveFlowId);
    latestActiveFlowId = "";
    return null;
  }
  return rec.view;
}

export function getUniversalFlowQrPng(flowId: string): Buffer | null {
  return activeFlows.get(flowId)?.qrPngBuf ?? null;
}

export async function listHaAvailableHandlers(adapter: HaHttpAdapter, force = false): Promise<string[]> {
  const now = Date.now();
  if (!force && cachedHandlers && now - cachedHandlers.at < HANDLERS_CACHE_MS) {
    return cachedHandlers.list;
  }
  try {
    const r = await adapter.request("GET", "/api/config/config_entries/flow_handlers");
    if (r.status === 200 && Array.isArray(r.json)) {
      const list = (r.json as unknown[]).filter((x): x is string => typeof x === "string").sort();
      cachedHandlers = { at: now, list };
      return list;
    }
  } catch {  }
  return cachedHandlers?.list ?? [];
}

export async function listHaConfiguredEntries(adapter: HaHttpAdapter): Promise<Array<{
  entryId: string;
  domain: string;
  title: string;
  state: string;
  featuredName?: string;
}>> {
  try {
    const r = await adapter.request("GET", "/api/config/config_entries/entry");
    if (r.status !== 200 || !Array.isArray(r.json)) return [];
    const ignoreBuiltins = new Set(["sun", "backup", "shopping_list", "google_translate", "radio_browser", "met", "go2rtc"]);
    return (r.json as Array<{ entry_id?: string; domain?: string; title?: string; state?: string }>)
      .filter((e) => e.domain && !ignoreBuiltins.has(e.domain))
      .map((e) => ({
        entryId: String(e.entry_id || ""),
        domain: String(e.domain || ""),
        title: String(e.title || e.domain || ""),
        state: String(e.state || "unknown"),
        featuredName: findFeaturedIntegration(String(e.domain || ""))?.name,
      }));
  } catch {
    return [];
  }
}

async function normalizeFlowResponse(
  raw: RawHaFlowResponse,
  fallbackHandler: string,
  now = Date.now(),
): Promise<{ view: UniversalFlowStepView; qrPngBuf?: Buffer }> {
  const handler = String(raw.handler || fallbackHandler || "").trim();
  const flowId = String(raw.flow_id || "").trim();
  const stepId = String(raw.step_id || raw.type || "").trim();
  const featured = findFeaturedIntegration(handler);
  const integrationName = featured?.name ?? handler;
  const fields = mapSchemaToFields(raw.data_schema);
  const errorText = formatFlowErrors(raw.errors);

  if (raw.type === "create_entry") {
    return {
      view: {
        flowId,
        handler,
        integrationName,
        stepId: "done",
        stepKind: "done",
        title: `${integrationName} 已接入成功`,
        helpTip: "正在为你自动扫描新设备，稍候即可在列表里一键接管。",
        fields: [],
        entryTitle: typeof raw.title === "string" ? raw.title : integrationName,
        createdAt: now,
      },
    };
  }

  if (raw.type === "abort") {
    const reason = String(raw.reason || "aborted");
    return {
      view: {
        flowId,
        handler,
        integrationName,
        stepId: "aborted",
        stepKind: "aborted",
        title: `${integrationName} 未继续`,
        helpTip: ABORT_TEXT_MAP[reason] ?? `中枢返回中止原因：${reason}`,
        fields: [],
        abortReason: reason,
        createdAt: now,
      },
    };
  }

  if (raw.type === "progress") {
    return {
      view: {
        flowId,
        handler,
        integrationName,
        stepId,
        stepKind: "progress",
        title: `${integrationName} 正在同步…`,
        helpTip: buildStepHelpTip(handler, stepId, "progress", []),
        fields: [],
        createdAt: now,
      },
    };
  }

  if (raw.type === "menu") {
    const menuOptions = Array.isArray(raw.menu_options)
      ? raw.menu_options.map((id) => ({ id: String(id), label: String(id) }))
      : raw.menu_options && typeof raw.menu_options === "object"
        ? Object.entries(raw.menu_options).map(([id, label]) => ({ id, label: String(label || id) }))
        : [];
    return {
      view: {
        flowId,
        handler,
        integrationName,
        stepId,
        stepKind: "menu",
        title: `配置 ${integrationName}`,
        helpTip: buildStepHelpTip(handler, stepId, "menu", []),
        fields: [],
        menuOptions,
        createdAt: now,
      },
    };
  }

  if (raw.type === "external" && raw.url) {
    return {
      view: {
        flowId,
        handler,
        integrationName,
        stepId,
        stepKind: "oauth_link",
        title: `${integrationName} 官方授权`,
        helpTip: buildStepHelpTip(handler, stepId, "oauth_link", []),
        fields: [],
        authUrl: raw.url,
        needsCallbackUrl: false,
        createdAt: now,
      },
    };
  }

  const qr = await extractQrFromFlow(raw.data_schema, raw.description_placeholders);
  if (qr.dataUrl) {
    return {
      qrPngBuf: qr.pngBuf,
      view: {
        flowId,
        handler,
        integrationName,
        stepId,
        stepKind: "qr_scan",
        title: `${integrationName} 扫码授权`,
        helpTip: buildStepHelpTip(handler, stepId, "qr_scan", fields),
        fields,
        qrDataUrl: qr.dataUrl,
        ...(flowId ? { qrImagePath: `/api/smarthome/integrations/qr/${encodeURIComponent(flowId)}.png` } : {}),
        ...(errorText ? { errorText } : {}),
        createdAt: now,
      },
    };
  }

  const authUrl = extractAuthUrlFromPlaceholders(raw.description_placeholders);
  if (authUrl) {
    return {
      view: {
        flowId,
        handler,
        integrationName,
        stepId,
        stepKind: "oauth_link",
        title: `${integrationName} 网页授权`,
        helpTip: buildStepHelpTip(handler, stepId, "oauth_link", fields),
        fields,
        authUrl,
        needsCallbackUrl: handler === "xiaomi_home",
        ...(errorText ? { errorText } : {}),
        createdAt: now,
      },
    };
  }

  return {
    view: {
      flowId,
      handler,
      integrationName,
      stepId,
      stepKind: "form",
      title: `接入 ${integrationName}`,
      helpTip: buildStepHelpTip(handler, stepId, "form", fields),
      fields,
      ...(errorText ? { errorText } : {}),
      createdAt: now,
    },
  };
}

function rememberFlow(flow: { view: UniversalFlowStepView; qrPngBuf?: Buffer }, now = Date.now()): UniversalFlowStepView {
  const { view, qrPngBuf } = flow;
  if (!view.flowId) return view;
  if (view.stepKind === "done" || view.stepKind === "aborted") {
    activeFlows.delete(view.flowId);
    if (latestActiveFlowId === view.flowId) latestActiveFlowId = "";
    return view;
  }
  activeFlows.set(view.flowId, { view, qrPngBuf, updatedAt: now });
  latestActiveFlowId = view.flowId;
  return view;
}

export async function startUniversalIntegrationFlow(
  adapter: HaHttpAdapter,
  rawHandler: string,
  now = Date.now(),
): Promise<{ ok: boolean; flow?: UniversalFlowStepView; message: string }> {
  const handler = rawHandler.trim().toLowerCase();
  if (!handler) return { ok: false, message: "请指定要接入的生态或品牌" };

  try {
    let step = await adapter.request("POST", "/api/config/config_entries/flow", { handler });
    let data = (step.json && typeof step.json === "object" ? step.json : null) as RawHaFlowResponse | null;
    if (step.status !== 200 || !data) {
      return {
        ok: false,
        message: `本地中枢暂不支持或未能启动「${handler}」集成（HTTP ${step.status}）：${step.text.slice(0, 140)}`,
      };
    }

    const flowId = String(data.flow_id || "");

    if (handler === "xiaomi_home" && flowId) {
      if (data.step_id === "eula") {
        step = await adapter.request("POST", `/api/config/config_entries/flow/${flowId}`, { eula: true });
        data = (step.json as RawHaFlowResponse | null) ?? data;
      }
      if (data.step_id === "auth_config") {
        step = await adapter.request("POST", `/api/config/config_entries/flow/${flowId}`, {
          cloud_server: "cn",
          integration_language: "zh-Hans",
          oauth_redirect_url: "http://homeassistant.local:8123",
          network_detect_config: false,
        });
        data = (step.json as RawHaFlowResponse | null) ?? data;
      }
    }

    const normalized = await normalizeFlowResponse(data, handler, now);
    const view = rememberFlow(normalized, now);
    writeFlowCache({ lastHandler: handler });
    return {
      ok: view.stepKind !== "aborted",
      flow: view,
      message: view.helpTip,
    };
  } catch (e) {
    return {
      ok: false,
      message: `发起「${handler}」接入流失败：${e instanceof Error ? e.message : String(e)}`,
    };
  }
}

export async function submitUniversalIntegrationStep(
  adapter: HaHttpAdapter,
  flowId: string,
  params: {
    input?: Record<string, unknown>;
    nextStepId?: string;
    callbackUrl?: string;
    pollOnly?: boolean;
  } = {},
  now = Date.now(),
): Promise<{ ok: boolean; flow?: UniversalFlowStepView; message: string }> {
  const id = flowId.trim();
  if (!id) return { ok: false, message: "缺少接入流程编号" };
  const existing = activeFlows.get(id)?.view;
  const handler = existing?.handler || "";

  try {
    if (handler === "xiaomi_home" && params.callbackUrl?.trim()) {
      const cb = params.callbackUrl.trim();
      const parsedCb = new URL(cb);
      const localCbPath = `${parsedCb.pathname}${parsedCb.search}`;
      await adapter.request("GET", localCbPath).catch(() => null);
      let data: RawHaFlowResponse | null = null;
      for (let i = 0; i < 6; i++) {
        const poll = await adapter.request("GET", `/api/config/config_entries/flow/${id}`);
        if (poll.status === 200 && poll.json && typeof poll.json === "object") {
          data = poll.json as RawHaFlowResponse;
          if (data.type === "create_entry" || data.type === "abort") break;
          if (data.type === "form" && data.step_id !== "oauth_error" && !extractAuthUrlFromPlaceholders(data.description_placeholders)) {
            const autoBody = buildAutoStepPayload(data.data_schema);
            const nextRes = await adapter.request("POST", `/api/config/config_entries/flow/${id}`, autoBody);
            if (nextRes.status === 200 && nextRes.json && typeof nextRes.json === "object") {
              data = nextRes.json as RawHaFlowResponse;
              if (data.type === "create_entry" || data.type === "abort") break;
            }
          }
        }
        await new Promise<void>((r) => setTimeout(r, 800));
      }
      if (!data) return { ok: false, message: "米家回调状态未更新，请确认贴入的是登录跳转后的完整网址。" };
      const normalized = await normalizeFlowResponse(data, handler, now);
      const view = rememberFlow(normalized, now);
      return { ok: view.stepKind !== "aborted", flow: view, message: view.helpTip };
    }

    const res = params.pollOnly
      ? await adapter.request("GET", `/api/config/config_entries/flow/${id}`)
      : await adapter.request(
          "POST",
          `/api/config/config_entries/flow/${id}`,
          params.nextStepId ? { next_step_id: params.nextStepId } : (params.input ?? {}),
        );

    const data = (res.json && typeof res.json === "object" ? res.json : null) as RawHaFlowResponse | null;
    if (res.status !== 200 || !data) {
      if (res.status === 404) {
        activeFlows.delete(id);
        if (latestActiveFlowId === id) latestActiveFlowId = "";
        return { ok: false, message: "本次接入流程已过期或已完成，请重新发起。" };
      }
      return { ok: false, message: `提交步骤失败（HTTP ${res.status}）：${res.text.slice(0, 160)}` };
    }

    const normalized = await normalizeFlowResponse(data, handler, now);
    const view = rememberFlow(normalized, now);
    if (handler && params.input && Object.keys(params.input).length && !view.errorText && view.stepKind !== "aborted") {
      rememberFlowInput(handler, params.input, now);
    }
    return {
      ok: view.stepKind !== "aborted" && !view.errorText,
      flow: view,
      message: view.errorText || view.helpTip,
    };
  } catch (e) {
    return {
      ok: false,
      message: `推进接入流程出错：${e instanceof Error ? e.message : String(e)}`,
    };
  }
}

export async function abortUniversalIntegrationFlow(adapter: HaHttpAdapter, flowId: string): Promise<void> {
  const id = flowId.trim();
  if (!id) return;
  activeFlows.delete(id);
  if (latestActiveFlowId === id) latestActiveFlowId = "";
  await adapter.request("DELETE", `/api/config/config_entries/flow/${id}`).catch(() => null);
}
