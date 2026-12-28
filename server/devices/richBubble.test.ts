import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDailyBriefingRichBubble,
  buildLifeNudgeRichBubble,
  buildMediaRichBubble,
  buildPreviewRichBubble,
  buildTodoReminderRichBubble,
  buildWeatherRichBubble,
} from "./richBubble";
import type { DailyBriefing } from "../context/dailyBriefing";
import type { WeatherSnapshot } from "../weather";
import type { TodoRow } from "../todos";

test("🫧 富容器气泡构造器：待办快勾、天气简报、生活确认与图片缩略图均产出完整结构", () => {
  const todoBubble = buildTodoReminderRichBubble(
    { id: 42, what: "提交季度实验总结报告", dueAt: "2026-12-31T05:30:00.000Z" },
    "还有 45 分钟就要交报告啦",
  );
  assert.equal(todoBubble.kind, "todo_checklist");
  assert.equal(todoBubble.todos?.length, 1);
  assert.equal(todoBubble.todos?.[0].id, 42);
  assert.ok(todoBubble.todos?.[0].dueLabel);
  assert.equal(todoBubble.actions?.[0].kind, "close_todo");
  assert.equal(todoBubble.actions?.[0].todoId, 42);

  const weather: WeatherSnapshot = {
    tempC: 6,
    lowC: 3,
    highC: 11,
    code: "rain",
    label: "小雨",
    city: "示例市",
    updatedAt: Date.now(),
  };
  const brief: DailyBriefing = {
    kind: "morning",
    dayKey: "2026-12-24",
    generatedAt: Date.now(),
    headline: "早安简报",
    summary: "今日有小雨记得带伞，有 2 项待办",
    sections: { weather: "小雨 6°C", classes: [], todos: [], approvals: [], turnTracked: [] },
  };
  const sampleTodos: TodoRow[] = [
    {
      id: 1,
      what: "整理数据图表",
      dueAt: "2026-12-24T08:00:00.000Z",
      createdAt: "2026-12-24T00:00:00.000Z",
      origin: "told",
      originNote: "",
      confidence: 1,
      discharge: "at_time",
      state: "open",
      askedAt: "",
      leadMin: 15,
      remindedAt: "",
      closedAt: "",
      closedWhy: "",
    },
  ];
  const briefBubble = buildDailyBriefingRichBubble(brief, { weather, todos: sampleTodos });
  assert.equal(briefBubble.kind, "brief");
  assert.equal(briefBubble.weather?.temp, "6°");
  assert.equal(briefBubble.weather?.range, "3° / 11°");
  assert.match(briefBubble.weather?.tip ?? "", /带伞/);
  assert.match(briefBubble.weather?.tip ?? "", /多穿点/);
  assert.equal(briefBubble.todos?.length, 1);

  const lifeConfirm = buildLifeNudgeRichBubble(
    {
      id: "home-off-1",
      domain: "smarthome_off",
      title: "书桌台灯似乎还开着",
      confirmPrompt: "帮我关掉书桌台灯",
    },
    "检测到你已经离开宿舍，书桌台灯还开着，要关掉吗？",
  );
  assert.equal(lifeConfirm.kind, "confirm");
  assert.equal(lifeConfirm.actions?.[0].kind, "send_text");
  assert.equal(lifeConfirm.actions?.[0].text, "帮我关掉书桌台灯");

  const mediaBubble = buildMediaRichBubble("data:image/png;base64,AAA", "刚拍到的黑板板书", "已归档进课程笔记");
  assert.equal(mediaBubble.kind, "media");
  assert.equal(mediaBubble.image?.src, "data:image/png;base64,AAA");
  assert.equal(mediaBubble.image?.caption, "已归档进课程笔记");

  const weatherBubble = buildWeatherRichBubble(weather, "今天有小雨，记得带伞");
  assert.equal(weatherBubble.kind, "weather");
  assert.equal(weatherBubble.weather?.temp, "6°");
  assert.match(weatherBubble.badge ?? "", /示例市/);

  const previewBrief = buildPreviewRichBubble("brief", { weather, todos: sampleTodos });
  assert.equal(previewBrief.kind, "brief");
  assert.equal(previewBrief.todos?.length, 1);
  const previewConfirm = buildPreviewRichBubble("confirm");
  assert.equal(previewConfirm.kind, "confirm");
  assert.equal(previewConfirm.actions?.[0].kind, "send_text");
});

test("🌙 晚间明日预告富气泡：若今日无残余且明日无待办，绝不在卡片下挂载远期/无日期勾选列表", () => {
  const mkTodo = (id: number, what: string, dueAt: string): TodoRow => ({
    id,
    what,
    dueAt,
    createdAt: "2026-12-20T00:00:00.000Z",
    origin: "extracted",
    originNote: "",
    confidence: null,
    discharge: dueAt ? "at_time" : "on_say_done",
    state: "open",
    askedAt: "",
    leadMin: 15,
    remindedAt: "",
    closedAt: "",
    closedWhy: "",
  });

  const eveningBrief: DailyBriefing = {
    kind: "evening",
    dayKey: "2026-12-26",
    generatedAt: Date.parse("2026-12-26T21:35:00+08:00"),
    headline: "晚安 · 明日预告与收尾",
    summary: "明天没有排课。明天暂无待办安排。",
    sections: { weather: null, classes: [], todos: [], approvals: [], turnTracked: [] },
  };

  const futureOnly = [
    mkTodo(101, "12.29 小组汇报", "2026-12-29T10:30:00.000Z"),
    mkTodo(102, "整理读书笔记（未定时间）", ""),
  ];
  const emptyCard = buildDailyBriefingRichBubble(eveningBrief, { todos: futureOnly });
  assert.equal(emptyCard.todos, undefined, "明日无待办时不应在晚间预告卡下方展示远期/无日期勾选框");

  const mixed = [
    ...futureOnly,
    mkTodo(103, "核对明日出行清单", "2026-12-27T01:00:00.000Z"),
    mkTodo(104, "今晚发完打卡截图", "2026-12-26T14:30:00.000Z"),
  ];
  const filteredCard = buildDailyBriefingRichBubble(eveningBrief, { todos: mixed });
  assert.deepEqual(filteredCard.todos?.map((t) => t.id), [104, 103]);
  assert.match(filteredCard.todos?.[0].dueLabel ?? "", /^今日 /);
  assert.match(filteredCard.todos?.[1].dueLabel ?? "", /^明日 /);

  const morningBrief: DailyBriefing = {
    kind: "morning",
    dayKey: "2026-12-26",
    generatedAt: Date.parse("2026-12-26T08:15:00+08:00"),
    headline: "早安 · 今日出发简报",
    summary: "今天课表无排课。",
    sections: { weather: null, classes: [], todos: [], approvals: [], turnTracked: [] },
  };
  const morningFutureOnly = buildDailyBriefingRichBubble(morningBrief, { todos: [mixed[0], mixed[1], mixed[2]] });
  assert.equal(morningFutureOnly.todos, undefined);
});
