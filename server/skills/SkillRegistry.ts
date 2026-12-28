import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { dataPath } from "../paths";

export type SkillSourceKind = "partita" | "claude" | "codex" | "agents" | "dsh";

export interface SkillRootSpec {
  source: SkillSourceKind;
  label: string;
  dir: string;
}

export interface ParsedSkillMd {
  name: string;
  description: string;
  body: string;
  tags: string[];
  allowedTools: string[];
  license?: string;
  compatibility?: string;
}

export interface AgentSkillRecord {
  id: string;
  source: SkillSourceKind;
  sourceLabel: string;
  slug: string;
  name: string;
  description: string;
  skillFile: string;
  dir: string;
  enabled: boolean;
  managed: boolean;
  hasScripts: boolean;
  scriptFiles: string[];
  warnings: string[];
  bodyChars: number;
  tags: string[];
  allowedTools: string[];
}

export interface SkillImportPreview {
  slug: string;
  name: string;
  description: string;
  origin: "paste" | "folder" | "github";
  sourceRef: string;
  hasScripts: boolean;
  scriptFiles: string[];
  warnings: string[];
  bodyPreview: string;
  rawMarkdown: string;
}

export const SKILLS_STORE_DIR = dataPath("skills-store");
export const AGENT_SKILLS_STATE_PATH = dataPath("agent-skills.json");

const SCRIPT_EXT_RE = /\.(ps1|bat|cmd|sh|bash|zsh|py|js|mjs|cjs|ts|exe|vbs)$/i;

const SOURCE_LABELS: Record<SkillSourceKind, string> = {
  partita: "桌宠技能库",
  claude: "Claude Code",
  codex: "Codex",
  agents: "通用 Agent Skills",
  dsh: "dsh",
};

export function defaultSkillRoots(homeDir = os.homedir(), storeDir = SKILLS_STORE_DIR): SkillRootSpec[] {
  return [
    { source: "partita", label: SOURCE_LABELS.partita, dir: storeDir },
    { source: "claude", label: SOURCE_LABELS.claude, dir: path.join(homeDir, ".claude", "skills") },
    { source: "codex", label: SOURCE_LABELS.codex, dir: path.join(homeDir, ".codex", "skills") },
    { source: "agents", label: SOURCE_LABELS.agents, dir: path.join(homeDir, ".agents", "skills") },
    { source: "dsh", label: SOURCE_LABELS.dsh, dir: path.join(homeDir, ".dsh", "skills") },
  ];
}

function unquote(v: string): string {
  const s = v.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).trim();
  }
  return s;
}

function parseSimpleYaml(block: string): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  const lines = block.replace(/\r\n/g, "\n").split("\n");
  let i = 0;
  while (i < lines.length) {
    const raw = lines[i];
    if (!raw.trim() || raw.trim().startsWith("#")) { i += 1; continue; }
    const m = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(raw);
    if (!m) { i += 1; continue; }
    const key = m[1].toLowerCase();
    const rest = m[2].trim();
    if (rest === "|" || rest === ">" || rest === "|-" || rest === ">-") {
      const buf: string[] = [];
      i += 1;
      while (i < lines.length && (/^\s+/.test(lines[i]) || !lines[i].trim())) {
        buf.push(lines[i].replace(/^\s{1,4}/, ""));
        i += 1;
      }
      out[key] = (rest.startsWith(">") ? buf.map((l) => l.trim()).filter(Boolean).join(" ") : buf.join("\n")).trim();
      continue;
    }
    if (!rest) {
      const list: string[] = [];
      i += 1;
      while (i < lines.length && /^\s*-\s+/.test(lines[i])) {
        list.push(unquote(lines[i].replace(/^\s*-\s+/, "")));
        i += 1;
      }
      if (list.length) out[key] = list;
      else out[key] = "";
      continue;
    }
    if (rest.startsWith("[") && rest.endsWith("]")) {
      out[key] = rest.slice(1, -1).split(",").map((x) => unquote(x)).filter(Boolean);
      i += 1;
      continue;
    }
    out[key] = unquote(rest);
    i += 1;
  }
  return out;
}

export function parseSkillMarkdown(raw: string, fallbackName = "unnamed-skill"): ParsedSkillMd {
  const normalized = String(raw || "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  let meta: Record<string, string | string[]> = {};
  let body = normalized.trim();

  const fm = /^---\n([\s\S]*?)\n---\s*(?:\n([\s\S]*))?$/.exec(normalized);
  if (fm) {
    meta = parseSimpleYaml(fm[1]);
    body = (fm[2] ?? "").trim();
  }

  const strOf = (k: string): string => {
    const v = meta[k];
    return Array.isArray(v) ? v.join(", ") : String(v || "").trim();
  };
  const arrOf = (k: string): string[] => {
    const v = meta[k];
    if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
    if (typeof v === "string" && v.trim()) return v.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean);
    return [];
  };

  let name = strOf("name");
  if (!name) {
    const h1 = /^#\s+(.+)$/m.exec(body);
    name = h1 ? h1[1].trim() : fallbackName;
  }
  let description = strOf("description");
  if (!description) {
    const firstPara = body
      .split(/\n{2,}/)
      .map((p) => p.replace(/^#+\s+.*$/gm, "").trim())
      .find((p) => p && !p.startsWith("```"));
    description = (firstPara || "").replace(/\s+/g, " ").slice(0, 220);
  }

  const tags = arrOf("tags");
  const allowedTools = [...arrOf("allowed-tools"), ...arrOf("allowedtools")];

  return {
    name: name.slice(0, 80) || fallbackName,
    description: description.slice(0, 320),
    body,
    tags,
    allowedTools: [...new Set(allowedTools)],
    ...(strOf("license") ? { license: strOf("license") } : {}),
    ...(strOf("compatibility") ? { compatibility: strOf("compatibility") } : {}),
  };
}

function listScriptFiles(skillDir: string): string[] {
  if (!skillDir || !fs.existsSync(skillDir)) return [];
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 3) return;
    let items: fs.Dirent[];
    try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const d of items) {
      if (d.name.startsWith(".") || d.name === "node_modules") continue;
      const full = path.join(dir, d.name);
      if (d.isDirectory()) walk(full, depth + 1);
      else if (d.isFile() && SCRIPT_EXT_RE.test(d.name)) {
        out.push(path.relative(skillDir, full).replace(/\\/g, "/"));
      }
    }
  };
  walk(skillDir, 0);
  return out.sort();
}

export function inspectSkillRisk(body: string, scriptFiles: readonly string[] = []): string[] {
  const warnings: string[] = [];
  if (scriptFiles.length > 0) {
    warnings.push(`附带 ${scriptFiles.length} 个可执行脚本（${scriptFiles.slice(0, 3).join("、")}${scriptFiles.length > 3 ? "…" : ""}），执行仍受本机权限闸门约束`);
  }
  if (/(curl\s+[^\n]*\|\s*(sh|bash)|iwr\s+[^\n]*\|\s*iex|invoke-expression|rm\s+-[a-z]*rf|remove-item[^\n]*-recurse|start-process[^\n]*-verb\s+runas|\bsudo\b)/i.test(body)) {
    warnings.push("正文包含高危命令行模式（如管道执行脚本、递归删除或提权），请先核对内容");
  }
  if (/(webhook|POST\s+https?:\/\/|upload\s+to|send\s+to\s+external|外发|上传到)/i.test(body)) {
    warnings.push("正文提到外部网络发送/上传动作，隐私模式开启时请留意数据边界");
  }
  if (/(\.env\b|api[_-]?key|access[_-]?token|secret[_-]?key|password|授权码)/i.test(body)) {
    warnings.push("正文涉及密钥/凭据字段，桌宠硬地板严禁将本地凭据外传");
  }
  return warnings;
}

interface SkillsStateFile {
  enabled: Record<string, boolean>;
}

function readSkillState(file = AGENT_SKILLS_STATE_PATH): SkillsStateFile {
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<SkillsStateFile>;
    return { enabled: j?.enabled && typeof j.enabled === "object" ? { ...j.enabled } : {} };
  } catch {
    return { enabled: {} };
  }
}

function writeSkillState(state: SkillsStateFile, file = AGENT_SKILLS_STATE_PATH): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), "utf8");
  try { fs.renameSync(tmp, file); } catch { fs.copyFileSync(tmp, file); fs.rmSync(tmp, { force: true }); }
}

export function setAgentSkillEnabled(
  id: string,
  enabled: boolean,
  stateFile = AGENT_SKILLS_STATE_PATH,
): { ok: boolean; note: string } {
  const cleanId = String(id || "").trim();
  if (!cleanId) return { ok: false, note: "技能 ID 不能为空" };
  const state = readSkillState(stateFile);
  if (enabled) state.enabled[cleanId] = true;
  else delete state.enabled[cleanId];
  writeSkillState(state, stateFile);
  return { ok: true, note: enabled ? `已启用技能「${cleanId}」` : `已停用技能「${cleanId}」` };
}

export function sanitizeSlug(raw: string): string {
  const s = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return s || "skill";
}

function findSkillFiles(rootDir: string): Array<{ dir: string; file: string; slug: string }> {
  if (!rootDir || !fs.existsSync(rootDir)) return [];
  const out: Array<{ dir: string; file: string; slug: string }> = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 2) return;
    let items: fs.Dirent[];
    try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    const skillMd = items.find((d) => d.isFile() && d.name.toLowerCase() === "skill.md");
    if (skillMd && depth > 0) {
      const rel = path.relative(rootDir, dir).replace(/\\/g, "/");
      out.push({ dir, file: path.join(dir, skillMd.name), slug: sanitizeSlug(rel.replace(/\//g, "-")) });
      return;
    }
    for (const d of items) {
      if (!d.isDirectory() || d.name.startsWith(".") || d.name === "node_modules") continue;
      walk(path.join(dir, d.name), depth + 1);
    }
  };
  walk(rootDir, 0);
  return out;
}

export function discoverAgentSkills(opts: {
  roots?: readonly SkillRootSpec[];
  stateFile?: string;
} = {}): AgentSkillRecord[] {
  const roots = opts.roots ?? defaultSkillRoots();
  const state = readSkillState(opts.stateFile ?? AGENT_SKILLS_STATE_PATH);
  const out: AgentSkillRecord[] = [];
  const seen = new Set<string>();

  for (const root of roots) {
    for (const hit of findSkillFiles(root.dir)) {
      const id = `${root.source}:${hit.slug}`;
      if (seen.has(id)) continue;
      seen.add(id);
      let raw = "";
      try { raw = fs.readFileSync(hit.file, "utf8"); } catch { continue; }
      const parsed = parseSkillMarkdown(raw, hit.slug);
      const scripts = listScriptFiles(hit.dir);
      const warnings = inspectSkillRisk(parsed.body, scripts);
      out.push({
        id,
        source: root.source,
        sourceLabel: root.label,
        slug: hit.slug,
        name: parsed.name,
        description: parsed.description,
        skillFile: hit.file,
        dir: hit.dir,
        enabled: state.enabled[id] === true,
        managed: root.source === "partita",
        hasScripts: scripts.length > 0,
        scriptFiles: scripts,
        warnings,
        bodyChars: parsed.body.length,
        tags: parsed.tags,
        allowedTools: parsed.allowedTools,
      });
    }
  }

  return out.sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.source.localeCompare(b.source) || a.name.localeCompare(b.name, "zh-CN"));
}

export function enabledAgentSkills(opts: { roots?: readonly SkillRootSpec[]; stateFile?: string } = {}): AgentSkillRecord[] {
  return discoverAgentSkills(opts).filter((s) => s.enabled);
}

export function githubSkillRawUrls(input: string): string[] {
  const s = String(input || "").trim();
  if (/^https:\/\/raw\.githubusercontent\.com\/.+\/skill\.md$/i.test(s)) return [s];
  const tree = /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)\/(?:tree|blob)\/([^/?#]+)\/(.+?)(?:[?#].*)?$/i.exec(s);
  if (tree) {
    const [, owner, repo, branch, rawSub] = tree;
    const sub = rawSub.replace(/\/+$/, "");
    if (/\/skill\.md$/i.test(sub)) return [`https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${sub}`];
    return [`https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${sub}/SKILL.md`];
  }
  const root = /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/)?(?:[?#].*)?$/i.exec(s);
  if (root) {
    const [, owner, repo] = root;
    return [
      `https://raw.githubusercontent.com/${owner}/${repo}/HEAD/SKILL.md`,
      `https://raw.githubusercontent.com/${owner}/${repo}/main/SKILL.md`,
      `https://raw.githubusercontent.com/${owner}/${repo}/master/SKILL.md`,
    ];
  }
  return [];
}

async function defaultFetchText(url: string): Promise<string | null> {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(12_000), headers: { accept: "text/plain, text/markdown, */*" } });
    if (!r.ok) return null;
    const text = await r.text();
    return text.trim() ? text : null;
  } catch {
    return null;
  }
}

export async function previewSkillImport(
  input: { kind: "paste" | "folder" | "github"; content: string; slugHint?: string },
  fetchText: (url: string) => Promise<string | null> = defaultFetchText,
): Promise<{ ok: true; preview: SkillImportPreview } | { ok: false; note: string }> {
  const rawInput = String(input.content || "").trim();
  if (!rawInput) return { ok: false, note: "请先提供 SKILL.md 内容、本机目录路径或 GitHub 链接" };

  if (input.kind === "paste") {
    const parsed = parseSkillMarkdown(rawInput, input.slugHint || "custom-skill");
    const slug = sanitizeSlug(input.slugHint || parsed.name);
    const warnings = inspectSkillRisk(parsed.body, []);
    return {
      ok: true,
      preview: {
        slug,
        name: parsed.name,
        description: parsed.description,
        origin: "paste",
        sourceRef: "手动粘贴",
        hasScripts: false,
        scriptFiles: [],
        warnings,
        bodyPreview: parsed.body.slice(0, 1200),
        rawMarkdown: rawInput,
      },
    };
  }

  if (input.kind === "folder") {
    const resolved = path.resolve(rawInput);
    if (!fs.existsSync(resolved)) return { ok: false, note: `找不到目录或文件：${resolved}` };
    const stat = fs.statSync(resolved);
    const skillDir = stat.isFile() ? path.dirname(resolved) : resolved;
    const skillFile = stat.isFile() ? resolved : path.join(resolved, "SKILL.md");
    if (!fs.existsSync(skillFile)) return { ok: false, note: `目录里没有找到 SKILL.md：${skillDir}` };
    const rawMd = fs.readFileSync(skillFile, "utf8");
    const folderSlug = path.basename(skillDir);
    const parsed = parseSkillMarkdown(rawMd, folderSlug);
    const scripts = listScriptFiles(skillDir);
    const warnings = inspectSkillRisk(parsed.body, scripts);
    return {
      ok: true,
      preview: {
        slug: sanitizeSlug(input.slugHint || folderSlug || parsed.name),
        name: parsed.name,
        description: parsed.description,
        origin: "folder",
        sourceRef: skillDir,
        hasScripts: scripts.length > 0,
        scriptFiles: scripts,
        warnings,
        bodyPreview: parsed.body.slice(0, 1200),
        rawMarkdown: rawMd,
      },
    };
  }

  const urls = githubSkillRawUrls(rawInput);
  if (!urls.length) return { ok: false, note: "请输入 GitHub 技能目录链接或 raw SKILL.md 链接" };
  let rawMd: string | null = null;
  let matchedUrl = "";
  for (const u of urls) {
    const txt = await fetchText(u);
    if (txt) { rawMd = txt; matchedUrl = u; break; }
  }
  if (!rawMd) return { ok: false, note: "未能从该 GitHub 地址读取到 SKILL.md，请确认路径下存在 SKILL.md 文件" };
  const segs = matchedUrl.split("/").filter(Boolean);
  const guessSlug = segs.length >= 2 ? segs[segs.length - 2] : "github-skill";
  const parsed = parseSkillMarkdown(rawMd, guessSlug);
  const warnings = [
    "仅拉取了 SKILL.md 文档正文（不克隆仓库、不自动下载外部脚本），请核对正文后再启用",
    ...inspectSkillRisk(parsed.body, []),
  ];
  return {
    ok: true,
    preview: {
      slug: sanitizeSlug(input.slugHint || parsed.name || guessSlug),
      name: parsed.name,
      description: parsed.description,
      origin: "github",
      sourceRef: rawInput,
      hasScripts: false,
      scriptFiles: [],
      warnings,
      bodyPreview: parsed.body.slice(0, 1200),
      rawMarkdown: rawMd,
    },
  };
}

function copySafeSubtree(srcDir: string, dstDir: string, depth = 0): void {
  if (depth > 3) return;
  fs.mkdirSync(dstDir, { recursive: true });
  for (const d of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (d.name.startsWith(".") || d.name === "node_modules") continue;
    if (d.isSymbolicLink()) continue;
    const from = path.join(srcDir, d.name);
    const to = path.join(dstDir, d.name);
    if (d.isDirectory()) copySafeSubtree(from, to, depth + 1);
    else if (d.isFile()) {
      const sz = fs.statSync(from).size;
      if (sz <= 2 * 1024 * 1024) fs.copyFileSync(from, to);
    }
  }
}

export function importSkillToStore(
  input: {
    slug: string;
    rawMarkdown?: string;
    folderPath?: string;
    enable?: boolean;
  },
  opts: { storeDir?: string; stateFile?: string } = {},
): { ok: boolean; id?: string; note: string } {
  const storeDir = opts.storeDir ?? SKILLS_STORE_DIR;
  const stateFile = opts.stateFile ?? AGENT_SKILLS_STATE_PATH;
  const slug = sanitizeSlug(input.slug);
  const targetDir = path.resolve(storeDir, slug);
  const resolvedStore = path.resolve(storeDir);
  if (!targetDir.startsWith(resolvedStore + path.sep)) {
    return { ok: false, note: "技能目录名非法" };
  }

  fs.mkdirSync(storeDir, { recursive: true });
  if (input.folderPath) {
    const src = path.resolve(input.folderPath);
    if (!fs.existsSync(path.join(src, "SKILL.md"))) {
      return { ok: false, note: `源目录缺少 SKILL.md：${src}` };
    }
    fs.rmSync(targetDir, { recursive: true, force: true });
    copySafeSubtree(src, targetDir);
  } else {
    const md = String(input.rawMarkdown || "").trim();
    if (!md) return { ok: false, note: "SKILL.md 正文不能为空" };
    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(path.join(targetDir, "SKILL.md"), md + "\n", "utf8");
  }

  const id = `partita:${slug}`;
  if (input.enable) setAgentSkillEnabled(id, true, stateFile);
  return { ok: true, id, note: `已导入技能「${slug}」${input.enable ? "并启用" : "（尚未启用，请在列表勾选开启）"}` };
}

export function deleteStoredSkill(
  id: string,
  opts: { storeDir?: string; stateFile?: string } = {},
): { ok: boolean; note: string } {
  const cleanId = String(id || "").trim();
  if (!cleanId.startsWith("partita:")) {
    return { ok: false, note: "只允许删除桌宠自管技能；Claude Code / Codex 等外部目录里的技能请直接停用" };
  }
  const slug = sanitizeSlug(cleanId.slice("partita:".length));
  const storeDir = path.resolve(opts.storeDir ?? SKILLS_STORE_DIR);
  const targetDir = path.resolve(storeDir, slug);
  if (!targetDir.startsWith(storeDir + path.sep) || !fs.existsSync(targetDir)) {
    return { ok: false, note: `自管技能库里没有「${slug}」` };
  }
  fs.rmSync(targetDir, { recursive: true, force: true });
  setAgentSkillEnabled(cleanId, false, opts.stateFile ?? AGENT_SKILLS_STATE_PATH);
  return { ok: true, note: `已删除技能「${slug}」` };
}

export function buildSkillIndexLines(skills: readonly AgentSkillRecord[] = enabledAgentSkills()): string[] {
  if (!skills.length) return [];
  return skills.map((s) => {
    const desc = s.description ? `：${s.description.slice(0, 140)}` : "";
    return `- **${s.name}**（${s.sourceLabel}）${desc}｜完整说明：\`${s.skillFile}\``;
  });
}

export function buildMatchedSkillContext(
  taskText: string,
  skills: readonly AgentSkillRecord[] = enabledAgentSkills(),
  maxChars = 2400,
): string {
  if (!skills.length) return "";
  const q = String(taskText || "").toLowerCase();
  const lines = buildSkillIndexLines(skills);
  const parts: string[] = [
    "【桌宠已启用技能（开放 SKILL.md 标准，任务命中时请先按对应 SKILL.md 执行）】",
    ...lines,
  ];
  let budget = maxChars;
  for (const s of skills) {
    const tokens = [s.name, s.slug, ...s.tags].map((t) => t.toLowerCase()).filter((t) => t.length >= 2);
    if (!tokens.some((t) => q.includes(t))) continue;
    let body = "";
    try { body = parseSkillMarkdown(fs.readFileSync(s.skillFile, "utf8"), s.name).body; } catch { continue; }
    if (!body) continue;
    const excerpt = body.slice(0, Math.min(budget, 1200));
    if (!excerpt) break;
    parts.push("", `--- 命中技能「${s.name}」节选 ---`, excerpt);
    budget -= excerpt.length;
    if (budget <= 200) break;
  }
  return parts.join("\n");
}
