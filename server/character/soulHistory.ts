import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dataPath } from "../paths";

export interface SoulHistoryEntry {
  at: number;
  iso: string;
  reason: string;
  prevHash: string;
  nextHash: string;
  added: string[];
  removed: string[];
  charCount: number;
}

let fileOverride: string | null = null;

export function _setSoulHistoryFileForTest(p: string | null): void {
  fileOverride = p;
}

function historyFile(): string {
  return fileOverride ?? dataPath("soul-history.jsonl");
}

function sha1Short(s: string): string {
  return crypto.createHash("sha1").update(s).digest("hex").slice(0, 12);
}

function normalizeLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#"));
}

export function recordSoulRevision(
  prevText: string,
  nextText: string,
  reason = "reflection",
  now = Date.now(),
): SoulHistoryEntry | null {
  const prevClean = (prevText || "").trim();
  const nextClean = (nextText || "").trim();
  if (!nextClean) return null;
  const prevHash = sha1Short(prevClean);
  const nextHash = sha1Short(nextClean);
  if (prevHash === nextHash) return null;

  const prevSet = new Set(normalizeLines(prevClean));
  const nextSet = new Set(normalizeLines(nextClean));
  const added = [...nextSet].filter((l) => !prevSet.has(l)).slice(0, 8);
  const removed = [...prevSet].filter((l) => !nextSet.has(l)).slice(0, 8);

  const entry: SoulHistoryEntry = {
    at: now,
    iso: new Date(now).toISOString(),
    reason: (reason || "reflection").slice(0, 48),
    prevHash,
    nextHash,
    added,
    removed,
    charCount: nextClean.length,
  };

  try {
    const f = historyFile();
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.appendFileSync(f, JSON.stringify(entry) + "\n", "utf8");
  } catch {  }
  return entry;
}

export function listSoulHistory(limit = 20): SoulHistoryEntry[] {
  try {
    const f = historyFile();
    if (!fs.existsSync(f)) return [];
    const lines = fs.readFileSync(f, "utf8").split(/\r?\n/).filter(Boolean);
    const out: SoulHistoryEntry[] = [];
    for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
      try {
        const j = JSON.parse(lines[i]) as SoulHistoryEntry;
        if (j && typeof j.at === "number" && typeof j.nextHash === "string") out.push(j);
      } catch {  }
    }
    return out;
  } catch {
    return [];
  }
}
