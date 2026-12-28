import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setPrivacy } from "../privacy";
import {
  _setEntityGraphPathForTest,
  assertRelation,
  closeEntityGraph,
  getEntityGraphSnapshot,
  ingestPersonRelationToGraph,
  ingestProfileFactToGraph,
  initEntityGraph,
  invalidateEdge,
  queryCurrentEdges,
  queryEdgesAt,
  queryEntityGraphContext,
  upsertEntity,
} from "./entityGraph";

test("🕸️⏳ 双时态统一实体图谱：别名归一、排他事实自动废止旧边、历史时间点回溯与上下文检索", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-eg-"));
  const dbPath = path.join(tmp, "entity-graph.db");
  _setEntityGraphPathForTest(dbPath);
  setPrivacy(false);
  try {
    assert.equal(initEntityGraph(), true);

    const t1 = Date.parse("2026-09-01T10:00:00+08:00");
    const t2 = Date.parse("2026-12-10T10:00:00+08:00");
    const t3 = Date.parse("2026-12-20T10:00:00+08:00");

    const r1 = assertRelation({
      subject: { kind: "owner", name: "主人" },
      predicate: "lives_in",
      object: { kind: "place", name: "海淀校区" },
      validFrom: t1,
      sourceChannel: "chat",
      nowMs: t1,
    });
    assert.ok(r1 && !r1.deduplicated);
    assert.equal(r1.supersededEdgeIds.length, 0);

    const r1Dup = assertRelation({
      subject: { kind: "owner", name: "主人" },
      predicate: "lives_in",
      object: { kind: "place", name: "海淀校区" },
      validFrom: t1 + 3600_000,
      sourceChannel: "chat",
      nowMs: t1 + 3600_000,
    });
    assert.ok(r1Dup?.deduplicated);
    assert.ok(r1Dup!.edge.confidence > r1.edge.confidence);

    const r2 = assertRelation({
      subject: { kind: "owner", name: "主人" },
      predicate: "lives_in",
      object: { kind: "place", name: "朝阳公寓" },
      validFrom: t2,
      sourceChannel: "chat",
      nowMs: t2,
    });
    assert.ok(r2 && !r2.deduplicated);
    assert.deepEqual(r2.supersededEdgeIds, [r1.edge.id]);

    const owner = upsertEntity({ kind: "owner", name: "主人" })!;
    const current = queryCurrentEdges(owner.id, t3);
    assert.equal(current.filter((e) => e.predicate === "lives_in").length, 1);
    assert.equal(current.find((e) => e.predicate === "lives_in")?.objectName, "朝阳公寓");

    const oct = Date.parse("2026-10-15T10:00:00+08:00");
    const past = queryEdgesAt(owner.id, oct);
    assert.equal(past.find((e) => e.predicate === "lives_in")?.objectName, "海淀校区");

    assertRelation({ subject: { kind: "owner", name: "主人" }, predicate: "likes", object: { kind: "topic", name: "星露谷" }, sourceChannel: "chat", nowMs: t2 });
    assertRelation({ subject: { kind: "owner", name: "主人" }, predicate: "likes", object: { kind: "topic", name: "拉花拿铁" }, sourceChannel: "chat", nowMs: t2 });
    const likes = queryCurrentEdges(owner.id, t3).filter((e) => e.predicate === "likes");
    assert.equal(likes.length, 2);

    const p1 = ingestPersonRelationToGraph({ name: "林小橙", aliases: ["小橙", "橙子"], relation: "同组同学", nowMs: t2 });
    assert.ok(p1);
    const pAliasMerge = upsertEntity({ kind: "person", name: "橙子", aliases: ["橙同学"], nowMs: t3 });
    assert.equal(pAliasMerge?.id, p1.id, "通过已有别名写入必须合并到同一实体节点");

    const ctxLine = queryEntityGraphContext("小橙和我现在住哪附近来着", t3);
    assert.match(ctxLine, /林小橙与你的关系同组同学/);
    assert.match(ctxLine, /你住在朝阳公寓（近期变更，此前为：海淀校区）/);

    const autoHits = ingestProfileFactToGraph("对芒果过敏，平时不太吃香菜", "雷区", { nowMs: t3 });
    assert.ok(autoHits.length >= 1);
    assert.equal(invalidateEdge(autoHits[0].edge.id, t3 + 1000), true);

    const snap = getEntityGraphSnapshot();
    assert.equal(snap.ready, true);
    assert.equal(snap.privacyMasked, false);
    assert.ok(snap.activeEdgeCount >= 3);
    assert.ok(snap.historicalEdgeCount >= 2);

    setPrivacy(true);
    assert.equal(queryEntityGraphContext("小橙住哪", t3), "");
    assert.equal(getEntityGraphSnapshot().privacyMasked, true);
  } finally {
    setPrivacy(false);
    closeEntityGraph();
    _setEntityGraphPathForTest(null);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
