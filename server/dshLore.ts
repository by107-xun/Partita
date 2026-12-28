import { DSH_SKILL_ID } from "./work";
import { fetchKind, looksLikeInstall } from "./handInstall";

export function dshCap(tag = ""): string {
  return tag ? `${DSH_SKILL_ID}#${tag}` : DSH_SKILL_ID;
}

export interface RunFacts {
  paths?: readonly string[];
  commands?: readonly string[];
}

const EXT_WORDS = [
  "bat", "cmd", "ps1", "exe", "msi", "md", "txt", "json", "csv", "yml", "yaml",
  "xml", "html", "js", "ts", "py", "docx", "xlsx", "pptx", "pdf", "zip", "png", "jpg",
];

const CMD_WORDS = [
  "curl", "wget", "invoke-webrequest", "iwr", "set-content", "add-content", "out-file",
  "get-content", "expand-archive", "compress-archive", "winget", "npm", "pip", "git",
  "taskkill", "start-process", "new-item", "copy-item", "move-item", "remove-item",
];

const ENCODING_RE = /-Encoding\b|\bchcp\b|\butf-?8\b|\bansi\b|\bgbk\b|\bBOM\b/i;

function extOf(p: string): string {
  const m = String(p).toLowerCase().match(/\.([a-z0-9]{1,5})$/);
  return m ? `.${m[1]}` : "";
}

export function runTags(f: RunFacts): string[] {
  const out: string[] = [];
  for (const p of f.paths ?? []) {
    const e = extOf(p);
    if (e && !out.includes(e)) out.push(e);
  }
  const all = (f.commands ?? []).join(" ");
  const low = all.toLowerCase();
  for (const c of CMD_WORDS) {
    if (new RegExp(`(^|[\\s\\\\/|;&"'])${c}(\\.exe)?\\b`, "i").test(low) && !out.includes(c)) out.push(c);
  }
  if (ENCODING_RE.test(all) && !out.includes("encoding")) out.push("encoding");
  return out;
}

export function runCap(f: RunFacts): string {
  return dshCap(runTags(f)[0] ?? "");
}

export function capsForTask(text: string): string[] {
  const t = String(text || "");
  const low = t.toLowerCase();
  const tags: string[] = [];
  for (const m of t.matchAll(/\.([a-zA-Z0-9]{1,5})\b/g)) {
    const e = `.${m[1].toLowerCase()}`;
    if (EXT_WORDS.includes(m[1].toLowerCase()) && !tags.includes(e)) tags.push(e);
  }
  for (const w of EXT_WORDS) {
    const e = `.${w}`;
    if (!tags.includes(e) && new RegExp(`(^|[\\s，。、"'（(])${w}([\\s，。、"'）)]|$)`, "i").test(low)) tags.push(e);
  }
  for (const c of CMD_WORDS) if (low.includes(c) && !tags.includes(c)) tags.push(c);
  if (ENCODING_RE.test(t) && !tags.includes("encoding")) tags.push("encoding");
  if (looksLikeInstall(t)) {
    const more = fetchKind(t) === "download"
      ? ["curl", "wget", "invoke-webrequest"]
      : ["winget", "npm", "pip"];
    for (const c of more) if (!tags.includes(c)) tags.push(c);
  }
  return [...tags.map((x) => dshCap(x)), dshCap()];
}
