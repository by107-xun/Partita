import assert from "node:assert/strict";
import { test } from "node:test";
import {
  evaluateFactFreshness,
  filterFactsForPersonaScope,
  findStaleTemporaryFacts,
  normalizePersonaMemoryScope,
} from "./memoryDecay";

const NOW = Date.parse("2026-12-21T12:00:00Z");
const daysAgoIso = (days: number) => new Date(NOW - days * 86_400_000).toISOString();

test("normalizePersonaMemoryScope defaults safely to shared", () => {
  assert.equal(normalizePersonaMemoryScope("isolated"), "isolated");
  assert.equal(normalizePersonaMemoryScope("shared"), "shared");
  assert.equal(normalizePersonaMemoryScope(undefined), "shared");
  assert.equal(normalizePersonaMemoryScope("unknown"), "shared");
});

test("core permanent categories never decay even after 180 days", () => {
  const res = evaluateFactFreshness(
    { category: "雷区", content: "最近非常讨厌被突然催促", updated_at: daysAgoIso(180) },
    NOW,
  );
  assert.equal(res.band, "permanent");
  assert.equal(res.weight, 1);
  assert.equal(res.staleHint, "");
});

test("stable non-ephemeral preference does not decay after 90 days", () => {
  const res = evaluateFactFreshness(
    { category: "喜好", content: "喜欢喝冰美式和乌龙茶", updated_at: daysAgoIso(90) },
    NOW,
  );
  assert.equal(res.band, "fresh");
  assert.equal(res.weight, 1);
  assert.equal(res.staleHint, "");
});

test("ephemeral fact transitions fresh -> aging -> stale with soft weight and hint", () => {
  const fresh = evaluateFactFreshness(
    { category: "喜好", content: "最近在追一部悬疑新番", updated_at: daysAgoIso(10) },
    NOW,
  );
  assert.equal(fresh.band, "fresh");
  assert.equal(fresh.weight, 1);

  const aging = evaluateFactFreshness(
    { category: "其他", content: "这阵子在备考一个资格证", updated_at: daysAgoIso(30) },
    NOW,
  );
  assert.equal(aging.band, "aging");
  assert.ok(aging.weight < 1 && aging.weight > 0.8);
  assert.equal(aging.staleHint, "");

  const stale = evaluateFactFreshness(
    { category: "其他", content: "最近打算换一把新键盘", updated_at: daysAgoIso(60) },
    NOW,
  );
  assert.equal(stale.band, "stale");
  assert.equal(stale.weight, 0.72);
  assert.match(stale.staleHint, /已过60天/);
});

test("filterFactsForPersonaScope isolates roleplay cards to 名字 and 雷区 only", () => {
  const facts = [
    { id: 1, category: "名字", content: "称呼为阿明" },
    { id: 2, category: "雷区", content: "不喜欢剧透" },
    { id: 3, category: "学校", content: "在某高校读计算机" },
    { id: 4, category: "喜好", content: "爱喝拿铁" },
    { id: 5, category: "在意的人", content: "室友小王" },
  ];
  assert.equal(filterFactsForPersonaScope(facts, "shared").length, 5);
  const isolated = filterFactsForPersonaScope(facts, "isolated");
  assert.deepEqual(
    isolated.map((x) => x.category),
    ["名字", "雷区"],
  );
});

test("findStaleTemporaryFacts lists only stale ephemeral items oldest-first", () => {
  const facts = [
    { id: 1, category: "其他", content: "最近在赶项目进度", updated_at: daysAgoIso(50) },
    { id: 2, category: "喜好", content: "这学期在学吉他", updated_at: daysAgoIso(80) },
    { id: 3, category: "喜好", content: "喜欢看科幻电影", updated_at: daysAgoIso(120) },
    { id: 4, category: "名字", content: "叫林林", updated_at: daysAgoIso(200) },
  ];
  const stale = findStaleTemporaryFacts(facts, NOW);
  assert.deepEqual(stale.map((x) => x.id), [2, 1]);
  assert.equal(stale[0].ageDays, 80);
});
