import fs from "node:fs";
import { dataPath } from "./paths";
import { type Alias, validAlias } from "./nameUnify";
import { ownerWechatAliases } from "./people";

const file = () => dataPath("owner-aliases.json");
const legacyFile = () => dataPath("screenrec-settings.json");

let cache: Alias[] | null = null;

function clean(list: unknown): Alias[] {
  if (!Array.isArray(list)) return [];
  const out: Alias[] = [];
  for (const x of list) {
    const a = typeof x === "string" ? { alias: x } : (x as Partial<Alias>);
    const alias = String(a?.alias ?? "").trim();
    if (!validAlias(alias) || out.some((o) => o.alias === alias)) continue;
    out.push(typeof a.strict === "boolean" ? { alias, strict: a.strict } : { alias });
  }
  return out.slice(0, 50);
}

export function ownerAliases(): Alias[] {
  if (cache) return cache;
  try { cache = clean(JSON.parse(fs.readFileSync(file(), "utf8"))); return cache; } catch {  }
  try {
    const legacy = JSON.parse(fs.readFileSync(legacyFile(), "utf8")) as { ownerNames?: unknown };
    cache = clean(legacy.ownerNames);
    if (cache.length) saveOwnerAliases(cache);
    return cache;
  } catch { cache = []; return cache; }
}

export function saveOwnerAliases(list: unknown): Alias[] {
  const v = clean(list);
  const f = file();
  fs.writeFileSync(`${f}.tmp`, JSON.stringify(v, null, 2), "utf8");
  fs.renameSync(`${f}.tmp`, f);
  cache = v;
  return v;
}

export async function effectiveOwnerAliases(): Promise<string[]> {
  const base = ownerAliases().map((a) => a.alias.trim()).filter((a) => a.length >= 2);
  let wx: string[] = [];
  try {
    wx = ownerWechatAliases();
  } catch {  }
  return [...new Set([...base, ...wx])];
}
