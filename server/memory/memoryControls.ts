import fs from "node:fs";
import path from "node:path";
import { dataPath } from "../paths";
import { writeFileAtomic } from "../system/atomicWrite";

export type MemoryControlMode = "pinned" | "normal" | "faded";
export type MemoryControlKind = "fact" | "episode";

export interface MemoryControlEntry {
  mode: MemoryControlMode;
  note?: string;
  updatedAt: number;
}

export interface MemoryControlStoreFile {
  version: 1;
  facts: Record<string, MemoryControlEntry>;
  episodes: Record<string, MemoryControlEntry>;
}

let fileOverride: string | null = null;
let cache: MemoryControlStoreFile | null = null;

export function _setMemoryControlsFileForTest(p: string | null): void {
  fileOverride = p;
  cache = null;
}

function storePath(): string {
  return fileOverride ?? dataPath("memory-controls.json");
}

export function loadMemoryControlStore(): MemoryControlStoreFile {
  if (cache) return cache;
  try {
    const raw = JSON.parse(fs.readFileSync(storePath(), "utf8")) as Partial<MemoryControlStoreFile>;
    cache = {
      version: 1,
      facts: raw?.facts && typeof raw.facts === "object" ? raw.facts : {},
      episodes: raw?.episodes && typeof raw.episodes === "object" ? raw.episodes : {},
    };
  } catch {
    cache = { version: 1, facts: {}, episodes: {} };
  }
  return cache;
}

function saveStore(st: MemoryControlStoreFile): void {
  cache = st;
  try {
    writeFileAtomic(storePath(), JSON.stringify(st, null, 2));
  } catch {  }
}

export function getMemoryControl(kind: MemoryControlKind, id: number): MemoryControlMode {
  const st = loadMemoryControlStore();
  const map = kind === "fact" ? st.facts : st.episodes;
  const mode = map[String(id)]?.mode;
  return mode === "pinned" || mode === "faded" ? mode : "normal";
}

export function setMemoryControl(
  kind: MemoryControlKind,
  id: number,
  mode: MemoryControlMode,
  note = "",
  nowMs = Date.now(),
): MemoryControlEntry {
  const st = loadMemoryControlStore();
  const map = kind === "fact" ? st.facts : st.episodes;
  const key = String(id);
  if (mode === "normal" && !note.trim()) {
    delete map[key];
    saveStore(st);
    return { mode: "normal", updatedAt: nowMs };
  }
  const entry: MemoryControlEntry = {
    mode,
    ...(note.trim() ? { note: note.trim().slice(0, 120) } : {}),
    updatedAt: nowMs,
  };
  map[key] = entry;
  saveStore(st);
  return entry;
}

export function memoryControlMultiplier(kind: MemoryControlKind, id: number): number {
  const m = getMemoryControl(kind, id);
  if (m === "pinned") return 1.35;
  if (m === "faded") return 0.3;
  return 1;
}
