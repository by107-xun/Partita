import assert from "node:assert/strict";
import { test } from "node:test";
import { PREFETCH_DAILY_CAP, addPrepared, answerNow, dismissPrepared, preparedAnswers, rhetorical, resetPreparedForTest, sameQuestion, underCap } from "./prepared";

const T = Date.parse("2026-10-27T10:00:00+08:00");

test("🔎 口头禅不算问题：「对不对？」「懂了吗？」「有没有问题？」拦；有内容的放", () => {
  for (const q of ["对不对？", "懂了吗？", "大家明白了吗？", "有没有问题？", "那，是不是？", "这样对吧？"]) assert.equal(rhetorical(q), true, q);
  for (const q of ["某种分类里的甲类是按什么划分的？", "这个反应为什么要在低温下做？", "某某定律的适用条件是什么"]) assert.equal(rhetorical(q), false, q);
});

test("🔎 额度只是保险丝：只看今天那一格", () => {
  assert.equal(underCap({}, T), true);
  assert.equal(underCap({ "2026-10-27": PREFETCH_DAILY_CAP }, T), false);
  assert.equal(underCap({ "2026-10-26": PREFETCH_DAILY_CAP }, T), true, "昨天查满不影响今天");
});

test("🔎 开关没开就一次都不查；留着的答案能收起", async () => {
  const was = process.env.PARTITA_PREFETCH;
  delete process.env.PARTITA_PREFETCH;
  try {
    resetPreparedForTest();
    assert.equal(await answerNow("某类材料的二级是按什么划分的？", "手机随身听", "实时答题", T), null);
    resetPreparedForTest({ items: [{ id: "prep:1", kind: "实时答题", q: "问", answer: "答", from: "手机随身听", at: T }], spent: {} });
    assert.equal(preparedAnswers(T).length, 1);
    assert.equal(preparedAnswers(T + 4 * 86_400_000).length, 0, "过了几天就不挂了");
    assert.equal(dismissPrepared("prep:1"), true);
    assert.equal(preparedAnswers(T).length, 0);
  } finally {
    if (was !== undefined) process.env.PARTITA_PREFETCH = was;
  }
});

test("🔎 同一个问题只答一次：相邻两段各认一遍、改写不一样也算同一个", () => {
  assert.equal(sameQuestion("某类材料是甲级还是乙级？", "某类材料属于甲级还是乙级"), true);
  assert.equal(sameQuestion("某类材料是甲级还是乙级？", "某设备怎么把零件装进槽里？"), false);
});

test("🔎 实时答题答完记一条：控制台能看，新的在前", () => {
  resetPreparedForTest();
  addPrepared({ kind: "实时答题", q: "甲", answer: "一", from: "上课", at: T });
  addPrepared({ kind: "实时答题", q: "乙", answer: "二", from: "上课", at: T + 1000 });
  assert.deepEqual(preparedAnswers(T + 2000).map((a) => a.q), ["乙", "甲"]);
});
