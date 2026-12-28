import assert from "node:assert/strict";
import { test } from "node:test";
import { getCampaignDetail, listCampaigns, type CampaignDeps } from "./campaignView";

const NOW = Date.parse("2026-12-26T10:00:00+08:00");

function makeDeps(): CampaignDeps {
  return {
    privacy: false,
    nowMs: NOW,
    timetableEntries: [
      {
        id: "tt1",
        course: "应用统计学与数据分析",
        weekday: 2,
        start: "08:00",
        end: "09:40",
        place: "南楼302",
        teacher: "周明远",
        weeks: "1-16周",
        source: "手打",
        createdAt: NOW,
      },
      {
        id: "tt2",
        course: "星图摄影实践",
        weekday: 5,
        start: "14:00",
        end: "15:40",
        place: "实验楼B104",
        teacher: "林岚",
        weeks: "1-12周",
        source: "手打",
        createdAt: NOW,
      },
    ],
    graphSnapshot: {
      entities: [
        { id: 1, kind: "course", canonicalName: "应用统计学与数据分析", aliases: ["应用统计学"], summary: "", createdAt: NOW, updatedAt: NOW },
        { id: 2, kind: "project", canonicalName: "社区义诊海报项目", aliases: [], summary: "", createdAt: NOW, updatedAt: NOW },
      ],
      edges: [
        {
          id: 10, subjectId: 1, subjectName: "应用统计学与数据分析", subjectKind: "course",
          predicate: "has_group_chat", objectId: null, objectName: "应用统计小组群", objectValue: "应用统计小组群",
          validFrom: NOW - 86_400_000, validTo: null, invalidatedAt: null, supersededBy: null,
          sourceChannel: "hydrate", confidence: 0.9, evidenceRef: "", createdAt: NOW,
        },
        {
          id: 11, subjectId: 1, subjectName: "应用统计学与数据分析", subjectKind: "course",
          predicate: "has_folder", objectId: null, objectName: "D:\\Study\\应用统计学", objectValue: "D:\\Study\\应用统计学",
          validFrom: NOW - 86_400_000, validTo: null, invalidatedAt: null, supersededBy: null,
          sourceChannel: "hydrate", confidence: 0.9, evidenceRef: "", createdAt: NOW,
        },
        {
          id: 12, subjectId: 1, subjectName: "应用统计学与数据分析", subjectKind: "course",
          predicate: "assigned_part", objectId: null, objectName: "第三部分·回归分析", objectValue: "第三部分·回归分析",
          validFrom: NOW - 86_400_000, validTo: null, invalidatedAt: null, supersededBy: null,
          sourceChannel: "hydrate", confidence: 0.9, evidenceRef: "", createdAt: NOW,
        },
      ],
    },
    openTodosList: [
      {
        id: 101,
        what: "应用统计学汇报：完成第三部分回归分析PPT并交组长",
        dueAt: "2026-12-27T18:00:00+08:00",
        createdAt: "2026-12-25T10:00:00+08:00",
        origin: "extracted",
        originNote: "微信群·应用统计小组群",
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
    closedTodosList: [
      {
        id: 99,
        what: "应用统计学第1次数据清洗作业",
        dueAt: "2026-12-20T18:00:00+08:00",
        createdAt: "2026-12-15T10:00:00+08:00",
        origin: "extracted",
        originNote: "应用统计小组群",
        confidence: 0.9,
        discharge: "on_say_done",
        state: "done",
        askedAt: "",
        remindedAt: "",
        leadMin: 30,
        closedAt: "2026-12-19T12:00:00+08:00",
        closedWhy: "已完成",
      },
    ],
    observedItems: [
      {
        sourceLabel: "应用统计小组群",
        fromMs: NOW - 3_600_000,
        statement: "小林：明晚6点前大家把各自那部分PPT发群里汇总",
        channel: "chat",
      },
    ],
    folderFilesProvider: (fp) => fp.includes("应用统计学")
      ? [{ name: "回归分析初稿.pptx", dir: fp, fullPath: `${fp}\\回归分析初稿.pptx`, ext: ".pptx", mtimeMs: NOW - 7_200_000, mtimeLabel: "2026-12-26" }]
      : [],
    searchFilesProvider: () => [],
    sessionsList: [
      {
        id: "sess_1",
        kind: "上课",
        fromMs: NOW - 2 * 86_400_000,
        toMs: NOW - 2 * 86_400_000 + 5400_000,
        chars: 2800,
        status: "好了",
        course: "应用统计学与数据分析",
        summary: {
          topic: "回归诊断与多重共线性检验",
          outline: ["多重共线性检验 VIF 阈值一般看 5 或 10"],
          maybe: [],
          dropped: [],
          questions: [{ kind: "heard", question: "样本量不够怎么办", atMs: NOW - 2 * 86_400_000, quote: "样本量小", answer: "考虑正则化" }],
        },
        createdAt: NOW - 2 * 86_400_000,
      },
    ],
    ranaList: [
      {
        itemKey: "bili:stat1",
        kind: "video",
        platform: "bilibili",
        title: "应用统计学回归分析避坑全流程",
        author: "科普UP",
        url: "https://example.com/stat1",
        summary: "讲解线性回归假设检验与图表呈现技巧",
        takeaways: ["先看残差图"],
        topics: ["应用统计学", "回归分析"],
        rawSnippet: "",
        sourceTs: NOW - 86_400_000,
        syncedAt: NOW - 43_200_000,
        memeScanned: true,
        hits: 1,
        vec: null,
      },
    ],
  };
}

test("🎯 课题/课程战役视图：单屏聚合待办分工 + 群聊要点 + 目录文件 + 课堂录音 + Rana 收藏，并按紧迫度排在最前", () => {
  const deps = makeDeps();
  const list = listCampaigns(deps);
  assert.equal(list.privacyMasked, false);
  assert.equal(list.campaigns.length, 3);
  assert.equal(list.campaigns[0].title, "应用统计学与数据分析", "有临近截止待办的课程排第一");
  assert.equal(list.campaigns[0].openTodoCount, 1);
  assert.equal(list.campaigns[0].doneRecentCount, 1);
  assert.deepEqual(list.campaigns[0].groupNames, ["应用统计小组群"]);
  assert.deepEqual(list.campaigns[0].folderPaths, ["D:\\Study\\应用统计学"]);
  assert.match(list.campaigns[0].myDivisionLabel, /第三部分/);
  assert.match(list.campaigns[0].suggestedGoal, /应用统计学与数据分析/);
  assert.equal(list.campaigns[0].suggestedWorkspace, "D:\\Study\\应用统计学");

  const detail = getCampaignDetail(list.campaigns[0].id, deps);
  assert.ok(detail);
  assert.equal(detail.todos.length, 1);
  assert.equal(detail.recentChats.length, 1);
  assert.equal(detail.recentFiles.length, 1);
  assert.equal(detail.sessions.length, 1);
  assert.equal(detail.ranaItems.length, 1);
});

test("🔒 战役视图严守隐私模式：开启时零返回且标记 privacyMasked", () => {
  const deps = { ...makeDeps(), privacy: true };
  const list = listCampaigns(deps);
  assert.equal(list.privacyMasked, true);
  assert.deepEqual(list.campaigns, []);
  assert.equal(getCampaignDetail("course:应用统计学与数据分析", deps), null);
});
