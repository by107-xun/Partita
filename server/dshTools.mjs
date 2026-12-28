import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

export const XL_IN = new Set([".xlsx", ".xlsm", ".xls"]);
export const CONVERT = {
  ".docx": { app: "word", to: [".pdf", ".docx"] }, ".doc": { app: "word", to: [".pdf", ".docx"] }, ".rtf": { app: "word", to: [".pdf", ".docx"] },
  ".html": { app: "word", to: [".pdf", ".docx"] }, ".htm": { app: "word", to: [".pdf", ".docx"] },
  ".xlsx": { app: "excel", to: [".pdf"] }, ".xlsm": { app: "excel", to: [".pdf"] }, ".xls": { app: "excel", to: [".pdf"] },
  ".pptx": { app: "powerpoint", to: [".pdf"] }, ".ppt": { app: "powerpoint", to: [".pdf"] },
};
const BAD_FORMULA = /\||\b(WEBSERVICE|FILTERXML|CALL|REGISTER(\.ID)?|EXEC|RTD|HYPERLINK|DDE\w*|IMAGE|STOCKHISTORY)\s*\(/i;
export const MAX_READ_CELLS = 20000;
const RESULT_MAX = 200_000;
const EXCEL_MS = 8 * 60_000, CONVERT_MS = 4 * 60_000, FIND_MS = 60_000, LOCK_WAIT_MS = 6 * 60_000;

function realish(p) {
  let cur = path.resolve(p);
  const rest = [];
  for (;;) {
    try { return path.join(fs.realpathSync.native(cur), ...rest); } catch {  }
    const up = path.dirname(cur);
    if (up === cur) return path.resolve(p);
    rest.unshift(path.basename(cur));
    cur = up;
  }
}
const low = (p) => path.resolve(p).replace(/[\\/]+$/, "").toLowerCase();
export function isUnder(child, parent) {
  const c = low(child), p = low(parent);
  return c === p || c.startsWith(`${p}${path.sep}`);
}

export function inWorkspace(p, ws, what = "文件") {
  const s = String(p ?? "").trim();
  if (!s) throw new Error(`没给${what}路径`);
  const abs = path.resolve(ws, s);
  if (!isUnder(abs, ws) || !isUnder(realish(abs), realish(ws))) {
    throw new Error(`${what}「${s}」不在工作目录里。这个工具只碰工作目录（${ws}）里的文件：外面的先复制一份进来（原文件别动）。`);
  }
  return abs;
}

export function checkInput(p, ws, exts) {
  const abs = inWorkspace(p, ws, "输入文件");
  if (!exts.has(path.extname(abs).toLowerCase())) throw new Error(`不支持这种文件：${path.basename(abs)}（只收 ${[...exts].join(" ")}）`);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new Error(`找不到文件：${abs}`);
  return abs;
}

export function checkOutput(p, ws, exts) {
  const abs = inWorkspace(p, ws, "输出文件");
  if (!exts.includes(path.extname(abs).toLowerCase())) throw new Error(`输出只能是 ${exts.join(" ")}：${path.basename(abs)}`);
  if (fs.existsSync(abs)) throw new Error(`输出文件已经有了，不覆盖：${abs}。换个名字。`);
  return abs;
}

const isRange = (r) => /^\$?[A-Za-z]{1,3}\$?\d{1,7}(:\$?[A-Za-z]{1,3}\$?\d{1,7})?$/.test(String(r ?? "").trim());
function rangeCells(r) {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d+)(?::\$?([A-Za-z]{1,3})\$?(\d+))?$/.exec(String(r).trim());
  const col = (c) => [...c.toUpperCase()].reduce((a, x) => a * 26 + x.charCodeAt(0) - 64, 0);
  return (Math.abs(col(m[3] ?? m[1]) - col(m[1])) + 1) * (Math.abs(Number(m[4] ?? m[2]) - Number(m[2])) + 1);
}

export function excelJob(a, ws) {
  const file = checkInput(a?.path, ws, XL_IN);
  const set = (Array.isArray(a?.set) ? a.set : []).map((s) => {
    if (!s?.sheet || !isRange(s.cell) || String(s.cell).includes(":")) throw new Error(`set 里要写 sheet 和单个单元格：${JSON.stringify(s)}`);
    const hasF = typeof s.formula === "string" && s.formula.length > 0;
    if (!hasF && s.value === undefined) throw new Error(`set 里要给 value 或 formula：${s.sheet}!${s.cell}`);
    if (hasF && BAD_FORMULA.test(s.formula)) throw new Error(`这个公式不许写（能起程序或联网）：${s.formula}`);
    if (!hasF && typeof s.value === "string" && /^[=+\-@]/.test(s.value) && BAD_FORMULA.test(s.value)) throw new Error(`这个值不许写（会被当成公式）：${s.value}`);
    return { sheet: String(s.sheet), cell: String(s.cell).trim(), ...(hasF ? { formula: s.formula } : { value: s.value }) };
  });
  const read = (Array.isArray(a?.read) ? a.read : []).map((r) => {
    if (!r?.sheet || !isRange(r.range)) throw new Error(`read 里要写 sheet 和 range（如 B2:F9）：${JSON.stringify(r)}`);
    return { sheet: String(r.sheet), range: String(r.range).trim() };
  });
  if (read.reduce((n, r) => n + rangeCells(r.range), 0) > MAX_READ_CELLS) throw new Error(`一次最多读 ${MAX_READ_CELLS} 格，分几次读`);
  const saveAs = a?.save_as ? checkOutput(a.save_as, ws, [path.extname(file).toLowerCase()]) : "";
  if (!read.length && !saveAs) throw new Error("read 和 save_as 至少要一个，不然算完什么都拿不到");
  return { app: "excel", kind: "recalc", file, set, read, saveAs, recalc: a?.recalc !== false };
}

export function convertJob(a, ws) {
  const file = checkInput(a?.path, ws, new Set(Object.keys(CONVERT)));
  const c = CONVERT[path.extname(file).toLowerCase()];
  const out = checkOutput(a?.output, ws, c.to);
  return { app: c.app, kind: "convert", file, out, to: path.extname(out).toLowerCase() };
}

export const OFFICE_PS = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$job = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:SL_OFFICE_JOB)) | ConvertFrom-Json
$names = @{ excel = 'EXCEL'; word = 'WINWORD'; powerpoint = 'POWERPNT' }
$progs = @{ excel = 'Excel.Application'; word = 'Word.Application'; powerpoint = 'PowerPoint.Application' }
$before = @(Get-Process $names[$job.app] -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
try { $app = New-Object -ComObject $progs[$job.app] } catch { Write-Output ('@@RESULT@@' + (@{ ok = $false; error = "这台电脑上起不来 $($job.app)：$($_.Exception.Message)" } | ConvertTo-Json -Compress)); exit 0 }
$mine = @(Get-Process $names[$job.app] -ErrorAction SilentlyContinue | Where-Object { $before -notcontains $_.Id } | ForEach-Object { $_.Id })
Write-Output ('@@PID@@' + ($mine -join ','))
$errs = @{ '-2146826281' = '#DIV/0!'; '-2146826246' = '#N/A'; '-2146826259' = '#NAME?'; '-2146826288' = '#NULL!'; '-2146826252' = '#NUM!'; '-2146826265' = '#REF!'; '-2146826273' = '#VALUE!' }
function Cell($v) { if ($v -is [int] -and $errs.ContainsKey([string]$v)) { $errs[[string]$v] } else { $v } }
$res = @{ ok = $true }
$doc = $null
try {
  if ($job.app -eq 'excel') {
    $app.Visible = $false; $app.DisplayAlerts = $false; $app.AskToUpdateLinks = $false; $app.EnableEvents = $false
    $app.AutomationSecurity = 3
    $doc = $app.Workbooks.Open($job.file, 0, $true)
    if ($job.kind -eq 'recalc') {
      foreach ($s in @($job.set)) {
        if ($null -eq $s) { continue }
        $r = $doc.Worksheets.Item($s.sheet).Range($s.cell)
        if ($s.PSObject.Properties.Name -contains 'formula') { $r.Formula = $s.formula } else { $r.Value2 = $s.value }
      }
      if ($job.recalc) { $app.CalculateFullRebuild() }
      $out = @()
      foreach ($q in @($job.read)) {
        if ($null -eq $q) { continue }
        $v = $doc.Worksheets.Item($q.sheet).Range($q.range).Value2
        if ($v -is [array]) {
          $rows = @()
          for ($i = 1; $i -le $v.GetLength(0); $i++) { $row = @(); for ($j = 1; $j -le $v.GetLength(1); $j++) { $row += ,(Cell $v[$i, $j]) }; $rows += ,$row }
          $out += @{ sheet = $q.sheet; range = $q.range; values = $rows }
        } else { $out += @{ sheet = $q.sheet; range = $q.range; value = (Cell $v) } }
      }
      $res.read = $out
      if ($job.saveAs) { $doc.SaveCopyAs($job.saveAs); $res.saved = $job.saveAs }
    } else { $doc.ExportAsFixedFormat(0, $job.out); $res.saved = $job.out }
    $doc.Close($false)
  } elseif ($job.app -eq 'word') {
    $app.Visible = $false; $app.DisplayAlerts = 0; $app.AutomationSecurity = 3
    $doc = $app.Documents.Open($job.file, $false, $true, $false)
    if ($job.to -eq '.pdf') { $doc.ExportAsFixedFormat($job.out, 17) } else { $doc.SaveAs2($job.out, 16) }
    $res.saved = $job.out
    $doc.Close(0)
  } else {
    if (-not $mine.Count) { throw 'PowerPoint 主人正开着，一台电脑只有一个，这次不转，等他关了再说（或者用 python-pptx 看内容）' }
    $app.AutomationSecurity = 3
    $doc = $app.Presentations.Open($job.file, -1, 0, 0)
    $doc.SaveAs($job.out, 32)
    $res.saved = $job.out
    $doc.Close()
  }
} catch {
  $res = @{ ok = $false; error = $_.Exception.Message }
} finally {
  # 只收【自己起的】那一个；挂到他开着的那个上面（$mine 空）就只关自己的文档，不退他的程序
  if ($mine.Count) { try { $app.Quit() } catch {} }
  try { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($app) } catch {}
}
Write-Output ('@@RESULT@@' + ($res | ConvertTo-Json -Depth 6 -Compress))
`;

const killPids = (pids) => { for (const p of pids) if (/^\d+$/.test(p)) spawnSync("taskkill", ["/PID", p, "/F"], { windowsHide: true }); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function withLock(file, fn) {
  const until = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try { fs.closeSync(fs.openSync(file, "wx")); break; } catch {
      try { if (Date.now() - fs.statSync(file).mtimeMs > EXCEL_MS + 60_000) { fs.unlinkSync(file); continue; } } catch { continue; }
      if (Date.now() > until) throw new Error("Office 一直被别的活占着（等了 6 分钟），过会儿再试");
      await sleep(1000);
    }
  }
  try { return await fn(); } finally { try { fs.unlinkSync(file); } catch {  } }
}

export function runOffice(job, timeoutMs) {
  return new Promise((resolve) => {
    const psExe = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const child = spawn(psExe, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", Buffer.from(OFFICE_PS, "utf16le").toString("base64")], {
      windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, SL_OFFICE_JOB: Buffer.from(JSON.stringify(job), "utf8").toString("base64") },
    });
    let out = "", err = "", pids = [], over = false;
    const MAX_OFFICE_OUT = 512 * 1024;
    const MAX_OFFICE_ERR = 64 * 1024;
    const finish = (r) => { if (over) return; over = true; clearTimeout(timer); resolve(r); };
    const timer = setTimeout(() => {
      try { child.kill(); } catch {  }
      killPids(pids);
      finish({ ok: false, error: `${job.app} 超过 ${Math.round(timeoutMs / 1000)} 秒没动静，多半卡在弹窗上；已结束这次自己起的那个。` });
    }, timeoutMs);
    child.stdout.on("data", (d) => {
      const chunk = d.toString("utf8");
      out = out.length + chunk.length <= MAX_OFFICE_OUT
        ? out + chunk
        : (out + chunk).slice(-MAX_OFFICE_OUT);
      const m = /@@PID@@([\d,]*)/.exec(chunk) || /@@PID@@([\d,]*)/.exec(out);
      if (m) pids = m[1].split(",").filter(Boolean);
    });
    child.stderr.on("data", (d) => {
      const chunk = d.toString("utf8");
      err = err.length + chunk.length <= MAX_OFFICE_ERR
        ? err + chunk
        : (err + chunk).slice(-MAX_OFFICE_ERR);
    });
    child.on("close", () => {
      killPids(pids.filter((p) => spawnSync("tasklist", ["/FI", `PID eq ${p}`, "/NH"], { windowsHide: true, encoding: "utf8" }).stdout?.includes(p)));
      const m = /@@RESULT@@(.*)/s.exec(out);
      if (m) { try { return finish(JSON.parse(m[1].trim())); } catch {  } }
      finish({ ok: false, error: `没跑完：${(err || out).slice(0, 500)}` });
    });
  });
}

export function readState(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return {}; }
}
export function fileFind(query, state) {
  const q = String(query ?? "").trim();
  if (!q) throw new Error("没给关键词");
  const argv = Array.isArray(state?.findArgv) ? state.findArgv : null;
  if (!argv?.length) throw new Error("文件索引现在不能查（隐私模式开着，或者还没扫过）。直接翻目录找。");
  const r = spawnSync(argv[0], [...argv.slice(1), ...q.split(/\s+/)], { encoding: "utf8", timeout: FIND_MS, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
  if (r.error) throw new Error(`索引没查成：${r.error.message}`);
  return r.stdout || "（没有结果）";
}

const TRANSCRIBE_WAIT_MS = 25 * 60_000, TRANSCRIBE_POLL_MS = 5000;
export async function audioTranscribe(args, env, wait = TRANSCRIBE_WAIT_MS, poll = TRANSCRIBE_POLL_MS) {
  const st = readState(env.stateFile)?.transcribe;
  if (!st?.url || !st?.token) throw new Error("桌宠的转写现在用不了（桌宠没开着）。");
  const input = checkInput(args?.path, env.workspace, new Set((st.exts ?? []).map((e) => String(e).toLowerCase())));
  const out = checkOutput(args?.output, env.workspace, [".txt"]);
  const post = await fetch(st.url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: st.token, file: input, out }) });
  const got = await post.json().catch(() => ({}));
  if (!post.ok || !got.id) throw new Error(got.error || `桌宠没收下（${post.status}）`);
  const until = Date.now() + wait;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, poll));
    const r = await fetch(`${st.url}?token=${encodeURIComponent(st.token)}&id=${encodeURIComponent(got.id)}`).then((x) => x.json()).catch(() => null);
    if (r?.state === "done") return `转好了，文字稿在：${out}`;
    if (r?.state === "error") throw new Error(r.error || "转写出错");
  }
  return `还在转（桌宠一次只转一段，前面可能排着别的），转完会写到：${out}。过一会儿再看这个文件。`;
}

const CDP_PORTS = [9222, 9223];
const BLOCKED_BROWSER_HOSTS = new Set(["169.254.169.254", "metadata.google.internal", "0.0.0.0"]);
const UNSAFE_BROWSER_CLICK_RE = /立即支付|确认支付|去付款|确认付款|提交订单|立即下单|去结算|转账|充值|打款|删除账号|注销账号|永久删除|清空全部|提交试卷|确认交卷|交卷|pay\s*now|place\s*order|checkout|confirm\s*payment|delete\s*account/i;
const SENSITIVE_BROWSER_FIELD_RE = /密码|口令|验证码|支付|银行卡|信用卡|身份证|password|passwd|passcode|otp|captcha|cvv|card.?num|secret|token/i;

export function isSafeBrowserUrl(raw) {
  try {
    const u = new URL(String(raw ?? "").trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    if (BLOCKED_BROWSER_HOSTS.has(u.hostname.toLowerCase())) return false;
    return true;
  } catch {
    return false;
  }
}

export function isUnsafeBrowserClickText(label) {
  return UNSAFE_BROWSER_CLICK_RE.test(String(label ?? "").trim());
}

export function isSensitiveBrowserField(meta) {
  const type = String(meta?.type ?? "").toLowerCase();
  if (type === "password") return true;
  const hay = [meta?.name, meta?.id, meta?.placeholder, meta?.ariaLabel, meta?.autocomplete]
    .filter(Boolean)
    .join(" ");
  return SENSITIVE_BROWSER_FIELD_RE.test(hay);
}

function findLocalChromiumBin() {
  if (process.platform !== "win32") return null;
  const pf = process.env.ProgramFiles || "C:\\Program Files";
  const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  const local = process.env.LOCALAPPDATA || "";
  const candidates = [
    path.join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
    path.join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
    path.join(pf, "Google", "Chrome", "Application", "chrome.exe"),
    path.join(pf86, "Google", "Chrome", "Application", "chrome.exe"),
    local ? path.join(local, "Google", "Chrome", "Application", "chrome.exe") : "",
  ].filter(Boolean);
  for (const p of candidates) {
    try { if (fs.existsSync(p)) return p; } catch {  }
  }
  return null;
}

async function listCdpTargets() {
  for (const port of CDP_PORTS) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 1500);
      const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: ctrl.signal }).finally(() => clearTimeout(timer));
      if (!res.ok) continue;
      const arr = await res.json();
      if (!Array.isArray(arr)) continue;
      const pages = arr
        .filter((x) => x && x.type === "page" && typeof x.url === "string" && !x.url.startsWith("devtools://"))
        .map((x) => ({
          id: String(x.id || ""),
          title: String(x.title || "").slice(0, 120),
          url: String(x.url || ""),
          wsUrl: typeof x.webSocketDebuggerUrl === "string" ? x.webSocketDebuggerUrl : "",
        }));
      return { port, pages };
    } catch {  }
  }
  return null;
}

async function cdpEvalOnWs(wsUrl, expression, timeoutMs = 6000) {
  if (typeof WebSocket !== "function") throw new Error("当前 Node 运行时不支持 WebSocket");
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let settled = false;
    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws.close(); } catch {  }
      fn(val);
    };
    const timer = setTimeout(() => finish(reject, new Error("读取浏览器页面超时")), timeoutMs);
    ws.addEventListener("open", () => {
      ws.send(JSON.stringify({
        id: 1,
        method: "Runtime.evaluate",
        params: { expression, returnByValue: true, awaitPromise: false },
      }));
    });
    ws.addEventListener("message", (ev) => {
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.id !== 1) return;
        if (msg.error) return finish(reject, new Error(msg.error.message || "CDP 执行失败"));
        if (msg.result?.exceptionDetails) return finish(reject, new Error("页面脚本读取异常"));
        finish(resolve, msg.result?.result?.value);
      } catch (e) {
        finish(reject, e);
      }
    });
    ws.addEventListener("error", () => finish(reject, new Error("连接浏览器调试通道失败")));
  });
}

export async function browserTabs() {
  const found = await listCdpTargets();
  if (!found) {
    return "当前没有检测到已连接的调试浏览器（127.0.0.1:9222/9223）。可先调用 browser_open 打开网页，浏览器会保持常驻供后续直读。";
  }
  if (!found.pages.length) return `已连上本机浏览器（端口 ${found.port}），当前没有打开的网页标签。`;
  return JSON.stringify({
    port: found.port,
    count: found.pages.length,
    tabs: found.pages.map((p, i) => ({ index: i + 1, id: p.id, title: p.title, url: p.url })),
  }, null, 2);
}

async function resolveCdpTab(args) {
  const found = await listCdpTargets();
  if (!found || !found.pages.length) {
    throw new Error("未找到已连接的浏览器标签页（端口 9222/9223）。请先用 browser_open 打开网页，或确认浏览器窗口未关闭。");
  }
  const targetId = String(args?.target_id ?? "").trim();
  const urlContains = String(args?.url_contains ?? "").trim().toLowerCase();
  let tab = targetId ? found.pages.find((p) => p.id === targetId) : null;
  if (!tab && urlContains) {
    tab = found.pages.find((p) => p.url.toLowerCase().includes(urlContains) || p.title.toLowerCase().includes(urlContains));
  }
  if (!tab) {
    tab = found.pages.find((p) => /^https?:\/\//i.test(p.url)) || found.pages[0];
  }
  if (!tab?.wsUrl) throw new Error("该标签页暂无可用的调试连接（webSocketDebuggerUrl 为空）");
  return { port: found.port, tab };
}

export async function browserOpen(args, env) {
  const url = String(args?.url ?? "").trim();
  if (!isSafeBrowserUrl(url)) throw new Error("只允许打开 http:// 或 https:// 网页地址");
  const existing = await listCdpTargets();
  if (existing) {
    const norm = (s) => s.replace(/\/+$/, "");
    const already = existing.pages.find((p) => norm(p.url) === norm(url));
    if (already) {
      try {
        await fetch(`http://127.0.0.1:${existing.port}/json/activate/${encodeURIComponent(already.id)}`, { signal: AbortSignal.timeout(2000) });
      } catch {  }
      return JSON.stringify({ ok: true, reusedBrowser: true, reusedTab: true, port: existing.port, targetId: already.id, title: already.title, url: already.url, note: "该网址已在常驻浏览器打开，已切回对应标签页，可直接调用 browser_read / browser_elements。" });
    }
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 4000);
      const res = await fetch(`http://127.0.0.1:${existing.port}/json/new?${encodeURIComponent(url)}`, {
        method: "PUT",
        signal: ctrl.signal,
      }).finally(() => clearTimeout(timer));
      if (res.ok) {
        const tab = await res.json().catch(() => ({}));
        return JSON.stringify({ ok: true, reusedBrowser: true, port: existing.port, targetId: tab.id || "", url, note: "已在常驻浏览器中打开新标签页，后续可直接调用 browser_read 读取页面正文。" });
      }
    } catch {  }
  }
  const bin = findLocalChromiumBin();
  if (!bin) throw new Error("本机未找到 Edge 或 Chrome 可执行文件");
  const baseDir = env?.stateFile ? path.dirname(env.stateFile) : (env?.workspace || process.cwd());
  const profileDir = path.join(baseDir, "browser-profile");
  fs.mkdirSync(profileDir, { recursive: true });
  const child = spawn(bin, [
    "--remote-debugging-port=9222",
    `--user-data-dir=${profileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    url,
  ], { detached: true, stdio: "ignore", windowsHide: false });
  child.unref();
  const deadline = Date.now() + 6000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 350));
    const ready = await listCdpTargets();
    if (ready && ready.pages.length > 0) {
      const hit = ready.pages.find((p) => p.url && p.url !== "about:blank") || ready.pages[0];
      return JSON.stringify({
        ok: true,
        reusedBrowser: false,
        port: ready.port,
        targetId: hit.id,
        title: hit.title,
        url: hit.url || url,
        note: "已启动常驻浏览器并打开网页（登录态会保留在专属配置目录，无需写临时脚本）。如需扫码/登录，请主人登录后再调用 browser_read 直读正文。",
      });
    }
  }
  return JSON.stringify({ ok: true, reusedBrowser: false, port: 9222, url, note: "已拉起浏览器窗口，等待页面加载完成后可调用 browser_tabs / browser_read 直读。" });
}

export async function browserRead(args) {
  const { port, tab } = await resolveCdpTab(args);
  const maxChars = Math.max(500, Math.min(30000, Number(args?.max_chars) || 12000));

  const expr = `(() => {
    const sel = String(window.getSelection ? window.getSelection() : "").trim().slice(0, 2000);
    const cleanCell = (s) => String(s || "").replace(/\\r\\n/g, "\\n").replace(/[ \\t]+/g, " ").replace(/\\n+/g, " / ").replace(/\\|/g, "｜").trim().slice(0, 160);
    const extractTables = (doc) => {
      const out = [];
      for (const tbl of Array.from(doc.querySelectorAll("table")).slice(0, 6)) {
        if (tbl.querySelector("table")) continue;
        const rows = Array.from(tbl.querySelectorAll("tr")).slice(0, 35);
        if (rows.length < 2) continue;
        const lines = [];
        for (const r of rows) {
          const cells = Array.from(r.children).filter((c) => c.tagName === "TD" || c.tagName === "TH").map((c) => cleanCell(c.innerText));
          if (cells.length >= 2 && cells.some(Boolean)) lines.push("| " + cells.join(" | ") + " |");
        }
        if (lines.length >= 2) out.push(lines.join("\\n"));
      }
      return out;
    };
    const chunks = [];
    const mainText = String(document.body?.innerText || "").replace(/\\r\\n/g, "\\n").replace(/\\n{3,}/g, "\\n\\n").trim();
    if (mainText) chunks.push(mainText);
    const tables = [...extractTables(document)];
    for (const f of Array.from(document.querySelectorAll("iframe")).slice(0, 4)) {
      try {
        if (!f.contentDocument) continue;
        const ft = String(f.contentDocument.body?.innerText || "").replace(/\\r\\n/g, "\\n").replace(/\\n{3,}/g, "\\n\\n").trim();
        if (ft && ft.length >= 20) chunks.push("[iframe] " + ft);
        tables.push(...extractTables(f.contentDocument));
      } catch {}
    }
    const bodyText = chunks.join("\\n\\n");
    const headings = Array.from(document.querySelectorAll("h1,h2,h3")).map(e => (e.innerText || "").trim()).filter(Boolean).slice(0, 20);
    const links = Array.from(document.querySelectorAll("a[href]")).map(a => ({
      text: (a.innerText || a.getAttribute("aria-label") || "").trim().slice(0, 60),
      href: a.href,
    })).filter(x => x.text && /^https?:\\/\\//i.test(x.href)).slice(0, 25);
    const maxY = Math.max(0, (document.documentElement?.scrollHeight || 0) - window.innerHeight);
    return {
      readyState: document.readyState || "",
      title: document.title || "",
      url: location.href || "",
      selectedText: sel,
      headings,
      tables: tables.slice(0, 4),
      text: bodyText.slice(0, ${maxChars}),
      totalChars: bodyText.length,
      truncated: bodyText.length > ${maxChars},
      scroll: { y: Math.round(window.scrollY || 0), maxY: Math.round(maxY), percent: maxY > 0 ? Math.round(((window.scrollY || 0) / maxY) * 100) : 100 },
      links,
    };
  })()`;

  let snap = null;
  const waitDeadline = Date.now() + 3500;
  while (true) {
    snap = await cdpEvalOnWs(tab.wsUrl, expr);
    const stillBlank = !snap || typeof snap !== "object" || (snap.url === "about:blank" && !snap.text) || (!snap.text && snap.readyState !== "complete");
    if (!stillBlank || Date.now() >= waitDeadline) break;
    await new Promise((r) => setTimeout(r, 300));
  }
  if (!snap || typeof snap !== "object") throw new Error("未能从浏览器页面提取正文");
  return JSON.stringify({ port, targetId: tab.id, ...snap }, null, 2);
}

const INTERACTIVE_SELECTOR_JS = `"a[href],button,input:not([type=hidden]),textarea,select,[role=button],[role=tab],[role=menuitem],[role=link]"`;

export async function browserElements(args) {
  const { port, tab } = await resolveCdpTab(args);
  const limit = Math.max(5, Math.min(60, Number(args?.limit) || 40));
  const expr = `(() => {
    const cssEscape = (s) => String(s || "").replace(/([!"#$%&'()*+,./:;<=>?@[\\\\\\]^\`{|}~])/g, "\\\\$1");
    const makeSel = (el) => {
      if (el.id) return "#" + cssEscape(el.id);
      const dt = el.getAttribute("data-testid");
      if (dt) return '[data-testid="' + dt.replace(/"/g, '\\\\"') + '"]';
      const nm = el.getAttribute("name");
      if (nm && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT")) {
        return el.tagName.toLowerCase() + '[name="' + nm.replace(/"/g, '\\\\"') + '"]';
      }
      const parts = [];
      let cur = el;
      for (let d = 0; cur && d < 4 && cur !== document.body; d++) {
        let p = cur.tagName.toLowerCase();
        if (cur.id) { parts.unshift("#" + cssEscape(cur.id)); break; }
        const sibs = cur.parentElement ? Array.from(cur.parentElement.children).filter(c => c.tagName === cur.tagName) : [];
        if (sibs.length > 1) p += ":nth-of-type(" + (sibs.indexOf(cur) + 1) + ")";
        parts.unshift(p);
        cur = cur.parentElement;
      }
      return parts.join(" > ");
    };
    const isVis = (el) => {
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) return false;
      const st = getComputedStyle(el);
      return st.visibility !== "hidden" && st.display !== "none" && Number(st.opacity) !== 0;
    };
    const out = [];
    const nodes = Array.from(document.querySelectorAll(${INTERACTIVE_SELECTOR_JS}));
    for (const el of nodes) {
      if (out.length >= ${limit}) break;
      if (!isVis(el)) continue;
      const tag = el.tagName.toLowerCase();
      const type = (el.getAttribute("type") || "").toLowerCase();
      const text = (el.innerText || el.getAttribute("aria-label") || el.getAttribute("title") || el.getAttribute("value") || "").replace(/\\s+/g, " ").trim().slice(0, 60);
      const placeholder = (el.getAttribute("placeholder") || "").trim().slice(0, 40);
      if (!text && !placeholder && tag !== "input" && tag !== "textarea" && tag !== "select") continue;
      out.push({
        index: out.length,
        tag,
        type: type || undefined,
        role: el.getAttribute("role") || undefined,
        text,
        placeholder: placeholder || undefined,
        selector: makeSel(el),
      });
    }
    return { title: document.title || "", url: location.href || "", count: out.length, elements: out };
  })()`;
  const data = await cdpEvalOnWs(tab.wsUrl, expr);
  return JSON.stringify({ port, targetId: tab.id, ...data }, null, 2);
}

export async function browserClick(args) {
  const { port, tab } = await resolveCdpTab(args);
  const selector = String(args?.selector ?? "").trim();
  const textMatch = String(args?.text ?? "").trim();
  const index = typeof args?.index === "number" && Number.isInteger(args.index) && args.index >= 0 ? args.index : -1;
  if (!selector && !textMatch && index < 0) {
    throw new Error("请提供 selector、text 或 browser_elements 返回的 index 之一");
  }
  if (textMatch && isUnsafeBrowserClickText(textMatch)) {
    throw new Error(`「${textMatch}」属于支付/删除/提交类高风险按钮，安全边界禁止自动点击，请请主人亲自操作。`);
  }

  const probeExpr = `(() => {
    const sel = ${JSON.stringify(selector)};
    const txt = ${JSON.stringify(textMatch.toLowerCase())};
    const idx = ${index};
    const isVis = (el) => {
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) return false;
      const st = getComputedStyle(el);
      return st.visibility !== "hidden" && st.display !== "none" && Number(st.opacity) !== 0;
    };
    let el = null;
    if (sel) {
      el = document.querySelector(sel);
    } else if (idx >= 0) {
      const vis = Array.from(document.querySelectorAll(${INTERACTIVE_SELECTOR_JS})).filter((n) => {
        if (!isVis(n)) return false;
        const tag = n.tagName.toLowerCase();
        const t = (n.innerText || n.getAttribute("aria-label") || n.getAttribute("title") || n.getAttribute("value") || "").trim();
        const ph = (n.getAttribute("placeholder") || "").trim();
        return Boolean(t || ph || tag === "input" || tag === "textarea" || tag === "select");
      });
      el = vis[idx] || null;
    } else if (txt) {
      const vis = Array.from(document.querySelectorAll(${INTERACTIVE_SELECTOR_JS})).filter(isVis);
      el = vis.find((n) => ((n.innerText || n.getAttribute("aria-label") || n.getAttribute("title") || "").trim().toLowerCase() === txt))
        || vis.find((n) => ((n.innerText || n.getAttribute("aria-label") || n.getAttribute("title") || "").trim().toLowerCase().includes(txt)))
        || null;
    }
    if (!el) return { found: false };
    const label = (el.innerText || el.getAttribute("aria-label") || el.getAttribute("title") || el.getAttribute("value") || el.tagName).replace(/\\s+/g, " ").trim().slice(0, 80);
    return { found: true, label, tag: el.tagName.toLowerCase() };
  })()`;

  const probe = await cdpEvalOnWs(tab.wsUrl, probeExpr);
  if (!probe?.found) throw new Error("当前页面未找到匹配的可见交互元素，可先调 browser_elements 确认选择器或索引。");
  if (isUnsafeBrowserClickText(probe.label)) {
    throw new Error(`目标元素「${probe.label}」属于支付/删除/提交类高风险按钮，安全边界禁止自动点击，请请主人亲自操作。`);
  }

  const clickExpr = `(() => {
    const sel = ${JSON.stringify(selector)};
    const txt = ${JSON.stringify(textMatch.toLowerCase())};
    const idx = ${index};
    const isVis = (el) => {
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) return false;
      const st = getComputedStyle(el);
      return st.visibility !== "hidden" && st.display !== "none" && Number(st.opacity) !== 0;
    };
    let el = null;
    if (sel) el = document.querySelector(sel);
    else if (idx >= 0) {
      const vis = Array.from(document.querySelectorAll(${INTERACTIVE_SELECTOR_JS})).filter((n) => {
        if (!isVis(n)) return false;
        const tag = n.tagName.toLowerCase();
        const t = (n.innerText || n.getAttribute("aria-label") || n.getAttribute("title") || n.getAttribute("value") || "").trim();
        const ph = (n.getAttribute("placeholder") || "").trim();
        return Boolean(t || ph || tag === "input" || tag === "textarea" || tag === "select");
      });
      el = vis[idx] || null;
    } else if (txt) {
      const vis = Array.from(document.querySelectorAll(${INTERACTIVE_SELECTOR_JS})).filter(isVis);
      el = vis.find((n) => ((n.innerText || n.getAttribute("aria-label") || n.getAttribute("title") || "").trim().toLowerCase() === txt))
        || vis.find((n) => ((n.innerText || n.getAttribute("aria-label") || n.getAttribute("title") || "").trim().toLowerCase().includes(txt)))
        || null;
    }
    if (!el) return false;
    el.scrollIntoView({ block: "center", inline: "nearest" });
    el.click();
    return true;
  })()`;
  await cdpEvalOnWs(tab.wsUrl, clickExpr);
  await sleep(550);
  const after = await cdpEvalOnWs(tab.wsUrl, `({ title: document.title || "", url: location.href || "", textPreview: String(document.body?.innerText || "").replace(/\\s+/g, " ").trim().slice(0, 600) })`).catch(() => ({}));
  return JSON.stringify({ ok: true, port, targetId: tab.id, clicked: probe.label, ...after }, null, 2);
}

export async function browserType(args) {
  const { port, tab } = await resolveCdpTab(args);
  const value = String(args?.text ?? "");
  const selector = String(args?.selector ?? "").trim();
  const placeholderContains = String(args?.placeholder_contains ?? "").trim().toLowerCase();
  const index = typeof args?.index === "number" && Number.isInteger(args.index) && args.index >= 0 ? args.index : -1;
  const pressEnter = args?.press_enter === true;
  if (!selector && !placeholderContains && index < 0) {
    throw new Error("请提供 selector、placeholder_contains 或 index 之一以定位输入框");
  }

  const probeExpr = `(() => {
    const sel = ${JSON.stringify(selector)};
    const ph = ${JSON.stringify(placeholderContains)};
    const idx = ${index};
    const isVis = (el) => {
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) return false;
      const st = getComputedStyle(el);
      return st.visibility !== "hidden" && st.display !== "none" && Number(st.opacity) !== 0;
    };
    let el = null;
    if (sel) el = document.querySelector(sel);
    else if (idx >= 0) {
      const vis = Array.from(document.querySelectorAll(${INTERACTIVE_SELECTOR_JS})).filter(isVis);
      el = vis[idx] || null;
    } else if (ph) {
      const inputs = Array.from(document.querySelectorAll("input:not([type=hidden]),textarea,[contenteditable=true]")).filter(isVis);
      el = inputs.find((n) => ((n.getAttribute("placeholder") || n.getAttribute("aria-label") || "").toLowerCase().includes(ph))) || null;
    }
    if (!el) return { found: false };
    return {
      found: true,
      tag: el.tagName.toLowerCase(),
      type: (el.getAttribute("type") || "").toLowerCase(),
      name: el.getAttribute("name") || "",
      id: el.id || "",
      placeholder: el.getAttribute("placeholder") || "",
      ariaLabel: el.getAttribute("aria-label") || "",
      autocomplete: el.getAttribute("autocomplete") || "",
    };
  })()`;
  const probe = await cdpEvalOnWs(tab.wsUrl, probeExpr);
  if (!probe?.found) throw new Error("未找到匹配的可见输入框，可先调 browser_elements 确认选择器。");
  if (isSensitiveBrowserField(probe)) {
    throw new Error("安全边界禁止向密码、验证码、支付或证件输入框自动填值，请请主人亲自输入。");
  }

  const typeExpr = `(() => {
    const sel = ${JSON.stringify(selector)};
    const ph = ${JSON.stringify(placeholderContains)};
    const idx = ${index};
    const val = ${JSON.stringify(value)};
    const enter = ${JSON.stringify(pressEnter)};
    const isVis = (el) => {
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) return false;
      const st = getComputedStyle(el);
      return st.visibility !== "hidden" && st.display !== "none" && Number(st.opacity) !== 0;
    };
    let el = null;
    if (sel) el = document.querySelector(sel);
    else if (idx >= 0) el = Array.from(document.querySelectorAll(${INTERACTIVE_SELECTOR_JS})).filter(isVis)[idx] || null;
    else if (ph) el = Array.from(document.querySelectorAll("input:not([type=hidden]),textarea,[contenteditable=true]")).filter(isVis).find((n) => ((n.getAttribute("placeholder") || n.getAttribute("aria-label") || "").toLowerCase().includes(ph))) || null;
    if (!el) return false;
    el.scrollIntoView({ block: "center", inline: "nearest" });
    el.focus();
    if (el.isContentEditable) {
      el.textContent = val;
    } else {
      const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (setter) setter.call(el, val);
      else el.value = val;
    }
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    if (enter) {
      el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
      el.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
      if (el.form && typeof el.form.requestSubmit === "function") el.form.requestSubmit();
    }
    return true;
  })()`;
  await cdpEvalOnWs(tab.wsUrl, typeExpr);
  if (pressEnter) await sleep(650);
  const after = await cdpEvalOnWs(tab.wsUrl, `({ title: document.title || "", url: location.href || "", textPreview: String(document.body?.innerText || "").replace(/\\s+/g, " ").trim().slice(0, 600) })`).catch(() => ({}));
  return JSON.stringify({ ok: true, port, targetId: tab.id, typedChars: value.length, pressEnter, ...after }, null, 2);
}

export async function browserScroll(args) {
  const { port, tab } = await resolveCdpTab(args);
  const dir = String(args?.direction ?? "down").toLowerCase();
  const amount = Math.max(100, Math.min(4000, Number(args?.amount) || 0));
  const scrollExpr = `(() => {
    const dir = ${JSON.stringify(dir)};
    const step = ${amount} || Math.round(window.innerHeight * 0.78);
    if (dir === "top") window.scrollTo(0, 0);
    else if (dir === "bottom") window.scrollTo(0, document.documentElement.scrollHeight);
    else if (dir === "up") window.scrollBy(0, -step);
    else window.scrollBy(0, step);
    return true;
  })()`;
  await cdpEvalOnWs(tab.wsUrl, scrollExpr);
  await sleep(350);
  const after = await cdpEvalOnWs(tab.wsUrl, `(() => {
    const maxY = Math.max(0, (document.documentElement?.scrollHeight || 0) - window.innerHeight);
    return {
      title: document.title || "",
      url: location.href || "",
      scroll: { y: Math.round(window.scrollY || 0), maxY: Math.round(maxY), percent: maxY > 0 ? Math.round(((window.scrollY || 0) / maxY) * 100) : 100 },
      textPreview: String(document.body?.innerText || "").replace(/\\s+/g, " ").trim().slice(0, 800),
    };
  })()`);
  return JSON.stringify({ ok: true, port, targetId: tab.id, ...after }, null, 2);
}

export const TOOL_BRIEF = {
  file_find: "查他电脑的文件索引",
  excel_recalc: "用真的 Excel 重算表格",
  office_convert: "Word / Excel / PPT 转 PDF",
  audio_transcribe: "把录音转成文字稿（桌宠在本机转，分说话人）",
  browser_open: "在常驻浏览器中打开或复用网页（保留登录态）",
  browser_tabs: "列出当前已连接浏览器的全部标签页",
  browser_read: "直读浏览器当前网页的标题、URL、滚动进度与完整渲染正文（含同源 iframe）",
  browser_elements: "列出当前网页可见的按钮、链接与输入框索引（只读，不读密码）",
  browser_click: "安全点击当前网页上的导航/检索/翻页按钮（拦截支付/删除/交卷高危操作）",
  browser_type: "在非敏感搜索框/输入框中填字并可选回车提交（拦截密码/验证码/支付框）",
  browser_scroll: "上下滚动当前网页以加载懒加载或长列表内容",
};

export const TOOLS = [
  {
    name: "file_find",
    description: "查主人电脑的文件索引：文件名、文档开头的正文、图片看出来的字都能搜，几毫秒出结果，每条带出处。要找他电脑里的文件时先用它，比翻目录快。只读。",
    inputSchema: { type: "object", properties: { query: { type: "string", description: "关键词，空格隔开" } }, required: ["query"] },
    annotations: { readOnlyHint: true },
  },
  {
    name: "excel_recalc",
    description: "用真的 Excel 打开工作目录里的表：可以先改几格，全量重算，读出结果，可以另存一份。原文件只读，改动只在这次内存里；宏不运行、外部链接不更新。要用模型算结果时用这个（你自己的命令开不了 Excel）。输入必须在工作目录里，外面的先复制进来。",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "工作目录里的 .xlsx / .xlsm / .xls" },
        set: { type: "array", description: "重算之前要改的格（可不填）", items: { type: "object", properties: { sheet: { type: "string", description: "工作表名，末尾有空格也要照写" }, cell: { type: "string", description: "单个格，如 E7" }, value: { description: "写值" }, formula: { type: "string", description: "写公式，如 =48/WeekInTree" } }, required: ["sheet", "cell"] } },
        read: { type: "array", description: "重算之后要读的区域", items: { type: "object", properties: { sheet: { type: "string" }, range: { type: "string", description: "如 B2:F9" } }, required: ["sheet", "range"] } },
        save_as: { type: "string", description: "另存到工作目录里（后缀跟原文件一样，不许覆盖已有文件）" },
        recalc: { type: "boolean", description: "默认 true；只读现成的值就写 false" },
      },
      required: ["path"],
    },
  },
  {
    name: "office_convert",
    description: "用真的 Word / Excel / PowerPoint 转格式：Word、Excel、PPT 转 PDF（交差前看排版用，把 PDF 转成图再看），.html 转 .docx。输入输出都必须在工作目录里，不覆盖已有文件。你自己的命令开不了 Office，别试 COM。",
    inputSchema: { type: "object", properties: { path: { type: "string" }, output: { type: "string", description: "输出路径，后缀决定格式（.pdf / .docx）" } }, required: ["path", "output"] },
  },
  {
    name: "audio_transcribe",
    description: "把工作目录里的一段录音（m4a / mp3 / wav 等）转成文字稿：桌宠在本机离线转，带时间、分得开就分说话人。要把录音变成文字时用它，别自己装语音识别。慢：一小时录音要好几分钟，会一直等到转完。输入输出都必须在工作目录里，文字稿存成 .txt、不覆盖已有文件。",
    inputSchema: { type: "object", properties: { path: { type: "string", description: "工作目录里的录音" }, output: { type: "string", description: "文字稿存哪（工作目录里的 .txt）" } }, required: ["path", "output"] },
  },
  {
    name: "browser_open",
    description: "用本机常驻 Edge/Chrome 打开一个 http/https 网页（自动开启本地调试端口 9222 并保留专属登录态，绝不写 Temp 脚本、不弹额外权限审批）。需要开浏览器看网页时优先直接调它，不要手写 Python Playwright 临时脚本。",
    inputSchema: { type: "object", properties: { url: { type: "string", description: "要打开的 http:// 或 https:// 完整网址" } }, required: ["url"] },
  },
  {
    name: "browser_tabs",
    description: "列出当前已连接浏览器（127.0.0.1:9222/9223）里所有打开的网页标签（含 id、title、url）。只读，毫秒级返回。",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "browser_read",
    description: "直接读取浏览器中指定标签页（或当前活跃 http/https 标签页）的完整渲染正文（含同源 iframe）、标题、URL、滚动进度、选中文本与链接（走本地 CDP 直读，不用截图，也不用写 Python 脚本）。只读。",
    inputSchema: {
      type: "object",
      properties: {
        target_id: { type: "string", description: "可选：browser_tabs 返回的标签页 id" },
        url_contains: { type: "string", description: "可选：按网址或标题关键词匹配目标标签页" },
        max_chars: { type: "number", description: "可选：最多返回多少字，默认 12000，上限 30000" },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "browser_elements",
    description: "列出当前网页可见的交互元素（按钮、链接、输入框、页签）及其 index 与 CSS selector，供后续 browser_click / browser_type 精确操作。只读。",
    inputSchema: {
      type: "object",
      properties: {
        target_id: { type: "string", description: "可选：标签页 id" },
        url_contains: { type: "string", description: "可选：按网址或标题关键词匹配标签页" },
        limit: { type: "number", description: "可选：最多返回元素数，默认 40，上限 60" },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "browser_click",
    description: "安全点击当前网页上的按钮/链接/页签（支持传 selector、可见文字 text 或 browser_elements 返回的 index）。安全边界硬拦支付/下单/删除/交卷等高危按钮。",
    inputSchema: {
      type: "object",
      properties: {
        target_id: { type: "string" },
        url_contains: { type: "string" },
        selector: { type: "string", description: "CSS 选择器" },
        text: { type: "string", description: "按钮或链接上的可见文字" },
        index: { type: "number", description: "browser_elements 返回的 index" },
      },
    },
  },
  {
    name: "browser_type",
    description: "在网页非敏感输入框（如搜索框、筛选框）中填写文本并可选回车提交。安全边界硬拦密码、验证码、银行卡/支付与证件输入框。",
    inputSchema: {
      type: "object",
      properties: {
        target_id: { type: "string" },
        url_contains: { type: "string" },
        selector: { type: "string", description: "输入框 CSS 选择器" },
        placeholder_contains: { type: "string", description: "输入框 placeholder 或 aria-label 关键词" },
        index: { type: "number", description: "browser_elements 返回的 index" },
        text: { type: "string", description: "要填入的文本" },
        press_enter: { type: "boolean", description: "填完是否触发回车提交（搜索常用）" },
      },
      required: ["text"],
    },
  },
  {
    name: "browser_scroll",
    description: "滚动当前网页（down/up/top/bottom）以查看长页面或触发懒加载列表。",
    inputSchema: {
      type: "object",
      properties: {
        target_id: { type: "string" },
        url_contains: { type: "string" },
        direction: { type: "string", description: "down（默认）/ up / top / bottom" },
        amount: { type: "number", description: "可选：滚动像素，默认 0.78 屏" },
      },
    },
  },
];

export async function callTool(name, args, env) {
  const text = (s) => ({ content: [{ type: "text", text: String(s).slice(0, RESULT_MAX) }] });
  const fail = (e) => ({ content: [{ type: "text", text: `没办成：${e instanceof Error ? e.message : e}` }], isError: true });
  try {
    if (name === "file_find") return text(fileFind(args?.query, readState(env.stateFile)));
    if (name === "audio_transcribe") return text(await audioTranscribe(args, env));
    if (name === "browser_open") return text(await browserOpen(args, env));
    if (name === "browser_tabs") return text(await browserTabs());
    if (name === "browser_read") return text(await browserRead(args));
    if (name === "browser_elements") return text(await browserElements(args));
    if (name === "browser_click") return text(await browserClick(args));
    if (name === "browser_type") return text(await browserType(args));
    if (name === "browser_scroll") return text(await browserScroll(args));
    if (name !== "excel_recalc" && name !== "office_convert") return fail(`没有这个工具：${name}`);
    if (process.platform !== "win32") return fail("这个工具只在 Windows 上有");
    const job = name === "excel_recalc" ? excelJob(args, env.workspace) : convertJob(args, env.workspace);
    const target = job.saveAs || job.out;
    if (target) fs.mkdirSync(path.dirname(target), { recursive: true });
    const r = await withLock(env.lockFile, () => runOffice(job, name === "excel_recalc" ? EXCEL_MS : CONVERT_MS));
    if (!r.ok) return fail(r.error);
    return text(JSON.stringify(r));
  } catch (e) { return fail(e); }
}

function serve(env) {
  const send = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
  const rl = readline.createInterface({ input: process.stdin });
  rl.on("line", async (line) => {
    let m; try { m = JSON.parse(line); } catch { return; }
    if (m.id === undefined) return;
    const ok = (result) => send({ jsonrpc: "2.0", id: m.id, result });
    if (m.method === "initialize") return ok({ protocolVersion: m.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "partita-tools", version: "1" } });
    if (m.method === "tools/list") return ok({ tools: TOOLS });
    if (m.method === "tools/call") return ok(await callTool(m.params?.name, m.params?.arguments ?? {}, env));
    if (m.method === "ping") return ok({});
    send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: `没有这个方法：${m.method}` } });
  });
  rl.on("close", () => process.exit(0));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const home = path.dirname(fileURLToPath(import.meta.url));
  serve({ workspace: process.cwd(), stateFile: path.join(home, "partita-tools-state.json"), lockFile: path.join(home, "partita-office.lock") });
}
