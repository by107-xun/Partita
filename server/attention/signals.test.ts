import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type Presence, type PresenceSource,
  clearPresenceSources, hasPersonSource, isHomeTurf, presenceWords,
  readPresence, registerPresenceSource, setHomeTurf,
} from "./signals";

const NOW = 1_700_000_000_000;

const src = (name: string, scope: "device" | "person", presence: Presence | null): PresenceSource => ({
  name, scope,
  read: () => (presence ? { presence } : null),
});

function fresh() { clearPresenceSources(); setHomeTurf(true); }

test("一个来源都没有 → unknown，绝不是 idle", () => {
  fresh();
  const v = readPresence(NOW);
  assert.equal(v.presence, "unknown");
  assert.equal(v.scope, "none");
});

test("★ 默认是主场 —— 今天的行为一个字不变", () => {
  fresh();
  assert.equal(isHomeTurf(), true, "默认必须是 true，否则单机装的行为会被改掉");
  registerPresenceSource(src("键鼠", "device", "idle"));
  assert.equal(readPresence(NOW).presence, "idle", "主场上，键鼠说没动静就是没动静");
});

test("★★★ 非主场 + 只有 device 来源 → 降级成 unknown（主人在公司那个场景）", () => {
  fresh();
  setHomeTurf(false);
  registerPresenceSource(src("键鼠", "device", "idle"));
  const v = readPresence(NOW);
  assert.equal(v.presence, "unknown", "绝不能说他没在做事");
  assert.match(v.why, /非主场/);
  assert.equal(v.source, "键鼠", "降级了也要留着是谁说的，便于排查");
});

test("★★ 非主场时 active 也一样降级 —— 那台机器上有人动，不等于【主人】在动", () => {
  fresh();
  setHomeTurf(false);
  registerPresenceSource(src("键鼠", "device", "active"));
  assert.equal(readPresence(NOW).presence, "unknown");
});

test("★ person 级来源任何时候都算数，压过 device", () => {
  fresh();
  setHomeTurf(false);
  registerPresenceSource(src("键鼠", "device", "idle"));
  registerPresenceSource(src("眼镜", "person", "active"));
  const v = readPresence(NOW);
  assert.equal(v.presence, "active");
  assert.equal(v.source, "眼镜");
  assert.equal(v.scope, "person");
});

test("person 级说不准 → 往下问 device（主场时）", () => {
  fresh();
  registerPresenceSource(src("键鼠", "device", "active"));
  registerPresenceSource(src("手机", "person", null));
  const v = readPresence(NOW);
  assert.equal(v.presence, "active");
  assert.equal(v.source, "键鼠");
});

test("★ 后登记的先问 —— 以后接的更具体的来源要能压过早先的粗来源", () => {
  fresh();
  registerPresenceSource(src("粗来源", "person", "idle"));
  registerPresenceSource(src("手环", "person", "active"));
  assert.equal(readPresence(NOW).source, "手环");
});

test("★★ 某个来源抛异常，不许把判断带崩 —— 跳过它问下一个", () => {
  fresh();
  registerPresenceSource(src("好的", "device", "active"));
  registerPresenceSource({ name: "坏的", scope: "device", read() { throw new Error("设备掉线"); } });
  const v = readPresence(NOW);
  assert.equal(v.presence, "active");
  assert.equal(v.source, "好的");
});

test("撤登记之后就不再被问到", () => {
  fresh();
  const off = registerPresenceSource(src("眼镜", "person", "active"));
  assert.equal(hasPersonSource(), true);
  off();
  assert.equal(hasPersonSource(), false);
  assert.equal(readPresence(NOW).presence, "unknown");
});

test("日志用词：unknown 要说清楚【为什么】不知道", () => {
  fresh();
  setHomeTurf(false);
  registerPresenceSource(src("键鼠", "device", "idle"));
  assert.match(presenceWords(readPresence(NOW)), /不知道他在不在.*非主场/);
  fresh();
  assert.match(presenceWords(readPresence(NOW)), /一个来源都没登记/);
});

test("★ 「没登记」和「登记了但说不准」必须分得开 —— 排查时这两种天差地别", () => {
  fresh();
  assert.match(readPresence(NOW).why, /一个来源都没登记/, "接线漏了");
  registerPresenceSource({ name: "键鼠", scope: "device", read: () => null });
  const v = readPresence(NOW);
  assert.equal(v.presence, "unknown");
  assert.match(v.why, /登记了 1 个来源（键鼠）/, "接线是好的，只是这会儿没数据");
});
