import { type WorkDecision, appRunLooksWrong, isReminderForTodo } from "./decision";
import { isAntiCheatGameMention, looksLikeCoopGameLaunchForPlay } from "../gameTeammate/voiceOrders";
import type { McpCapability } from "../mcp/McpRegistry";
import type { OpenTarget } from "../openTarget";
import type { WorkSkill } from "../../shared/protocol";
import type { RouteResult } from "./route";

export interface RouteActOut {
  decision: WorkDecision;
  note?: string;
  offer?: { ask: string; task: string };
}

export interface RouteActDeps {
  userText: string;
  skills: readonly WorkSkill[];
  resolveOpen: (q: string) => OpenTarget | null;
  isAgentHub: (s: WorkSkill) => boolean;
  mcpCap?: McpCapability | null;
  pending?: boolean;
  activeGame?: { gameId: string; gameName: string } | null;
}

const short = (s: string, n = 40) => (s.length > n ? `${s.slice(0, n)}…` : s);

export function routeToWork(r: RouteResult, d: RouteActDeps): RouteActOut {
  if (r.decision === "ask") {
    return {
      decision: { do: "none" },
      note: `【干活·先问清楚】他像是要你做一件事，但关键的东西没说清${r.ask ? `。只问他这一句：「${r.ask}」` : "，只问他缺的那一样"}。`
        + "这一轮什么都没做，绝不说「这就去」「我去弄」。",
    };
  }
  if (r.decision === "lack") {
    return {
      decision: { do: "none" },
      note: "【干活·办不到】他要的是你在这台电脑上办不了的事（现实世界的动作、没接上的设备、打电话、付钱这类）。"
        + "如实说你办不到，可以说你能帮上的那一部分；绝不答应、绝不说「这就去」。",
    };
  }
  const a = r.act;
  if (!a) return { decision: { do: "none" } };
  if (!["confirm", "deny", "cancel"].includes(a.cap) && isReminderForTodo(d.userText)) return { decision: { do: "none" } };
  const toDsh = (task: string): RouteActOut => (a.sure
    ? { decision: { do: "lack", want: task.slice(0, 300) } }
    : { decision: { do: "none" }, offer: { ask: `要我去${short(task)}吗？`, task: task.slice(0, 300) } });
  switch (a.cap) {
    case "confirm": return { decision: { do: "yes" } };
    case "deny": return { decision: { do: "no" } };
    case "cancel": return { decision: { do: "cancel" } };
    case "game_teammate": {
      const rawArg = (a.arg || "").trim();
      const hasPipe = /[｜|]/.test(rawArg);
      let gameHint: string;
      let orderHint: string;
      if (hasPipe) {
        const [rawGame, ...rest] = rawArg.split(/[｜|]/);
        gameHint = (rawGame || d.activeGame?.gameName || d.userText).trim().slice(0, 80);
        orderHint = rest.join("｜").trim().slice(0, 80);
      } else if (d.activeGame && rawArg && !/^(?:星露谷|stardew|我的世界|minecraft|mc\b|麦块)/i.test(rawArg)) {
        gameHint = d.activeGame.gameName;
        orderHint = rawArg.slice(0, 80);
      } else {
        gameHint = (rawArg || d.activeGame?.gameName || d.userText).trim().slice(0, 80);
        orderHint = "";
      }
      if (isAntiCheatGameMention(gameHint) || isAntiCheatGameMention(d.userText)) {
        return {
          decision: { do: "none" },
          note: "【联机队友·安全边界】对方提到的是带反作弊系统的竞技网游，严禁接入自动化队友。用自然轻松的语气说明不能接竞技网游、但可以陪聊或一起玩星露谷、我的世界这类合作游戏。",
        };
      }
      return {
        decision: {
          do: "game_teammate",
          gameHint,
          ...(orderHint ? { orderHint } : {}),
          sure: a.sure,
        },
      };
    }
    case "dsh": {
      if (looksLikeCoopGameLaunchForPlay(d.userText)) {
        return { decision: { do: "game_teammate", gameHint: (a.arg || d.userText).trim().slice(0, 80), sure: a.sure } };
      }
      return toDsh((a.arg || d.userText).trim());
    }
    case "skill": {
      const [rawName, ...rest] = a.arg.split(/[｜|]/);
      const name = rawName.trim();
      const skill = d.skills.find((s) => s.name === name) ?? (name.length >= 2 ? d.skills.find((s) => s.name.includes(name) || name.includes(s.name)) : undefined);
      if (!skill) return toDsh(d.userText.trim());
      if (appRunLooksWrong(d.userText, skill)) return d.pending ? { decision: { do: "none" } } : toDsh(d.userText.trim());
      return { decision: { do: "run", skill, input: rest.join("｜").trim().slice(0, 500), sure: a.sure } };
    }
    case "open": {
      if (looksLikeCoopGameLaunchForPlay(d.userText)) {
        return { decision: { do: "game_teammate", gameHint: (a.arg || d.userText).trim().slice(0, 80), sure: a.sure } };
      }
      const own = a.arg.trim().length >= 2 ? d.skills.find((s) => s.kind === "app" && s.name.toLowerCase().includes(a.arg.trim().toLowerCase())) : undefined;
      if (own) return { decision: { do: "run", skill: own, input: "", sure: a.sure } };
      const target = d.resolveOpen(a.arg);
      if (!target) return toDsh(d.userText.trim());
      return { decision: { do: "open", target, sure: a.sure } };
    }
    case "skydive": {
      const goal = (a.arg || d.userText).trim().slice(0, 300);
      return a.sure
        ? { decision: { do: "skydive", goal, sure: true } }
        : { decision: { do: "none" }, offer: { ask: `要我直接动手${short(goal)}吗？`, task: goal } };
    }
    case "self_control": {
      const instruction = (a.arg || d.userText).trim().slice(0, 300);
      return { decision: { do: "self_control", instruction, sure: a.sure } };
    }
    case "mcp": {
      if (d.mcpCap && (d.mcpCap.serverId === "skydive-computer-use" || /skydive/i.test(d.mcpCap.id))) {
        const goal = (a.arg || d.userText).trim().slice(0, 300);
        return a.sure
          ? { decision: { do: "skydive", goal, sure: true } }
          : { decision: { do: "none" }, offer: { ask: `要我直接动手${short(goal)}吗？`, task: goal } };
      }
      return d.mcpCap ? { decision: { do: "mcp", cap: d.mcpCap, task: (a.arg || d.userText).slice(0, 300), sure: a.sure } } : toDsh((a.arg || d.userText).trim());
    }
    case "subagent": {
      const hub = d.skills.find(d.isAgentHub);
      if (hub) return { decision: { do: "run", skill: hub, input: (a.arg || d.userText).slice(0, 500), sure: a.sure } };
      return { decision: { do: "lack", want: (a.arg || d.userText).slice(0, 300) } };
    }
    default: return { decision: { do: "none" } };
  }
}
