import { type ActivityDomain, activityDomain } from "../../shared/activity";
import type { OwnerStateView } from "../../shared/behavior/BehaviorTypes";

export const OWNER_ACTIVITY_WEIGHT: Readonly<Record<string, number>> = Object.freeze({
  开会: 0.95,
  通话: 0.9,
  写代码: 0.8,
  敲命令行: 0.75,
  "搞创作/设计": 0.75,
  "看文档/办公": 0.7,
  打游戏: 0.65,
  看视频: 0.45,
  看图片: 0.45,
  整理文件: 0.4,
  上网: 0.4,
  聊天: 0.35,
  听音乐: 0.3,
  刚开完会: 0.35,
});
export const OWNER_ACTIVITY_UNKNOWN = 0.4;
export const DOMAIN_WEIGHT: Readonly<Record<ActivityDomain, number>> = Object.freeze({
  工作学习: 0.7, 消遣: 0.4, 社交: 0.35, 生活起居: 0.4, 在路上: 0.35, 休息: 0.2,
});

export function activityWeight(activity: string): number {
  const d = activityDomain(activity);
  return OWNER_ACTIVITY_WEIGHT[activity] ?? (d ? DOMAIN_WEIGHT[d] : OWNER_ACTIVITY_UNKNOWN);
}
export const SAID_BONUS = 0.1;
export const WAITING_FACTOR = 0.7;

export function ownerStimulation(owner: Pick<OwnerStateView, "activity" | "basis" | "freshness">): number {
  const w = activityWeight(owner.activity ?? "");
  const said = owner.basis === "said" ? SAID_BONUS : 0;
  const fresh = owner.freshness === "waiting" ? WAITING_FACTOR : 1;
  return Math.max(0, Math.min(1, (w + said) * fresh));
}
