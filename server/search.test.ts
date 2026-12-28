import assert from "node:assert/strict";
import { test } from "node:test";
import { hitsForPrompt, mapDeepSeekResults, type SearchHit } from "./search";

const hit = (o: Partial<SearchHit> = {}): SearchHit => ({
  title: "标题", snippet: "一段摘要。", url: "https://example.com/a?b=1", site: "示例网", date: "", ...o,
} as SearchHit);

test("★★★ 来源那行必须带 URL —— 只给站点名等于不可核对", () => {
  const out = hitsForPrompt([hit()]);
  assert.match(out, /https:\/\/example\.com\/a\?b=1/, "链接得原样出现");
  assert.match(out, /示例网/, "站点名也留着，读起来更像人话");
});

test("★★★ URL 一个字都不许截 —— 截一半的链接点不开，那就白给了", () => {
  const long = "https://example.com/" + "x".repeat(400) + "?q=1";
  const out = hitsForPrompt([hit({ url: long })]);
  assert.ok(out.includes(long), "长链接也要完整；要省预算就少给几条，别把每条都弄残");
});

test("★★ 摘要照旧会被压短 —— 省预算省在摘要上，不是省在链接上", () => {
  const out = hitsForPrompt([hit({ snippet: "话".repeat(500) })], 4, 60);
  assert.ok(out.length < 500, "摘要该被收口");
  assert.match(out, /https:\/\/example\.com/, "链接不受摘要收口影响");
});

test("★ 没有 url 的条目不留空尾巴", () => {
  const out = hitsForPrompt([hit({ url: "", site: "示例网" })]);
  assert.match(out, /— 来源：示例网$/m);
  const bare = hitsForPrompt([hit({ url: "", site: "" })]);
  assert.doesNotMatch(bare, /— 来源/, "两样都没有就别写这一行");
});

test("★ 只给到 maxHits 条 —— 预算控制在条数上", () => {
  const many = Array.from({ length: 10 }, (_, i) => hit({ title: `第${i}条` }));
  const out = hitsForPrompt(many, 2);
  assert.match(out, /第0条/);
  assert.match(out, /第1条/);
  assert.doesNotMatch(out, /第2条/);
});

test("DeepSeek 结果：长摘要优先、站点名和日期带上；没标题 / 没摘要的扔掉；条数封顶", () => {
  const j = { results: [
    { title: "琴房开放时间", url: "https://example.com/a", snippet: "短", summary: "长摘要：周三开到九点。", site_name: "示例网", date: "2026-10-01T00:00:00Z", rerank_score: 2 },
    { title: "", url: "https://example.com/b", snippet: "没标题" },
    { title: "只有短摘要", url: "https://example.com/c", snippet: "短摘要。" },
    { title: "没摘要", url: "https://example.com/d" },
    { title: "第四条", url: "https://example.com/e", snippet: "多出来的。" },
  ] };
  const hits = mapDeepSeekResults(j, 3);
  assert.deepEqual(hits.map((h) => h.title), ["琴房开放时间", "只有短摘要"], "前 3 条里扔掉两条不合格的");
  assert.equal(hits[0].snippet, "长摘要：周三开到九点。");
  assert.equal(hits[0].site, "示例网");
  assert.equal(hits[0].date, "2026-10-01T00:00:00Z");
  assert.equal(hits[1].snippet, "短摘要。");
  assert.deepEqual(mapDeepSeekResults({}, 5), [], "没有 results 就是没有");
  assert.deepEqual(mapDeepSeekResults(null, 5), []);
});
