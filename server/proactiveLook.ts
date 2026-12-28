import type { VisionProvider, VisionResult } from "../shared/protocol";

export const GLANCE_MAX_EDGE = 1024;
export const PREWARM_LEAD_MS = 60_000;
export const PROACTIVE_LOOK_TIMEOUT_MS = 45_000;

export function shouldPrewarm(o: {
  now: number; lastUserAt: number; lastProactiveAt: number; gapMs: number; lastPrewarmAt: number;
}): boolean {
  const left = Math.max(o.lastUserAt, o.lastProactiveAt) + o.gapMs - o.now;
  if (left <= 0 || left > PREWARM_LEAD_MS) return false;
  return o.now - o.lastPrewarmAt >= PREWARM_LEAD_MS * 2;
}

export function proactiveLookAllowed(o: {
  privacyAllowsAuto: boolean;
  visionEnabled: boolean;
  provider: VisionProvider;
  localUp: boolean;
  watchOn: boolean;
  allowCloudAuto?: boolean;
}): { ok: boolean; why: string } {
  if (!o.privacyAllowsAuto) return { ok: false, why: "隐私模式开着" };
  if (!o.visionEnabled) return { ok: false, why: "视觉关着" };
  if (o.provider === "local") {
    return o.localUp ? { ok: true, why: "本机模型看，画面不出这台机器" } : { ok: false, why: "本机模型没开" };
  }
  if (o.allowCloudAuto) {
    return { ok: true, why: "非隐私模式，交给云端视觉接口主动瞥一眼" };
  }
  return o.watchOn
    ? { ok: true, why: "主人开过自动瞥一眼，交给外面的视觉接口看" }
    : { ok: false, why: "视觉走的是外面的接口，而主人没开过自动瞥一眼 —— 画面不往外发" };
}

export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return new Promise<T | null>((resolve, reject) => {
    const t = setTimeout(() => resolve(null), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e: unknown) => { clearTimeout(t); reject(e); });
  });
}

export interface SceneInput {
  category: string;
  title: string;
  busyMin: number;
  active: boolean;
  seen: VisionResult | null;
  boundary: string;
}

export function activeSceneLine(o: SceneInput): string {
  const { category, title, busyMin, active, seen, boundary } = o;
  const head = "\n【真实信号·要紧·这次【优先就用它】开口】";
  const moving = active ? "、刚还在动键鼠" : "";
  const stillThere = active ? "他【人就在、很活跃，绝对没睡没走】，只是专心忙着、一时没顾上理你。" : "";
  const noExe = "但绝不报具体软件/进程名(xx.exe那种)、也别替他脑补现实场景(收拾行李/吃饭之类)。";

  if (!seen) {
    const concrete = title ? `具体在弄：「${title}」（属于${category}）` : `大概在：${category}`;
    return `${head}主人此刻${concrete}，已持续约 ${busyMin} 分钟${moving}——这是从他电脑前台真看出来的、最新最准的实况。${stillThere}`
      + `【这次就顺着他正在做的【这件具体事】开口】，温柔试探地关心/调侃它（如"还在${title ? "弄那个…" : "忙"}呀""都 ${busyMin} 分钟了，歇会儿呗"）；`
      + `【别舍近求远】跑去翻不相干的旧话题/旧事——那样就把这个真信号浪费了。`
      + `${title ? "顺着标题里的具体内容点一句就行，但像【随口瞥见】、别一字不差照念标题、别显得在盯屏幕监视他。" : ""}${noExe}${boundary}`;
  }

  if (seen.sensitive) {
    return `${head}主人此刻大概在：${category}，已持续约 ${busyMin} 分钟${moving}。${stillThere}`
      + `⚠ 他屏幕上有私人内容 —— **画面上是什么、窗口叫什么，一个字都别提**，`
      + `只按"他在忙"关心一句（如"都 ${busyMin} 分钟了，歇会儿呗"）。${noExe}${boundary}`;
  }

  const titleNote = title
    ? `窗口标题是「${title}」—— ⚠ 那是程序自己写的名字，可能早就过时了（终端的标题常常是好几周前起的对话名），`
      + `**跟画面对不上时一律以画面为准**，别照着标题开口。`
    : "";
  return `${head}主人此刻在${category}，已持续约 ${busyMin} 分钟${moving}。${stillThere}`
    + `你开口前顺眼瞥了一下他的屏幕：${seen.summary}。${titleNote}`
    + `【这次就顺着画面上他真在做的这件事开口】，温柔试探地关心/调侃一句；【别舍近求远】翻不相干的旧话题。`
    + `像随口一问 —— **别说"我看到你屏幕上…"**、别念画面上的字、别显得在盯着他。${noExe}${boundary}`;
}
