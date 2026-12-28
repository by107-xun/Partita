import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export interface DetectedFormField {
  tag: "input" | "textarea" | "select";
  type: string;
  name: string;
  label: string;
}

export interface PortalPreviewResult {
  ok: boolean;
  url: string;
  pageTitle: string;
  fields: DetectedFormField[];
  hasFileUpload: boolean;
  screenshotPath?: string;
  note: string;
}

const BLOCKED_HOSTS = new Set(["169.254.169.254", "metadata.google.internal", "0.0.0.0"]);

export function isSafePortalUrl(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    if (BLOCKED_HOSTS.has(u.hostname.toLowerCase())) return false;
    return true;
  } catch {
    return false;
  }
}

export function parseHtmlFormSummary(html: string): {
  pageTitle: string;
  fields: DetectedFormField[];
  hasFileUpload: boolean;
} {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const pageTitle = titleMatch
    ? titleMatch[1].replace(/\s+/g, " ").trim().slice(0, 80)
    : "";

  const fields: DetectedFormField[] = [];
  let hasFileUpload = false;
  const seen = new Set<string>();

  const attrOf = (attrs: string, key: string): string => {
    const re = new RegExp(`${key}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i");
    const m = re.exec(attrs);
    return (m?.[1] ?? m?.[2] ?? m?.[3] ?? "").trim();
  };

  for (const m of html.matchAll(/<(input|textarea|select)\b([^>]*)>/gi)) {
    if (fields.length >= 16) break;
    const tag = m[1].toLowerCase() as "input" | "textarea" | "select";
    const attrs = m[2] ?? "";
    const type = (attrOf(attrs, "type") || (tag === "textarea" ? "textarea" : tag === "select" ? "select" : "text")).toLowerCase();
    if (type === "hidden" || type === "submit" || type === "button" || type === "reset") continue;
    if (type === "file") hasFileUpload = true;
    const name = attrOf(attrs, "name") || attrOf(attrs, "id") || type;
    const label = attrOf(attrs, "placeholder") || attrOf(attrs, "aria-label") || name;
    const key = `${tag}:${type}:${name}:${label}`;
    if (seen.has(key)) continue;
    seen.add(key);
    fields.push({ tag, type, name: name.slice(0, 40), label: label.slice(0, 40) });
  }

  return { pageTitle, fields, hasFileUpload };
}

function findHeadlessBrowserExe(): string | null {
  const cands = process.platform === "win32"
    ? [
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    ]
    : process.platform === "darwin"
      ? [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      ]
      : ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/microsoft-edge"];
  return cands.find((p) => fs.existsSync(p)) ?? null;
}

export function capturePortalScreenshot(url: string, outPngPath: string): Promise<boolean> {
  if (!isSafePortalUrl(url)) return Promise.resolve(false);
  const exe = findHeadlessBrowserExe();
  if (!exe) return Promise.resolve(false);
  fs.mkdirSync(path.dirname(outPngPath), { recursive: true });
  return new Promise((resolve) => {
    const args = [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--window-size=1280,800",
      "--virtual-time-budget=3500",
      `--screenshot=${outPngPath}`,
      url,
    ];
    execFile(exe, args, { timeout: 12_000, windowsHide: true }, (err) => {
      if (err) { resolve(false); return; }
      try {
        resolve(fs.existsSync(outPngPath) && fs.statSync(outPngPath).size > 1024);
      } catch {
        resolve(false);
      }
    });
  });
}

export async function inspectAndCapturePortal(
  url: string,
  outPngPath: string,
  opts: { dryRun?: boolean } = {},
): Promise<PortalPreviewResult> {
  if (!isSafePortalUrl(url)) {
    return { ok: false, url, pageTitle: "", fields: [], hasFileUpload: false, note: "链接协议或地址不在安全白名单内" };
  }
  if (opts.dryRun) {
    return {
      ok: true,
      url,
      pageTitle: "演练预览页",
      fields: [{ tag: "input", type: "file", name: "attachment", label: "上传作业附件" }],
      hasFileUpload: true,
      note: "（演练模式）已校验目标页面安全协议并完成表单结构探测",
    };
  }

  let pageTitle = "";
  let fields: DetectedFormField[] = [];
  let hasFileUpload = false;
  try {
    const res = await fetch(url, {
      method: "GET",
      redirect: "follow",
      signal: AbortSignal.timeout(6_000),
      headers: { "User-Agent": "Partita-Agent-Preview/1.0" },
    });
    if (res.ok) {
      const html = (await res.text()).slice(0, 512_000);
      const parsed = parseHtmlFormSummary(html);
      pageTitle = parsed.pageTitle;
      fields = parsed.fields;
      hasFileUpload = parsed.hasFileUpload;
    }
  } catch {  }

  const shotOk = await capturePortalScreenshot(url, outPngPath);
  const parts: string[] = [];
  if (pageTitle) parts.push(`页面「${pageTitle}」`);
  if (fields.length) parts.push(`检出 ${fields.length} 个填报控件${hasFileUpload ? "（含附件上传位）" : ""}`);
  if (shotOk) parts.push("已拍实景预览图");
  return {
    ok: true,
    url,
    pageTitle,
    fields,
    hasFileUpload,
    ...(shotOk ? { screenshotPath: outPngPath } : {}),
    note: parts.length ? parts.join(" · ") : "已校验外链，批复后将用默认浏览器打开",
  };
}
