import test from "node:test";
import assert from "node:assert/strict";
import { dueFromQuote, relativeDurationAt, timeSpanAt } from "../judge/todoJudge";
import { parseFollowups, type FollowItem } from "./chatFollowup";

const BASE = Date.parse("2026-12-18T07:45:00.000Z");

test("⏱ relativeDurationAt & dueFromQuote: 准确解析中文相对未来时长并严格排除过去时长", () => {
  const r1 = relativeDurationAt("稍后半个小时左右我把提交结果告知您", BASE);
  assert.equal(r1?.minutes, 30);
  assert.equal(r1?.at, "2026-12-18T08:15:00.000Z");

  assert.equal(dueFromQuote("半小时后再过去", BASE, BASE), "2026-12-18T08:15:00.000Z");
  assert.equal(dueFromQuote("过20分钟去东楼交表", BASE, BASE), "2026-12-18T08:05:00.000Z");
  assert.equal(dueFromQuote("一个半小时后交材料", BASE, BASE), "2026-12-18T09:15:00.000Z");
  assert.equal(dueFromQuote("一刻钟后过去", BASE, BASE), "2026-12-18T08:00:00.000Z");
  assert.equal(timeSpanAt("下午半个小时后交报销单", BASE).at, "2026-12-18T08:15:00.000Z", "相对时长比裸「下午」更具体，应优先命中");

  assert.equal(relativeDurationAt("半小时前刚发过", BASE), null);
  assert.equal(relativeDurationAt("刚才聊了半个小时左右", BASE), null);
  assert.equal(relativeDurationAt("开会开了20分钟", BASE), null);
  assert.equal(relativeDurationAt("大概要开半小时的会", BASE), null);
});

test("🔁 parseFollowups: 粗时段待办（如下午默认18:00）收到主人「稍后半个小时左右」后精准刷新到点时间", () => {
  const item: FollowItem = {
    ref: 1,
    kind: "todo",
    id: 901,
    what: "下午去东楼找张老师代签报销单并交财务处",
    quote: "赵老师：下午去东楼找张老师代签报销单交财务处",
    hasDue: true,
    dayOnlyDue: true,
    dueAt: "2026-12-18T10:00:00.000Z",
    createdAt: Date.parse("2026-12-18T03:30:00.000Z"),
    crossChat: true,
  };
  const points = [
    "我（主人自己）：已经拿到了老师，我和李老师错开一下进行报销提交，稍后半个小时左右我把提交结果告知您",
  ];
  const raw = JSON.stringify({
    followups: [
      {
        ref: 1,
        state: "time",
        when: "稍后半个小时左右",
        quote: "稍后半个小时左右我把提交结果告知您",
        why: "主人明确说明半小时左右后提交报销单",
      },
    ],
  });

  const out = parseFollowups(raw, points, [item], BASE, BASE, "微信·赵老师", [], [BASE]);
  assert.equal(out.length, 1);
  assert.equal(out[0].state, "time");
  assert.equal(out[0].dueAt, "2026-12-18T08:15:00.000Z");
});

test("🛡 parseFollowups: 无关话题的「半小时后」不会误改粗时段待办的时间", () => {
  const item: FollowItem = {
    ref: 1,
    kind: "todo",
    id: 902,
    what: "下午去东楼找张老师代签报销单并交财务处",
    quote: "赵老师：下午去东楼找张老师代签报销单交财务处",
    hasDue: true,
    dayOnlyDue: true,
    dueAt: "2026-12-18T10:00:00.000Z",
    createdAt: Date.parse("2026-12-18T03:30:00.000Z"),
    crossChat: true,
  };
  const points = ["我（主人自己）：半小时后一起打羽毛球"];
  const raw = JSON.stringify({
    followups: [
      {
        ref: 1,
        state: "time",
        when: "半小时后",
        quote: "半小时后一起打羽毛球",
        why: "误连",
      },
    ],
  });

  const out = parseFollowups(raw, points, [item], BASE, BASE, "微信·陈同学", [], [BASE]);
  assert.equal(out.length, 0);
});
