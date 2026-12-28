import type { ContinuityMode } from "../shared/protocol";

const CONTINUITY_MODES: ContinuityMode[] = ["none", "follow_live", "play_along", "listen_along", "relationship_context", "task_watch"];
export function normalizeContinuityMode(v: unknown): ContinuityMode {
  const s = String(v ?? "").trim().toLowerCase();
  if ((CONTINUITY_MODES as string[]).includes(s)) return s as ContinuityMode;
  if (/直播|跟进|进展|赛况|比分|动态|进度|追/.test(s)) return "follow_live";
  if (/玩|打|操作|互动|一起做/.test(s)) return "play_along";
  if (/听|看|读|陪看|陪听|内容/.test(s)) return "listen_along";
  if (/关系|人际|相处|边界|沟通/.test(s)) return "relationship_context";
  if (/盯|等|提醒|观察|监控|守着/.test(s)) return "task_watch";
  return "none";
}
export function continuityModeLabel(mode: ContinuityMode): string {
  if (mode === "follow_live") return "动态跟进";
  if (mode === "play_along") return "一起参与";
  if (mode === "listen_along") return "共同观看/聆听";
  if (mode === "relationship_context") return "关系语境";
  if (mode === "task_watch") return "看顾提醒";
  return "无";
}
export function inferContinuityMode(text: string, focus = "", category = ""): ContinuityMode {
  const s = `${text || ""} ${focus || ""} ${category || ""}`;
  if (/关系|相处|边界|朋友|同事|恋爱|家人|亲密|吵架|和好|沟通|社交|人际/.test(s)) return "relationship_context";
  if (/盯|等|提醒|到点|到时候|帮我看|看着|守着|别让我忘|跟进一下|观察|监控|排队|进度/.test(s)) return "task_watch";
  if (/\d{1,3}\s*(?:-|:|：|比)\s*\d{1,3}|比分|赛点|加时|半场|反超|追平|领先|落后|赢了|输了|进展|结果|直播|正在发生|实时|动态/.test(s)) return "follow_live";
  if (/打|玩|开局|这把|这局|操作|关卡|副本|任务|一起做|我在做|正在做/.test(s)) return "play_along";
  if (/听|看视频|看剧|看电影|看直播|读|阅读|歌|音乐|播客|录播|视频|内容|评论|吐槽/.test(s)) return "listen_along";
  return "none";
}
export function continuityModeInstruction(mode: ContinuityMode): string {
  if (mode === "follow_live") return "像陪主人跟进一件正在变化的事：盯住最新进展、别丢上下文；但进度/结果/数字必须来自主人或可靠信号，不要补标题里没有的细节，信息不足就轻轻确认。";
  if (mode === "play_along") return "像陪主人一起参与一件互动中的事：接住他的操作、反馈、失败和小得意；给建议要贴着当前动作，别把自己变成流程客服。";
  if (mode === "listen_along") return "像一起看/听/读一段内容：可以陪着评论、吐槽、共情，但只围绕主人提供或你能可靠感知到的内容，不要编具体剧情、台词或进度。";
  if (mode === "relationship_context") return "围绕关系、边界和相处原则持续理解：区分具体人物事实、用户偏好、可复用相处规则；语气要有人味，少下判决，多帮主人澄清感受和选择。";
  if (mode === "task_watch") return "像帮主人看顾一件事：记得等待、提醒、后续检查这条线；提醒要克制，久没动静时先确认是否还需要继续盯。";
  return "";
}
