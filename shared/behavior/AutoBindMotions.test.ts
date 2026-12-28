import assert from "node:assert/strict";
import { test } from "node:test";
import { AUTO_BIND_RULES, planAutoBind, scoreOf, type AutoBindCandidate } from "./AutoBindMotions";
import { SEMANTIC_ACTIONS, type SemanticAction } from "./SemanticAction";

function clip(label: string, hash = label.replace(/\W/g, "").slice(0, 12).padEnd(12, "0")): AutoBindCandidate {
  return { name: `fbx:${hash}:0`, label };
}

function bind(candidates: AutoBindCandidate[], bound: SemanticAction[] = []) {
  return planAutoBind(candidates, new Set(bound));
}

test("every semantic action has an auto-bind rule", () => {
  const covered = new Set(AUTO_BIND_RULES.map((rule) => rule.semantic));
  for (const semantic of SEMANTIC_ACTIONS) assert.ok(covered.has(semantic), `${semantic} 没有自动绑定规则`);
});

test("keyword matching reads the real file name, not the content hash", () => {
  const hashOnly = { name: "fbx:5add1e0b5add:0" };
  const idleRule = AUTO_BIND_RULES.find((rule) => rule.semantic === "sad")!;
  assert.equal(scoreOf(hashOnly, idleRule).score, 0, "不该从哈希里读出 sad");
  assert.ok(scoreOf(clip("sad.fbx"), idleRule).score > 0);

  assert.ok(scoreOf({ name: "Idle" }, AUTO_BIND_RULES.find((r) => r.semantic === "idle")!).score > 0);
});

test("the more specific keyword wins instead of whichever rule is listed first", () => {
  const waveHello = clip("AI-waveHello.vrma");
  const plan = bind([waveHello]);
  const greet = plan.find((item) => item.semantic === "greet");
  assert.equal(greet?.resource, waveHello.name);
  assert.equal(greet?.matched.toLowerCase(), "hello");
});

test("with only a few clips the leftovers share instead of staying empty", () => {
  const plan = bind([clip("AI-waveHello.vrma")]);
  const greet = plan.find((item) => item.semantic === "greet")!;
  const wave = plan.find((item) => item.semantic === "small_wave")!;
  assert.equal(greet.shared, false, "第一轮独占");
  assert.equal(wave.shared, true, "第二轮复用同一条，好过整行空着");
  assert.equal(wave.resource, greet.resource);
});

test("with a full library each semantic gets its own clip", () => {
  const plan = bind([clip("greeting.fbx"), clip("wave.fbx"), clip("nodding.fbx"), clip("idle.fbx")]);
  const shared = plan.filter((item) => item.shared);
  assert.equal(shared.length, 0, "素材够用时不该出现复用");
  assert.equal(new Set(plan.map((item) => item.resource)).size, plan.length, "一条素材只配一个语义");
});

test("semantics the user already bound are never touched", () => {
  const plan = bind([clip("greeting.fbx"), clip("idle.fbx")], ["greet"]);
  assert.equal(plan.some((item) => item.semantic === "greet"), false);
  assert.ok(plan.some((item) => item.semantic === "idle"));
});

test("typing-touch is not mistaken for being patted on the head", () => {
  const plan = bind([clip("typing-touch.fbx")]);
  assert.equal(plan.some((item) => item.semantic === "touch_reaction"), false);
  assert.ok(bind([clip("head_pat.fbx")]).some((item) => item.semantic === "touch_reaction"));
});

test("goodbye is not treated as a greeting", () => {
  assert.equal(bind([clip("Goodbye.vrma")]).some((item) => item.semantic === "greet"), false);
});

test("planning is deterministic for the same library", () => {
  const library = [clip("idle.fbx"), clip("greeting.fbx"), clip("AI-idle_variant_2.vmd"), clip("nodding.fbx")];
  const first = JSON.stringify(bind(library));
  const second = JSON.stringify(bind([...library].reverse()));
  assert.equal(first, second, "同一个库无论列表顺序如何，结果都该一致");
});

test("idle binds every matching clip so the rotation has something to rotate among", () => {
  const idles = [clip("idle.fbx"), clip("idle-stretch.fbx"), clip("AI-stand_sway_1.vrma")];
  const plan = bind(idles);
  const bound = plan.filter((item) => item.semantic === "idle").map((item) => item.resource);
  assert.equal(bound.length, idles.length, "全部待机素材都该绑上");
  assert.deepEqual([...bound].sort(), idles.map((c) => c.name).sort());
});

test("topping up idle variants does not block on it already being bound", () => {
  const plan = bind([clip("idle.fbx"), clip("idle-stretch.fbx")], ["idle"]);
  assert.ok(plan.some((item) => item.semantic === "idle"), "待机已绑也要能继续补变体");

  assert.equal(bind([clip("greeting.fbx")], ["greet"]).some((item) => item.semantic === "greet"), false);
});

test("idle clips can still serve another semantic at the same time", () => {
  const plan = bind([clip("idle-happy.fbx")]);
  assert.ok(plan.some((item) => item.semantic === "idle"));
  assert.ok(plan.some((item) => item.semantic === "happy"));
});
