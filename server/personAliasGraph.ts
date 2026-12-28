import { peopleIdentityClusters } from "./people";

export interface PersonAliasCluster {
  label: string;
  aliases: readonly string[];
}

const CACHE_TTL_MS = 60_000;
let cachedAt = 0;
let cachedClusters: PersonAliasCluster[] | null = null;
let testClustersOverride: PersonAliasCluster[] | null = null;

export function _setPersonAliasClustersForTest(clusters: PersonAliasCluster[] | null): void {
  testClustersOverride = clusters;
  cachedAt = 0;
  cachedClusters = null;
}

export function invalidatePersonAliasCache(): void {
  cachedAt = 0;
  cachedClusters = null;
}

function getClusters(now = Date.now()): readonly PersonAliasCluster[] {
  if (testClustersOverride) return testClustersOverride;
  if (cachedClusters && now - cachedAt < CACHE_TTL_MS) return cachedClusters;
  try {
    cachedClusters = peopleIdentityClusters();
    cachedAt = now;
    return cachedClusters;
  } catch {
    return cachedClusters ?? [];
  }
}

function normKey(s: string): string {
  return String(s || "").trim().toLowerCase();
}

export function aliasesForPerson(name: string, now = Date.now()): string[] {
  const key = normKey(name);
  if (!key) return [];
  const out = new Set<string>([name.trim()]);
  const coreZh = name.match(/[\u4e00-\u9fff]{2,6}/g) ?? [];
  for (const cluster of getClusters(now)) {
    const all = [cluster.label, ...cluster.aliases].map((x) => x.trim()).filter(Boolean);
    const matched = all.some((a) => {
      const ak = normKey(a);
      if (!ak) return false;
      if (ak === key) return true;
      return coreZh.length > 0 && coreZh.some((p) => p.length >= 2 && ak === normKey(p));
    });
    if (matched) {
      for (const a of all) out.add(a);
    }
  }
  return [...out];
}

export function isSamePersonByAlias(nameA: string, nameB: string, now = Date.now()): boolean {
  const a = normKey(nameA);
  const b = normKey(nameB);
  if (!a || !b) return false;
  if (a === b) return true;
  const setA = new Set(aliasesForPerson(nameA, now).map(normKey));
  return setA.has(b);
}

export function textMentionsPersonAlias(text: string, personName: string, now = Date.now()): boolean {
  const raw = String(text || "");
  if (!raw || !personName.trim()) return false;
  const lowText = raw.toLowerCase();
  for (const alias of aliasesForPerson(personName, now)) {
    const a = alias.trim();
    if (!a) continue;
    const isEmojiAlias = /[\p{Extended_Pictographic}]/u.test(a);
    if (isEmojiAlias) {
      if (raw.includes(a)) return true;
      continue;
    }
    if (a.length >= 2 && lowText.includes(a.toLowerCase())) return true;
    const zh = a.match(/[\u4e00-\u9fff]{2,6}/g) ?? [];
    if (zh.some((part) => raw.includes(part))) return true;
    const en = a.match(/[A-Za-z]{4,16}/g) ?? [];
    if (en.some((part) => lowText.includes(part.toLowerCase()))) return true;
  }
  return false;
}
