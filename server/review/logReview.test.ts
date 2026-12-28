import assert from "node:assert/strict";
import { attentionStats } from "./attentionStats";
import { test } from "node:test";
import { linesOf, reviewLogs, withinDays } from "./logReview";

const LOG = [
  "[09:00:01] [提议·事情里来的] 从「微信·阿木」想到一件：要我帮你查下琴房开放时间吗？（点头后做：上网查…｜凭：—）",
  "[09:00:02] [提议] 为「准备读书会」提议：要我把书单整理一下吗？（点头后做：整理书单）",
  "[09:01:00] [提议·事情里来的] 「要我帮你查下琴房钥匙在谁那吗？」要的信息在别人手里（只有管理员知道（线下））→ 改成提议：要我帮你拟一句问管理员的话吗？",
  "[09:02:00] [提议] 不提「要我查下小周几点到吗？」：没判出它拿不拿得到，宁可不提",
  "[09:03:00] [提议] 主人点头了 → 拟一句问「管理员」的话（回话里写，不发）",
  "[09:04:00] [搜索] \"琴房 开放时间\" → 3 条（DeepSeek）",
  "[09:04:01] [搜索] \"冷门词\" DeepSeek 没结果 → 问博查",
  "[09:04:02] [搜索] \"冷门词\" → 0 条（博查）",
  "[09:04:03] [搜索] \"某软件 是什么软件\" → 2 条",
  "[09:05:00] [对象闸] 判 YES「帮我看下这个」",
  "[09:05:01] [对象闸] 判 NO「哎这关怎么过」（他在打游戏：某游戏）",
  "[09:05:02] [对象闸·媒体] 判断器说在跟它说，但他在看视频：某视频 → 改成不接",
  "[09:05:03] [对象闸] 不是在跟我说 → 不接话： 哎这关怎么过",
  "[09:06:00] [干活] 开始任务「整理书单」（dsh，…）",
  "[09:07:00] [干活] 结果判定：「整理书单」→ 办成了｜它明确说办好了",
  "[09:08:00] [干活] 结果判定：「找琴谱」→ 没办成（asked_back）｜反问了",
  "这一行是上一行的续行，没有时间，丢掉",
].join("\r\n");

test("🔍 巡检：各类日志行都认得出来", () => {
  const lines = linesOf(LOG, "2026-10-19");
  assert.equal(lines.length, 16, "续行不算");
  const r = reviewLogs(lines);
  assert.equal(r.offers.offered.length, 2);
  assert.match(r.offers.drafted[0], /琴房钥匙在谁那.*→ 要我帮你拟一句问管理员的话吗？/);
  assert.match(r.offers.dropped[0], /小周几点到/);
  assert.deepEqual(r.offers.draftYes.map((x) => x.split(" ").pop()), ["管理员"]);
  assert.deepEqual([r.search.deepseek, r.search.bocha, r.search.old, r.search.fallback], [1, 1, 1, 1]);
  assert.equal(r.search.empty.length, 1, "博查也 0 条的那次");
  assert.deepEqual([r.addressed.yes, r.addressed.no, r.addressed.wait, r.addressed.mediaFlip], [1, 1, 0, 1]);
  assert.match(r.addressed.dropped[0], /哎这关怎么过（不是在跟我说）/);
  assert.deepEqual([r.work.started, r.work.done], [1, 1]);
  assert.match(r.work.notDone[0], /找琴谱 → 没办成（asked_back）/);
});

test("🔍 最近 n 天：含今天，往前数 n 天", () => {
  assert.ok(withinDays("2026-10-19", "2026-10-19", 1));
  assert.ok(withinDays("2026-10-17", "2026-10-19", 3));
  assert.ok(!withinDays("2026-10-16", "2026-10-19", 3));
  assert.ok(!withinDays("2026-10-20", "2026-10-19", 3), "明天的不算");
  assert.ok(!withinDays("坏日期", "2026-10-19", 3));
});

test("🎯 注意力统计：只数类别和分数，候选里的原话不出来", () => {
  const line = (inc: string, cand: string, sw: string) => `[注意力·影子] 在位 ${inc}｜候选 ${cand}｜${sw}｜原因`;
  const s = attentionStats([
    line("（无）", "GOAL/pet-curious/某句私事=0.16(base 0.00)", "换→ GOAL/pet-curious/某句私事"),
    line("pet-curious/某句私事 0.16→0.27", "EVENT/user/spoke=0.50(base 0.40 习惯-0.20)", "留  （不换）"),
    line("pet-curious/某句私事 0.27→0.20", "EVENT/user/spoke=0.60(base 0.40 IOR-0.10)", "换→ EVENT/user/spoke"),
    line("user/spoke 0.60→0.50", "（无）", "留  （不换）"),
    "[注意力] 别的日志",
  ]);
  assert.equal(s.beats, 4);
  assert.equal(s.switches, 2);
  assert.deepEqual(s.holders, { 无: 1, "pet-curious": 2, user: 1 });
  assert.equal(s.medianStay, 2);
  assert.equal(s.habituatedPct, 33);
  assert.equal(s.iorPct, 33);
  assert.ok(!JSON.stringify(s).includes("某句私事"));
  assert.equal(attentionStats([]).beats, 0);
});
