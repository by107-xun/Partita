import assert from "node:assert/strict";
import { test } from "node:test";
import { gameNameMatches, nameMatches, pickFinalText, segPeakRms } from "./heardText";

test("🔈 一段声音最响那一窗的 rms：近处说话和远处的轻声分得开（远处的不许借「紧跟着就当主人」）", () => {
  const tone = (amp: number, n = 4096) => Float32Array.from({ length: n }, (_, i) => amp * Math.sin(i / 7));
  const near = segPeakRms(tone(0.1));
  const far = segPeakRms(tone(0.025));
  assert.ok(near > 0.06, `近处 ${near}`);
  assert.ok(far < 0.04, `远处 ${far}`);
  assert.equal(segPeakRms(new Float32Array(100)), 0, "不够一窗就是 0");
});

test("📝 一句说完的定稿：默认信 SenseVoice；它没出字或者多出一大截时退回流式", () => {
  assert.deepEqual(pickFinalText("今天天汽怎么样", "今天天气怎么样"), { text: "今天天气怎么样", from: "offline" });
  assert.deepEqual(pickFinalText("今天天汽怎么样", ""), { text: "今天天汽怎么样", from: "stream" });
  assert.deepEqual(pickFinalText("今天天汽怎么样", null), { text: "今天天汽怎么样", from: "stream" });
  assert.equal(pickFinalText("好的", "好的那我们接下来看一下这个比赛的第三局").from, "stream");
  assert.equal(pickFinalText("帮我打开", "帮我打开记事本").from, "offline");
  const named = (t: string) => t.includes("小桃");
  assert.deepEqual(pickFinalText("小桃明天几号", "小陶明天几号", named), { text: "小桃明天几号", from: "stream" });
  assert.equal(pickFinalText("小桃明天几号", "小桃明天几号呀", named).from, "offline", "两边都有名字：照旧信 SenseVoice");
  assert.equal(pickFinalText("明天几号", "小桃明天几号", named).from, "offline", "流式没听出名字：照旧");
});

test("★★ 它的名字是主人称呼的一截：说主人的称呼不算叫它（2026-11-04）", () => {
  const own = ["136", "幺三六"];
  for (const t of ["大家都看到幺三六杀第一了", "b y 幺三六 m v p", "一三六今天打得不错", "by136又赢了"]) {
    assert.equal(nameMatches(t, "三六", own), false, t);
    assert.equal(nameMatches(t, "三六"), true, `不给称呼表时还是当叫它：${t}`);
  }
});

test("★★ 不看前面有没有字：真叫它的照样认得出", () => {
  const own = ["136", "幺三六"];
  for (const t of ["三六", "三六在吗", "嘿三六", "快来三六帮我看看", "36你在吗", "幺三六叫你呢三六"]) {
    assert.equal(nameMatches(t, "三六", own), true, t);
  }
});

test("听成谐音也认；跨音节碰巧凑上的不算", () => {
  assert.equal(nameMatches("小林你在吗", "小灵"), true, "灵听成林");
  assert.equal(nameMatches("小灵在吗", "小灵"), true);
  assert.equal(nameMatches("林九在吗", "零九"), true, "前后鼻音 ling↔lin 应认");
  assert.equal(nameMatches("宁九帮我看看", "零九"), true, "边鼻音 l↔n 应认");
  assert.equal(nameMatches("09你在吗", "零九"), true, "数字 09 应认");
  assert.equal(nameMatches("山六在吗", "三六"), true, "平翘舌 s↔sh 应认");
  assert.equal(nameMatches("曾经前进过一点", "零九"), false, "jing+qian 不是零九");
  assert.equal(nameMatches("我没零钱了", "零九"), false, "零钱不是零九");
});

test("★★ 模糊点名收紧：无关声母单字母差异（莫名其妙/听起来/星期五）不再误唤醒", () => {
  for (const t of ["真是莫名其妙", "听起来还行", "星期五开会", "他名气挺大", "挺惊奇的", "灵机一动", "您起来了吗", "顶起这个"]) {
    assert.equal(nameMatches(t, "零九"), false, `不应误唤醒：${t}`);
  }
  assert.equal(nameMatches("刚才幺林九杀第一了", "零九", ["109", "幺零九"]), false);
});

test("称呼跟它名字无关：不影响", () => {
  assert.equal(nameMatches("小灵帮我看看海豚", "小灵", ["海豚"]), true);
});

test("英文名和默认名照旧", () => {
  assert.equal(nameMatches("hey Alice", "Alice"), true);
  assert.equal(nameMatches("随便说一句", "Partita"), false);
});

test("游戏模式区分报数和叫名字，正常语音匹配仍能容忍谐音", () => {
  for (const text of ["一百零九", "目的一百零九", "A点打了109", "零九", "还剩零九滴血"]) {
    assert.equal(gameNameMatches(text, "零九"), false, text);
  }
  for (const text of ["嘿，零九", "零九，在吗", "09帮我查一下天气", "打了一百零九，嘿零九"]) {
    assert.equal(gameNameMatches(text, "零九"), true, text);
  }
  assert.equal(gameNameMatches("小桃，记一下109", "小桃"), true);
  assert.equal(gameNameMatches("小桃", "小桃"), true);
  assert.equal(gameNameMatches("一百零九", "小桃"), false);
  assert.equal(nameMatches("零九", "零九"), true);
});
