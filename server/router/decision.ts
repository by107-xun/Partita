import type { WorkSkill } from "../../shared/protocol";
import type { McpCapability } from "../mcp/McpRegistry";
import type { OpenTarget } from "../openTarget";
import { askedToRemember } from "../todoLogic";

export interface PendingAsk { name: string; input: string }

export type WorkDecision =
  | { do: "none" } | { do: "yes" } | { do: "no" } | { do: "cancel" }
  | { do: "run"; skill: WorkSkill; input: string; sure: boolean }
  | { do: "open"; target: OpenTarget; sure: boolean }
  | { do: "look"; task: string; sure: boolean }
  | { do: "camera_look"; target: "pc" | "phone"; goal: string; prompt: string; action: "snap_now" | "ask_confirm" | "blocked_privacy" }
  | { do: "mcp"; cap: McpCapability; task: string; sure: boolean }
  | { do: "skydive"; goal: string; sure: boolean }
  | { do: "self_control"; instruction: string; sure: boolean }
  | { do: "game_teammate"; gameHint: string; orderHint?: string; sure: boolean }
  | { do: "lack"; want: string };
export function looksLikeYes(text: string): boolean {
  const t = (text || "").replace(/[\s，。！!、~～]/g, "");
  if (!t || t.length > 12) return false;
  if (/^(嗯|好|行)?(没问题|没事儿?)(的|啊|呀|吧)?$/.test(t)) return true;
  if (/不|别|等|先|算了|再说|没|停|取消/.test(t)) return false;
  const core = t.replace(/^(再|那就|那你|那|嗯|你|好的?)+/, "");
  const YES = /^(好|好的|好啊|好呀|好嘞|行|行吧|行啊|可以|可以的|嗯|嗯嗯|对|是|当然|去吧|来吧|动手吧|开始吧|开始做|试试吧|试试看|试一下|干吧|上吧|弄吧|做吧|搞吧|写吧|麻烦你了|拜托了|ok|OK|Ok|yes|Yes)+$/;
  if (YES.test(t) || (core && YES.test(core))) return true;
  return /^(好的?|行|可以|嗯|再|那就|那你|那|你)*(动手|开始|去|来|试试|试一下|干|上|弄|做|搞|写|建|装|跑|放行|允许)(做|吧|了|一下|看|它|他)*$/.test(t);
}

export function looksLikeNo(text: string): boolean {
  const t = (text || "").replace(/[\s，。！!、~～]/g, "");
  if (!t || t.length > 10) return false;
  return /^(算了|不用了?|不要了?|别了?|先别|不了|等等|等会?再说|先不用|取消|停)$/.test(t);
}

export function appRunLooksWrong(userText: string, skill: Pick<WorkSkill, "kind" | "name">): boolean {
  if (skill.kind !== "app") return false;
  const t = (userText || "").toLowerCase();
  if (/打开|开一下|开个|启动|运行|跑一下|来一局|上|去/.test(t)) return false;
  const core = skill.name.replace(/打开|启动|运行|客户端|应用|程序|软件/g, "").trim();
  if (core && core.length >= 2 && t.includes(core.toLowerCase())) return false;
  return true;
}

export function isReminderForTodo(text: string): boolean {
  const t = String(text || "");
  if (!askedToRemember(t)) return false;
  return !/文件|文档|写进|写到|存到|存进|存成|保存|表格|excel|word|txt|\.md|笔记|日历|日程表|备忘录里/i.test(t);
}

export function petJustOffered(recentCtx: string): boolean {
  const last = (recentCtx || "").split("\n").map((l) => l.trim()).filter(Boolean).at(-1) ?? "";
  const prefix = last.startsWith("你（桌宠）：") ? "你（桌宠）：" : last.startsWith("你：") ? "你：" : "";
  if (!prefix) return false;
  const tail = last.slice(prefix.length).split(/[。！!\n]/).map((s) => s.trim()).filter(Boolean).at(-1) ?? "";
  return /[？?]\s*$/.test(tail) && /(要我|要不要|需要我|现在(就)?(去)?(弄|做|办|搞|复制|整理)|我(去|来|帮你)(弄|做|办|搞))/.test(tail);
}
