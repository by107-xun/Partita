import assert from "node:assert/strict";
import { test } from "node:test";
import { type OfferWorth, isDeepResearchTask, judgeOfferWorth, offerWorthUser, parseOfferWorth, queryFromAsk, routeOffer } from "./offerWorth";
import { worthKeeping } from "./prepared";

test("🙋 三选一：认得出的才算，乱回的算判不出来", () => {
  assert.equal(parseOfferWorth('{"do":"ask"}'), "ask");
  assert.equal(parseOfferWorth('好的 {"do":"quick"} 以上'), "quick");
  assert.equal(parseOfferWorth('{"do":"skip"}'), "skip");
  assert.equal(parseOfferWorth('{"do":"maybe"}'), null);
  assert.equal(parseOfferWorth("不是 JSON"), null);
});

test("🙋 只有 ask 才打扰他；快查转去后台查；判不出来不问", () => {
  assert.deepEqual(routeOffer("ask", null, "要我把那份表找出来吗？"), { do: "ask" });
  assert.deepEqual(routeOffer("quick", "某规范第三条", "要我查吗？"), { do: "search", q: "某规范第三条" });
  assert.deepEqual(routeOffer("quick", null, "要我帮你查一下某规范的条款吗？"), { do: "search", q: "某规范的条款" });
  assert.deepEqual(routeOffer("quick", null, "要我查吗？"), { do: "drop" }, "说不出查什么就不查");
  assert.deepEqual(routeOffer("skip", "x", "要我查吗？"), { do: "drop" });
  assert.deepEqual(routeOffer(null, "x", "要我查吗？"), { do: "drop" });
});

test("🙋 问的话变搜索词：去掉客气话", () => {
  assert.equal(queryFromAsk("要我先帮你查下某部动画的开播时间吗？"), "某部动画的开播时间");
  assert.equal(queryFromAsk("某行业的新政策"), "某行业的新政策");
});

test("🙋 判的时候带上来源、问的话、要做的事和理由", async () => {
  let seen = "";
  const got: OfferWorth | null = await judgeOfferWorth(async (req) => { seen = req.user; return '{"do":"quick"}'; }, { ask: "要我查吗", task: "查一下", why: "他在问", from: "某群" });
  assert.equal(got, "quick");
  assert.equal(seen, offerWorthUser({ ask: "要我查吗", task: "查一下", why: "他在问", from: "某群" }));
  assert.match(seen, /某群[\s\S]*要我查吗[\s\S]*查一下[\s\S]*他在问/);
});

test("🙋 后台快查没查到就不挂出来；别人真问的没查到也留着", () => {
  assert.equal(worthKeeping("顺手查的", "没查到确定的答案。"), false);
  assert.equal(worthKeeping("顺手查的", "2008 年。"), true);
  assert.equal(worthKeeping("别人问你", "没查到确定的答案。"), true);
});

test("🔬 深度文献/临床/数据检索活不被 quick 吞掉；普通单事实快查保持不误升格", () => {
  assert.equal(
    isDeepResearchTask(
      { ask: "要我帮你查某新药中国三期数据吗？", task: "检索某新药中国人群三期临床疗效数据", why: "有人等他" },
      "麻烦你检索一下中国人群某新药三期临床的疗效数据",
    ),
    true,
  );
  assert.equal(
    isDeepResearchTask(
      { ask: "要我帮你做文献检索并整理安全性对比表吗？", task: "文献检索并汇总对比指标", why: "他自己要" },
    ),
    true,
  );
  assert.equal(
    isDeepResearchTask(
      { ask: "要我先帮你查下某部动画的开播时间吗？", task: "查某部动画什么时候开播", why: "顺口提到" },
    ),
    false,
  );
  assert.equal(
    isDeepResearchTask(
      { ask: "要我查下某规范第三条原文吗？", task: "查某规范第三条", why: "随口问一句" },
    ),
    false,
  );
});
