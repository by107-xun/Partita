import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeRest, registerRestSource, restWords, silenceOpener } from "./restWindow";

const T0 = Date.parse("2026-09-10T15:16:00Z");
const T1 = Date.parse("2026-09-11T01:38:00Z");

test("★★ 一个来源都没有 → unknown：只说有一阵没说话，不算成他没理它（主人 2026-12-01）", () => {
  const rest = judgeRest(T0, T1);
  assert.deepEqual(rest, { verdict: "unknown", source: "none" });
  for (const envActive of [true, false]) {
    const line = silenceOpener({ silentMin: 30, envActive, rest });
    assert.match(line, /30 分钟没说话/);
    assert.match(line, /不欠你回应/);
    assert.doesNotMatch(line, /没理你了|没搭理你了|没空理你/, "沉默不许说成冷落");
  }
  assert.match(silenceOpener({ silentMin: 30, envActive: true, rest }), /醒着、没走开/, "人在电脑前那条照样要拦住「睡了/走了」的猜测");
  assert.equal(restWords(rest), "不知道是不是在休息");
});

test("★★ 手环一类的来源接进来、判出是休息 → 开口别说他冷落你", () => {
  const off = registerRestSource({
    name: "手环",
    judge: () => ({ verdict: "rest", source: "手环", note: "01:10–08:40 在睡觉" }),
  });
  try {
    const rest = judgeRest(T0, T1);
    assert.equal(rest.verdict, "rest");
    const line = silenceOpener({ silentMin: 622, envActive: true, rest });
    assert.match(line, /多半是在休息/);
    assert.match(line, /01:10–08:40 在睡觉/, "依据要带上");
    assert.doesNotMatch(line, /没搭理你了|顾着忙没空理你/, "休息不是冷落");
    assert.equal(restWords(rest), "多半在休息（手环）");
  } finally { off(); }
});

test("★ 拿不准的交给下一个；坏掉的来源不许把开口带崩；后登记的先问", () => {
  const offs = [
    registerRestSource({ name: "粗的", judge: () => ({ verdict: "awake", source: "粗的" }) }),
    registerRestSource({ name: "坏的", judge: () => { throw new Error("设备没连上"); } }),
    registerRestSource({ name: "说不准的", judge: () => null }),
  ];
  try {
    const rest = judgeRest(T0, T1);
    assert.equal(rest.verdict, "awake");
    assert.equal(rest.source, "粗的");
  } finally { offs.forEach((off) => off()); }
});

test("撤掉之后就不再问它", () => {
  const off = registerRestSource({ name: "临时", judge: () => ({ verdict: "rest", source: "临时" }) });
  off();
  assert.equal(judgeRest(T0, T1).verdict, "unknown");
});

test("时间段不对（结束不晚于开始）→ unknown，谁都不问", () => {
  let asked = false;
  const off = registerRestSource({ name: "x", judge: () => { asked = true; return { verdict: "rest", source: "x" }; } });
  try {
    assert.equal(judgeRest(T1, T0).verdict, "unknown");
    assert.equal(asked, false);
  } finally { off(); }
});

test("🫶 主动开口的口气底线：不讨回应、不追差事、不为接话而问（主人 2026-12-01）", async () => {
  const { NO_BURDEN_RULES } = await import("./proactiveTone");
  for (const must of ["不说他没理你", "等你回我", "不追问他的差事办没办", "派给你", "能不问就不问", "不许为了把话聊下去而问"]) {
    assert.ok(NO_BURDEN_RULES.includes(must), `底线里得有「${must}」`);
  }
});
