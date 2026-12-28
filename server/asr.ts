import fs from "node:fs";
import type { AsrFix } from "../shared/protocol";
import { applyAsrFixes, cleanAsrFixes } from "./asrFix";
import { normalizeSystemFeatureHotwords } from "./systemHotwords";
import { type Alias, unifyNames } from "./nameUnify";
import { ownerAliases } from "./ownerAliases";
import { peopleAliasTable, peopleWechatContactAliases } from "./people";
import { dataPath } from "./paths";
import { personalVocabAliases } from "./vocabUnify";

const file = () => dataPath("asr-corrections.json");
const NOTE = "语音识别纠错表（听错的词）：\"错词\": \"对词\"。麦克风、录屏、导入的录音三路转写都会过一遍。控制台 🎙 录音页能改。以 _ 开头的键会被忽略。";

let cache: { mtimeMs: number; fixes: AsrFix[] } | null = null;

export function asrFixes(): AsrFix[] {
  try {
    const { mtimeMs } = fs.statSync(file());
    if (cache?.mtimeMs === mtimeMs) return cache.fixes;
    cache = { mtimeMs, fixes: cleanAsrFixes(JSON.parse(fs.readFileSync(file(), "utf8"))) };
    return cache.fixes;
  } catch { return []; }
}

export function correct(text: string): string {
  return applyAsrFixes(text, asrFixes());
}

export function saveAsrFixes(list: unknown): AsrFix[] {
  const fixes = cleanAsrFixes(list);
  const obj: Record<string, string> = { _说明: NOTE };
  for (const f of fixes) obj[f.wrong] = f.right;
  const f = file();
  fs.writeFileSync(`${f}.tmp`, JSON.stringify(obj, null, 2), "utf8");
  fs.renameSync(`${f}.tmp`, f);
  cache = null;
  return asrFixes();
}

export function heardAliases(): (Alias | string)[] {
  const out: (Alias | string)[] = [];
  try { out.push(...ownerAliases()); } catch {  }
  try { out.push(...peopleAliasTable()); } catch {  }
  try { out.push(...peopleWechatContactAliases()); } catch {  }
  try { out.push(...personalVocabAliases()); } catch {  }
  return out;
}

export function polishHeard(text: string): string {
  const fixed = correct(text);
  const hw = normalizeSystemFeatureHotwords(fixed, { lowImpactOnly: true });
  if (hw.hits.length) {
    console.log(`[热词·查询纠偏] ${hw.hits.map((h) => `${h.from}→${h.to}`).join("、")}`);
  }
  const base = hw.text;
  try {
    const u = unifyNames(base, heardAliases());
    if (u.hits.length) console.log(`[名字] 听写统一：${u.hits.map((h) => `${h.from}→${h.to}`).join("、")}`);
    return u.text;
  } catch { return base; }
}

export function polishAmbientText(text: string, aliases?: readonly (Alias | string)[]): string {
  const fixed = correct(text);
  try {
    const list = aliases ?? heardAliases();
    return list.length ? unifyNames(fixed, list).text : fixed;
  } catch { return fixed; }
}
