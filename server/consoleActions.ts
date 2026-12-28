import type { AutonomyView, LoreView } from "../shared/protocol";
import { AGENT_HUB_CAPABILITY_ID } from "./agenthub/AgentHubWorkProvider";
import { decideAutonomy } from "./autonomy";
import { privacyOn } from "./privacy";
import { canWriteActionAuto } from "./workGrants";
import { nameOf } from "./givenFile";
import { guessMcpPackages } from "./judge/mcpNameJudge";
import { judgeChat } from "./llm";
import { learnLater, skillLoreId } from "./lore";
import {
  commandCandidate, matchMcpPresetCandidates, type McpCandidate, parseInstallInput,
  resolveGithubCandidate, resolveNpmCandidate, resolveRemoteUrlCandidate, searchOfficialMcpRegistry,
} from "./mcp/McpDiscovery";
import { mcpCapabilities, setMcpToolTrust } from "./mcp/McpRegistry";
import { addMessageArchive, updateMessageArchiveMeta, type MessageArchiveItem, type MessageArchiveKind } from "./memory";
import { activePersonaId } from "./persona";
import type { QuotaView } from "./quota";
import { quotaNow } from "./quotaView";
import { grants } from "./sessionGrants";
import { agentHubWorkSkill, listWorkSkills, sendAgentHubTaskFeedback } from "./work";
import { allLore, recentToolRuns, toolStats } from "./worklog";
import { broadcast } from "./ws/hub";

export async function onToolFeedback(id: number, feedback: "" | "good" | "bad"): Promise<void> {
  const run = recentToolRuns(200).find((r) => r.id === id);
  if (!run) return;
  if (run.tool === AGENT_HUB_CAPABILITY_ID) {
    if ((feedback === "good" || feedback === "bad") && run.taskId) {
      const synced = await sendAgentHubTaskFeedback(
        Number(run.taskId),
        feedback === "good" ? "useful" : "incomplete",
        feedback === "good" ? "主人在 Partita 中评价这次成果可用" : "主人在 Partita 中评价这次成果不符合预期",
      );
      if (!synced.ok) console.warn(`[AgentHub] 本地评价已保存，但远端未同步：${synced.note}`);
    }
    if (feedback === "bad") {
      grants.revoke(AGENT_HUB_CAPABILITY_ID);
      learnLater(judgeChat, {
        capId: AGENT_HUB_CAPABILITY_ID,
        capName: "AgentHub 长任务",
        description: agentHubWorkSkill()?.desc || "外部持久长任务",
        task: run.arg || "AgentHub 长任务",
        ok: true,
        badFeedback: true,
        outcome: `AgentHub 任务有返回，但主人说这次结果不对：${run.result || run.note || "（没记结果摘要）"}`,
      });
    }
    return;
  }
  if (feedback !== "bad") return;
  const cap = mcpCapabilities().find((c) => c.id === run.tool);
  if (cap) grants.revoke(cap.id);
  if (cap) learnLater(judgeChat, {
    capId: cap.id, capName: cap.name, description: cap.description,
    task: run.arg || cap.toolName, ok: true, badFeedback: true,
    outcome: `跑通了，但主人说这次不对。当时办的是「${run.arg || "（没记）"}」，结果：${run.result || "（没记）"}`,
  });
  if (!cap?.trusted) return;
  const r = await setMcpToolTrust(cap.id, false);
  console.log(`[账本] 主人说「${cap.name}」这次不对 → 收回免问：${r.note}`);
}

export function loreView(): { notes: LoreView[]; autonomy: AutonomyView[]; quota: QuotaView } {
  const caps = mcpCapabilities();
  const skills = listWorkSkills();
  const nameOf = (capId: string): string => {
    if (capId === AGENT_HUB_CAPABILITY_ID) return "AgentHub 长任务";
    const cap = caps.find((c) => c.id === capId);
    if (cap) return cap.name;
    const sk = skills.find((k) => skillLoreId(k.id) === capId);
    return sk ? sk.name : capId;
  };
  const now = Date.now();
  const notes: LoreView[] = allLore(200).map((n) => ({
    id: n.id, capId: n.capId, capName: nameOf(n.capId), note: n.note, hits: n.hits, at: n.at,
  }));
  const quota = quotaNow(now);
  const priv = privacyOn();
  const autonomy: AutonomyView[] = caps.filter((c) => c.risk === "act").map((c) => {
    const st = toolStats(c.id, 90);
    const rb = c.remote ? canWriteActionAuto(c.id) : null;
    const v = decideAutonomy({
      capId: c.id, risk: c.risk, destructive: c.destructive, trusted: c.trusted,
      stats: { ok: st.ok, fail: st.fail, bad: st.bad },
      privacyBlocked: Boolean(c.remote && priv),
      readbackBlocked: rb && !rb.allowed ? rb.reason : undefined,
      quotaOver: quota.over, now,
    }, grants);
    return {
      capId: c.id, capName: c.name, verdict: v.do, why: v.why,
      grantsLeft: grants.left(c.id, now),
      destructive: c.destructive, trusted: c.trusted,
      ok: st.ok, fail: st.fail, bad: st.bad,
    };
  });
  if (agentHubWorkSkill()) {
    const st = toolStats(AGENT_HUB_CAPABILITY_ID, 90);
    const v = decideAutonomy({
      capId: AGENT_HUB_CAPABILITY_ID, risk: "act", destructive: false, trusted: false,
      stats: { ok: st.ok, fail: st.fail, bad: st.bad }, privacyBlocked: priv, quotaOver: quota.over, now,
    }, grants);
    autonomy.push({
      capId: AGENT_HUB_CAPABILITY_ID, capName: "AgentHub 长任务", verdict: v.do, why: v.why,
      grantsLeft: grants.left(AGENT_HUB_CAPABILITY_ID, now),
      destructive: false, trusted: false,
      ok: st.ok, fail: st.fail, bad: st.bad,
    });
  }
  return { notes, autonomy, quota };
}

export async function resolveMcpInput(input: string): Promise<{ candidates: McpCandidate[]; note: string }> {
  const parsed = parseInstallInput(input);
  if (parsed.kind === "url") {
    const r = resolveRemoteUrlCandidate(parsed.url);
    return { candidates: r.candidate ? [r.candidate] : [], note: r.note };
  }
  if (parsed.kind === "command") {
    return { candidates: [commandCandidate(parsed.command, parsed.args)], note: "这是你自己给的命令，我没法替你核实它是什么。" };
  }
  if (parsed.kind === "github") {
    const r = await resolveGithubCandidate(parsed.owner, parsed.repo);
    return { candidates: r.candidate ? [r.candidate] : [], note: r.note };
  }
  if (parsed.kind === "npm") {
    const c = await resolveNpmCandidate(parsed.pkg);
    return c
      ? { candidates: [c], note: "" }
      : { candidates: [], note: `npm 上查不到「${parsed.pkg}」——名字可能拼错了，或者它不在 npm 上。` };
  }
  if (!parsed.text) return { candidates: [], note: "" };
  const presets = matchMcpPresetCandidates(parsed.text);
  const [registryHits, guesses] = await Promise.all([
    searchOfficialMcpRegistry(parsed.text).catch(() => [] as McpCandidate[]),
    guessMcpPackages(judgeChat, parsed.text).catch(() => [] as string[]),
  ]);
  const npmHits = guesses.length
    ? (await Promise.all(guesses.map((g) => resolveNpmCandidate(g)))).filter((x): x is McpCandidate => !!x)
    : [];
  const merged: McpCandidate[] = [];
  const seen = new Set<string>();
  for (const c of [...presets, ...registryHits, ...npmHits]) {
    const key = c.transport === "http" ? `http:${c.url}` : `stdio:${c.command}:${c.args.join(" ")}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(c);
  }
  if (!merged.length) {
    return {
      candidates: [],
      note: "在内置模板、官方 MCP Registry 和 npm 里都没查到匹配项。你可以直接贴远程 MCP URL、npm 包名、GitHub 链接或启动命令。",
    };
  }
  const parts: string[] = [];
  if (presets.length) parts.push(`内置模板 ${presets.length} 个`);
  if (registryHits.length) parts.push(`官方 MCP Registry ${registryHits.length} 个`);
  if (npmHits.length) parts.push(`npm ${npmHits.length} 个`);
  return { candidates: merged, note: `找到 ${merged.length} 个候选（${parts.join(" / ")}），装哪个你定。` };
}
export function archiveMessage(kind: MessageArchiveKind, text: string, opts: { emotion?: string; meta?: Record<string, unknown>; personaId?: string } = {}): MessageArchiveItem | null {
  const personaId = opts.personaId ?? activePersonaId();
  const item = addMessageArchive({ kind, text, emotion: opts.emotion, meta: opts.meta, personaId });
  if (item) broadcast({ type: "message_archive_item", payload: item });
  return item;
}

export function attachArchiveSticker(id: number, file: string, meaning = ""): void {
  const updated = updateMessageArchiveMeta(id, { stickerFile: file, ...(meaning ? { stickerMeaning: meaning } : {}) });
  if (updated) broadcast({ type: "message_archive_item", payload: updated });
}
