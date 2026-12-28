import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ConversationFloor, MUST_WAIT_CAP_MS, OPTIONAL_WAIT_CAP_MS, QUIET_MS,
} from "./floor";

function spy(key: string, policy: "must" | "optional") {
  const said: string[] = [];
  return {
    said,
    req: {
      key, policy,
      say: () => said.push("说了"),
      fallback: () => said.push("降级"),
    },
  };
}

test("地板空着且静够了才开口——话音刚落就抢，听着像抢话", () => {
  const f = new ConversationFloor();
  const s = spy("报告", "must");
  f.setHolder("owner", 0);
  f.request(s.req, 0);

  f.tick(500);
  assert.deepEqual(s.said, [], "主人还在说，别插");

  f.setHolder("idle", 1000);
  f.tick(1000 + QUIET_MS - 1);
  assert.deepEqual(s.said, [], "刚停下就抢＝抢话");

  f.tick(1000 + QUIET_MS);
  assert.deepEqual(s.said, ["说了"]);
  assert.equal(f.waitingCount, 0, "说完要出队，别重复说");
});

test("桌宠自己还在说的时候也不能插自己的话", () => {
  const f = new ConversationFloor();
  const s = spy("报告", "must");
  f.setHolder("pet", 0);
  f.request(s.req, 0);
  f.tick(10000);
  assert.deepEqual(s.said, [], "上一句还没播完就倒下一句，会叠在一起");
});

test("★ 汇报是「等」，闲聊是「算了」——这是这个模块存在的理由", () => {
  const f = new ConversationFloor();
  const must = spy("报告", "must");
  const opt = spy("搭话", "optional");
  f.setHolder("owner", 0);
  f.request(must.req, 0);
  f.request(opt.req, 0);

  f.tick(OPTIONAL_WAIT_CAP_MS + 1);
  assert.deepEqual(opt.said, [], "闲聊超时＝作罢，不该降级也不该硬说");
  assert.deepEqual(must.said, [], "汇报还在等");
  assert.equal(f.waitingCount, 1);

  f.setHolder("idle", OPTIONAL_WAIT_CAP_MS + 1);
  f.tick(OPTIONAL_WAIT_CAP_MS + 1 + QUIET_MS);
  assert.deepEqual(must.said, ["说了"], "你交代的事办完了，不能吞");
});

test("★ 等过头要降级成静默通知——十分钟前的旧事突然蹦出来比不说更怪", () => {
  const f = new ConversationFloor();
  const s = spy("报告", "must");
  f.setHolder("owner", 0);
  f.request(s.req, 0);

  f.tick(MUST_WAIT_CAP_MS - 1);
  assert.deepEqual(s.said, []);

  f.tick(MUST_WAIT_CAP_MS);
  assert.deepEqual(s.said, ["降级"], "该走静默通知，不是硬插一句");
  assert.equal(f.waitingCount, 0);

  f.setHolder("idle", MUST_WAIT_CAP_MS);
  f.tick(MUST_WAIT_CAP_MS + QUIET_MS + 1);
  assert.deepEqual(s.said, ["降级"]);
});

test("没给降级出口的 must，超时就丢掉，不硬插", () => {
  const f = new ConversationFloor();
  const said: string[] = [];
  f.setHolder("owner", 0);
  f.request({ key: "x", policy: "must", say: () => said.push("说了") }, 0);
  f.tick(MUST_WAIT_CAP_MS + 1);
  assert.deepEqual(said, []);
  assert.equal(f.waitingCount, 0);
});

test("一次只放一个——连着倒两条像机器在念清单", () => {
  const f = new ConversationFloor();
  const a = spy("甲", "must");
  const b = spy("乙", "must");
  f.setHolder("idle", 0);
  f.request(a.req, 0);
  f.request(b.req, 0);

  f.tick(QUIET_MS);
  assert.deepEqual([a.said, b.said], [["说了"], []]);
  assert.equal(f.waitingCount, 1, "第二条还排着");
});

test("同一件事重复排队只留一份，而且不刷新它已经等了多久", () => {
  const f = new ConversationFloor();
  const s = spy("报告", "must");
  f.setHolder("owner", 0);
  f.request(s.req, 0);
  f.request(s.req, MUST_WAIT_CAP_MS - 10);
  assert.equal(f.waitingCount, 1);
  f.tick(MUST_WAIT_CAP_MS);
  assert.deepEqual(s.said, ["降级"]);
});

test("主人开口就把闲聊清掉，汇报留着", () => {
  const f = new ConversationFloor();
  const must = spy("报告", "must");
  const opt = spy("搭话", "optional");
  f.setHolder("idle", 0);
  f.request(must.req, 0);
  f.request(opt.req, 0);

  f.dropOptional();
  assert.equal(f.waitingCount, 1, "他一开口，闲聊那句就没必要了");
  f.tick(QUIET_MS);
  assert.deepEqual(must.said, ["说了"]);
  assert.deepEqual(opt.said, []);
});

test("同一个状态重复设，不该把静默期往后推", () => {
  const f = new ConversationFloor();
  const s = spy("报告", "must");
  f.setHolder("idle", 0);
  f.request(s.req, 0);
  for (let t = 0; t < QUIET_MS; t += 100) f.setHolder("idle", t);
  f.tick(QUIET_MS);
  assert.deepEqual(s.said, ["说了"]);
});

test("没人排队时 tick 什么都不做", () => {
  const f = new ConversationFloor();
  f.setHolder("idle", 0);
  f.tick(999999);
  assert.equal(f.waitingCount, 0);
  assert.equal(f.current, "idle");
});
