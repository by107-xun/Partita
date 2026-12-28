import assert from "node:assert/strict";
import { test } from "node:test";
import { buildPreMeetBrief, queryPreMeetContext, type PreMeetDeps } from "./preMeetBrief";

const NOW = Date.parse("2026-12-26T14:00:00+08:00");

function makeDeps(): PreMeetDeps {
  return {
    privacy: false,
    nowMs: NOW,
    peopleList: [
      {
        id: 7,
        label: "林学姐",
        relation: "同门学姐",
        tags: ["统计课题组", "摄影同好"],
        commonGroups: ["实验室汇报群"],
        likes: ["手冲咖啡", "胶片摄影"],
        dislikes: ["香菜"],
        bio: "研三在读，带数据可视化方向",
        lastContactAt: "2026-12-24T09:00:00+08:00",
      },
    ],
    sharedByPerson: () => [
      { id: 1, category: "经历", summary: "一起赶过秋季调研图表", anchors: ["调研图表"], evidenceAt: NOW - 30 * 86_400_000, updatedAt: NOW - 86_400_000 } as any,
    ],
    observedByName: () => [
      { fromMs: NOW - 86_400_000, statement: "林学姐：周六见面顺便把清洗好的那份表格带给我看看", sourceLabel: "林学姐" },
    ],
    openTodosList: [
      {
        id: 88,
        what: "带清洗好的实验表格给林学姐核对",
        dueAt: "2026-12-26T16:00:00+08:00",
        createdAt: "2026-12-25T10:00:00+08:00",
        origin: "extracted",
        originNote: "微信私聊·林学姐",
        confidence: 0.9,
        discharge: "on_say_done",
        state: "open",
        askedAt: "",
        remindedAt: "",
        leadMin: 30,
        closedAt: "",
        closedWhy: "",
      },
    ],
    graphAvoidHints: () => ["过甜饮料"],
  };
}

test("🤝 见面前 30 秒小抄：汇总身份交集、上次聊到哪、偏好雷区与未交待办", () => {
  const deps = makeDeps();
  const brief = buildPreMeetBrief({ name: "林学姐" }, deps);
  assert.ok(brief);
  assert.equal(brief.name, "林学姐");
  assert.match(brief.relationLine, /同门学姐/);
  assert.match(brief.lastTopicLine, /清洗好的那份表格/);
  assert.match(brief.preferencesLine, /香菜/);
  assert.match(brief.preferencesLine, /过甜饮料/);
  assert.match(brief.pendingLine, /实验表格/);

  const ctx = queryPreMeetContext("一会儿下午要见林学姐，帮我过一下前情", deps);
  assert.match(ctx, /见「林学姐」前 30 秒小抄/);
  assert.match(ctx, /手冲咖啡/);
});

test("🔒 社交前情小抄严守隐私模式", () => {
  const deps = { ...makeDeps(), privacy: true };
  assert.equal(buildPreMeetBrief({ name: "林学姐" }, deps), null);
  assert.equal(queryPreMeetContext("待会要见林学姐", deps), "");
});
