import assert from "node:assert/strict";
import { test } from "node:test";
import { FAR_VOICE_RMS, OWNER_THRESHOLD, SHORT_FOLLOW_FLOOR, WAKE_NAME_SIM, provesOthersPresent } from "./conn/voiceIn";
import { segPeakRms } from "./heardText";
import {
  CLIP_RATIO, ENROLL_MIN_SAMPLES, SHOUT_PEAK_RMS, analyzeVoiceQuality, othersEvidenceUsable, qualityFlaws, strangerEnrollPolicy,
} from "./voiceQuality";

function voiceLike(seconds: number, amp: number, clipFrac = 0): Float32Array {
  const n = Math.round(16000 * seconds);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amp * Math.sin((2 * Math.PI * 220 * i) / 16000);
  const k = Math.round(n * clipFrac);
  for (let i = 0; i < k; i++) out[Math.floor((i * n) / Math.max(1, k))] = i % 2 ? -1 : 1;
  return out;
}
const q = (s: Float32Array) => analyzeVoiceQuality(s, segPeakRms(s), FAR_VOICE_RMS);

test("🔒 声纹铁律：认人门槛一个没动", () => {
  assert.equal(OWNER_THRESHOLD, 0.30);
  assert.equal(WAKE_NAME_SIM, 0.15);
  assert.equal(SHORT_FOLLOW_FLOOR, 0.12);
  assert.equal(FAR_VOICE_RMS, 0.04);
});

test("🎚 声学质检：正常近场 / 削顶喊麦 / 峰值过响 / 远场轻声 / 太短 各自分得开", () => {
  const normal = q(voiceLike(3, 0.15));
  assert.equal(normal.clipped, false);
  assert.equal(normal.farOrWeak, false);
  assert.equal(normal.tooShortForEnroll, false);
  assert.equal(qualityFlaws(normal), "");

  const clippedShout = q(voiceLike(3, 0.3, CLIP_RATIO * 2));
  assert.equal(clippedShout.clipped, true, "≥0.3% 采样削顶 → 喊麦失真");
  const loud = q(voiceLike(3, 0.7));
  assert.ok(loud.peakRms >= SHOUT_PEAK_RMS);
  assert.equal(loud.clipped, true);

  const far = q(voiceLike(3, 0.03));
  assert.equal(far.farOrWeak, true);
  assert.equal(far.clipped, false);

  const short = q(voiceLike(0.8, 0.15));
  assert.equal(short.tooShortForEnroll, true);
  assert.equal(q(new Float32Array(ENROLL_MIN_SAMPLES).fill(0.2)).tooShortForEnroll, false, "正好 1.2 秒够建档");
});

test("🎮 闸门 1：打游戏时自己喊麦失真不触发「多人在场」；远场轻声任何时候都不算；桌边正常说话照常算", () => {
  const shout = q(voiceLike(3, 0.3, CLIP_RATIO * 2));
  const ownerSimWhileShouting = 0.22;
  assert.equal(provesOthersPresent(ownerSimWhileShouting, Math.round(16000 * 3)), true, "老规则会被骗");
  assert.equal(othersEvidenceUsable(shout, true), false, "打游戏时：失真喊麦不当证据");
  assert.equal(othersEvidenceUsable(shout, false), true, "游戏外的大声长句照老规矩");
  assert.equal(othersEvidenceUsable(q(voiceLike(3, 0.03)), false), false, "远场轻声 / 混伴奏不当证据");
  assert.equal(othersEvidenceUsable(q(voiceLike(3, 0.12)), true), true, "真有人在桌边正常说话");
  assert.equal(othersEvidenceUsable(q(voiceLike(3, 0.12)), false), true);
});

test("🎮 闸门 2：打游戏没叫它 → 认不上也不新建某人、不追加声纹；叫了名字照常", () => {
  const normal = q(voiceLike(3, 0.15));
  assert.deepEqual(strangerEnrollPolicy(normal, { gameQuiet: true, calledPet: false }), { allowCreate: false, allowAppendVp: false, why: "游戏态" });
  assert.deepEqual(strangerEnrollPolicy(normal, { gameQuiet: true, calledPet: true }), { allowCreate: true, allowAppendVp: true, why: "" });
  assert.deepEqual(strangerEnrollPolicy(normal, { gameQuiet: false, calledPet: false }), { allowCreate: true, allowAppendVp: true, why: "" }, "游戏外正常近场旁人照常建档");
});

test("🎚 闸门 3：游戏外，失真 / 远场混音 / 太短的段也不建新人、不污染已有人的模板", () => {
  for (const [name, s] of [
    ["削顶喊麦", voiceLike(3, 0.3, CLIP_RATIO * 2)],
    ["远场混音", voiceLike(3, 0.03)],
    ["太短", voiceLike(0.8, 0.15)],
  ] as const) {
    const p = strangerEnrollPolicy(q(s), { gameQuiet: false, calledPet: false });
    assert.equal(p.allowCreate, false, name);
    assert.equal(p.allowAppendVp, false, name);
    assert.ok(p.why.length > 0, `${name} 要说出哪里不合格`);
  }
});
