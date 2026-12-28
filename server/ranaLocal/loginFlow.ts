import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import QRCode from "qrcode";
import WebSocket from "ws";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import {
  clearPlatformAuth,
  getPlatformAuthView,
  getPlatformCookieHeader,
  parseCookieInput,
  savePlatformAuth,
  updatePlatformVerification,
  validatePlatformCookies,
  type RanaPlatform,
  type RanaPlatformAuthView,
} from "./authStore";

const DESKTOP_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const BILI_QR_GEN_URL = "https://passport.bilibili.com/x/passport-login/web/qrcode/generate";
const BILI_QR_POLL_URL = "https://passport.bilibili.com/x/passport-login/web/qrcode/poll";
const BILI_NAV_URL = "https://api.bilibili.com/x/web-interface/nav";

const DOUYIN_LOGIN_URL = "https://www.douyin.com/user/self?showTab=favorite_collection";
const BILI_SPACE_URL = "https://space.bilibili.com/";

export interface BilibiliQrSessionView {
  ok: boolean;
  status: "waiting" | "scanned" | "confirmed" | "expired" | "error";
  qrcodeKey?: string;
  qrDataUrl?: string;
  expiresAt?: number;
  auth?: RanaPlatformAuthView;
  note: string;
}

export interface BrowserLoginLaunchResult {
  ok: boolean;
  platform: RanaPlatform;
  port: number;
  alreadyOpen?: boolean;
  note: string;
}

export interface BrowserLoginCaptureResult {
  ok: boolean;
  platform: RanaPlatform;
  loggedIn: boolean;
  auth: RanaPlatformAuthView;
  note: string;
}

export interface DouyinCdpExtractedItem {
  id: string;
  externalId: string;
  url: string;
  title: string;
  author: string;
  rawText: string;
}

let activeBiliQr: { qrcodeKey: string; qrDataUrl: string; expiresAt: number } | null = null;

export function ranaLoginCdpPort(): number {
  const n = Number(process.env.PARTITA_RANA_CDP_PORT);
  return Number.isFinite(n) && n >= 1024 && n <= 65535 ? Math.floor(n) : 9225;
}

export function ranaBrowserProfileDir(): string {
  return dataPath("rana-browser-profile");
}

function findLocalChromiumBin(): string | null {
  const cands =
    process.platform === "win32"
      ? [
          "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
          "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
          "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
          path.join(process.env.LOCALAPPDATA || "", "Microsoft\\Edge\\Application\\msedge.exe"),
          path.join(process.env.LOCALAPPDATA || "", "Google\\Chrome\\Application\\chrome.exe"),
        ]
      : process.platform === "darwin"
        ? [
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          ]
        : ["/usr/bin/microsoft-edge", "/usr/bin/google-chrome", "/usr/bin/chromium"];
  return cands.find((p) => p && fs.existsSync(p)) ?? null;
}

function parseSetCookieHeaders(res: Response): Record<string, string> {
  const out: Record<string, string> = {};
  const headersAny = res.headers as unknown as { getSetCookie?: () => string[]; get: (k: string) => string | null };
  const list = typeof headersAny.getSetCookie === "function"
    ? headersAny.getSetCookie()
    : (res.headers.get("set-cookie") ? [res.headers.get("set-cookie")!] : []);
  for (const raw of list) {
    const first = String(raw || "").split(";")[0];
    const eq = first.indexOf("=");
    if (eq <= 0) continue;
    const k = first.slice(0, eq).trim();
    const v = first.slice(eq + 1).trim();
    if (k && v) out[k] = v;
  }
  return out;
}

function extractBiliQueryCookies(redirectUrl: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!redirectUrl) return out;
  try {
    const u = new URL(redirectUrl);
    for (const key of ["DedeUserID", "DedeUserID__ckMd5", "SESSDATA", "bili_jct", "Expires"]) {
      const val = u.searchParams.get(key);
      if (val && val.trim()) out[key] = val.trim();
    }
  } catch {  }
  return out;
}

export async function fetchBilibiliNavProfile(
  cookieHeader: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; isLogin: boolean; uname: string; mid: string; error?: string }> {
  try {
    const r = await fetchImpl(BILI_NAV_URL, {
      headers: {
        "User-Agent": DESKTOP_UA,
        Referer: "https://www.bilibili.com/",
        Cookie: cookieHeader,
      },
      signal: AbortSignal.timeout(10_000),
    });
    const j = (await r.json()) as {
      code?: number;
      data?: { isLogin?: boolean; uname?: string; mid?: number | string };
      message?: string;
    };
    const isLogin = j.code === 0 && Boolean(j.data?.isLogin);
    return {
      ok: r.ok,
      isLogin,
      uname: String(j.data?.uname ?? "").trim(),
      mid: j.data?.mid !== undefined && j.data?.mid !== null ? String(j.data.mid) : "",
      ...(isLogin ? {} : { error: j.message || "未登录或登录态已失效" }),
    };
  } catch (e) {
    return { ok: false, isLogin: false, uname: "", mid: "", error: e instanceof Error ? e.message : "网络请求失败" };
  }
}

export async function startBilibiliQrLogin(fetchImpl: typeof fetch = fetch): Promise<BilibiliQrSessionView> {
  if (privacyOn()) {
    return { ok: false, status: "error", note: "隐私模式开启中，已暂停登录外联" };
  }
  try {
    const r = await fetchImpl(BILI_QR_GEN_URL, {
      headers: { "User-Agent": DESKTOP_UA, Referer: "https://passport.bilibili.com/login" },
      signal: AbortSignal.timeout(10_000),
    });
    const j = (await r.json()) as { code?: number; message?: string; data?: { url?: string; qrcode_key?: string } };
    const url = j.data?.url?.trim() || "";
    const qrcodeKey = j.data?.qrcode_key?.trim() || "";
    if (j.code !== 0 || !url || !qrcodeKey) {
      return { ok: false, status: "error", note: `获取 B站登录二维码失败：${j.message || `code=${j.code}`}` };
    }
    const qrDataUrl = await QRCode.toDataURL(url, { width: 220, margin: 1 });
    const expiresAt = Date.now() + 175_000;
    activeBiliQr = { qrcodeKey, qrDataUrl, expiresAt };
    return {
      ok: true,
      status: "waiting",
      qrcodeKey,
      qrDataUrl,
      expiresAt,
      note: "请用手机哔哩哔哩 App 扫描下方二维码登录",
    };
  } catch (e) {
    return {
      ok: false,
      status: "error",
      note: `请求 B站二维码接口失败：${e instanceof Error ? e.message : String(e)}`,
    };
  }
}

export async function pollBilibiliQrLogin(
  qrcodeKeyInput?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<BilibiliQrSessionView> {
  if (privacyOn()) {
    return { ok: false, status: "error", note: "隐私模式开启中，已暂停登录外联" };
  }
  const qrcodeKey = (qrcodeKeyInput || activeBiliQr?.qrcodeKey || "").trim();
  if (!qrcodeKey) {
    return { ok: false, status: "expired", note: "当前没有进行中的 B站扫码会话，请重新生成二维码" };
  }
  try {
    const r = await fetchImpl(`${BILI_QR_POLL_URL}?qrcode_key=${encodeURIComponent(qrcodeKey)}`, {
      headers: { "User-Agent": DESKTOP_UA, Referer: "https://passport.bilibili.com/login" },
      signal: AbortSignal.timeout(10_000),
    });
    const j = (await r.json()) as {
      code?: number;
      message?: string;
      data?: { code?: number; message?: string; url?: string; refresh_token?: string };
    };
    const subCode = Number(j.data?.code ?? -1);
    if (subCode === 86101) {
      return {
        ok: true,
        status: "waiting",
        qrcodeKey,
        qrDataUrl: activeBiliQr?.qrcodeKey === qrcodeKey ? activeBiliQr.qrDataUrl : undefined,
        expiresAt: activeBiliQr?.expiresAt,
        note: "等待手机 B站 App 扫码…",
      };
    }
    if (subCode === 86090) {
      return {
        ok: true,
        status: "scanned",
        qrcodeKey,
        qrDataUrl: activeBiliQr?.qrcodeKey === qrcodeKey ? activeBiliQr.qrDataUrl : undefined,
        expiresAt: activeBiliQr?.expiresAt,
        note: "已扫码！请在手机 B站 App 中点击「确认登录」",
      };
    }
    if (subCode === 86038) {
      if (activeBiliQr?.qrcodeKey === qrcodeKey) activeBiliQr = null;
      return { ok: false, status: "expired", note: "二维码已过期，请重新点击「扫码登录 B站」" };
    }
    if (subCode !== 0) {
      return { ok: false, status: "error", note: `B站扫码返回异常：${j.data?.message || j.message || `code=${subCode}`}` };
    }

    const cookies: Record<string, string> = {
      ...extractBiliQueryCookies(j.data?.url || ""),
      ...parseSetCookieHeaders(r),
    };
    const cookieHeader = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join("; ");
    const nav = await fetchBilibiliNavProfile(cookieHeader, fetchImpl);
    const saved = savePlatformAuth("bilibili", cookies, {
      accountName: nav.uname || "B站用户",
      accountId: nav.mid || cookies.DedeUserID || "",
      loginMethod: "qrcode",
      expiresHint: nav.isLogin ? "登录态有效（已在线核验）" : "已扫码保存",
    });
    activeBiliQr = null;
    if (!saved.ok) {
      return { ok: false, status: "error", note: saved.note };
    }
    return {
      ok: true,
      status: "confirmed",
      auth: saved.view,
      note: `✅ B站扫码登录成功：${saved.view.accountName}${saved.view.accountId ? ` (UID ${saved.view.accountId})` : ""}`,
    };
  } catch (e) {
    return {
      ok: false,
      status: "error",
      note: `查询 B站扫码状态失败：${e instanceof Error ? e.message : String(e)}`,
    };
  }
}

export function cancelBilibiliQrLogin(): void {
  activeBiliQr = null;
}

export async function verifyRanaPlatformLogin(
  platform: RanaPlatform,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; auth: RanaPlatformAuthView; note: string }> {
  if (privacyOn()) {
    return { ok: false, auth: getPlatformAuthView(platform), note: "隐私模式开启中，已暂停在线核验" };
  }
  const cookieHeader = getPlatformCookieHeader(platform);
  if (!cookieHeader) {
    return { ok: false, auth: getPlatformAuthView(platform), note: `${platform === "bilibili" ? "B站" : "抖音"}尚未登录` };
  }
  if (platform === "bilibili") {
    const nav = await fetchBilibiliNavProfile(cookieHeader, fetchImpl);
    if (!nav.ok) {
      return { ok: false, auth: getPlatformAuthView("bilibili"), note: `网络异常，暂时无法核验 B站登录态：${nav.error || ""}` };
    }
    const auth = updatePlatformVerification("bilibili", {
      ...(nav.uname ? { accountName: nav.uname } : {}),
      ...(nav.mid ? { accountId: nav.mid } : {}),
      valid: nav.isLogin,
      expiresHint: nav.isLogin ? "登录态有效（已在线核验）" : "登录态已过期，请重新扫码",
    });
    return {
      ok: nav.isLogin,
      auth,
      note: nav.isLogin
        ? `✅ B站登录态有效：${auth.accountName}${auth.accountId ? ` (UID ${auth.accountId})` : ""}`
        : "⚠️ B站登录态已过期，请点击「扫码登录 B站」重新获取",
    };
  }

  const cur = getPlatformAuthView("douyin");
  const auth = updatePlatformVerification("douyin", {
    valid: cur.loggedIn,
    expiresHint: cur.loggedIn ? "已保存抖音会话（可在登录窗口验证）" : "未登录",
  });
  return {
    ok: cur.loggedIn,
    auth,
    note: cur.loggedIn
      ? `✅ 抖音已保存 ${cur.cookieCount} 项登录态字段（最近更新于 ${new Date(cur.updatedAt).toLocaleString("zh-CN")}）`
      : "尚未保存抖音登录态，请先打开抖音登录窗口扫码",
  };
}

export async function importRanaPlatformCookie(
  platform: RanaPlatform,
  rawCookie: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; auth: RanaPlatformAuthView; note: string }> {
  const cookies = parseCookieInput(rawCookie);
  const check = validatePlatformCookies(platform, cookies);
  if (!check.ok) {
    return { ok: false, auth: getPlatformAuthView(platform), note: check.reason || "Cookie 校验失败" };
  }
  let accountName = "";
  let accountId = cookies.DedeUserID || cookies.uid_tt || "";
  let expiresHint = "已通过 Cookie 导入";

  if (platform === "bilibili" && !privacyOn()) {
    const header = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join("; ");
    const nav = await fetchBilibiliNavProfile(header, fetchImpl);
    if (nav.ok && !nav.isLogin) {
      return { ok: false, auth: getPlatformAuthView("bilibili"), note: "导入的 B站 Cookie 无效或已过期，请检查后重试或改用扫码登录" };
    }
    if (nav.isLogin) {
      accountName = nav.uname;
      accountId = nav.mid || accountId;
      expiresHint = "登录态有效（已在线核验）";
    }
  }
  const saved = savePlatformAuth(platform, cookies, {
    accountName: accountName || (platform === "bilibili" ? "B站用户" : "抖音用户"),
    accountId,
    loginMethod: "cookie",
    expiresHint,
  });
  return { ok: saved.ok, auth: saved.view, note: saved.note };
}

export function logoutRanaPlatform(platform: RanaPlatform): { ok: boolean; auth: RanaPlatformAuthView; note: string } {
  const auth = clearPlatformAuth(platform);
  return { ok: true, auth, note: `已清除本机保存的${platform === "bilibili" ? "B站" : "抖音"}登录态` };
}

interface CdpTargetInfo {
  id: string;
  type: string;
  title: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

async function probeRanaCdpTargets(port = ranaLoginCdpPort()): Promise<CdpTargetInfo[]> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(1500) });
    if (!r.ok) return [];
    const arr = (await r.json()) as unknown;
    return Array.isArray(arr) ? (arr as CdpTargetInfo[]) : [];
  } catch {
    return [];
  }
}

async function runCdpCommand(wsUrl: string, method: string, params: Record<string, unknown> = {}, timeoutMs = 8000): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let settled = false;
    const finish = (err: Error | null, res?: Record<string, unknown>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws.close(); } catch {  }
      if (err) reject(err);
      else resolve(res ?? {});
    };
    const timer = setTimeout(() => finish(new Error(`CDP ${method} 超时`)), timeoutMs);
    ws.on("open", () => {
      ws.send(JSON.stringify({ id: 1, method, params }));
    });
    ws.on("message", (buf) => {
      try {
        const msg = JSON.parse(String(buf)) as { id?: number; result?: Record<string, unknown>; error?: { message?: string } };
        if (msg.id !== 1) return;
        if (msg.error) finish(new Error(msg.error.message || `CDP ${method} 错误`));
        else finish(null, msg.result ?? {});
      } catch {  }
    });
    ws.on("error", (e) => finish(e instanceof Error ? e : new Error(String(e))));
  });
}

export async function openRanaBrowserLogin(platform: RanaPlatform): Promise<BrowserLoginLaunchResult> {
  const port = ranaLoginCdpPort();
  if (privacyOn()) {
    return { ok: false, platform, port, note: "隐私模式开启中，已暂停打开外联登录窗口" };
  }
  const targetUrl = platform === "douyin" ? DOUYIN_LOGIN_URL : BILI_SPACE_URL;
  const existing = await probeRanaCdpTargets(port);
  if (existing.length > 0) {
    const page = existing.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
    if (page?.webSocketDebuggerUrl) {
      const hostHint = platform === "douyin" ? "douyin.com" : "bilibili.com";
      if (!page.url.includes(hostHint)) {
        await runCdpCommand(page.webSocketDebuggerUrl, "Page.navigate", { url: targetUrl }).catch(() => null);
      }
    }
    return {
      ok: true,
      platform,
      port,
      alreadyOpen: true,
      note: `独立登录窗口已打开（127.0.0.1:${port}），请在窗口内完成${platform === "douyin" ? "抖音" : "B站"}扫码登录，再点击「获取登录态」`,
    };
  }

  const exe = findLocalChromiumBin();
  if (!exe) {
    return {
      ok: false,
      platform,
      port,
      note: "本机未找到 Microsoft Edge 或 Google Chrome，可使用下方的「手动导入 Cookie」方式接入",
    };
  }

  const profileDir = ranaBrowserProfileDir();
  fs.mkdirSync(profileDir, { recursive: true });
  try {
    const child = spawn(
      exe,
      [
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${profileDir}`,
        "--window-size=1120,820",
        "--no-first-run",
        "--no-default-browser-check",
        targetUrl,
      ],
      { detached: true, stdio: "ignore", windowsHide: false },
    );
    child.unref();
  } catch (e) {
    return {
      ok: false,
      platform,
      port,
      note: `启动独立登录窗口失败：${e instanceof Error ? e.message : String(e)}`,
    };
  }

  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 250));
    const targets = await probeRanaCdpTargets(port);
    if (targets.length > 0) {
      return {
        ok: true,
        platform,
        port,
        note: `已打开独立${platform === "douyin" ? "抖音" : "B站"}登录窗口，请用手机扫码登录完成后回到控制台点「获取登录态」`,
      };
    }
  }
  return {
    ok: false,
    platform,
    port,
    note: `已尝试打开浏览器，但 5 秒内未连上调试端口 ${port}（请确认端口未被占用）`,
  };
}

export async function captureRanaBrowserLogin(
  platform: RanaPlatform,
  fetchImpl: typeof fetch = fetch,
): Promise<BrowserLoginCaptureResult> {
  if (privacyOn()) {
    return { ok: false, platform, loggedIn: false, auth: getPlatformAuthView(platform), note: "隐私模式开启中，已暂停读取登录态" };
  }
  const port = ranaLoginCdpPort();
  const targets = await probeRanaCdpTargets(port);
  const page =
    targets.find((t) => t.type === "page" && t.url.includes(platform === "douyin" ? "douyin.com" : "bilibili.com") && t.webSocketDebuggerUrl)
    ?? targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);

  if (!page?.webSocketDebuggerUrl) {
    return {
      ok: false,
      platform,
      loggedIn: false,
      auth: getPlatformAuthView(platform),
      note: `未检测到已打开的独立登录窗口，请先点「打开${platform === "douyin" ? "抖音" : "B站"}登录窗口」完成扫码`,
    };
  }

  const urls = platform === "douyin"
    ? ["https://www.douyin.com", "https://www.iesdouyin.com", "https://sso.douyin.com"]
    : ["https://www.bilibili.com", "https://api.bilibili.com", "https://passport.bilibili.com"];

  let rawCookies: Array<{ name?: string; value?: string }> = [];
  try {
    const res = await runCdpCommand(page.webSocketDebuggerUrl, "Network.getCookies", { urls });
    if (Array.isArray(res.cookies)) rawCookies = res.cookies as Array<{ name?: string; value?: string }>;
  } catch (e) {
    return {
      ok: false,
      platform,
      loggedIn: false,
      auth: getPlatformAuthView(platform),
      note: `读取登录窗口 Cookie 失败：${e instanceof Error ? e.message : String(e)}`,
    };
  }

  const map: Record<string, string> = {};
  for (const c of rawCookies) {
    if (c.name && c.value) map[c.name] = c.value;
  }
  const check = validatePlatformCookies(platform, map);
  if (!check.ok) {
    return {
      ok: false,
      platform,
      loggedIn: false,
      auth: getPlatformAuthView(platform),
      note: check.reason || "窗口内尚未完成登录，请扫码确认后再试",
    };
  }

  let accountName = "";
  let accountId = map.DedeUserID || map.uid_tt || "";
  let expiresHint = "已从登录窗口加密获取";

  if (platform === "bilibili") {
    const header = Object.entries(map).map(([k, v]) => `${k}=${v}`).join("; ");
    const nav = await fetchBilibiliNavProfile(header, fetchImpl);
    if (nav.isLogin) {
      accountName = nav.uname;
      accountId = nav.mid || accountId;
      expiresHint = "登录态有效（已在线核验）";
    }
  } else {
    try {
      const ev = await runCdpCommand(page.webSocketDebuggerUrl, "Runtime.evaluate", {
        expression: `(() => {
          const el = document.querySelector('h1, [data-e2e="user-info"] h1, [class*="nickname"], [class*="account-name"]');
          const t = (el && el.textContent ? el.textContent : "").trim();
          return t && t.length <= 32 ? t : "";
        })()`,
        returnByValue: true,
      });
      const val = (ev.result as { value?: unknown } | undefined)?.value;
      if (typeof val === "string" && val.trim()) accountName = val.trim();
    } catch {  }
  }

  const saved = savePlatformAuth(platform, map, {
    accountName: accountName || (platform === "douyin" ? "抖音用户" : "B站用户"),
    accountId,
    loginMethod: "browser",
    expiresHint,
  });
  return {
    ok: saved.ok,
    platform,
    loggedIn: saved.ok,
    auth: saved.view,
    note: saved.ok
      ? `✅ 已成功获取${platform === "douyin" ? "抖音" : "B站"}登录态（${saved.view.accountName}，${saved.view.cookieCount} 项 Cookie 已加密存本机）`
      : saved.note,
  };
}

export async function extractDouyinFavoritesFromCdp(): Promise<{ ok: boolean; items: DouyinCdpExtractedItem[]; note: string }> {
  if (privacyOn()) return { ok: false, items: [], note: "隐私模式开启中" };
  const port = ranaLoginCdpPort();
  const targets = await probeRanaCdpTargets(port);
  const page = targets.find((t) => t.type === "page" && t.url.includes("douyin.com") && t.webSocketDebuggerUrl);
  if (!page?.webSocketDebuggerUrl) {
    return { ok: false, items: [], note: "未检测到打开的抖音登录窗口" };
  }
  try {
    const ev = await runCdpCommand(page.webSocketDebuggerUrl, "Runtime.evaluate", {
      expression: `(() => {
        const anchors = Array.from(document.querySelectorAll('a[href*="/video/"], a[href*="/note/"]'));
        const seen = new Set();
        const out = [];
        for (const a of anchors) {
          const href = a.getAttribute('href') || '';
          const m = href.match(/\\/(video|note)\\/(\\d{8,24})/);
          if (!m) continue;
          const id = m[2];
          if (seen.has(id)) continue;
          seen.add(id);
          const card = a.closest('li, [class*="card"], [class*="item"], div') || a;
          const imgAlt = (card.querySelector('img')?.getAttribute('alt') || '').trim();
          const pText = (card.querySelector('p')?.textContent || '').trim();
          const aText = (a.textContent || '').trim();
          const rawTitle = (imgAlt.length >= 4 ? imgAlt : pText.length >= 4 ? pText : aText).replace(/\\s+/g, ' ').trim();
          if (rawTitle.length < 3) continue;
          const authorEl = card.querySelector('[class*="author"], [class*="user-name"], [data-e2e*="author"]');
          const author = (authorEl?.textContent || '').replace(/^@/, '').trim().slice(0, 32);
          out.push({
            id: 'dy:' + id,
            externalId: id,
            url: 'https://www.douyin.com/' + m[1] + '/' + id,
            title: rawTitle.slice(0, 140),
            author,
            rawText: rawTitle.slice(0, 500),
          });
          if (out.length >= 60) break;
        }
        return out;
      })()`,
      returnByValue: true,
    });
    const list = (ev.result as { value?: unknown } | undefined)?.value;
    const items = Array.isArray(list) ? (list as DouyinCdpExtractedItem[]) : [];
    return {
      ok: true,
      items,
      note: items.length
        ? `已从抖音收藏页读取 ${items.length} 条可见收藏`
        : "当前抖音窗口未读取到视频卡片（请先切到「我的 → 收藏」标签页等待列表加载后再点同步）",
    };
  } catch (e) {
    return { ok: false, items: [], note: `读取抖音页面失败：${e instanceof Error ? e.message : String(e)}` };
  }
}

export async function closeRanaLoginBrowser(): Promise<{ ok: boolean; note: string }> {
  if (process.platform !== "win32") {
    return { ok: true, note: "请手动关闭独立登录窗口" };
  }
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-CimInstance Win32_Process -Filter \"Name = 'msedge.exe' OR Name = 'chrome.exe'\" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -match 'rana-browser-profile' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }",
      ],
      { timeout: 6000 },
      () => resolve({ ok: true, note: "已关闭 Rana 独立登录窗口" }),
    );
  });
}
