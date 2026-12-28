import crypto from "node:crypto";
import { WebSocket } from "ws";
import { discoverSmartDevices, getSmartHomeHubConfig, isLocalHubUrl, setSmartHomeHubConfig } from "./haClient";
import { ensureLocalHomeAssistantRunning } from "./hubSupervisor";
import { sh, sleep } from "./state";

export async function haJsonReq(url: string, method: string, apiPath: string, body?: unknown, token?: string): Promise<{ status: number; json: unknown; text: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12_000);
  try {
    const res = await fetch(`${url}${apiPath}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: ctrl.signal,
    });
    const text = await res.text();
    let json: unknown = null;
    try { json = JSON.parse(text); } catch {  }
    return { status: res.status, json, text };
  } finally {
    clearTimeout(timer);
  }
}

async function mintHaLongLivedToken(haHttpUrl: string, accessToken: string): Promise<string> {
  const wsUrl = haHttpUrl.replace(/^http/i, "ws") + "/api/websocket";
  return new Promise<string>((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => { ws.close(); reject(new Error("HA WebSocket 签发令牌超时")); }, 10_000);
    ws.on("message", (raw) => {
      try {
        const m = JSON.parse(String(raw)) as { type?: string; id?: number; success?: boolean; result?: unknown };
        if (m.type === "auth_required") {
          ws.send(JSON.stringify({ type: "auth", access_token: accessToken }));
        } else if (m.type === "auth_ok") {
          ws.send(JSON.stringify({ id: 1, type: "auth/long_lived_access_token", client_name: "Partita", lifespan: 3650 }));
        } else if (m.type === "auth_invalid") {
          clearTimeout(timer); ws.close(); reject(new Error("HA WebSocket 鉴权失败"));
        } else if (m.id === 1) {
          clearTimeout(timer); ws.close();
          if (m.success && typeof m.result === "string") resolve(m.result);
          else reject(new Error("签发长期令牌失败"));
        }
      } catch (e) {
        clearTimeout(timer); ws.close(); reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
    ws.on("error", (e) => { clearTimeout(timer); reject(e); });
  });
}

export async function checkXiaomiIntegrationConfigured(url: string, token: string): Promise<boolean> {
  if (!token) return false;
  try {
    const r = await haJsonReq(url, "GET", "/api/config/config_entries/entry", undefined, token);
    if (r.status === 200 && Array.isArray(r.json)) {
      return (r.json as Array<{ domain?: string; state?: string }>).some((e) => e.domain === "xiaomi_home");
    }
  } catch {  }
  return false;
}

export async function bootstrapLocalHomeAssistant(): Promise<{
  ok: boolean;
  hubReachable: boolean;
  tokenSet: boolean;
  xiaomiConfigured: boolean;
  message: string;
}> {
  const cfg = getSmartHomeHubConfig();
  if (!isLocalHubUrl(cfg.url)) {
    return { ok: false, hubReachable: false, tokenSet: cfg.tokenSet, xiaomiConfigured: false, message: "仅支持对本机/局域网中枢执行自动初始化。" };
  }
  await ensureLocalHomeAssistantRunning({ waitReadyMs: 25_000 }).catch(() => null);
  try {
    const ob = await haJsonReq(cfg.url, "GET", "/api/onboarding");
    if (ob.status === 200 && Array.isArray(ob.json)) {
      const steps = ob.json as Array<{ step?: string; done?: boolean }>;
      const userStep = steps.find((s) => s.step === "user");
      if (userStep && !userStep.done) {
        const pwd = crypto.randomBytes(18).toString("base64url");
        const u = await haJsonReq(cfg.url, "POST", "/api/onboarding/users", {
          client_id: `${cfg.url}/`,
          name: "Partita Hub",
          username: "partita",
          password: pwd,
          language: "zh-Hans",
        });
        const authCode = (u.json as { auth_code?: string } | null)?.auth_code;
        if (!authCode) throw new Error("创建本地中枢账号失败");

        const form = new URLSearchParams({
          grant_type: "authorization_code",
          code: authCode,
          client_id: `${cfg.url}/`,
        });
        const tokRes = await fetch(`${cfg.url}/auth/token`, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: form.toString(),
        });
        const tokJson = (await tokRes.json()) as { access_token?: string };
        if (!tokRes.ok || !tokJson.access_token) throw new Error("换取临时令牌失败");

        await haJsonReq(cfg.url, "POST", "/api/onboarding/core_config", {}, tokJson.access_token);
        await haJsonReq(cfg.url, "POST", "/api/onboarding/analytics", {}, tokJson.access_token);
        await haJsonReq(cfg.url, "POST", "/api/onboarding/integration", {
          client_id: `${cfg.url}/`,
          redirect_uri: `${cfg.url}/?auth_callback=1`,
        }, tokJson.access_token);

        const llt = await mintHaLongLivedToken(cfg.url, tokJson.access_token);
        setSmartHomeHubConfig({ url: cfg.url, token: llt });
      }
    }
    const latest = getSmartHomeHubConfig();
    const xiaomiConfigured = await checkXiaomiIntegrationConfigured(latest.url, latest.token);
    return {
      ok: true,
      hubReachable: true,
      tokenSet: latest.tokenSet,
      xiaomiConfigured,
      message: latest.tokenSet
        ? (xiaomiConfigured ? "本地智能家居中枢与米家生态均已就绪。" : "本地智能家居中枢已自动就绪，可一键授权接入米家。")
        : "中枢在线，但尚未获取到令牌。",
    };
  } catch (e) {
    return {
      ok: false,
      hubReachable: false,
      tokenSet: cfg.tokenSet,
      xiaomiConfigured: false,
      message: `连不上本地中枢（${cfg.url}）：${e instanceof Error ? e.message : String(e)}`,
    };
  }
}

function extractHrefFromPlaceholders(placeholders: Record<string, unknown> | null | undefined): string {
  if (!placeholders || typeof placeholders !== "object") return "";
  for (const v of Object.values(placeholders)) {
    if (typeof v !== "string") continue;
    const m = /href=["'](https?:\/\/[^"']+)["']/i.exec(v) || /(https?:\/\/account\.xiaomi\.com\/[^\s"'<>]+)/i.exec(v);
    if (m) return m[1];
  }
  return "";
}

export async function startXiaomiHomeAuth(): Promise<{
  ok: boolean;
  flowId?: string;
  authUrl?: string;
  message: string;
}> {
  const boot = await bootstrapLocalHomeAssistant();
  if (!boot.ok || !boot.tokenSet) return { ok: false, message: boot.message };

  const { url, token } = getSmartHomeHubConfig();
  try {
    let step = await haJsonReq(url, "POST", "/api/config/config_entries/flow", { handler: "xiaomi_home" }, token);
    let data = step.json as { flow_id?: string; step_id?: string; type?: string; description_placeholders?: Record<string, unknown>; data_schema?: Array<{ name?: string; options?: unknown; default?: unknown }> } | null;
    if (step.status !== 200 || !data?.flow_id) {
      return { ok: false, message: `启动小米集成失败（HTTP ${step.status}）：${step.text.slice(0, 160)}` };
    }
    const flowId = data.flow_id;

    if (data.step_id === "eula") {
      step = await haJsonReq(url, "POST", `/api/config/config_entries/flow/${flowId}`, { eula: true }, token);
      data = step.json as typeof data;
    }

    if (data?.step_id === "auth_config") {
      step = await haJsonReq(url, "POST", `/api/config/config_entries/flow/${flowId}`, {
        cloud_server: "cn",
        integration_language: "zh-Hans",
        oauth_redirect_url: "http://homeassistant.local:8123",
        network_detect_config: false,
      }, token);
      data = step.json as typeof data;
    }

    const authUrl = extractHrefFromPlaceholders(data?.description_placeholders);
    if (!authUrl) {
      return { ok: false, message: `未拿到小米授权链接（当前步骤：${data?.step_id || "unknown"}）` };
    }
    sh.activeXiaomiFlow = { flowId, authUrl, createdAt: Date.now() };
    return {
      ok: true,
      flowId,
      authUrl,
      message: "已生成小米官方授权链接，请在浏览器登录同意后，将跳转后的网址粘贴回来即可自动完成接入。",
    };
  } catch (e) {
    return { ok: false, message: `发起小米授权出错：${e instanceof Error ? e.message : String(e)}` };
  }
}

function buildAutoStepPayload(schema: unknown): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  if (!Array.isArray(schema)) return payload;
  for (const raw of schema as Array<Record<string, unknown>>) {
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

let lastXiaomiSyncAt = 0;
const XIAOMI_SYNC_MIN_GAP_MS = 15_000;

export async function syncXiaomiHomeDevices(
  url: string,
  token: string,
  opts: { force?: boolean; now?: number } = {},
): Promise<{ ok: boolean; added: number; changed: boolean; skipped?: boolean; error?: string }> {
  const now = opts.now ?? Date.now();
  if (!opts.force && lastXiaomiSyncAt > 0 && now - lastXiaomiSyncAt < XIAOMI_SYNC_MIN_GAP_MS) {
    return { ok: true, added: 0, changed: false, skipped: true };
  }
  try {
    const entriesRes = await haJsonReq(url, "GET", "/api/config/config_entries/entry", undefined, token);
    if (entriesRes.status !== 200 || !Array.isArray(entriesRes.json)) {
      return { ok: false, added: 0, changed: false, error: `list entries HTTP ${entriesRes.status}` };
    }
    const xiaomiEntries = (entriesRes.json as Array<{ entry_id?: string; domain?: string; state?: string }>)
      .filter((e) => e.domain === "xiaomi_home" && e.entry_id && e.state === "loaded");
    if (!xiaomiEntries.length) return { ok: true, added: 0, changed: false, skipped: true };

    lastXiaomiSyncAt = now;
    let totalAdded = 0;
    let anyChanged = false;
    for (const entry of xiaomiEntries) {
      let step = await haJsonReq(url, "POST", "/api/config/config_entries/options/flow", { handler: entry.entry_id }, token);
      let data = step.json as { flow_id?: string; step_id?: string; type?: string; data_schema?: unknown; description_placeholders?: Record<string, unknown> } | null;
      if (step.status !== 200 || !data?.flow_id) continue;
      const flowId = data.flow_id;

      for (let round = 0; round < 6 && data?.type === "form"; round++) {
        const payload = buildAutoStepPayload(data.data_schema);
        if (data.step_id === "config_options") {
          payload.update_devices = true;
          payload.update_user_info = false;
          payload.network_detect_config = false;
          payload.update_lan_ctrl_config = false;
          payload.update_trans_rules = false;
        } else if (data.step_id === "homes_select") {
          payload.devices_filter = false;
          if (Array.isArray(data.data_schema)) {
            const homeField = (data.data_schema as Array<Record<string, unknown>>).find((f) => f.name === "home_infos");
            if (homeField?.options && typeof homeField.options === "object") {
              payload.home_infos = Array.isArray(homeField.options)
                ? homeField.options.map((o) => (Array.isArray(o) ? o[0] : o))
                : Object.keys(homeField.options as Record<string, unknown>);
            }
          }
        } else if (data.step_id === "config_confirm") {
          const added = Number(data.description_placeholders?.devices_add ?? 0) || 0;
          const removed = Number(data.description_placeholders?.devices_remove ?? 0) || 0;
          totalAdded += added;
          if (added > 0 || removed > 0) anyChanged = true;
          payload.confirm = true;
        }
        step = await haJsonReq(url, "POST", `/api/config/config_entries/options/flow/${flowId}`, payload, token);
        data = step.json as typeof data;
      }
      if (data?.type === "form" && data.flow_id) {
        await haJsonReq(url, "DELETE", `/api/config/config_entries/options/flow/${data.flow_id}`, undefined, token).catch(() => null);
      }
    }
    if (anyChanged) {
      console.log(`[智能家居] 米家云端设备列表已自动同步：新增 ${totalAdded} 台，等待实体就绪…`);
    }
    return { ok: true, added: totalAdded, changed: anyChanged };
  } catch (e) {
    return { ok: false, added: 0, changed: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function completeXiaomiHomeAuth(params: { flowId?: string; callbackUrl?: string }): Promise<{
  ok: boolean;
  finished?: boolean;
  discoveredCount?: number;
  message: string;
}> {
  const { url, token } = getSmartHomeHubConfig();
  if (!token) return { ok: false, message: "本地中枢令牌尚未就绪。" };
  const flowId = (params.flowId || sh.activeXiaomiFlow?.flowId || "").trim();
  if (!flowId) return { ok: false, message: "请先点「获取小米官方授权链接」。" };

  const rawCb = (params.callbackUrl || "").trim();
  if (rawCb) {
    try {
      const parsed = new URL(rawCb);
      if (!parsed.pathname.startsWith("/api/webhook/")) {
        return { ok: false, message: "粘贴的地址不对：请粘贴小米授权后浏览器跳转的 http://homeassistant.local:8123/api/webhook/... 完整地址。" };
      }
      const localCbUrl = `${url}${parsed.pathname}${parsed.search}`;
      const cbRes = await fetch(localCbUrl, { method: "GET" });
      if (!cbRes.ok) {
        return { ok: false, message: `本机回调返回 HTTP ${cbRes.status}，请确认网址复制完整或重新生成授权链接。` };
      }
    } catch {
      return { ok: false, message: "回调网址格式无效，请完整复制浏览器地址栏里的 URL。" };
    }
  }

  type HaFlowStep = { type?: string; step_id?: string; data_schema?: unknown; errors?: Record<string, unknown>; title?: string };
  const asFlow = (v: unknown): HaFlowStep | null => (v && typeof v === "object" ? (v as HaFlowStep) : null);
  try {
    let data: HaFlowStep | null = null;
    for (let attempt = 0; attempt < 10; attempt++) {
      const r = await haJsonReq(url, "GET", `/api/config/config_entries/flow/${flowId}`, undefined, token);
      if (r.status === 404) {
        const hasXiaomi = await checkXiaomiIntegrationConfigured(url, token);
        if (hasXiaomi) {
          sh.activeXiaomiFlow = null;
          const disc = await discoverSmartDevices();
          return {
            ok: true,
            finished: true,
            discoveredCount: disc.newDevices.length,
            message: `米家账号已接入成功！自动发现 ${disc.newDevices.length} 台新设备。`,
          };
        }
        return { ok: false, message: "授权流程已过期，请重新点一次「连接米家账号」。" };
      }
      data = asFlow(r.json);
      if (data?.type !== "progress") break;
      await sleep(700);
    }

    for (let stepGuard = 0; stepGuard < 6 && data; stepGuard++) {
      const cur: HaFlowStep = data;
      if (cur.type === "create_entry") {
        sh.activeXiaomiFlow = null;
        await sleep(1500);
        const disc = await discoverSmartDevices();
        return {
          ok: true,
          finished: true,
          discoveredCount: disc.newDevices.length,
          message: `米家账号接入成功！已自动发现 ${disc.newDevices.length} 台新设备。`,
        };
      }
      if (cur.type === "abort") {
        sh.activeXiaomiFlow = null;
        return { ok: false, message: `授权未完成（${cur.step_id || "aborted"}），请重试。` };
      }
      if (cur.type === "form") {
        const body = buildAutoStepPayload(cur.data_schema);
        const next = await haJsonReq(url, "POST", `/api/config/config_entries/flow/${flowId}`, body, token);
        data = asFlow(next.json);
        if (data?.type === "progress") {
          for (let wait = 0; wait < 8; wait++) {
            await sleep(700);
            const poll = await haJsonReq(url, "GET", `/api/config/config_entries/flow/${flowId}`, undefined, token);
            data = asFlow(poll.json);
            if (data?.type !== "progress") break;
          }
        }
        continue;
      }
      break;
    }

    return { ok: false, message: `小米授权尚未完成（当前仍在 ${data?.step_id || "等待回调"}），请确认已在浏览器点过「同意授权」并把跳转后的网址粘进来。` };
  } catch (e) {
    return { ok: false, message: `完成小米授权失败：${e instanceof Error ? e.message : String(e)}` };
  }
}
