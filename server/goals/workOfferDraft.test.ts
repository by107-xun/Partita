import assert from "node:assert/strict";
import { test } from "node:test";
import { draftBrief, draftOfferFor, draftParts, isDraftTask } from "./workOffer";

test("✍️ 拟一句问人的话：提议带标记，点头那支认得出问谁问什么；普通提议不是", () => {
  const o = draftOfferFor("琴房管理员", "这周三几点开门");
  assert.equal(o.ask, "要我帮你拟一句问琴房管理员的话吗？");
  assert.ok(isDraftTask(o.task));
  assert.deepEqual(draftParts(o.task), { who: "琴房管理员", q: "这周三几点开门" });
  assert.equal(draftParts("上网查琴房开放时间，整理成文档"), null);
  assert.equal(isDraftTask("上网查琴房开放时间，整理成文档"), false);
});

test("✍️ 点头之后那段：现在就写、写明问谁问什么、只写不发、别编对方的回答", () => {
  const b = draftBrief({ who: "阿木", q: "周三排练改不改时间" }, "群里说周三可能换场地", ["阿木：同学；跟主人私聊 30 条"]);
  assert.match(b, /问「阿木」/);
  assert.match(b, /周三排练改不改时间/);
  assert.match(b, /群里说周三可能换场地/);
  assert.match(b, /阿木：同学/);
  assert.match(b, /只写不发/);
  assert.match(b, /别编对方会怎么回/);
  assert.doesNotMatch(draftBrief({ who: "阿木", q: "周三排练改不改时间" }, "", []), /关于阿木/, "认不出这人就不带那行");
});
