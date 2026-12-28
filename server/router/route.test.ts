import assert from "node:assert/strict";
import { test } from "node:test";
import type { JudgeChat } from "../judge/JudgeChat";
import { ROUTE_CAPABILITIES, pickAvailable } from "./capabilities";
import { buildRoutePrompt, decideRoute, fixBrowserToolRoute, fixChatRecordRead, parseRoute, toLabel } from "./route";
import { labelKey } from "./vocab";

const caps = pickAvailable({ subagent: false });
const say = (out: string): JudgeChat => async () => out;

test("🧭 路由解析：正常的读+做原样收下", () => {
  const r = parseRoute('{"decision":"use","reads":[{"cap":"wechat_read","arg":"群"},{"cap":"search","arg":"某游戏 价格"}],"act":null,"why":"读群再搜"}', caps);
  assert.equal(r.ok, true);
  assert.equal(labelKey(toLabel(r)), "use|search+wechat_read|-");
});

test("🧭 路由解析：不在清单里的能力丢掉（subagent 没接上就不许选）", () => {
  const r = parseRoute('{"decision":"use","reads":[],"act":{"cap":"subagent","arg":"写报告","sure":true}}', caps);
  assert.equal(labelKey(toLabel(r)), "none|-|-");
});

test("🧭 路由解析：前后矛盾都往「少做」那边收", () => {
  assert.equal(labelKey(toLabel(parseRoute('{"decision":"none","reads":[{"cap":"look","arg":"x"}]}', caps))), "use|look|-");
  assert.equal(labelKey(toLabel(parseRoute('{"decision":"ask","reads":[{"cap":"search","arg":"x"}],"act":{"cap":"dsh","arg":"y"},"ask":"发给谁？"}', caps))), "ask|-|-");
  assert.equal(labelKey(toLabel(parseRoute('{"decision":"lack","act":{"cap":"dsh","arg":"倒水"}}', caps))), "lack|-|-");
  assert.equal(parseRoute('{"decision":"ask","ask":"要删哪个文件？"}', caps).ask, "要删哪个文件？");
});

test("🧭 路由解析：点头/拒绝/喊停不在清单里也认；话没说满的做带上「拿不准」", () => {
  assert.equal(labelKey(toLabel(parseRoute('{"decision":"use","act":{"cap":"confirm","arg":"","sure":true}}', caps))), "use|-|confirm");
  assert.equal(labelKey(toLabel(parseRoute('{"decision":"use","act":{"cap":"dsh","arg":"建文件","sure":false}}', caps))), "use|-|dsh?");
});

test("🧭 路由：输出坏了 / 模型抛错 → 退回直接聊天（ok=false），绝不乱动手", async () => {
  const bad = await decideRoute(say("我觉得应该用 dsh"), { userText: "帮我建个文件", caps });
  assert.equal(bad.decision, "none"); assert.equal(bad.ok, false);
  const boom = await decideRoute(async () => { throw new Error("超时"); }, { userText: "帮我建个文件", caps });
  assert.equal(boom.decision, "none"); assert.equal(boom.ok, false);
});

test("🧭 提示词：清单里的能力都在；等点头/技能这些上下文会带上", () => {
  const { system, user } = buildRoutePrompt({ userText: "好的", caps, pending: "在桌面建 a.txt", skills: ["清理下载文件夹"] });
  for (const c of caps) assert.ok(system.includes(`[${c.cap}]`), c.cap);
  assert.ok(!system.includes("[subagent]"), "没接上的不给看");
  assert.ok(user.includes("在桌面建 a.txt") && user.includes("清理下载文件夹"));
});

test("🧭 例句不能跟考卷题撞：撞了等于提前给模型看答案、分数虚高", async () => {
  const { SYNTH_ROUTE_CASES } = await import("./routeSynthetic");
  const exam = new Set(SYNTH_ROUTE_CASES.map((c) => c.text.replace(/\s/g, "")));
  for (const c of ROUTE_CAPABILITIES) for (const ex of [...c.yes, ...c.no]) {
    const bare = ex.replace(/（.*?）/g, "").replace(/\s/g, "");
    assert.ok(!exam.has(bare), `例句「${ex}」跟考卷撞了`);
  }
});

test("🧭 路由解析：短写法（d/r/a/q，数组）也认，第三位 0＝话没说满", () => {
  assert.equal(labelKey(toLabel(parseRoute('{"d":"use","r":[["wechat_read","部门群"]],"a":null}', caps))), "use|wechat_read|-");
  assert.equal(labelKey(toLabel(parseRoute('{"d":"use","r":[],"a":["dsh","在 D 盘建文件夹",0]}', caps))), "use|-|dsh?");
  assert.equal(parseRoute('{"d":"ask","q":"要删哪个？"}', caps).ask, "要删哪个？");
});

test("🧭 上文在聊群消息，「记录」被判成翻做事记录 → 代码换成读微信；这句提到干过的活就不换", () => {
  const caps = ROUTE_CAPABILITIES;
  const worklog = { decision: "use" as const, reads: [{ cap: "worklog_read" as const, arg: "" }], act: null, ask: "", why: "", ok: true };
  const ctx = "主人：周末那个聚餐定了没\n你：群里阿亮说订了周六晚上，别的还没讲";
  assert.deepEqual(fixChatRecordRead(worklog, { userText: "那你那边最新一条是几点的", recentCtx: ctx, caps }).reads.map((x) => x.cap), ["wechat_read"]);
  assert.deepEqual(fixChatRecordRead(worklog, { userText: "早上让你解压的包好了没", recentCtx: ctx, caps }).reads.map((x) => x.cap), ["worklog_read"], "问的是干过的活");
  assert.deepEqual(fixChatRecordRead(worklog, { userText: "那你那边最新一条是几点的", recentCtx: "主人：帮我把表格整理一下\n你：整理好了放桌面了", caps }).reads.map((x) => x.cap), ["worklog_read"], "上文没在聊微信");
  const both = { ...worklog, reads: [{ cap: "wechat_read" as const, arg: "群" }, { cap: "worklog_read" as const, arg: "" }] };
  assert.deepEqual(fixChatRecordRead(both, { userText: "最新一条几点", recentCtx: ctx, caps }).reads, [{ cap: "wechat_read", arg: "群" }], "换完去重");
  assert.equal(fixChatRecordRead(worklog, { userText: "最新一条几点", recentCtx: ctx, caps: pickAvailable({ wechat_read: false }) }).reads[0].cap, "worklog_read", "微信没接上就不换");
});

test("🧭 明确点名 Playwright / 拒绝截屏看网页 → 纠偏为 dsh 浏览器工具，不误走 look 截屏", () => {
  const allCaps = ROUTE_CAPABILITIES;
  const misLook = { decision: "use" as const, reads: [{ cap: "look" as const, arg: "页面" }], act: null, ask: "", why: "", ok: true };
  const fixed1 = fixBrowserToolRoute(misLook, { userText: "不不，你在playwright的那个浏览器找，不是直接截图", caps: allCaps });
  assert.equal(fixed1.decision, "use");
  assert.deepEqual(fixed1.reads, []);
  assert.equal(fixed1.act?.cap, "dsh");
  assert.equal(fixed1.act?.sure, true);

  const fixed2 = fixBrowserToolRoute(misLook, { userText: "你看一下现在playwright的界面，帮我读一下目录", caps: allCaps });
  assert.equal(fixed2.act?.cap, "dsh");
  assert.deepEqual(fixed2.reads, []);

  const stayLook = fixBrowserToolRoute(misLook, { userText: "帮我看看屏幕这个报错", caps: allCaps });
  assert.equal(stayLook.reads[0]?.cap, "look");
  assert.equal(stayLook.act, null);

  const chitchat = fixBrowserToolRoute({ decision: "none", reads: [], act: null, ask: "", why: "", ok: true }, { userText: "playwright是啥", caps: allCaps });
  assert.equal(chitchat.decision, "none");
  assert.equal(chitchat.act, null);
});
