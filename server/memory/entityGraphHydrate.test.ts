import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setPrivacy } from "../privacy";
import {
  _setEntityGraphPathForTest,
  closeEntityGraph,
  formatEntityDisambiguation,
  getEntityGraphSnapshot,
  initEntityGraph,
  queryEntityGraphContext,
} from "./entityGraph";
import { courseShortAliases, hydrateEntityGraph, parseHumanMailSender } from "./entityGraphHydrate";

test("🕸️🔄 实体关系图谱跨源自动反哺：人物↔群↔课程↔目录↔邮箱↔分工全联通 + 双向防串台检索", () => {
  assert.deepEqual(courseShortAliases("系统工程导论（双语）"), ["系统工程导论"]);
  assert.equal(parseHumanMailSender("No-Reply <noreply@example.com>"), null);
  assert.deepEqual(parseHumanMailSender("林老师 <lin@univ.example.edu>"), {
    name: "林老师",
    email: "lin@univ.example.edu",
  });

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-eg-hydrate-"));
  _setEntityGraphPathForTest(path.join(tmp, "entity-graph.db"));
  setPrivacy(false);
  try {
    assert.equal(initEntityGraph(), true);
    const now = Date.parse("2026-12-26T10:00:00+08:00");

    const rep = hydrateEntityGraph({
      nowMs: now,
      facts: [{ category: "专业", content: "专业是公共卫生管理" }],
      peopleClusters: [
        { label: "陈同学", aliases: ["小陈", "陈组长"] },
        { label: "林教授", aliases: ["林老师"] },
      ],
      personTags: [
        { label: "陈同学", tag: "同组同学" },
        { label: "林教授", tag: "任课导师" },
      ],
      personCircles: [
        { label: "陈同学", groupName: "系统工程导论汇报小组", size: 6 },
        { label: "陈同学", groupName: "全校200人通知大群", size: 199 },
      ],
      groupNames: ["系统工程导论汇报小组"],
      timetableEntries: [
        {
          id: "c1",
          course: "系统工程导论（双语）",
          weekday: 3,
          start: "14:00",
          end: "16:00",
          place: "教学楼B204",
          teacher: "林教授",
          source: "截图",
          createdAt: now,
        },
      ],
      folders: [
        { path: "D:\\课程资料\\系统工程导论", root: "文档" },
        { path: "D:\\课程资料\\系统工程导论\\参考论文", root: "文档" },
        { path: "D:\\code\\node_modules\\系统工程导论", root: "其他" },
      ],
      mailSenders: [
        "林老师 <lin@univ.example.edu>",
        "Epic Games <noreply@epicgames.com>",
      ],
      ranaTopics: [
        { topic: "AI", count: 24 },
        { topic: "RAG", count: 3 },
        { topic: "偶发词", count: 1 },
      ],
      todos: [
        { what: "准备系统工程导论汇报第三部分PPT", originNote: "微信·系统工程导论汇报小组" },
      ],
    });

    assert.equal(rep.peopleSynced, 2);
    assert.equal(rep.coursesSynced, 1);
    assert.equal(rep.courseGroupLinks, 1);
    assert.equal(rep.courseFolderLinks, 1);
    assert.equal(rep.emailLinks, 1);
    assert.equal(rep.ranaTopicLinks, 2);
    assert.ok(rep.divisionLinks >= 1);

    const ctx = queryEntityGraphContext("下周系统工程导论的稿子放哪了", now, 8);
    assert.match(ctx, /教学楼B204/);
    assert.match(ctx, /林教授/);
    assert.match(ctx, /系统工程导论汇报小组/);
    assert.match(ctx, /D:\\课程资料\\系统工程导论/);

    const teacherCtx = queryEntityGraphContext("帮我查下林老师的邮箱", now, 6);
    assert.match(teacherCtx, /lin@univ\.example\.edu/);
    assert.match(teacherCtx, /系统工程导论/);

    const disambig = formatEntityDisambiguation("整理系统工程导论汇报材料", now, 6);
    assert.match(disambig, /系统工程导论汇报小组/);
    assert.match(disambig, /D:\\课程资料\\系统工程导论/);

    const snap = getEntityGraphSnapshot();
    assert.ok(snap.entityCount >= 6);
    assert.ok(snap.activeEdgeCount >= 10);

    setPrivacy(true);
    const privRep = hydrateEntityGraph({ nowMs: now, ranaTopics: [{ topic: "Secret", count: 9 }] });
    assert.equal(privRep.ranaTopicLinks, 0);
    assert.equal(formatEntityDisambiguation("系统工程导论", now), "");
  } finally {
    setPrivacy(false);
    closeEntityGraph();
    _setEntityGraphPathForTest(null);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
