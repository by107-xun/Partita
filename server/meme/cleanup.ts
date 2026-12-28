import { pathToFileURL } from "node:url";
import { dataPath } from "../paths";
import { circleCandidateEvidenceEnough, isCommonTwoCharWord, isLearnableExpression, isProfanityOrVenting } from "./learn";
import {
  backupMemeStore, deleteCircleCandidates, deleteExpressions, deleteLearnedMemes, listActiveMemes, listExpressions,
  listOpenCircleCandidates, listPendingMemeProbes, removeMemeProbe,
} from "./store";

export interface MemeNoise {
  expressions: { id: number; situation: string; style: string }[];
  memes: { id: number; term: string }[];
  circle: { term: string; status: string; why: string }[];
  probes: { id: number; term: string }[];
}

export function findMemeNoise(): MemeNoise {
  const expressions = listExpressions()
    .filter((e) => !isLearnableExpression(e.situation, e.style))
    .map((e) => ({ id: e.id, situation: e.situation, style: e.style }));
  const memes = listActiveMemes()
    .filter((m) => (m.source === "personal" || m.source === "web_learned") && (isProfanityOrVenting(m.term) || isCommonTwoCharWord(m.term)))
    .map((m) => ({ id: m.id, term: m.term }));
  const circle: MemeNoise["circle"] = [];
  for (const c of listOpenCircleCandidates()) {
    const why = isProfanityOrVenting(c.term) ? "脏话"
      : isCommonTwoCharWord(c.term) ? "常见词"
      : c.status !== "collecting" && !circleCandidateEvidenceEnough(c) ? "旁听两字词证据不够"
      : "";
    if (why) circle.push({ term: c.term, status: c.status, why });
  }
  const probes = listPendingMemeProbes(500)
    .filter((p) => isProfanityOrVenting(p.term) || isCommonTwoCharWord(p.term))
    .map((p) => ({ id: p.id, term: p.term }));
  return { expressions, memes, circle, probes };
}

export function purgeMemeNoise(n: MemeNoise): { expressions: number; memes: number; circle: number; probes: number } {
  for (const p of n.probes) removeMemeProbe(p.id);
  return {
    expressions: deleteExpressions(n.expressions.map((e) => e.id)),
    memes: deleteLearnedMemes(n.memes.map((m) => m.id)),
    circle: deleteCircleCandidates(n.circle.map((c) => c.term)),
    probes: n.probes.length,
  };
}

async function main(): Promise<void> {
  const apply = process.argv.includes("--apply");
  const n = findMemeNoise();
  console.log(`表达 ${n.expressions.length} 条：`);
  for (const e of n.expressions) console.log(`  #${e.id} 当「${e.situation}」→ ${e.style}`);
  console.log(`自学的梗 ${n.memes.length} 条：${n.memes.map((m) => m.term).join("、") || "（无）"}`);
  console.log(`圈内候选 ${n.circle.length} 条：${n.circle.map((c) => `${c.term}（${c.status}·${c.why}）`).join("、") || "（无）"}`);
  console.log(`待查证 ${n.probes.length} 条：${n.probes.map((p) => p.term).join("、") || "（无）"}`);
  const total = n.expressions.length + n.memes.length + n.circle.length + n.probes.length;
  if (!apply) { console.log(total ? "\n只列出来了；确认要删就加 --apply（会先备份）" : "\n没有要清的"); return; }
  if (!total) { console.log("\n没有要清的"); return; }
  const bak = dataPath(`memes.db.bak-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  if (!(await backupMemeStore(bak))) { console.error("梗库打不开，没动"); process.exitCode = 1; return; }
  console.log(`\n已备份到 ${bak}`);
  const r = purgeMemeNoise(n);
  console.log(`删了：表达 ${r.expressions}、梗 ${r.memes}、圈内候选 ${r.circle}、待查证 ${r.probes}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) void main();
