import crypto from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { execFile } from "node:child_process";
import { dataPath } from "../paths";
import { privacyOn } from "../privacy";
import { fileIndexReady } from "../fileIndex";
import { findReadyFiles } from "../readyFiles";
import { closeTodo, todoById } from "../todos";
import { logProof } from "../tickets/proofs";
import { inspectAndCapturePortal, type DetectedFormField } from "./browserPreview";
import { buildEmailDraftArtifacts, launchManagedEdgeCdp, prefillPortalViaCdp, probeLocalCdp, submitCdpFormAndCaptureReceipt } from "./cdpPrefill";

export type StepRisk = "read" | "prepare" | "irreversible";
export type StepKind = "inspect_files" | "preview_portal" | "draft_payload" | "open_portal" | "confirm_handoff";
export type StepStatus = "pending" | "running" | "done" | "awaiting_approval" | "rejected" | "failed";

export interface ExecutionStep {
  id: string;
  title: string;
  kind: StepKind;
  risk: StepRisk;
  status: StepStatus;
  preview?: string;
  result?: string;
  artifactPath?: string;
  startedAt?: number;
  finishedAt?: number;
}

export interface SupervisedRun {
  id: string;
  todoId?: number;
  goal: string;
  targetUrl?: string;
  recipient?: string;
  status: "running" | "awaiting_approval" | "completed" | "rejected" | "failed";
  steps: ExecutionStep[];
  matchedFiles: Array<{ name: string; path: string }>;
  draftPath?: string;
  emlPath?: string;
  mailtoUrl?: string;
  pageTitle?: string;
  detectedFields?: DetectedFormField[];
  filledFields?: Array<{ label: string; preview: string; isFile?: boolean }>;
  previewImageUrl?: string;
  receiptImageUrl?: string;
  receiptSnippet?: string;
  cdpTargetId?: string;
  cdpPort?: number;
  cdpHint?: string;
  todoAutoClosed?: boolean;
  createdAt: number;
  updatedAt: number;
  rejectReason?: string;
}

interface ExecutorStore {
  runs: SupervisedRun[];
}

let dirOverride: string | null = null;
let storeCache: ExecutorStore | null = null;
let onApprovalNeeded: ((run: SupervisedRun, step: ExecutionStep) => void) | null = null;
let onRunsChanged: (() => void) | null = null;

export function _setExecutorDir(dir: string | null): void {
  dirOverride = dir;
  storeCache = null;
}

export function setOnExecutorApprovalNeeded(fn: ((run: SupervisedRun, step: ExecutionStep) => void) | null): void {
  onApprovalNeeded = fn;
}

export function setOnExecutorRunsChanged(fn: (() => void) | null): void {
  onRunsChanged = fn;
}

function storePath(): string {
  return dirOverride ? path.join(dirOverride, "supervised-runs.json") : dataPath("supervised-runs.json");
}

function draftsDir(): string {
  const base = dirOverride ? path.join(dirOverride, "executor-drafts") : dataPath("executor-drafts");
  fs.mkdirSync(base, { recursive: true });
  return base;
}

function loadStore(): ExecutorStore {
  if (storeCache) return storeCache;
  try {
    const j = JSON.parse(fs.readFileSync(storePath(), "utf8")) as Partial<ExecutorStore>;
    storeCache = { runs: Array.isArray(j.runs) ? j.runs.slice(-40) : [] };
  } catch {
    storeCache = { runs: [] };
  }
  return storeCache;
}

function saveStore(): void {
  if (!storeCache) return;
  try {
    const p = storePath();
    fs.writeFileSync(`${p}.tmp`, JSON.stringify(storeCache, null, 2), "utf8");
    fs.renameSync(`${p}.tmp`, p);
    try { onRunsChanged?.(); } catch {  }
  } catch (e) {
    console.warn("[受控执行] 状态未存成：", e instanceof Error ? e.message : e);
  }
}

export function buildSupervisedPlan(input: {
  goal: string;
  todoId?: number;
  targetUrl?: string;
  recipient?: string;
}): ExecutionStep[] {
  const g = input.goal.trim();
  const isMail = /邮箱|邮件|email|mail/i.test(g) || Boolean(input.recipient && input.recipient.includes("@"));
  const isPortal = /雨课堂|学习通|测评|教务|网页|系统|表单|问卷|报名|填报|提交/i.test(g) || Boolean(input.targetUrl);
  const steps: ExecutionStep[] = [
    {
      id: "step_files",
      title: "检索本机相关附件与参考文件",
      kind: "inspect_files",
      risk: "read",
      status: "pending",
    },
  ];
  if (input.targetUrl && /^https?:\/\//i.test(input.targetUrl)) {
    steps.push({
      id: "step_preview",
      title: "只读探测目标网页表单并拍摄实景预览图",
      kind: "preview_portal",
      risk: "read",
      status: "pending",
    });
  }
  steps.push({
    id: "step_draft",
    title: isMail ? "拟好邮件正文与附件核对清单" : isPortal ? "生成填报/提交要素核对单与正文草稿" : "整理执行清单与交付草稿",
    kind: "draft_payload",
    risk: "prepare",
    status: "pending",
  });
  if (input.targetUrl && /^https?:\/\//i.test(input.targetUrl)) {
    steps.push({
      id: "step_portal",
      title: "打开目标页面准备填报/上传（需批复）",
      kind: "open_portal",
      risk: "irreversible",
      status: "pending",
      preview: `将使用本机默认浏览器打开：${input.targetUrl}`,
    });
  }
  steps.push({
    id: "step_confirm",
    title: isMail
      ? "批复放行：确认收件人/正文并拉起外发与留存回执"
      : isPortal
        ? "批复放行：确认表单/材料已齐备并记录提交回执"
        : "批复放行：确认最终交付动作并写入待办凭据",
    kind: "confirm_handoff",
    risk: "irreversible",
    status: "pending",
  });
  return steps;
}

function isSafeHttpUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

function isSafeMailtoUrl(url: string): boolean {
  return /^mailto:[^\r\n]*$/i.test(url) && url.length <= 2000;
}

function openExternalUrlSafe(url: string): Promise<boolean> {
  if (!isSafeHttpUrl(url) && !isSafeMailtoUrl(url)) return Promise.resolve(false);
  return new Promise((resolve) => {
    if (process.platform === "win32") {
      execFile("cmd.exe", ["/c", "start", "", url], { windowsHide: true }, (err) => resolve(!err));
    } else if (process.platform === "darwin") {
      execFile("open", [url], (err) => resolve(!err));
    } else {
      execFile("xdg-open", [url], (err) => resolve(!err));
    }
  });
}

function isMailGoal(run: Pick<SupervisedRun, "goal" | "recipient">): boolean {
  return /邮箱|邮件|email|mail/i.test(run.goal) || Boolean(run.recipient && run.recipient.includes("@"));
}

function buildDraftBody(run: SupervisedRun): string {
  return `您好，关于「${run.goal}」相关材料已核对完毕${run.matchedFiles.length ? `（附 ${run.matchedFiles[0].name} 等 ${run.matchedFiles.length} 份文件）` : ""}，请查收确认。`;
}

async function runSingleStep(run: SupervisedRun, step: ExecutionStep, opts: { dryRun?: boolean } = {}): Promise<void> {
  step.status = "running";
  step.startedAt = Date.now();
  try {
    if (step.kind === "inspect_files") {
      const found: Array<{ name: string; path: string }> = [];
      if (fileIndexReady()) {
        try {
          const hits = findReadyFiles(run.goal, run.createdAt - 30 * 86_400_000, Date.now(), 6);
          for (const h of hits) found.push({ name: path.basename(h.path), path: h.path });
        } catch {  }
      }
      run.matchedFiles = found;
      step.status = "done";
      step.result = found.length
        ? `命中 ${found.length} 份本机文件：${found.slice(0, 3).map((f) => f.name).join("、")}`
        : "未检索到同名本机附件，可继续纯文本/网页填报";
    } else if (step.kind === "preview_portal") {
      if (!run.targetUrl) {
        step.status = "done";
        step.result = "无目标网页";
      } else {
        const pngPath = path.join(draftsDir(), `${run.id}-preview.png`);
        const cdpTry = opts.dryRun
          ? null
          : await prefillPortalViaCdp({
              url: run.targetUrl,
              goal: run.goal,
              draftText: buildDraftBody(run),
              recipient: run.recipient,
              matchedFiles: run.matchedFiles,
              outPngPath: pngPath,
            });
        if (cdpTry?.cdpUsed && cdpTry.ok) {
          run.cdpTargetId = cdpTry.targetId;
          run.cdpPort = cdpTry.port;
          if (cdpTry.pageTitle) run.pageTitle = cdpTry.pageTitle;
          if (cdpTry.detectedFields.length) run.detectedFields = cdpTry.detectedFields;
          if (cdpTry.filledFields.length) run.filledFields = cdpTry.filledFields;
          if (cdpTry.screenshotPath) run.previewImageUrl = `/api/agent/executor/screenshot?runId=${encodeURIComponent(run.id)}`;
          step.status = "done";
          step.result = cdpTry.note;
        } else {
          if (cdpTry && !cdpTry.cdpUsed) run.cdpHint = cdpTry.note;
          const pv = await inspectAndCapturePortal(run.targetUrl, pngPath, opts);
          if (pv.pageTitle) run.pageTitle = pv.pageTitle;
          if (pv.fields.length) run.detectedFields = pv.fields;
          if (pv.screenshotPath) run.previewImageUrl = `/api/agent/executor/screenshot?runId=${encodeURIComponent(run.id)}`;
          step.status = pv.ok ? "done" : "failed";
          step.result = pv.note;
        }
      }
    } else if (step.kind === "draft_payload") {
      const draftBody = buildDraftBody(run);
      const lines = [
        `# 受控代办执行预案：${run.goal}`,
        "",
        `- 创建时间：${new Date(run.createdAt).toLocaleString("zh-CN", { hour12: false })}`,
        run.recipient ? `- 目标对象：${run.recipient}` : "",
        run.targetUrl ? `- 目标链接：${run.targetUrl}` : "",
        "",
        "## 核对附件清单",
        ...(run.matchedFiles.length
          ? run.matchedFiles.map((f, i) => `${i + 1}. \`${f.name}\`（\`${f.path}\`）`)
          : ["- 暂无本地待上传附件"]),
        ...(run.filledFields?.length
          ? [
              "",
              "## 已通过本机浏览器预填的字段（未提交）",
              ...run.filledFields.map((f) => `- ${f.label}：${f.isFile ? `[附件] ${f.preview}` : f.preview}`),
            ]
          : []),
        "",
        "## 建议发送/填报正文（可在批复前修改）",
        draftBody,
      ].filter((x) => x !== "");
      const draftFile = path.join(draftsDir(), `${run.id}.md`);
      fs.writeFileSync(draftFile, lines.join("\n"), "utf8");
      run.draftPath = draftFile;
      if (isMailGoal(run)) {
        const mailArt = buildEmailDraftArtifacts({
          recipient: run.recipient,
          subject: run.goal,
          body: draftBody,
          matchedFiles: run.matchedFiles,
        });
        const emlFile = path.join(draftsDir(), `${run.id}.eml`);
        fs.writeFileSync(emlFile, mailArt.emlContent, "utf8");
        run.emlPath = emlFile;
        run.mailtoUrl = mailArt.mailtoUrl;
      }
      step.artifactPath = draftFile;
      step.status = "done";
      step.preview = lines.slice(-3).join("\n");
      step.result = `已生成可执行预案与草稿：${path.basename(draftFile)}${run.emlPath ? ` + 邮件草稿 ${path.basename(run.emlPath)}` : ""}`;
      const confirmStep = run.steps.find((s) => s.kind === "confirm_handoff");
      if (confirmStep) {
        confirmStep.preview = `目标：${run.goal}`
          + (run.recipient ? `｜对象：${run.recipient}` : "")
          + (run.matchedFiles.length ? `｜附件 ${run.matchedFiles.length} 份（${run.matchedFiles[0].name}）` : "")
          + (run.filledFields?.length ? `｜已预填 ${run.filledFields.length} 项` : "")
          + `｜草稿已就绪`;
      }
    } else if (step.kind === "open_portal") {
      if (opts.dryRun || !run.targetUrl) {
        step.status = "done";
        step.result = run.targetUrl ? `（演练模式）目标链接已校验：${run.targetUrl}` : "无外部链接";
      } else if (run.cdpTargetId) {
        step.status = "done";
        step.result = `已在 Edge CDP 标签页完成预填打开：${run.targetUrl}`;
      } else {
        const opened = await openExternalUrlSafe(run.targetUrl);
        step.status = opened ? "done" : "failed";
        step.result = opened ? `已打开目标页面：${run.targetUrl}` : "打开页面失败，请检查链接协议";
      }
    } else if (step.kind === "confirm_handoff") {
      let receiptNote = `主人已批复放行，执行回执已归档${run.draftPath ? `（预案：${path.basename(run.draftPath)}）` : ""}`;
      let submittedConfirmed = false;
      if (run.cdpTargetId && run.cdpPort) {
        const receiptPng = path.join(draftsDir(), `${run.id}-receipt.png`);
        const r = await submitCdpFormAndCaptureReceipt({
          targetId: run.cdpTargetId,
          port: run.cdpPort,
          outPngPath: receiptPng,
          dryRun: opts.dryRun,
        });
        if (r.screenshotPath) {
          run.receiptImageUrl = `/api/agent/executor/screenshot?runId=${encodeURIComponent(run.id)}&kind=receipt`;
        }
        if (r.receiptSnippet) run.receiptSnippet = r.receiptSnippet;
        receiptNote = r.note;
        submittedConfirmed = r.submitted;
      } else if (run.mailtoUrl && !opts.dryRun) {
        const openedMail = await openExternalUrlSafe(run.mailtoUrl);
        receiptNote = openedMail
          ? `已按批复拉起本机邮件客户端草稿（${run.recipient || "收件人待填"} · 草稿文件 ${run.emlPath ? path.basename(run.emlPath) : "已存"}）`
          : `已生成标准邮件草稿 ${run.emlPath ? path.basename(run.emlPath) : ""}，可双击直接发送`;
      }
      step.status = "done";
      step.result = receiptNote;
      if (run.todoId) {
        try {
          logProof(`todo:${run.todoId}`, {
            step: submittedConfirmed ? "批复提交回执" : "受控放行",
            at: Date.now(),
            kind: "受控执行",
            line: `${submittedConfirmed ? "已批复提交并留存回执" : "已按受控预案批复放行"}「${run.goal.slice(0, 40)}」${run.receiptSnippet ? ` · ${run.receiptSnippet.slice(0, 60)}` : ""}`,
            ref: run.id,
          });
          if (submittedConfirmed && !opts.dryRun) {
            closeTodo(run.todoId, "done", `受控执行已批复提交并留存回执（${run.id}）`);
            run.todoAutoClosed = true;
          }
        } catch {  }
      }
    }
  } catch (e) {
    step.status = "failed";
    step.result = e instanceof Error ? e.message : String(e);
  } finally {
    step.finishedAt = Date.now();
  }
}

async function advanceRun(run: SupervisedRun, approvedStepId?: string, opts: { dryRun?: boolean } = {}): Promise<SupervisedRun> {
  run.status = "running";
  for (const step of run.steps) {
    if (step.status === "done") continue;
    if (step.risk === "irreversible" && step.id !== approvedStepId) {
      step.status = "awaiting_approval";
      run.status = "awaiting_approval";
      run.updatedAt = Date.now();
      saveStore();
      try { onApprovalNeeded?.(run, step); } catch {  }
      return run;
    }
    await runSingleStep(run, step, opts);
    if (step.status === "failed") {
      run.status = "failed";
      run.updatedAt = Date.now();
      saveStore();
      return run;
    }
    if (step.id === approvedStepId) approvedStepId = undefined;
  }
  run.status = "completed";
  run.updatedAt = Date.now();
  saveStore();
  return run;
}

export async function startSupervisedRun(
  input: { todoId?: number; goal?: string; targetUrl?: string; recipient?: string },
  opts: { dryRun?: boolean } = {},
): Promise<SupervisedRun | null> {
  if (privacyOn()) return null;
  const todo = input.todoId ? todoById(input.todoId) : null;
  const goal = (input.goal?.trim() || todo?.what || "").slice(0, 120);
  if (goal.length < 2) return null;

  const run: SupervisedRun = {
    id: `exec_${crypto.randomBytes(4).toString("hex")}`,
    ...(input.todoId ? { todoId: input.todoId } : {}),
    goal,
    ...(input.targetUrl?.trim() ? { targetUrl: input.targetUrl.trim() } : {}),
    ...(input.recipient?.trim() ? { recipient: input.recipient.trim() } : {}),
    status: "running",
    steps: buildSupervisedPlan({
      goal,
      todoId: input.todoId,
      targetUrl: input.targetUrl?.trim(),
      recipient: input.recipient?.trim(),
    }),
    matchedFiles: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  const st = loadStore();
  st.runs.push(run);
  if (st.runs.length > 40) st.runs = st.runs.slice(-40);
  saveStore();
  return advanceRun(run, undefined, opts);
}

export async function approveSupervisedRun(runId: string, opts: { dryRun?: boolean } = {}): Promise<SupervisedRun | null> {
  const st = loadStore();
  const run = st.runs.find((r) => r.id === runId);
  if (!run || run.status !== "awaiting_approval") return null;
  const waiting = run.steps.find((s) => s.status === "awaiting_approval");
  if (!waiting) return null;
  return advanceRun(run, waiting.id, opts);
}

export function rejectSupervisedRun(runId: string, reason = "主人取消放行"): SupervisedRun | null {
  const st = loadStore();
  const run = st.runs.find((r) => r.id === runId);
  if (!run) return null;
  for (const s of run.steps) {
    if (s.status === "awaiting_approval" || s.status === "pending") s.status = "rejected";
  }
  run.status = "rejected";
  run.rejectReason = reason.slice(0, 100);
  run.updatedAt = Date.now();
  saveStore();
  return run;
}

export function listSupervisedRuns(limit = 15): SupervisedRun[] {
  return [...loadStore().runs].reverse().slice(0, limit);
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

export async function handleSupervisedExecutorHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<boolean> {
  const url = (req.url ?? "").split("?")[0];
  if (!url.startsWith("/api/agent/executor")) return false;
  if (req.method === "OPTIONS") { sendJson(res, 204, {}); return true; }
  if (req.method === "GET" && url === "/api/agent/executor/screenshot") {
    const q = new URL(req.url ?? "/", "http://127.0.0.1").searchParams;
    const runId = String(q.get("runId") ?? "").trim();
    const kind = q.get("kind") === "receipt" ? "receipt" : "preview";
    if (!/^exec_[a-f0-9]{6,16}$/.test(runId)) {
      sendJson(res, 400, { ok: false, error: "非法 runId" });
      return true;
    }
    const pngPath = path.join(draftsDir(), `${runId}-${kind}.png`);
    if (!fs.existsSync(pngPath)) {
      sendJson(res, 404, { ok: false, error: kind === "receipt" ? "暂无提交回执图" : "暂无页面预览图" });
      return true;
    }
    res.writeHead(200, {
      "Content-Type": "image/png",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
    });
    fs.createReadStream(pngPath).pipe(res);
    return true;
  }
  if (req.method === "GET" && url === "/api/agent/executor") {
    const runs = listSupervisedRuns(15);
    const cdp = await probeLocalCdp();
    sendJson(res, 200, {
      ok: true,
      runs,
      cdp,
      pendingApprovals: runs.filter((r) => r.status === "awaiting_approval").length,
    });
    return true;
  }
  if (req.method === "POST" && url === "/api/agent/executor/start") {
    const body = await readJsonBody(req);
    const run = await startSupervisedRun({
      todoId: body.todoId !== undefined ? Number(body.todoId) : undefined,
      goal: typeof body.goal === "string" ? body.goal : undefined,
      targetUrl: typeof body.targetUrl === "string" ? body.targetUrl : undefined,
      recipient: typeof body.recipient === "string" ? body.recipient : undefined,
    });
    if (!run) { sendJson(res, 400, { ok: false, error: "请提供有效待办或执行目标" }); return true; }
    sendJson(res, 200, { ok: true, run, runs: listSupervisedRuns(15) });
    return true;
  }
  if (req.method === "POST" && url === "/api/agent/executor/launch-cdp") {
    const body = await readJsonBody(req);
    const launched = await launchManagedEdgeCdp({
      startUrl: typeof body.startUrl === "string" ? body.startUrl : undefined,
    });
    const cdp = await probeLocalCdp();
    sendJson(res, launched.ok ? 200 : 500, { ...launched, cdp });
    return true;
  }
  if (req.method === "POST" && url === "/api/agent/executor/approve") {
    const body = await readJsonBody(req);
    const run = await approveSupervisedRun(String(body.runId ?? ""));
    if (!run) { sendJson(res, 404, { ok: false, error: "无待批复的执行单" }); return true; }
    sendJson(res, 200, { ok: true, run, runs: listSupervisedRuns(15) });
    return true;
  }
  if (req.method === "POST" && url === "/api/agent/executor/reject") {
    const body = await readJsonBody(req);
    const run = rejectSupervisedRun(String(body.runId ?? ""), typeof body.reason === "string" ? body.reason : undefined);
    if (!run) { sendJson(res, 404, { ok: false, error: "执行单不存在" }); return true; }
    sendJson(res, 200, { ok: true, run, runs: listSupervisedRuns(15) });
    return true;
  }
  return false;
}
