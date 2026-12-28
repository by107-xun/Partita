import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { test } from "node:test";
import {
  VECTOR_DIM,
  buildCjkFtsOrQuery,
  buildNamesFtsQuery,
  ensureHybridIndexTables,
  queryFtsTopK,
  queryVecTopK,
  upsertFtsRow,
  upsertVecRow,
} from "./vectorStore";

function unitVec(seedIdx: number): Float32Array {
  const v = new Float32Array(VECTOR_DIM);
  v[seedIdx % VECTOR_DIM] = 1;
  return v;
}

test("🔎⚡ sqlite-vec + FTS5 混合全库检索：突破 500 条限制，精准毫秒召回超旧条目", () => {
  const db = new Database(":memory:");
  const { vecEnabled, ftsEnabled } = ensureHybridIndexTables(db, {
    vecTable: "test_vec",
    ftsTable: "test_fts",
  });
  assert.equal(vecEnabled, true);
  assert.equal(ftsEnabled, true);

  const tx = db.transaction(() => {
    for (let i = 1; i <= 650; i++) {
      const txt = i === 3
        ? "在化学实验楼做完高效液相色谱分析报告"
        : `日常流水记录第 ${i} 条关于天气和通勤`;
      upsertFtsRow(db, "test_fts", i, txt);
      upsertVecRow(db, "test_vec", i, i === 3 ? unitVec(77) : unitVec(i % 20));
    }
  });
  tx();

  const vecHits = queryVecTopK(db, "test_vec", unitVec(77), 5);
  assert.equal(vecHits[0], 3);

  const ftsHits = queryFtsTopK(db, "test_fts", buildCjkFtsOrQuery("化学色谱报告"), 5);
  assert.equal(ftsHits[0], 3);

  const nameQ = buildNamesFtsQuery(["高效液相"]);
  const nameHits = queryFtsTopK(db, "test_fts", nameQ, 5);
  assert.equal(nameHits[0], 3);

  db.close();
});
