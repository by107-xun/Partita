import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dataPath } from "../paths";

export type FeedbackSampleKind =
  | "todo_false_positive"
  | "event_card_wrong"
  | "event_card_not_mine"
  | "event_todo_no"
  | "work_offer_declined";

export interface FeedbackCaseEntry {
  sig: string;
  at: string;
  kind: FeedbackSampleKind;
  text: string;
  detail?: string;
  origin?: string;
  confidence?: number | null;
  meta?: Record<string, string | number | boolean | null>;
}

const DEFAULT_FILE = dataPath("user-feedback-cases.jsonl");
let customFile: string | null = null;
let seenSigs: Set<string> | null = null;

function targetFile(): string {
  return customFile ?? DEFAULT_FILE;
}

export function _setFeedbackEvalFileForTest(filePath: string | null): void {
  customFile = filePath;
  seenSigs = null;
}

export function scrubFeedbackText(raw: string): string {
  const text = String(raw || "")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[EMAIL]")
    .replace(/https?:\/\/[^\s"'<>]+/gi, "[URL]")
    .replace(/(?:[A-Za-z]:\\|\/(?:Users|home|var|tmp|opt|mnt)\/)[^\s"'<>]+/g, "[PATH]")
    .replace(/@[\p{L}\p{N}_.-]{1,24}/gu, "@[USER]")
    .replace(/(?<!\d)1[3-9]\d{9}(?!\d)/g, "[PHONE]")
    .replace(/\d{6,}/g, "[NUM]")
    .replace(/\s+/g, " ")
    .trim();
  return text.slice(0, 240);
}

function loadSeenSigs(file: string): Set<string> {
  if (seenSigs) return seenSigs;
  const set = new Set<string>();
  try {
    if (fs.existsSync(file)) {
      const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line) as { sig?: string };
          if (parsed.sig) set.add(parsed.sig);
        } catch {  }
      }
    }
  } catch {  }
  seenSigs = set;
  return set;
}

export function captureCorrectionSample(input: {
  kind: FeedbackSampleKind;
  text: string;
  detail?: string;
  origin?: string;
  confidence?: number | null;
  meta?: Record<string, string | number | boolean | null>;
}): boolean {
  try {
    const cleanText = scrubFeedbackText(input.text);
    const cleanDetail = input.detail ? scrubFeedbackText(input.detail) : "";
    if (!cleanText && !cleanDetail) return false;

    const sig = crypto
      .createHash("sha1")
      .update(`${input.kind}|${cleanText}|${cleanDetail}`)
      .digest("hex")
      .slice(0, 14);
    const file = targetFile();
    const seen = loadSeenSigs(file);
    if (seen.has(sig)) return false;

    const entry: FeedbackCaseEntry = {
      sig,
      at: new Date().toISOString(),
      kind: input.kind,
      text: cleanText,
      ...(cleanDetail ? { detail: cleanDetail } : {}),
      ...(input.origin ? { origin: String(input.origin).slice(0, 32) } : {}),
      ...(input.confidence !== undefined ? { confidence: input.confidence } : {}),
      ...(input.meta ? { meta: input.meta } : {}),
    };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify(entry)}\n`, "utf8");
    seen.add(sig);
    return true;
  } catch {
    return false;
  }
}

export function readCorrectionStats(filePath = targetFile()): {
  total: number;
  byKind: Record<string, number>;
} {
  const byKind: Record<string, number> = {};
  let total = 0;
  try {
    if (!fs.existsSync(filePath)) return { total: 0, byKind };
    for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line) as { kind?: string };
        const k = row.kind || "unknown";
        byKind[k] = (byKind[k] ?? 0) + 1;
        total++;
      } catch {  }
    }
  } catch {  }
  return { total, byKind };
}
