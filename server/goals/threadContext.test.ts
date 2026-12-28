import assert from "node:assert/strict";
import { test } from "node:test";
import { threadBefore, timeThread } from "./threadContext";
import { todoWorthUser } from "./todoWorth";

const ask = "我（主人自己）：几点开始？";
const answer = "小甲：8：45";
const picture = "小乙 发了图片：[图片] 图上的字：「去看展」";
const invite = "小甲：一起打球吗";
const start = [invite, ask];
const end = [answer, "小甲：最迟"];

test("短答沿发起人和本人追问回溯，旁人图片、重复问时间不改主题", () => {
  const history = [...start, "小乙：几点", picture];
  const result = timeThread([...history, ...end], answer);
  assert.deepEqual(result?.lines, [...start, ...end]);
  assert.match(result!.title, /打球.*最迟8:45/);
  assert.doesNotMatch(result!.title, /看展/);
  assert.deepEqual(threadBefore(history, end), start);
});

test("接入新活动不要求预先收录活动名，简称只在确有问答时展开", () => {
  for (const [input, word] of [["来不来云端读书会", "云端读书会"], ["瓦吗", "无畏契约"], ["爬山", "爬山"]]) {
    const result = timeThread(["小甲：" + input, ask, answer], "8:45");
    assert.ok(result?.title.includes(word));
  }
  assert.equal(timeThread(["小甲：瓦", answer], answer), undefined);
});

test("换人、并行邀约、撤回、引文和时间重复不生成确定的活动", () => {
  for (const lines of [
    ["小丙：去爬山", ask], [invite, "小乙：几点"], [...start, "小甲：改成明天吧"],
    [...start, "小乙：去滑雪吗"], [...start, "我（主人自己）：不来了"],
    ["小甲：（回复「去散步」）[引用]不了", ask], [...start, answer],
    ["小甲：明天打球吗", ask], [picture, ask],
  ]) assert.equal(timeThread([...lines, answer], answer), undefined, lines.join("|"));
});

test("长群聊回溯选少量相关行，第二轮判断也能看到最早的邀约", () => {
  const noise = Array.from({ length: 90 }, (_, i) => "路人：" + i + "风景".repeat(140));
  const history = [...start, ...noise];
  assert.deepEqual(threadBefore(history, end), start);
  const prompt = todoWorthUser({ what: "约活动", quote: answer, context: [...history, ...end] });
  assert.ok(prompt.includes(invite));
  assert.ok(!prompt.includes("风景"));
  const mixed = threadBefore(noise, end);
  assert.ok(mixed.length <= 18 && mixed.join("").length <= 1800);
});

test("跨小时零散群聊邀约：中文钟点反问（八点四十是吧）能穿透中间长闲聊捞回同日活动锚点", async () => {
  const { clockAnswer, needsExtendedThreadContext } = await import("./threadContext");
  assert.equal(clockAnswer("我（主人自己）：八点四十是吧"), true);
  assert.equal(clockAnswer("小甲：七点半见"), true);
  assert.equal(needsExtendedThreadContext(["我（主人自己）：八点四十是吧"]), true);
  assert.equal(needsExtendedThreadContext(["小甲：先来一把"]), true);
  assert.equal(needsExtendedThreadContext(["小甲：今天天气真冷"]), false);

  const scattered = [
    "小甲：瓦",
    "小甲：晚上猛攻",
    "小乙：我也可以",
    "小丙：如果能按时下班就没事",
    ...Array.from({ length: 18 }, (_, i) => `小丁：无关的午饭和电影吐槽第${i}条` + "很长很长的影评内容".repeat(12)),
    "小丙：准点下班",
    "小甲：45",
    "小甲：ok",
    "我（主人自己）：" + "关于某电影结局的超级长篇大论评价".repeat(8),
  ];
  const picked = threadBefore(scattered, ["我（主人自己）：八点四十是吧"]);
  assert.ok(picked.includes("小甲：瓦"), "应保住数小时前的活动发起");
  assert.ok(picked.includes("小甲：晚上猛攻"), "应保住晚上开黑锚点");
  assert.ok(picked.includes("小丙：准点下班"), "应保住下班确认");
  assert.ok(picked.includes("小甲：45"), "应保住时间线索");
});

test("跨天群聊排练敲定：今天下午吗/15:30？/都行触发扩窗回溯并保留文件主题、本人发言与时间戳", async () => {
  const { needsExtendedThreadContext, threadBeforeWithTimes } = await import("./threadContext");
  assert.equal(needsExtendedThreadContext(["队友丙：今天下午吗", "队友甲：15:30？"]), true);
  assert.equal(needsExtendedThreadContext(["队友丙：都行"]), true);

  const t1 = Date.parse("2026-12-21T18:36:00+08:00");
  const t2 = Date.parse("2026-12-21T19:00:00+08:00");
  const t3 = Date.parse("2026-12-23T11:30:00+08:00");
  const history = [
    { text: "队友甲 发来文件：年会合唱分工与排练卡.docx，正文：「五人合唱分工：林小橙等」", atMs: t1 },
    { text: "队友甲：我们啥时候练一下", atMs: t1 + 10_000 },
    { text: "我（主人自己）：晚上这几天不太方便，其他看大家时间调", atMs: t2 },
    { text: "队友丙：那这样是周三下午34节吧", atMs: t2 + 20_000 },
    { text: "队友丙：今天下午吗", atMs: t3 },
    { text: "队友甲：15:30？", atMs: t3 + 5_000 },
  ];
  const res = threadBeforeWithTimes(history, ["队友丙：都行"]);
  assert.equal(res.lines.length, res.times.length);
  assert.ok(res.lines.some((l) => l.includes("年会合唱分工与排练卡.docx")), "应保留跨天排练文件锚点");
  assert.ok(res.lines.some((l) => l.startsWith("我（主人自己）")), "应保留本人参与发言");
  assert.ok(res.lines.includes("队友甲：15:30？"), "应保留当天钟点锚点");
  const fileIdx = res.lines.findIndex((l) => l.includes("排练卡.docx"));
  assert.equal(res.times[fileIdx], t1);
});
