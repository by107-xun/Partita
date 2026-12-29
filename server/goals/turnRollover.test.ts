import test from "node:test";
import assert from "node:assert/strict";
import type { TimetableEntry } from "../schedule/logic";
import type { Segment } from "../observed/segments";
import { detectLivePresentationCompletion } from "./presentationEvidence";
import {
  computeNextTurnDueAt,
  evaluateTurnRollover,
  extractTurnProgress,
  extractTurnSlot,
  parseZhOrNum,
} from "./turnRollover";

const MOCK_TIMETABLE: TimetableEntry[] = [
  {
    id: "tt-1",
    course: "专业法规实务",
    weekday: 3,
    start: "09:55",
    end: "11:45",
    source: "手打",
    createdAt: 1,
  },
];

test("🔄 轮转排号解析：识别中文/阿拉伯组号并避开日期和教室号", () => {
  assert.equal(parseZhOrNum("21"), 21);
  assert.equal(parseZhOrNum("二十一"), 21);
  assert.equal(parseZhOrNum("十"), 10);
  assert.equal(parseZhOrNum("十二"), 12);

  const s1 = extractTurnSlot("专业法规21组首次汇报：PPT已发群，到场手签");
  assert.equal(s1?.slot, 21);
  assert.equal(s1?.unit, "组");

  const s2 = extractTurnSlot("12.29 政策课第18组上台汇报");
  assert.equal(s2?.slot, 18);

  assert.equal(extractTurnSlot("12月16号 B304 3号教室汇报"), null);
});

test("🔄 进度比较与自动顺延：今天只到第10组（10 < 21）→ 自动顺延到课表下周三 09:55", () => {
  const dueAt = "2026-12-16T01:55:00.000Z";
  const nowAfterClass = Date.parse("2026-12-16T03:50:00.000Z");

  const progress = extractTurnProgress(["队友：今天只讲到第十组，我们二十一组下周吧"]);
  assert.equal(progress?.reached, 10);
  assert.equal(progress?.deferred, true);

  const decision = evaluateTurnRollover(
    {
      id: 125,
      what: "专业法规21组首次汇报：PPT讲稿已发群，到场纸质手签",
      dueAt,
      originNote: "专业法规实务课程通知",
      state: "open",
    },
    ["队友：今天只讲到第十组"],
    MOCK_TIMETABLE,
    nowAfterClass,
  );
  assert.ok(decision?.shouldRoll, "10 < 21 应触发自动顺延");
  assert.equal(decision?.nextDueAt, "2026-12-23T01:55:00.000Z", "应顺延至下周三 09:55");
  assert.match(decision?.via ?? "", /专业法规实务/);

  const passedSlot = evaluateTurnRollover(
    {
      id: 125,
      what: "专业法规21组首次汇报",
      dueAt,
      originNote: "",
      state: "open",
    },
    ["队友：今天讲到第25组了"],
    MOCK_TIMETABLE,
    Date.parse("2026-12-16T03:30:00.000Z"),
  );
  assert.equal(passedSlot, null);
});

test("🔄 课后隐式兜底顺延 + 法定节假日跳过（元旦 2026-01-01 休 → 顺延到下周）", () => {
  const dueAt = "2026-12-16T01:55:00.000Z";
  const now3hLater = Date.parse("2026-12-16T05:00:00.000Z");
  const fallback = evaluateTurnRollover(
    {
      id: 125,
      what: "专业法规21组首次汇报：到场纸质手签",
      dueAt,
      originNote: "专业法规实务",
      state: "open",
    },
    [],
    MOCK_TIMETABLE,
    now3hLater,
  );
  assert.ok(fallback?.shouldRoll, "带排号的汇报课后 2.5h 仍未结项应自动顺延下一节");
  assert.equal(fallback?.nextDueAt, "2026-12-23T01:55:00.000Z");

  const noDoubleRoll = evaluateTurnRollover(
    { id: 125, what: "专业法规21组首次汇报", dueAt, originNote: "", state: "open" },
    [],
    MOCK_TIMETABLE,
    now3hLater,
    dueAt,
  );
  assert.equal(noDoubleRoll, null);

  const holidayRoll = computeNextTurnDueAt(
    "项目组周四例会汇报",
    "",
    "2025-12-25T02:00:00.000Z",
    [],
    Date.parse("2025-12-25T05:00:00.000Z"),
    true,
  );
  assert.equal(holidayRoll.dueAt, "2026-01-08T02:00:00.000Z");
});

test("🎙 随身听课堂汇报实况识别与顺延守卫：课堂内已讲述本组PPT主题 → 判已完成并阻止盲目顺延；旁听/未轮到绝不误销", () => {
  const tt: TimetableEntry[] = [
    {
      id: "tt-pol",
      course: "公共政策实务1班",
      weekday: 2,
      start: "18:30",
      end: "20:50",
      source: "手打",
      createdAt: 1,
    },
  ];
  const dueIso = "2026-12-29T10:30:00.000Z"; // 18:30 +08
  const todo = {
    id: 512,
    what: "12.29公共政策18组汇报：本人负责第二章上台，PPT补组员信息",
    dueAt: dueIso,
    originNote: "微信原话（微信群「公共政策18小组」，2026/12/9 11:25）：汇报日期应该是12.29",
    state: "open" as const,
  };
  const mkSeg = (id: string, hm: string, channel: Segment["channel"], label: string, doing: string, gist: string): Segment => {
    const at = Date.parse(`2026-12-29T${hm}:00+08:00`);
    return { id, at, endAt: at, channel, label, doing, gist, people: [], ref: id };
  };

  const pptSeg = mkSeg(
    "wx:mate:1",
    "18:25",
    "chat",
    "队友甲",
    "微信·队友甲",
    "我（主人自己） 发来文件：第18组城市供水价格管理.pptx，正文：「[第 1 页] / 城市供水价格管理 / 汇报人：林小橙 队友甲」",
  );
  const liveSegs: Segment[] = [
    pptSeg,
    mkSeg("phone-mic:1", "19:24", "recording", "随身麦克风", "会上讨论城市供水价格管理汇报", "用户说：城市供水价格管理体系涉及多方定价机制"),
    mkSeg("phone-mic:2", "19:36", "recording", "随身麦克风", "用户与队友甲讨论水价改革机制", "用户说：2018年改革后通过价格调整向服务部门倾斜"),
    mkSeg("phone-mic:3", "19:48", "recording", "随身麦克风", "会上讨论水价改革规则与趋势", "用户说：研究价格管理与费用评价规则"),
    mkSeg("phone-mic:4", "20:09", "recording", "随身麦克风", "用户与旁人讨论工作，表达疲惫", "用户说：表示今年该干的事已干完，终于可以放松"),
  ];

  // Mid-presentation (19:38, before finish/relief) should NOT close prematurely
  const mid = detectLivePresentationCompletion(todo, liveSegs.slice(0, 3), Date.parse("2026-12-29T19:38:00+08:00"), tt);
  assert.equal(mid, null, "正在讲到一半时不得过早销账");

  // After post-presentation relief cue (20:10) and at post-class sweep (21:04), must detect completion
  const doneAt2010 = detectLivePresentationCompletion(todo, liveSegs, Date.parse("2026-12-29T20:10:00+08:00"), tt);
  assert.ok(doneAt2010, "随身听课堂讲述+会后收尾表态应识别汇报已完成");
  assert.match(doneAt2010.reason, /城市供水价格管理/);
  assert.ok(doneAt2010.segmentCount >= 3);

  const doneAt2104 = detectLivePresentationCompletion(todo, liveSegs.slice(0, 4), Date.parse("2026-12-29T21:04:00+08:00"), tt);
  assert.ok(doneAt2104, "即使没有会后感慨，课后时段已过且课堂内持续主讲本组主题也应判完成");

  // Negative guard 1: only other people speaking ("旁边人说") must NOT discharge
  const passiveSegs: Segment[] = [
    pptSeg,
    mkSeg("phone-mic:p1", "19:24", "recording", "随身麦克风", "会上讨论城市供水价格管理汇报", "旁边人说：城市供水价格管理体系涉及多方定价机制"),
    mkSeg("phone-mic:p2", "19:40", "recording", "随身麦克风", "会上讨论水价改革机制", "旁边人说：价格管理与费用评价规则"),
  ];
  assert.equal(
    detectLivePresentationCompletion(todo, passiveSegs, Date.parse("2026-12-29T21:04:00+08:00"), tt),
    null,
    "只录到旁人发言（未轮到本人上台）绝不能误判已完成",
  );

  // Negative guard 2: explicit turn deferral vetoes completion even if topic was discussed
  const deferredSegs: Segment[] = [
    ...liveSegs.slice(0, 4),
    mkSeg("phone-mic:d1", "20:15", "recording", "随身麦克风", "下课讨论", "用户说：今天只讲到第10组，我们18组下周再讲"),
  ];
  assert.equal(
    detectLivePresentationCompletion(todo, deferredSegs, Date.parse("2026-12-29T21:04:00+08:00"), tt),
    null,
    "明确出现未轮到顺延信号时必须否决完成判定",
  );

  // Rollover guard: explicit completion statement in ctxLines blocks implicit post-session rollover
  const blockedRoll = evaluateTurnRollover(
    todo,
    ["我（主人自己）：总算把汇报讲完了"],
    tt,
    Date.parse("2026-12-29T21:05:00+08:00"),
  );
  assert.equal(blockedRoll, null, "已有明确汇报完成表态时绝不能顺延到下周");
});
