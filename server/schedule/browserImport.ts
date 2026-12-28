import { privacyOn } from "../privacy";
import { type ImportResult, importScheduleImage, importScheduleText, importSummary } from "./import";

const CDP_PORTS = [9222, 9223];

export interface CdpPageTarget {
  id: string;
  title: string;
  url: string;
  wsUrl: string;
}

export interface BrowserTimetableExtract {
  title: string;
  url: string;
  tables: string[];
  text: string;
}

export interface BrowserImportOutcome {
  ok: boolean;
  pageTitle?: string;
  pageUrl?: string;
  via?: "dom_table" | "cdp_screenshot";
  result?: ImportResult;
  summary: string;
}

const TIMETABLE_TAB_RE = /课表|课程表|课务|排课|选课|教务|学期|timetable|schedule|kbcx|kbgl|jwxt|jwgl|urp|ehall|edu\.cn/i;

export function pickTimetableTab(pages: readonly CdpPageTarget[], urlHint = ""): CdpPageTarget | null {
  const usable = pages.filter((p) => p.wsUrl && /^https?:\/\//i.test(p.url));
  if (!usable.length) return null;
  const hint = urlHint.trim().toLowerCase();
  const scored = usable.map((p, idx) => {
    let score = 0;
    const hay = `${p.title} ${p.url}`;
    if (hint && hay.toLowerCase().includes(hint)) score += 30;
    if (/课表|课程表|排课|kbcx|timetable|schedule/i.test(hay)) score += 20;
    if (/教务|jwxt|jwgl|urp|ehall|\.edu\.cn/i.test(hay)) score += 12;
    if (TIMETABLE_TAB_RE.test(hay)) score += 6;
    score += Math.max(0, 5 - idx);
    return { p, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored[0]?.p ?? null;
}

export function formatBrowserTimetablePayload(data: BrowserTimetableExtract, maxChars = 11500): string {
  const parts: string[] = [];
  if (data.title) parts.push(`网页标题：${data.title}`);
  if (data.url) parts.push(`网页地址：${data.url}`);
  if (data.tables.length) {
    parts.push("【网页课表结构化表格（已按行/列对齐，保留星期列与节次行）】");
    parts.push(data.tables.join("\n\n"));
  }
  const cleanText = String(data.text || "").trim();
  if (cleanText) {
    const budget = Math.max(800, maxChars - parts.join("\n").length - 60);
    if (budget > 200) {
      parts.push("【页面附注与文字（含学期/周次/作息说明）】");
      parts.push(cleanText.slice(0, budget));
    }
  }
  return parts.join("\n").slice(0, maxChars);
}

async function listCdpTargets(): Promise<{ port: number; pages: CdpPageTarget[] } | null> {
  for (const port of CDP_PORTS) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) });
      if (!res.ok) continue;
      const arr = await res.json();
      if (!Array.isArray(arr)) continue;
      const pages: CdpPageTarget[] = arr
        .filter((x: any) => x && x.type === "page" && typeof x.url === "string" && !x.url.startsWith("devtools://"))
        .map((x: any) => ({
          id: String(x.id || ""),
          title: String(x.title || "").slice(0, 140),
          url: String(x.url || ""),
          wsUrl: typeof x.webSocketDebuggerUrl === "string" ? x.webSocketDebuggerUrl : "",
        }));
      return { port, pages };
    } catch {  }
  }
  return null;
}

async function cdpCall(wsUrl: string, method: string, params: Record<string, unknown>, timeoutMs = 8000): Promise<any> {
  if (typeof WebSocket !== "function") throw new Error("当前 Node 运行时不支持 WebSocket");
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let settled = false;
    const finish = (fn: (v: any) => void, val: any) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws.close(); } catch {  }
      fn(val);
    };
    const timer = setTimeout(() => finish(reject, new Error(`CDP ${method} 超时`)), timeoutMs);
    ws.addEventListener("open", () => {
      ws.send(JSON.stringify({ id: 1, method, params }));
    });
    ws.addEventListener("message", (ev) => {
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.id !== 1) return;
        if (msg.error) return finish(reject, new Error(msg.error.message || `CDP ${method} 失败`));
        if (msg.result?.exceptionDetails) return finish(reject, new Error("网页脚本读取异常"));
        finish(resolve, msg.result);
      } catch (e) {
        finish(reject, e);
      }
    });
    ws.addEventListener("error", () => finish(reject, new Error("连接浏览器调试通道失败")));
  });
}

const EXTRACT_TABLES_EXPR = `(() => {
  const cleanCell = (s) => String(s || "").replace(/\\r\\n/g, "\\n").replace(/[ \\t]+/g, " ").replace(/\\n+/g, " / ").replace(/\\|/g, "｜").trim().slice(0, 220);
  const tableToMarkdown = (tbl) => {
    const rows = Array.from(tbl.querySelectorAll("tr"));
    if (rows.length < 2) return "";
    const grid = [];
    for (let r = 0; r < rows.length && r < 45; r++) {
      if (!grid[r]) grid[r] = [];
      let col = 0;
      const cells = Array.from(rows[r].children).filter((c) => c.tagName === "TD" || c.tagName === "TH");
      for (const cell of cells) {
        while (grid[r][col] !== undefined) col++;
        const rs = Math.max(1, Math.min(12, Number(cell.getAttribute("rowspan")) || 1));
        const cs = Math.max(1, Math.min(12, Number(cell.getAttribute("colspan")) || 1));
        const txt = cleanCell(cell.innerText);
        for (let dr = 0; dr < rs; dr++) {
          if (!grid[r + dr]) grid[r + dr] = [];
          for (let dc = 0; dc < cs; dc++) {
            grid[r + dr][col + dc] = dr === 0 && dc === 0 ? txt : (dc === 0 ? txt : "");
          }
        }
        col += cs;
      }
    }
    const maxCols = grid.reduce((m, row) => Math.max(m, row ? row.length : 0), 0);
    if (maxCols < 2) return "";
    const mdLines = [];
    for (let r = 0; r < grid.length; r++) {
      const row = grid[r] || [];
      const cells = [];
      for (let c = 0; c < maxCols; c++) cells.push(row[c] || "");
      if (cells.every((x) => !x)) continue;
      mdLines.push("| " + cells.join(" | ") + " |");
      if (mdLines.length === 1) mdLines.push("| " + cells.map(() => "---").join(" | ") + " |");
    }
    const out = mdLines.join("\\n");
    return out.length >= 40 ? out : "";
  };

  const tables = [];
  const texts = [];
  const walkDoc = (doc, depth) => {
    if (!doc || depth > 3) return;
    try {
      const t = String(doc.body?.innerText || "").replace(/\\r\\n/g, "\\n").replace(/\\n{3,}/g, "\\n\\n").trim();
      if (t) texts.push(t.slice(0, 4000));
      for (const tbl of Array.from(doc.querySelectorAll("table"))) {
        // 跳过纯嵌套布局外框表（含子 table 的外层容器）
        if (tbl.querySelector("table")) continue;
        const md = tableToMarkdown(tbl);
        if (md && tables.length < 6) tables.push(md);
      }
      for (const f of Array.from(doc.querySelectorAll("iframe,frame")).slice(0, 8)) {
        try {
          if (f.contentDocument) walkDoc(f.contentDocument, depth + 1);
        } catch {}
      }
    } catch {}
  };
  walkDoc(document, 0);
  // 优先保留带星期/课表关键词的表格
  tables.sort((a, b) => {
    const score = (s) => (/星期[一二三四五六日]|周[一二三四五六日]|节次|上午|下午/.test(s) ? 10 : 0) + Math.min(5, Math.floor(s.length / 400));
    return score(b) - score(a);
  });
  return {
    title: document.title || "",
    url: location.href || "",
    tables: tables.slice(0, 4),
    text: texts.join("\\n\\n").slice(0, 6000),
  };
})()`;

async function captureTabScreenshotDataUrl(wsUrl: string): Promise<string | null> {
  try {
    const r = await cdpCall(wsUrl, "Page.captureScreenshot", { format: "png", captureBeyondViewport: true }, 10000);
    const b64 = typeof r?.data === "string" ? r.data : "";
    if (!b64 || b64.length < 500) return null;
    return `data:image/png;base64,${b64}`;
  } catch {
    return null;
  }
}

export async function importScheduleFromBrowser(opts: { urlHint?: string; now?: number } = {}): Promise<BrowserImportOutcome> {
  if (privacyOn()) {
    return { ok: false, summary: "隐私模式开着，不读取浏览器里的网页课表；关闭隐私模式后再说一声就行。" };
  }
  const found = await listCdpTargets();
  if (!found || !found.pages.length) {
    return {
      ok: false,
      summary: "没检测到已连接的调试浏览器（127.0.0.1:9222/9223）。先让我帮你打开教务处网页（走内置浏览器），登录进课表页后再说一句「导入网页里的课表」就行。",
    };
  }
  const tab = pickTimetableTab(found.pages, opts.urlHint);
  if (!tab) {
    return { ok: false, summary: "已连上浏览器，但当前没有打开任何 http/https 网页标签。" };
  }

  const now = opts.now ?? Date.now();
  let domData: BrowserTimetableExtract | null = null;
  try {
    const evalRes = await cdpCall(tab.wsUrl, "Runtime.evaluate", {
      expression: EXTRACT_TABLES_EXPR,
      returnByValue: true,
      awaitPromise: false,
    }, 8000);
    if (evalRes?.result?.value && typeof evalRes.result.value === "object") {
      domData = evalRes.result.value as BrowserTimetableExtract;
    }
  } catch (e) {
    console.warn("[课表·网页] DOM 抽表失败，准备尝试截屏兜底：", e instanceof Error ? e.message : e);
  }

  if (domData && (domData.tables.length > 0 || domData.text.length >= 60)) {
    const payload = formatBrowserTimetablePayload(domData);
    const res = await importScheduleText(payload, "网页", now);
    if (!res.error && (res.entries.length > 0 || res.termUpdated || res.weeksUpdated)) {
      console.log(`[课表·网页] 从「${domData.title || tab.title}」结构化表格导入 ${res.entries.length} 节课`);
      return {
        ok: true,
        pageTitle: domData.title || tab.title,
        pageUrl: domData.url || tab.url,
        via: "dom_table",
        result: res,
        summary: `已直接从网页「${domData.title || tab.title}」读取并导入：${importSummary(res)}`,
      };
    }
  }

  const shot = await captureTabScreenshotDataUrl(tab.wsUrl);
  if (shot) {
    const imgRes = await importScheduleImage(shot, "截图", now);
    if (!imgRes.error && (imgRes.entries.length > 0 || imgRes.termUpdated || imgRes.weeksUpdated)) {
      console.log(`[课表·网页] 通过 CDP 截屏视觉兜底导入 ${imgRes.entries.length} 节课`);
      return {
        ok: true,
        pageTitle: tab.title,
        pageUrl: tab.url,
        via: "cdp_screenshot",
        result: imgRes,
        summary: `已从网页「${tab.title}」截屏识别并导入：${importSummary(imgRes)}`,
      };
    }
    return {
      ok: false,
      pageTitle: tab.title,
      pageUrl: tab.url,
      result: imgRes,
      summary: `读了网页「${tab.title}」的表格和截图，但没认出有效课表内容（${imgRes.error || importSummary(imgRes)}）。请确认已经点进具体课表网格页，或者把课表导出成 .ics / 截图拖进控制台。`,
    };
  }

  return {
    ok: false,
    pageTitle: tab.title,
    pageUrl: tab.url,
    summary: `连上了网页「${tab.title}」，但页面里没抽到课表表格，且截屏读取失败。请确认已登录并停留在课表页后重试。`,
  };
}
