import assert from "node:assert/strict";
import { test } from "node:test";
import type { VisionResult } from "../shared/protocol";
import { GLANCE_MAX_EDGE, PROACTIVE_LOOK_TIMEOUT_MS, activeSceneLine, proactiveLookAllowed, shouldPrewarm, withTimeout } from "./proactiveLook";

const B = "【边界】";
const seen = (over: Partial<VisionResult> = {}): VisionResult => ({
  summary: "终端里在跟一个 AI 编程助手对话，内容是会话池和测试日志",
  activity: "敲命令行", text: "", facts: [], uncertainties: [], sensitive: false,
  sourceLabel: "开口前看的一眼", analyzedAt: "", expiresAt: "",
  ...over,
});

test("★★★ 标题是过期的对话名 → 画面在前，标题降成参考，对不上以画面为准", () => {
  const line = activeSceneLine({
    category: "敲命令行", title: "◐ card-size-adjustment-feature", busyMin: 1, active: true, seen: seen(), boundary: B,
  });
  assert.ok(line.includes(seen().summary), "看到的画面得在里面");
  assert.match(line, /以画面为准/);
  assert.match(line, /可能早就过时/);
  assert.doesNotMatch(line, /最新最准的实况/, "标题不许再被说成最新最准");
  assert.match(line, /别说"我看到你屏幕上…"/, "察觉非监控那条还在");
  assert.ok(line.endsWith(B), "环境事实边界要跟着");
});

test("★★ 没看成 → 跟以前一字不差", () => {
  const line = activeSceneLine({ category: "写代码", title: "partita - index.ts", busyMin: 5, active: true, seen: null, boundary: B });
  assert.equal(line,
    "\n【真实信号·要紧·这次【优先就用它】开口】主人此刻具体在弄：「partita - index.ts」（属于写代码），已持续约 5 分钟、刚还在动键鼠——这是从他电脑前台真看出来的、最新最准的实况。"
    + "他【人就在、很活跃，绝对没睡没走】，只是专心忙着、一时没顾上理你。"
    + "【这次就顺着他正在做的【这件具体事】开口】，温柔试探地关心/调侃它（如\"还在弄那个…呀\"\"都 5 分钟了，歇会儿呗\"）；"
    + "【别舍近求远】跑去翻不相干的旧话题/旧事——那样就把这个真信号浪费了。"
    + "顺着标题里的具体内容点一句就行，但像【随口瞥见】、别一字不差照念标题、别显得在盯屏幕监视他。"
    + "但绝不报具体软件/进程名(xx.exe那种)、也别替他脑补现实场景(收拾行李/吃饭之类)。【边界】");
  const bare = activeSceneLine({ category: "写代码", title: "", busyMin: 5, active: false, seen: null, boundary: B });
  assert.match(bare, /主人此刻大概在：写代码/);
  assert.match(bare, /还在忙呀/);
  assert.doesNotMatch(bare, /顺着标题/);
});

test("★★ 画面上有私人内容 → 画面和窗口标题一个字都不提", () => {
  const line = activeSceneLine({
    category: "聊天", title: "和张三的聊天", busyMin: 3, active: true,
    seen: seen({ sensitive: true, summary: "聊天窗口，对方是张三", activity: "聊天" }), boundary: B,
  });
  assert.doesNotMatch(line, /张三/);
  assert.match(line, /一个字都别提/);
});

test("★ 画面模型给的类别不进提示 —— 只用它那句描述", () => {
  const line = activeSceneLine({
    category: "敲命令行", title: "", busyMin: 2, active: true,
    seen: seen({ activity: "搞创作/设计", summary: "代码编辑器界面，包含命令提示符窗口和多个终端窗口" }), boundary: B,
  });
  assert.doesNotMatch(line, /搞创作/);
  assert.match(line, /在敲命令行/);
  assert.match(line, /代码编辑器界面/);
});

test("★★ 准不准看：隐私模式、视觉开关、本机模型、画面往不往外发", () => {
  const base = { privacyAllowsAuto: true, visionEnabled: true, provider: "local" as const, localUp: true, watchOn: false };
  assert.equal(proactiveLookAllowed(base).ok, true, "本机模型开着 → 看（画面不出机器）");
  assert.equal(proactiveLookAllowed({ ...base, privacyAllowsAuto: false }).ok, false, "隐私模式一律不看");
  assert.equal(proactiveLookAllowed({ ...base, visionEnabled: false }).ok, false);
  assert.equal(proactiveLookAllowed({ ...base, localUp: false }).ok, false, "本机模型没开就不看，不自己换去云端");
  assert.equal(proactiveLookAllowed({ ...base, provider: "cloud" }).ok, false, "★ 没开过自动瞥一眼 → 画面不往外发");
  assert.equal(proactiveLookAllowed({ ...base, provider: "chat" }).ok, false);
  assert.equal(proactiveLookAllowed({ ...base, provider: "cloud", watchOn: true }).ok, true, "主人自己开过才算同意过");
});

test("withTimeout：来得及就给结果，来不及交回 null，出错照样抛", async () => {
  assert.equal(await withTimeout(Promise.resolve("看到了"), 50), "看到了");
  assert.equal(await withTimeout(new Promise<string>((r) => setTimeout(() => r("太晚了"), 80)), 10), null);
  await assert.rejects(withTimeout(Promise.reject(new Error("截不了图")), 50), /截不了图/);
});

test("★★ 等多久：冷启动 7.5 秒，但主人那边的判断器可能正占着同一个模型，要留余量", () => {
  assert.ok(PROACTIVE_LOOK_TIMEOUT_MS >= 30_000);
  assert.ok(PROACTIVE_LOOK_TIMEOUT_MS < 120_000, "别超过识图自己那 120 秒的上限");
});

test("★ 开口前那一眼缩到长边 1024 上下：读图 token 从 2034 降到 925", () => {
  assert.ok(GLANCE_MAX_EDGE >= 768 && GLANCE_MAX_EDGE <= 1280);
});

test("★★ 预热：只在开口前一分钟里装一次，不常驻", () => {
  const gap = 20 * 60_000;
  const t0 = 1_000_000_000;
  const at = (leftMs: number, lastPrewarmAt = 0) =>
    shouldPrewarm({ now: t0 + gap - leftMs, lastUserAt: t0, lastProactiveAt: 0, gapMs: gap, lastPrewarmAt });
  assert.equal(at(5 * 60_000), false, "还早");
  assert.equal(at(45_000), true, "还差不到一分钟 → 装");
  assert.equal(at(15_000, t0 + gap - 45_000), false, "这一轮已经装过了");
  assert.equal(at(0), false, "已经到点：那一眼自己会装");
  assert.equal(at(-30_000), false);
});

test("预热按【两个条件里晚的那个】算：刚主动开过口，就还没到", () => {
  const gap = 20 * 60_000;
  const t0 = 1_000_000_000;
  assert.equal(shouldPrewarm({ now: t0 + 30 * 60_000, lastUserAt: t0, lastProactiveAt: t0 + 20 * 60_000, gapMs: gap, lastPrewarmAt: 0 }), false);
});
