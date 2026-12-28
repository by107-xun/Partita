import type { ContextCandidate } from "./runtime/context/ContextTypes";

const ACTIVITY_TALK = /刚|忙|累|歇|睡|玩|晚|干嘛|干啥/;

export function recentActivityText(line: string): string {
  return `主人近期电脑活动背景（真实观察，非他亲口说）：${line}。`
    + "★只用于心里有数、防止问出与事实相反的失忆式寒暄（例如刚打完几小时游戏就绝不要问「刚忙完工作？」）；"
    + "绝不要像查岗一样主动汇报时长或抖出具体窗口名，主人没聊到时自然掠过即可。";
}

export function recentActivityCandidate(line: string, userText: string, asksEnvironment: boolean, observedAt?: number): ContextCandidate | null {
  if (!line.trim()) return null;
  return {
    id: "world:recent-activity",
    kind: "world_state",
    text: recentActivityText(line),
    source: "recent_activity",
    contextMatch: asksEnvironment || ACTIVITY_TALK.test(userText) ? 1 : 0.55,
    confidence: 0.85,
    freshness: "fresh",
    temporalScope: "current",
    priority: 64,
    ...(observedAt ? { observedAt } : {}),
  };
}

export function screenTimeContextMatch(userText: string): number {
  if (/多久|时间|今天干了|最近.*(总|老是)|屏幕/.test(userText)) return 1;
  if (/今天|这阵|忙|累|玩|太晚/.test(userText)) return 0.5;
  return 0;
}
