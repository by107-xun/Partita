import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  _setExpressionQueueAdapterForTest,
  clearDeferredExpressions,
  consumeDeferredExpression,
  enqueueDeferredExpression,
  formatDeferredPromptCue,
  listDeferredExpressions,
  type DeferredExpression,
} from "./expressionQueue";
import { _setSoulHistoryFileForTest, listSoulHistory, recordSoulRevision } from "./soulHistory";
import { classifyOutputChannel, detectOwnerBoundaryOverride } from "./core";

test("ExpressionQueue: 暂存受约束表达、去重、TTL 淘汰与自然引子格式化", () => {
  let store: DeferredExpression[] = [];
  _setExpressionQueueAdapterForTest({
    load: () => [...store],
    save: (items) => { store = [...items]; },
  });
  try {
    const t0 = Date.parse("2026-12-16T14:00:00+08:00");
    const e1 = enqueueDeferredExpression({
      kind: "inner_share",
      text: "刚想到一个好玩的小问题",
      emotion: "curious",
      suppressedBy: "在开会",
      now: t0,
    });
    assert.ok(e1);
    const dup = enqueueDeferredExpression({
      kind: "inner_share",
      text: "刚想到一个好玩的小问题",
      suppressedBy: "在开会",
      now: t0 + 1000,
    });
    assert.equal(dup?.id, e1?.id);
    assert.equal(listDeferredExpressions(t0 + 2000).length, 1);

    const cue = formatDeferredPromptCue(e1!, t0 + 15 * 60_000);
    assert.match(cue, /在开会/);
    assert.match(cue, /刚想到一个好玩的小问题/);

    const got = consumeDeferredExpression({ now: t0 + 60_000, minAgeMs: 20_000 });
    assert.equal(got?.id, e1?.id);
    assert.equal(listDeferredExpressions(t0 + 61_000).length, 0);

    enqueueDeferredExpression({
      kind: "care",
      text: "记得喝点水",
      suppressedBy: "专注打字",
      ttlMs: 10 * 60_000,
      now: t0,
    });
    assert.equal(listDeferredExpressions(t0 + 20 * 60_000).length, 0);
    clearDeferredExpressions();
  } finally {
    _setExpressionQueueAdapterForTest(null);
  }
});

test("SoulHistory: 只增不改记录 soul.md 演化 diff，相同内容不重复写", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-soul-hist-"));
  const f = path.join(tmp, "soul-history.jsonl");
  _setSoulHistoryFileForTest(f);
  try {
    const r1 = recordSoulRevision("旧心情：平静", "旧心情：平静\n新小心思：想多陪你打盘棋", "nightly_reflect", 1000);
    assert.ok(r1);
    assert.deepEqual(r1.added, ["新小心思：想多陪你打盘棋"]);

    assert.equal(recordSoulRevision("abc", "abc", "noop", 2000), null);

    const list = listSoulHistory(10);
    assert.equal(list.length, 1);
    assert.equal(list[0].reason, "nightly_reflect");
  } finally {
    _setSoulHistoryFileForTest(null);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("CharacterCore: 清晰划分 Agent 事务通道 vs Character 灵魂通道，并识别边界 Override", () => {
  assert.equal(classifyOutputChannel("todo_discharge"), "agent_system");
  assert.equal(classifyOutputChannel("smarthome_automation"), "agent_system");
  assert.equal(classifyOutputChannel("supervised_executor"), "agent_system");
  assert.equal(classifyOutputChannel("companion_chat"), "character_soul");
  assert.equal(classifyOutputChannel("inner_share"), "character_soul");

  assert.equal(detectOwnerBoundaryOverride("先闭嘴让我专注一会儿"), "当下需要安静免打扰");
  assert.equal(detectOwnerBoundaryOverride("别再提醒这个了"), "拒绝某项主动提醒");
  assert.equal(detectOwnerBoundaryOverride("按我说的做直接执行"), "主人明确拍板覆盖建议");
  assert.equal(detectOwnerBoundaryOverride("今天天气不错呀"), null);
});
