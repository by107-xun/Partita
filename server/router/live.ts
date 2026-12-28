import type { JudgeChat } from "../judge/JudgeChat";
import { withFallback } from "../judge/LocalJudge";
import { cloudJudge, fastRouteJudge, judgeChat, localOnlyJudge } from "../llm";
import { privateViaCloudOn, localJudgeOn } from "../localModel";
import { pickAvailable } from "./capabilities";
import { type RouteResult, decideRoute } from "./route";
import type { ActCap, ReadCap } from "./vocab";
import { skillLoreId, topLore } from "../lore";
import { fileIndexReady } from "../fileIndex";
import { ranaReady } from "../rana";
import { mcpCapabilities } from "../mcp/McpRegistry";
import { isMiniSkydiveDshEnabled } from "../devices/miniSkydiveBridge";
import { observedReady } from "../observed/store";
import { peopleReady } from "../people";
import { privacyOn } from "../privacy";
import { availableTools, toolHistoryLine } from "../tools";
import { wechatOn } from "../wechat/source";
import { listWorkSkills } from "../work";
import { gateRoute } from "./gate";

export const ROUTE_CLOUD_TIMEOUT_MS = 5500;

function timed(j: JudgeChat, ms: number): JudgeChat {
  return (req) => new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`云端路由 ${ms}ms 没回`)), ms);
    j(req).then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

let cloudWarned = false;
export function routeJudgeFor(othersAround: boolean, deps: { cloud?: JudgeChat; local?: JudgeChat; localOn?: () => boolean; cloudAllowed?: () => boolean } = {}): JudgeChat | null {
  const local = deps.local ?? localOnlyJudge;
  const localOk = (deps.localOn ?? localJudgeOn)();
  const allowCloud = (deps.cloudAllowed ?? privateViaCloudOn)();
  if (othersAround) {
    if (!allowCloud) return localOk ? local : null;
    const cloud = timed(deps.cloud ?? fastRouteJudge, ROUTE_CLOUD_TIMEOUT_MS);
    return localOk ? withFallback(cloud, local) : cloud;
  }
  if (!deps.cloud && privacyOn()) return localOk ? local : null;
  const cloud = timed(deps.cloud ?? fastRouteJudge, ROUTE_CLOUD_TIMEOUT_MS);
  if (!localOk) return cloud;
  return withFallback(cloud, local, (e) => {
    if (cloudWarned) return;
    cloudWarned = true;
    console.warn(`[路由] 云端没答上来，这次交给本机：${e instanceof Error ? e.message : String(e)}`);
  });
}

export interface RouteEnv {
  on: Parameters<typeof pickAvailable>[0];
  skills: string[];
  mcpTools?: string[];
  pending: string;
  running: boolean;
  job?: string;
  activeGame?: string;
}

function skillLine(s: ReturnType<typeof listWorkSkills>[number]): string {
  const history = toolHistoryLine("work", 30, s.name);
  const lore = topLore(skillLoreId(s.id));
  return `${s.name}（${s.kind === "app" ? "打开应用" : s.kind === "agent" ? "CLI智能体·长活" : "跑命令"}${/\{(输入|input)\}/i.test(s.target) ? "，需要提炼任务内容" : ""}）：${s.desc || "没写说明"}${history ? `【战绩】${history}` : ""}${lore ? `【经验】${lore}` : ""}`;
}

export function routeEnvNow(pending: string, running: boolean, job = "", activeGame = ""): RouteEnv {
  const tools = availableTools();
  const skills = listWorkSkills().filter((k) => !k.fallback);
  const priv = privacyOn();
  const allowedMcp = mcpCapabilities().filter((c) => !(priv && c.remote));
  return {
    on: {
      search: tools.some((t) => t.id === "search"),
      look: tools.some((t) => t.id === "screen"),
      wechat_read: wechatOn() && !priv,
      files_read: fileIndexReady() && !priv,
      rana_read: ranaReady() && !priv,
      people_card: peopleReady() && wechatOn() && !priv,
      worklog_read: true,
      observed_read: observedReady(),
      skill: skills.length > 0,
      skydive: isMiniSkydiveDshEnabled() && !priv,
      self_control: true,
      mcp: allowedMcp.length > 0,
      subagent: tools.some((t) => t.transport === "agenthub"),
      game_teammate: !priv,
    },
    skills: skills.map(skillLine),
    mcpTools: allowedMcp.map((c) => `${c.name}：${c.description.slice(0, 60)}`),
    pending, running, job, ...(activeGame ? { activeGame } : {}),
  };
}

export interface RouteTurnOpts {
  shortlistCaps?: readonly (ReadCap | ActCap)[];
  semanticRedLight?: boolean;
}

export function pruneCapabilitiesForToolRag(
  allCaps: ReturnType<typeof pickAvailable>,
  shortlistCaps: readonly (ReadCap | ActCap)[],
  userText: string,
  recentCtx: string,
  env: Pick<RouteEnv, "activeGame" | "skills">,
): ReturnType<typeof pickAvailable> {
  if (!shortlistCaps.length || allCaps.length <= 7) return allCaps;
  const keep = new Set<string>(shortlistCaps.slice(0, 6));
  keep.add("dsh");
  keep.add("skydive");
  keep.add("self_control");
  if (env.activeGame) keep.add("game_teammate");
  if (/微信|群里|群消息|聊天记录/.test(`${recentCtx}\n${userText}`)) keep.add("wechat_read");
  if (env.skills.length && env.skills.some((line) => {
    const name = line.split("（")[0]?.trim() || "";
    return name.length >= 2 && userText.includes(name);
  })) {
    keep.add("skill");
  }
  const pruned = allCaps.filter((c) => keep.has(c.cap));
  return pruned.length >= 3 ? pruned : allCaps;
}

export async function routeTurn(
  userText: string,
  recentCtx: string,
  env: RouteEnv,
  othersAround: boolean,
  chat?: JudgeChat | null,
  retry: JudgeChat | null = (!othersAround || privateViaCloudOn()) ? judgeChat : null,
  opts?: RouteTurnOpts,
): Promise<RouteResult | null> {
  const gated = gateRoute({ userText, pending: env.pending, running: env.running, recentCtx, activeGame: Boolean(env.activeGame), hasRecentJob: Boolean(env.job) });
  if (gated) return gated;
  if (opts?.semanticRedLight && !env.pending && !env.running && !env.activeGame && !env.job) {
    return { decision: "none", reads: [], act: null, ask: "", why: "语义闲聊直通", ok: true, via: "gate" };
  }
  const j = chat === undefined ? routeJudgeFor(othersAround) : chat;
  const allCaps = pickAvailable(env.on);
  const caps = opts?.shortlistCaps?.length
    ? pruneCapabilitiesForToolRag(allCaps, opts.shortlistCaps, userText, recentCtx, env)
    : allCaps;
  const hasSkillCap = caps.some((c) => c.cap === "skill");
  const hasMcpCap = caps.some((c) => c.cap === "mcp");
  const input = {
    userText,
    recentCtx,
    caps,
    skills: hasSkillCap ? env.skills : [],
    mcpTools: hasMcpCap ? env.mcpTools : [],
    pending: env.pending,
    running: env.running ? ["有一件活正在跑"] : [],
    job: env.job,
    othersAround,
    ...(env.activeGame ? { activeGame: env.activeGame } : {}),
  };
  for (const judge of [j, retry]) {
    if (!judge) continue;
    try {
      const r = await decideRoute(judge, input);
      if (r.ok) return r;
    } catch {  }
  }
  return null;
}
