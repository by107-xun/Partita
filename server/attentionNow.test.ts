import assert from "node:assert/strict";
import { test } from "node:test";
import { ATTENTION_FRESH_MS, attentionNow, freshFocus } from "./state/attentionNow";

test("🎯 专注深度：新鲜才给；关了开关就不给（消费方照老规矩）", () => {
  const old = process.env.PARTITA_ATTENTION_IDLE;
  const saved = { ...attentionNow };
  try {
    Object.assign(attentionNow, { ownerFocus: 0.8, signature: "x", at: 10_000 });
    delete process.env.PARTITA_ATTENTION_IDLE;
    assert.equal(freshFocus(10_000 + 30_000), 0.8);
    assert.equal(freshFocus(10_000 + ATTENTION_FRESH_MS + 1), undefined, "影子停了（桌宠断开）就别拿旧值");
    process.env.PARTITA_ATTENTION_IDLE = "0";
    assert.equal(freshFocus(10_000 + 30_000), 0.8, "只关待机小动作：眼神姿态还要用，照给（待机闸自己看自己的开关）");
    process.env.PARTITA_ATTENTION_GAZE = "0";
    assert.equal(freshFocus(10_000 + 30_000), undefined, "两个都关了才不给");
    delete process.env.PARTITA_ATTENTION_GAZE;
    Object.assign(attentionNow, { at: 0 });
    delete process.env.PARTITA_ATTENTION_IDLE;
    assert.equal(freshFocus(5_000), undefined, "从没算过");
  } finally {
    Object.assign(attentionNow, saved);
    if (old === undefined) delete process.env.PARTITA_ATTENTION_IDLE; else process.env.PARTITA_ATTENTION_IDLE = old;
  }
});

test("🎯 主动开口要不要忍：专注过线、新鲜、开着才忍；说话单独一个开关", async () => {
  const { holdSpeechForFocus } = await import("./state/attentionNow");
  const old = process.env.PARTITA_ATTENTION_SPEECH;
  const saved = { ...attentionNow };
  try {
    delete process.env.PARTITA_ATTENTION_SPEECH;
    Object.assign(attentionNow, { ownerFocus: 0.8, at: 10_000 });
    assert.equal(holdSpeechForFocus(20_000), true);
    Object.assign(attentionNow, { ownerFocus: 0.45 });
    assert.equal(holdSpeechForFocus(20_000), false, "刷网页那种深度照常说");
    Object.assign(attentionNow, { ownerFocus: 0.8 });
    assert.equal(holdSpeechForFocus(10_000 + ATTENTION_FRESH_MS + 1), false, "影子停了就别拿旧值压着它");
    process.env.PARTITA_ATTENTION_SPEECH = "0";
    assert.equal(holdSpeechForFocus(20_000), false, "开关关了");
  } finally {
    Object.assign(attentionNow, saved);
    if (old === undefined) delete process.env.PARTITA_ATTENTION_SPEECH; else process.env.PARTITA_ATTENTION_SPEECH = old;
  }
});

test("★ 顺序：到点的待办提醒在专注那道闸【之前】（照常响），追问和闲聊在它【之后】（被管住）", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("./conn/proactive.ts", import.meta.url), "utf8");
  const due = src.indexOf("fireDueTodo()) return;");
  const gate = src.indexOf("if (holdSpeechForFocus()) {");
  const followUp = src.indexOf("const pf = rhythm.pendingFollowUp;");
  const meetingFloor = src.indexOf("if ((heardNow && heardBusy(heardNow)) || meetingSoundingNow())");
  assert.ok(meetingFloor > 0 && due > meetingFloor, "开会不出声是底线，在最上面");
  assert.ok(gate > due, "到点的待办照常 —— 主人 2026-10-02 定的");
  assert.ok(followUp > gate, "追问 / 闲聊要被这道闸管住");
});

test("★ A2：消费方读的是【他的】专注，不是桌宠注意力的读数 —— 它的注意力满格（他刚开口），不等于他在专注", async () => {
  const { holdSpeechForFocus, focusForRenderer } = await import("./state/attentionNow");
  const saved = { ...attentionNow };
  try {
    Object.assign(attentionNow, { depth: 1, ownerFocus: 0.35, at: 10_000 });
    assert.equal(holdSpeechForFocus(20_000), false);
    assert.equal(freshFocus(20_000), 0.35);
    assert.equal(focusForRenderer(20_000), 0.35);
  } finally { Object.assign(attentionNow, saved); }
});
