import fs from "node:fs";
import { dataPath } from "../paths";
import type { Proof } from "./stage";

export const PROOFS_FILE = "ticket-proofs.jsonl";

export interface LoggedProof extends Proof { key: string }

let fileOverride: string | null = null;
export function _setProofFile(f: string | null): void { fileOverride = f; cache = null; }
const file = () => fileOverride ?? dataPath(PROOFS_FILE);

let cache: LoggedProof[] | null = null;
function load(): LoggedProof[] {
  if (cache) return cache;
  cache = [];
  let text = "";
  try { text = fs.readFileSync(file(), "utf8"); } catch { return cache; }
  for (const l of text.split("\n")) {
    if (!l.trim()) continue;
    try { const p = JSON.parse(l) as LoggedProof; if (p?.key && p.step && Number.isFinite(p.at)) cache.push(p); } catch {  }
  }
  return cache;
}

export function logProof(key: string, p: Proof): boolean {
  const all = load();
  if (all.some((x) => x.key === key && x.step === p.step && x.line === p.line)) return false;
  const row: LoggedProof = { key, ...p };
  try { fs.appendFileSync(file(), JSON.stringify(row) + "\n", "utf8"); }
  catch (e) { console.warn("[一张单] 凭据没记上（不影响别的）：", e instanceof Error ? e.message : e); return false; }
  all.push(row);
  return true;
}

export function proofsFor(keys: Iterable<string>): Proof[] {
  const want = new Set(keys);
  return load().filter((p) => want.has(p.key)).map(({ key: _k, ...p }) => p).sort((a, b) => a.at - b.at);
}
