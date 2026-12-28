import { test } from "node:test";
import assert from "node:assert/strict";
import { appAtDayKey } from "../timezone";
import { isWechatQrBoilerplate, shotTimeline } from "./shotTimeline";
import { todoPoints } from "./shots";
import { splitByWorth } from "../goals/todoWorth";
import { groundedQuestions } from "../sessions/logic";
import { earlyPresentation, possibleVoiceExit, voiceVetoDelay, voiceTail } from "../attention/scene";

test("消息分隔条跨年回溯，原聊天重复行略过，后续改期仍送核对", () => {
  const now = appAtDayKey("2026-01-01", "10:15");
  const earlier = appAtDayKey("2025-12-31", "21:09");
  const msg = "明天上午请把登记凭条带到活动中心";
  const read = () => [{ text: "通知：" + msg + "。", sourceLabel: "微信群「读书社」", atMs: earlier + 22000 }];
  const data = shotTimeline(["读书社(35)", "昨天 21:09", msg, "明早出发前报到", "今天 09:10", "改到图书馆门口"].join("\n"), "微信聊天", now, read)!;
  assert.deepEqual(data.times.slice(-2), [earlier, appAtDayKey("2026-01-01", "09:10")]);
  assert.ok(!data.points.includes(msg));
  assert.ok(data.points.includes("改到图书馆门口"));
  assert.equal(shotTimeline("12月31日 21:09\n" + msg, "聊天", now, () => [])!.times[0], earlier);
  assert.equal(shotTimeline("昨天 21:09\n" + msg, "聊天", 0, read), null);
  assert.equal(shotTimeline("明天交稿", "文档", now, read), null);
  const flattened = shotTimeline("09:55 / < 读书社(25) / 昨天 21:09 / " + msg, "聊天截图", now, read)!;
  assert.deepEqual(flattened.points, []);
  assert.ok(!shotTimeline("读书社(35)\n昨天 21:09\n" + msg, "聊天", now, () => [],
    [{ text: "微信群「读书社」" + msg, at: earlier }])!.points.includes(msg));
});

test("📱 微信群聊手机截图去重：过滤二维码有效期套话与 OCR 错字重复行，避免再抽错误分组待办", () => {
  const now = appAtDayKey("2026-12-25", "14:23");
  const liveAt = appAtDayKey("2026-12-25", "14:22");
  const read = () => [
    { text: "我（主人自己）：2", sourceLabel: "微信群「课程A小组作业」", atMs: liveAt },
    { text: "同学丙：1", sourceLabel: "微信群「课程A小组作业」", atMs: liveAt },
    { text: "组长：（回复 同学丙「1」）[引用] 文献组🈵啦", sourceLabel: "微信群「课程A小组作业」", atMs: liveAt },
    { text: "组长：@. 同学麻烦进群", sourceLabel: "微信群「课程A小组作业」", atMs: liveAt },
    { text: "组长 发了图片：[图片] 图上的字：「群聊: 期末文献组 / 该二维码7天内(1月1日前)有效, 重新进入将更新」", sourceLabel: "微信群「课程A小组作业」", atMs: liveAt },
  ];
  const ocrText = [
    "14:23",
    "课程A小组作业(10)",
    "<",
    "1",
    "2",
    "同学丙",
    "1",
    "组长",
    "文献组满啦",
    "同学丙: 1",
    "群聊: 期末文献组",
    "请三日内(1月1日前)有效, 重新进入将更新",
    "@. 同学麻烦进群",
    "可按住 转文字",
  ].join(" / ");
  const tl = shotTimeline(ocrText, "微信聊天截图，显示群聊中成员发送数字和二维码", now, read)!;
  assert.deepEqual(tl.points, [], "已由结构化微信落库的同群截图与二维码套话不应再漏出行送入待办抽取");
  assert.equal(isWechatQrBoilerplate("请三日内(1月1日前)有效, 重新进入将更新"), true);
  assert.equal(isWechatQrBoilerplate("该二维码7天内(1月1日前)有效, 重新进入将更新"), true);
  assert.equal(todoPoints("群聊: 期末文献组\n请三日内(1月1日前)有效, 重新进入将更新\n可按住 转文字").includes("请三日内(1月1日前)有效, 重新进入将更新"), false);
});

test("纯规则只记见闻，独立要求照常处理", async () => {
  const tasks = ["保持安静", "寄出回执"].map(what => ({ what, quote: what }));
  const result = await splitByWorth(async r => r.user.includes("保持安静") ? '{"keep":false,"reference":true}' : '{"keep":true}', tasks, "手机");
  assert.deepEqual(result, { keep: tasks.slice(1), doubt: [] });
});

test("现场问题、建议追问分别核对原话，材料未给答案则留空", () => {
  const quote = "不同粒径如何分离", basis = "这里用两种孔径的筛网";
  const item = { kind: "heard", question: quote, quote, answer: "利用孔径筛选", basis };
  const rows = groundedQuestions(JSON.stringify({ questions: [item, { ...item, kind: "ask", question: "如何进一步提高效率" },
    { ...item, quote: "没说过的问题" }, { ...item, basis: "不存在的依据" }] }), quote + basis, []);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].answer, item.answer);
  assert.equal(rows[1].kind, "ask");
  assert.equal(rows[2].answer, undefined);
});

test("无关键词连续讲解可以提前核验，旧长讲不能给散场短对话续期", () => {
  const now = 10 ** 9;
  const lines = Array.from({ length: 6 }, (_, i) => ({ atMs: now - i * 15000,
    text: "由参数" + i + "给出的曲线形成不同形态，相同区间中可以见到这些变化，沿边界对照另一种稳定的几何结构观察，比较相邻节点的差异。" }));
  assert.equal(earlyPresentation(lines, now), true);
  assert.equal(earlyPresentation(lines.map(l => ({ ...l, atMs: now })), now), false);
  assert.equal(possibleVoiceExit(lines, now), false);
  assert.equal(possibleVoiceExit(["我这边还有一点东西", "是刚刚落下的那些吗", "你们先走吧", "你也慢一点", "东西已经拿了", "行，到时候见"].map((text, i) => ({
    text, atMs: now - i * 15000, self: i % 2 === 1 })), now), true);
  assert.deepEqual([1, 2, 3, 4, 8].map(x => voiceVetoDelay(x) / 60000), [5, 10, 20, 30, 30]);
  assert.equal(voiceTail(lines, now + 150000), "quiet");
  assert.equal(voiceTail([...lines, ...["去哪", "走吧", "等下", "好呀"].map((text, i) => ({
    text, atMs: now + 150000 + i * 16000, self: i % 2 === 0 }))], now + 200000), "conversation");
});
