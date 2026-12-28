import path from "node:path";
import type { JudgeChat } from "./judge/JudgeChat";
import { privacyOn } from "./privacy";

export const permitJudgeOn = (): boolean => process.env.PARTITA_PERMIT_JUDGE !== "0";

export interface JudgeFacts { why: string; plan: "auto" | "ask" | "floor"; command?: string; path?: string; targets: readonly string[]; workspace: string }

const normPath = (s: string): string => {
  const trimmed = s.trim();
  if (!trimmed) return "";
  return path.win32.resolve(trimmed.replace(/\//g, "\\")).replace(/\\+$/, "").toLowerCase();
};

const under = (child: string, parent: string): boolean => {
  const c = normPath(child), p = normPath(parent);
  return !!c && !!p && (c === p || c.startsWith(`${p}\\`));
};

export function canJudge(f: JudgeFacts): boolean {
  if (f.plan === "auto") return false;
  if (/^(?:别的机器|外发)：/.test(f.why)) return false;
  if (f.plan === "floor") {
    if (f.why !== "硬地板：整片删除" || !f.workspace || !f.targets.length) return false;
    const keep = ["", "\\素材", "\\产出"].map((x) => normPath(f.workspace + x));
    return f.targets.every((t) => under(t, f.workspace) && !keep.includes(normPath(t)));
  }
  return /^(?:越界到没授权过的地方|看不出要动哪儿)/.test(f.why);
}

export const PERMIT_JUDGE_SYSTEM = [
  "你在替主人看一眼：帮他干活的智能体中途要做下面这一步，能不能不打扰他直接放行。",
  "只有同时满足这几条才放行：",
  "1. 这一步是完成【主人交代的这件活】正常需要的（读材料、在任务文件夹里建 / 改 / 删自己的临时文件、读他电脑里跟这件事有关的文件）；",
  "2. 不会删掉或改坏任务文件夹以外的东西；只读不写的越界可以放行；",
  "3. 不往外发东西、不登录别的机器、不改系统设置、不装软件、不提权。",
  "有一条拿不准就选问他。命令看不懂、跟这件活对不上、要动他的个人资料（聊天记录、证件、密码、私人照片）也选问他。",
  '只输出 JSON：{"decision":"allow" 或 "ask","reason":"一句话，说它要做什么、为什么可以放或要问"}',
].join("\n");

export function permitJudgeUser(i: { task: string; title: string; command?: string; path?: string; why: string; workspace: string }): string {
  return [
    `主人交代的活：${i.task.slice(0, 600)}`,
    `任务文件夹：${i.workspace || "（不知道）"}`,
    `这一步：${i.title}`,
    i.command ? `命令原文：${i.command.slice(0, 1200)}` : "",
    i.path ? `动的文件：${i.path}` : "",
    `闸门为什么拦下来：${i.why}`,
  ].filter(Boolean).join("\n");
}

export function parsePermitJudge(raw: string): { reason: string } | null {
  try {
    const s = raw.indexOf("{"), e = raw.lastIndexOf("}");
    const j = JSON.parse(s >= 0 && e > s ? raw.slice(s, e + 1) : raw) as { decision?: unknown; reason?: unknown };
    const reason = typeof j.reason === "string" ? j.reason.trim().slice(0, 80) : "";
    return j.decision === "allow" && reason ? { reason } : null;
  } catch { return null; }
}

export async function judgePermit(chat: JudgeChat, i: { task: string; title: string; command?: string; path?: string; why: string; workspace: string }): Promise<{ reason: string } | null> {
  if (privacyOn()) return null;
  try {
    const raw = await chat({ system: PERMIT_JUDGE_SYSTEM, user: permitJudgeUser(i), json: true, temperature: 0, maxTokens: 160 });
    return parsePermitJudge(raw);
  } catch { return null; }
}
