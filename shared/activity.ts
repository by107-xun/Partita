export const ACTIVITY_KEYS = [
  "看视频", "打游戏", "写代码", "敲命令行", "聊天", "看文档/办公", "听音乐", "搞创作/设计", "上网",
  "整理文件", "看图片",
] as const;
export type ActivityName = (typeof ACTIVITY_KEYS)[number];

export const ACTIVITY_DOMAINS = ["工作学习", "消遣", "社交", "生活起居", "在路上", "休息"] as const;
export type ActivityDomain = (typeof ACTIVITY_DOMAINS)[number];

const DOMAIN_OF: Readonly<Record<string, ActivityDomain>> = Object.freeze({
  写代码: "工作学习", 敲命令行: "工作学习", "看文档/办公": "工作学习", "搞创作/设计": "工作学习", 整理文件: "工作学习",
  开会: "工作学习", 刚开完会: "工作学习",
  上课: "工作学习",
  看视频: "消遣", 打游戏: "消遣", 听音乐: "消遣", 上网: "消遣", 看图片: "消遣",
  聊天: "社交", 通话: "社交",
});

export function activityDomain(activity: string): ActivityDomain | "" {
  return DOMAIN_OF[activity] ?? "";
}

export type ActivityOrUnknown = ActivityName | "";

export function isActivity(s: string): s is ActivityName {
  return (ACTIVITY_KEYS as readonly string[]).includes(s);
}

export function normalizeActivity(raw: string): ActivityOrUnknown {
  const s = (raw || "").trim().replace(/[。.\s、,，]/g, "");
  if (!s) return "";
  const hit = ACTIVITY_KEYS.find((c) => c.replace("/", "") === s.replace("/", ""))
    ?? ACTIVITY_KEYS.find((c) => c.includes("/") && c.split("/").includes(s));
  return hit ?? "";
}

export const MEDIA_ACTIVITIES: readonly ActivityName[] = ["看视频", "听音乐"];
