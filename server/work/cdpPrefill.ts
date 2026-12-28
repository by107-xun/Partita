import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import WebSocket from "ws";
import { dataPath } from "../paths";
import { isSafePortalUrl, type DetectedFormField } from "./browserPreview";

export interface PrefillFieldAction {
  selectorHint: string;
  name: string;
  label: string;
  tag: DetectedFormField["tag"];
  type: string;
  value: string;
  isFile?: boolean;
}

export interface OwnerProfileHints {
  name?: string;
  email?: string;
  phone?: string;
  studentId?: string;
  org?: string;
}

export interface CdpAvailability {
  available: boolean;
  port?: number;
  browser?: string;
  hint: string;
}

export interface CdpPrefillResult {
  ok: boolean;
  cdpUsed: boolean;
  targetId?: string;
  port?: number;
  pageTitle: string;
  detectedFields: DetectedFormField[];
  filledFields: Array<{ label: string; preview: string; isFile?: boolean }>;
  screenshotPath?: string;
  note: string;
}

export interface CdpSubmitReceiptResult {
  ok: boolean;
  submitted: boolean;
  pageTitle?: string;
  finalUrl?: string;
  receiptSnippet?: string;
  screenshotPath?: string;
  note: string;
}

const SENSITIVE_FIELD_RE = /pass(word)?|pwd|验证码|captcha|otp|cvv|card|卡号|密码|口令|secret|token/i;

export function matchProfileFieldsToForm(
  fields: readonly DetectedFormField[],
  ctx: {
    goal: string;
    draftText: string;
    recipient?: string;
    matchedFiles?: readonly { name: string; path: string }[];
    owner?: OwnerProfileHints;
  },
): PrefillFieldAction[] {
  const actions: PrefillFieldAction[] = [];
  const usedNames = new Set<string>();
  const owner = ctx.owner ?? {};
  const firstFile = ctx.matchedFiles?.find((f) => Boolean(f.path));

  for (const f of fields) {
    const key = `${f.name}|${f.label}|${f.type}`.toLowerCase();
    if (f.type === "password" || SENSITIVE_FIELD_RE.test(key)) continue;
    const dedupeKey = `${f.tag}:${f.name}:${f.label}`;
    if (usedNames.has(dedupeKey)) continue;

    let value = "";
    let isFile = false;

    if (f.type === "file") {
      if (firstFile) {
        value = firstFile.path;
        isFile = true;
      }
    } else if (f.tag === "textarea" || /正文|内容|备注|说明|描述|摘要|详情|comment|message|content|desc|body|note/i.test(key)) {
      value = ctx.draftText.trim().slice(0, 1200);
    } else if (f.type === "email" || /邮箱|邮件|email|mail/i.test(key)) {
      value = (ctx.recipient && ctx.recipient.includes("@") ? ctx.recipient : owner.email ?? "").trim();
    } else if (/学号|工号|student.?id|stu.?no|uid/i.test(key)) {
      value = (owner.studentId ?? "").trim();
    } else if (f.type === "tel" || /手机|电话|联系方式|phone|mobile|tel/i.test(key)) {
      value = (owner.phone ?? "").trim();
    } else if (/姓名|名字|填报人|提交人|联系人|name|author/i.test(key) && !/项目|课程|标题|主题|文件/i.test(key)) {
      value = (owner.name ?? "").trim();
    } else if (/单位|学院|学校|部门|组织|org|dept|college|school/i.test(key)) {
      value = (owner.org ?? "").trim();
    } else if (/标题|主题|题目|名称|事项|title|subject|topic/i.test(key)) {
      value = ctx.goal.trim().slice(0, 120);
    }

    if (!value) continue;
    usedNames.add(dedupeKey);
    actions.push({
      selectorHint: f.name || f.label,
      name: f.name,
      label: f.label,
      tag: f.tag,
      type: f.type,
      value,
      ...(isFile ? { isFile: true } : {}),
    });
  }
  return actions;
}

function candidatePorts(explicitPort?: number): number[] {
  const envPort = Number(process.env.PARTITA_CDP_PORT);
  const set = new Set<number>();
  if (explicitPort && Number.isFinite(explicitPort)) set.add(explicitPort);
  if (Number.isFinite(envPort) && envPort > 1024 && envPort < 65536) set.add(envPort);
  set.add(9222);
  set.add(9223);
  return [...set];
}

export async function probeLocalCdp(port?: number): Promise<CdpAvailability> {
  for (const p of candidatePorts(port)) {
    try {
      const res = await fetch(`http://127.0.0.1:${p}/json/version`, {
        signal: AbortSignal.timeout(900),
      });
      if (!res.ok) continue;
      const j = (await res.json()) as { Browser?: string; webSocketDebuggerUrl?: string };
      if (j.webSocketDebuggerUrl) {
        return {
          available: true,
          port: p,
          browser: String(j.Browser ?? "Edge/Chrome"),
          hint: `已连接本机浏览器 CDP（127.0.0.1:${p} · ${j.Browser ?? "Chromium"}）`,
        };
      }
    } catch {  }
  }
  return {
    available: false,
    hint: "未检测到本机 Edge/Chrome 调试端口（可点「启动专用预填浏览器」一键拉起独立持久化 Edge 窗口）",
  };
}

export function findLocalChromiumExe(): string | null {
  const cands = process.platform === "win32"
    ? [
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    ]
    : process.platform === "darwin"
      ? [
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      ]
      : ["/usr/bin/microsoft-edge", "/usr/bin/google-chrome", "/usr/bin/chromium"];
  return cands.find((p) => fs.existsSync(p)) ?? null;
}

export interface LaunchCdpResult {
  ok: boolean;
  alreadyRunning?: boolean;
  port: number;
  profileDir: string;
  browser?: string;
  note: string;
}

export async function launchManagedEdgeCdp(opts?: {
  port?: number;
  profileDir?: string;
  startUrl?: string;
  dryRun?: boolean;
}): Promise<LaunchCdpResult> {
  const port = opts?.port && Number.isFinite(opts.port) ? opts.port : (Number(process.env.PARTITA_CDP_PORT) || 9222);
  const profileDir = opts?.profileDir || dataPath("edge-cdp-profile");
  if (opts?.dryRun) {
    return {
      ok: true,
      port,
      profileDir,
      browser: "Edge/DryRun",
      note: `（演练模式）已模拟在 127.0.0.1:${port} 拉起独立预填浏览器`,
    };
  }

  const existing = await probeLocalCdp(port);
  if (existing.available && existing.port) {
    return {
      ok: true,
      alreadyRunning: true,
      port: existing.port,
      profileDir,
      browser: existing.browser,
      note: `预填浏览器已在运行（127.0.0.1:${existing.port} · ${existing.browser ?? "Chromium"}）`,
    };
  }

  const exe = findLocalChromiumExe();
  if (!exe) {
    return {
      ok: false,
      port,
      profileDir,
      note: "本机未找到 Edge 或 Chrome 安装路径，请先安装 Microsoft Edge 或 Chrome",
    };
  }

  fs.mkdirSync(profileDir, { recursive: true });
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
  ];
  if (opts?.startUrl && isSafePortalUrl(opts.startUrl)) {
    args.push(opts.startUrl);
  }

  try {
    const child = spawn(exe, args, { detached: true, stdio: "ignore", windowsHide: false });
    child.unref();
  } catch (e) {
    return {
      ok: false,
      port,
      profileDir,
      note: `启动浏览器失败：${e instanceof Error ? e.message : String(e)}`,
    };
  }

  for (let i = 0; i < 20; i++) {
    await wait(250);
    const ready = await probeLocalCdp(port);
    if (ready.available && ready.port) {
      return {
        ok: true,
        port: ready.port,
        profileDir,
        browser: ready.browser,
        note: `已启动独立预填浏览器（127.0.0.1:${ready.port}），在该窗口登录常用网页后即可自动预填与回执`,
      };
    }
  }

  return {
    ok: false,
    port,
    profileDir,
    note: `已尝试启动浏览器，但 5 秒内未检测到 127.0.0.1:${port} 就绪（请确认端口未被占用）`,
  };
}

export function buildEmailDraftArtifacts(input: {
  recipient?: string;
  subject: string;
  body: string;
  matchedFiles?: readonly { name: string; path: string }[];
}): { mailtoUrl: string; emlContent: string } {
  const to = (input.recipient ?? "").replace(/[\r\n<>]/g, "").trim();
  const subject = input.subject.replace(/[\r\n]+/g, " ").trim().slice(0, 120);
  const attachNote = input.matchedFiles?.length
    ? `\n\n---\n[待核对附件清单（请在客户端附上）：\n${input.matchedFiles.map((f, i) => `${i + 1}. ${f.name} (${f.path})`).join("\n")}\n]`
    : "";
  const fullBody = `${input.body.trim()}${attachNote}`;
  const qs = new URLSearchParams({ subject, body: fullBody });
  const mailtoUrl = `mailto:${encodeURIComponent(to)}?${qs.toString().replace(/\+/g, "%20")}`;
  const encodedSubj = `=?UTF-8?B?${Buffer.from(subject, "utf8").toString("base64")}?=`;
  const emlContent = [
    `To: ${to}`,
    `Subject: ${encodedSubj}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "X-Unsent: 1",
    "",
    fullBody,
    "",
  ].join("\r\n");
  return { mailtoUrl, emlContent };
}

class CdpSession {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(String(raw)) as { id?: number; result?: Record<string, unknown>; error?: { message?: string } };
        if (!msg.id) return;
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) p.reject(new Error(msg.error.message ?? "CDP error"));
        else p.resolve(msg.result ?? {});
      } catch {  }
    });
    ws.on("close", () => {
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error("CDP connection closed"));
      }
      this.pending.clear();
    });
  }

  static connect(wsUrl: string, timeoutMs = 4000): Promise<CdpSession> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const timer = setTimeout(() => {
        try { ws.terminate(); } catch {  }
        reject(new Error("CDP connect timeout"));
      }, timeoutMs);
      ws.once("open", () => {
        clearTimeout(timer);
        resolve(new CdpSession(ws));
      });
      ws.once("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  send(method: string, params: Record<string, unknown> = {}, timeoutMs = 8000): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }), (err) => {
        if (err) {
          this.pending.delete(id);
          clearTimeout(timer);
          reject(err);
        }
      });
    });
  }

  close(): void {
    try { this.ws.close(); } catch {  }
  }
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function capturePngFromCdp(cdp: CdpSession, outPngPath: string): Promise<boolean> {
  try {
    const res = await cdp.send("Page.captureScreenshot", { format: "png" }, 8000);
    const b64 = typeof res.data === "string" ? res.data : "";
    if (!b64) return false;
    fs.mkdirSync(path.dirname(outPngPath), { recursive: true });
    fs.writeFileSync(outPngPath, Buffer.from(b64, "base64"));
    return fs.existsSync(outPngPath) && fs.statSync(outPngPath).size > 512;
  } catch {
    return false;
  }
}

export async function prefillPortalViaCdp(input: {
  url: string;
  goal: string;
  draftText: string;
  recipient?: string;
  matchedFiles?: readonly { name: string; path: string }[];
  owner?: OwnerProfileHints;
  outPngPath: string;
  port?: number;
  dryRun?: boolean;
}): Promise<CdpPrefillResult> {
  if (!isSafePortalUrl(input.url)) {
    return { ok: false, cdpUsed: false, pageTitle: "", detectedFields: [], filledFields: [], note: "链接协议或地址不在安全白名单内" };
  }
  if (input.dryRun) {
    const mockFields: DetectedFormField[] = [
      { tag: "input", type: "text", name: "title", label: "事项标题" },
      { tag: "textarea", type: "textarea", name: "content", label: "填报说明" },
      { tag: "input", type: "file", name: "attachment", label: "上传附件" },
    ];
    const plan = matchProfileFieldsToForm(mockFields, {
      goal: input.goal,
      draftText: input.draftText,
      recipient: input.recipient,
      matchedFiles: input.matchedFiles,
      owner: input.owner,
    });
    return {
      ok: true,
      cdpUsed: true,
      targetId: "dry_target",
      port: 9222,
      pageTitle: "演练表单页",
      detectedFields: mockFields,
      filledFields: plan.map((a) => ({ label: a.label, preview: a.isFile ? path.basename(a.value) : a.value.slice(0, 40), isFile: a.isFile })),
      note: `（演练模式）已预填 ${plan.length} 项非敏感字段，已停在提交前等待批复`,
    };
  }

  const probe = await probeLocalCdp(input.port);
  if (!probe.available || !probe.port) {
    return {
      ok: false,
      cdpUsed: false,
      pageTitle: "",
      detectedFields: [],
      filledFields: [],
      note: probe.hint,
    };
  }

  let targetId = "";
  let wsUrl = "";
  try {
    const createRes = await fetch(`http://127.0.0.1:${probe.port}/json/new?${encodeURIComponent(input.url)}`, {
      method: "PUT",
      signal: AbortSignal.timeout(4000),
    }).catch(() => fetch(`http://127.0.0.1:${probe.port}/json/new?${encodeURIComponent(input.url)}`, {
      signal: AbortSignal.timeout(4000),
    }));
    if (!createRes.ok) throw new Error(`CDP target create failed (${createRes.status})`);
    const target = (await createRes.json()) as { id?: string; webSocketDebuggerUrl?: string };
    targetId = String(target.id ?? "");
    wsUrl = String(target.webSocketDebuggerUrl ?? "");
    if (!targetId || !wsUrl) throw new Error("CDP target missing debugger URL");
  } catch (e) {
    return {
      ok: false,
      cdpUsed: false,
      pageTitle: "",
      detectedFields: [],
      filledFields: [],
      note: `CDP 打开标签页失败：${e instanceof Error ? e.message : String(e)}`,
    };
  }

  let cdp: CdpSession | null = null;
  try {
    cdp = await CdpSession.connect(wsUrl);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("DOM.enable");
    await wait(2400);

    const inspectExpr = `(() => {
      const els = [...document.querySelectorAll('input, textarea, select')].slice(0, 32);
      const out = [];
      for (const el of els) {
        const tag = el.tagName.toLowerCase();
        const type = (el.getAttribute('type') || (tag === 'textarea' ? 'textarea' : tag === 'select' ? 'select' : 'text')).toLowerCase();
        if (['hidden','submit','button','reset'].includes(type)) continue;
        const name = el.getAttribute('name') || el.id || type;
        const aria = el.getAttribute('aria-label') || el.getAttribute('placeholder') || '';
        const lblEl = el.id ? document.querySelector('label[for="' + CSS.escape(el.id) + '"]') : el.closest('label');
        const label = (aria || (lblEl ? lblEl.textContent : '') || name).replace(/\\s+/g, ' ').trim().slice(0, 40);
        out.push({ tag, type, name: String(name).slice(0, 40), label });
      }
      return { pageTitle: (document.title || '').trim().slice(0, 80), fields: out };
    })()`;
    const inspectRes = await cdp.send("Runtime.evaluate", { expression: inspectExpr, returnByValue: true });
    const inspected = ((inspectRes.result as { value?: { pageTitle?: string; fields?: DetectedFormField[] } } | undefined)?.value) ?? {};
    const pageTitle = String(inspected.pageTitle ?? "");
    const detectedFields = Array.isArray(inspected.fields) ? inspected.fields : [];

    const actions = matchProfileFieldsToForm(detectedFields, {
      goal: input.goal,
      draftText: input.draftText,
      recipient: input.recipient,
      matchedFiles: input.matchedFiles,
      owner: input.owner,
    });
    const filledFields: Array<{ label: string; preview: string; isFile?: boolean }> = [];

    const textActions = actions.filter((a) => !a.isFile);
    if (textActions.length) {
      const fillExpr = `((plan) => {
        const filled = [];
        const els = [...document.querySelectorAll('input, textarea, select')];
        for (const act of plan) {
          const el = els.find((e) => {
            const tag = e.tagName.toLowerCase();
            const t = (e.getAttribute('type') || (tag === 'textarea' ? 'textarea' : tag === 'select' ? 'select' : 'text')).toLowerCase();
            if (t === 'password' || t === 'file' || t === 'hidden') return false;
            const n = e.getAttribute('name') || e.id || t;
            const p = e.getAttribute('placeholder') || e.getAttribute('aria-label') || n;
            return tag === act.tag && (n === act.name || p.includes(act.label));
          });
          if (!el) continue;
          const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
          const desc = Object.getOwnPropertyDescriptor(proto, 'value');
          if (desc && desc.set) desc.set.call(el, act.value);
          else el.value = act.value;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          filled.push({ label: act.label, preview: String(act.value).slice(0, 40) });
        }
        return filled;
      })(${JSON.stringify(textActions)})`;
      const fillRes = await cdp.send("Runtime.evaluate", { expression: fillExpr, returnByValue: true });
      const val = (fillRes.result as { value?: Array<{ label: string; preview: string }> } | undefined)?.value;
      if (Array.isArray(val)) filledFields.push(...val);
    }

    const fileAction = actions.find((a) => a.isFile && fs.existsSync(a.value));
    if (fileAction) {
      try {
        const doc = await cdp.send("DOM.getDocument", { depth: 1 });
        const rootId = (doc.root as { nodeId?: number } | undefined)?.nodeId;
        if (rootId) {
          const q = await cdp.send("DOM.querySelector", { nodeId: rootId, selector: 'input[type="file"]' });
          const nodeId = typeof q.nodeId === "number" ? q.nodeId : 0;
          if (nodeId > 0) {
            await cdp.send("DOM.setFileInputFiles", { nodeId, files: [fileAction.value] });
            filledFields.push({ label: fileAction.label, preview: path.basename(fileAction.value), isFile: true });
          }
        }
      } catch {  }
    }

    await wait(350);
    const shotOk = await capturePngFromCdp(cdp, input.outPngPath);
    const summaryParts = [
      pageTitle ? `页面「${pageTitle}」` : "",
      detectedFields.length ? `实时检出 ${detectedFields.length} 个控件` : "",
      filledFields.length ? `已自动预填 ${filledFields.length} 项（未提交）` : "未自动填入字段（可直接在已开标签页核对）",
      shotOk ? "已拍填后实景图" : "",
    ].filter(Boolean);

    return {
      ok: true,
      cdpUsed: true,
      targetId,
      port: probe.port,
      pageTitle,
      detectedFields,
      filledFields,
      ...(shotOk ? { screenshotPath: input.outPngPath } : {}),
      note: summaryParts.join(" · "),
    };
  } catch (e) {
    return {
      ok: false,
      cdpUsed: false,
      pageTitle: "",
      detectedFields: [],
      filledFields: [],
      note: `CDP 预填异常：${e instanceof Error ? e.message : String(e)}`,
    };
  } finally {
    cdp?.close();
  }
}

export async function submitCdpFormAndCaptureReceipt(input: {
  targetId: string;
  port: number;
  outPngPath: string;
  dryRun?: boolean;
}): Promise<CdpSubmitReceiptResult> {
  if (input.dryRun) {
    return {
      ok: true,
      submitted: true,
      pageTitle: "演练回执页",
      finalUrl: "https://example.edu/receipt",
      receiptSnippet: "提交成功 · 回执编号 DRY-001",
      note: "（演练模式）已批复提交并留存回执",
    };
  }
  try {
    const listRes = await fetch(`http://127.0.0.1:${input.port}/json/list`, { signal: AbortSignal.timeout(2500) });
    if (!listRes.ok) return { ok: false, submitted: false, note: "CDP 会话已断开，未能自动提交" };
    const targets = (await listRes.json()) as Array<{ id?: string; webSocketDebuggerUrl?: string }>;
    const hit = targets.find((t) => t.id === input.targetId && t.webSocketDebuggerUrl);
    if (!hit?.webSocketDebuggerUrl) {
      return { ok: false, submitted: false, note: "原预填标签页已关闭，请在浏览器手动确认提交" };
    }
    const cdp = await CdpSession.connect(hit.webSocketDebuggerUrl);
    try {
      await cdp.send("Page.enable");
      await cdp.send("Runtime.enable");
      const clickExpr = `(() => {
        const cands = [...document.querySelectorAll('button[type="submit"], input[type="submit"], button, a[role="button"]')];
        const btn = cands.find((el) => {
          const rect = el.getBoundingClientRect();
          if (rect.width < 8 || rect.height < 8) return false;
          const txt = (el.textContent || el.getAttribute('value') || el.getAttribute('aria-label') || '').trim();
          return el.getAttribute('type') === 'submit' || /^(提交|确认提交|发送|确认发送|立即报名|保存并提交|Submit|Send)$/i.test(txt) || /提交|报名|发送/.test(txt);
        });
        if (!btn) return { clicked: false, label: '' };
        const label = (btn.textContent || btn.getAttribute('value') || '提交').trim().slice(0, 30);
        btn.click();
        return { clicked: true, label };
      })()`;
      const clickRes = await cdp.send("Runtime.evaluate", { expression: clickExpr, returnByValue: true });
      const clickedInfo = (clickRes.result as { value?: { clicked?: boolean; label?: string } } | undefined)?.value;
      if (!clickedInfo?.clicked) {
        const shotOk = await capturePngFromCdp(cdp, input.outPngPath);
        return {
          ok: true,
          submitted: false,
          ...(shotOk ? { screenshotPath: input.outPngPath } : {}),
          note: "未在当前页定位到明确提交按钮，请切换到该标签页完成最后一步点击",
        };
      }
      await wait(1800);
      const receiptExpr = `(() => ({
        title: (document.title || '').trim().slice(0, 80),
        url: location.href,
        snippet: (document.body?.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 160),
      }))()`;
      const rRes = await cdp.send("Runtime.evaluate", { expression: receiptExpr, returnByValue: true });
      const info = (rRes.result as { value?: { title?: string; url?: string; snippet?: string } } | undefined)?.value ?? {};
      const shotOk = await capturePngFromCdp(cdp, input.outPngPath);
      return {
        ok: true,
        submitted: true,
        pageTitle: info.title,
        finalUrl: info.url,
        receiptSnippet: info.snippet,
        ...(shotOk ? { screenshotPath: input.outPngPath } : {}),
        note: `已点击「${clickedInfo.label || "提交"}」并留存提交回执${shotOk ? "截图" : ""}`,
      };
    } finally {
      cdp.close();
    }
  } catch (e) {
    return {
      ok: false,
      submitted: false,
      note: `提交回执采集失败：${e instanceof Error ? e.message : String(e)}`,
    };
  }
}
