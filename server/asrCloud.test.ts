import assert from "node:assert/strict";
import { test } from "node:test";
import { amplify, asrSettings, asrSettingsForTest, finalizeRoute, recognizeCloud, wavOf } from "./asrCloud";
import { setPrivacy } from "./privacy";

const KEY = "sk-test-0123456789abcdefWXYZ";
function withKey<T>(fn: () => T): T {
  const before = process.env.SILICONFLOW_API_KEY;
  process.env.SILICONFLOW_API_KEY = KEY;
  try { return fn(); } finally { if (before === undefined) delete process.env.SILICONFLOW_API_KEY; else process.env.SILICONFLOW_API_KEY = before; }
}

test("☁️ 放大：小声拉到 RMS 0.1、封顶 12 倍、不削顶；本来够大就不动", () => {
  const quiet = new Float32Array(1600).map((_, i) => 0.005 * Math.sin(i / 3));
  const a = amplify(quiet);
  const rms = (x: Float32Array) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);
  assert.ok(Math.abs(rms(a) / rms(quiet) - 12) < 0.01, "太小声 → 顶到 12 倍");
  const spiky = new Float32Array(1600); spiky[5] = 0.5; spiky[6] = -0.4;
  assert.ok(Math.max(...amplify(spiky).map(Math.abs)) <= 0.98 + 1e-6, "有尖峰就不能放到削顶（Float32 存 0.98 会多出一点点）");
  const loud = new Float32Array(1600).fill(0.3);
  assert.equal(amplify(loud), loud, "够大的原样返回");
});

test("☁️ WAV：16k 单声道 16 位的头，数据长度对得上", () => {
  const b = wavOf(new Float32Array([0, 0.5, -0.5, 1]));
  assert.equal(b.toString("ascii", 0, 4), "RIFF");
  assert.equal(b.toString("ascii", 8, 12), "WAVE");
  assert.equal(b.readUInt32LE(24), 16000);
  assert.equal(b.readUInt16LE(22), 1);
  assert.equal(b.readUInt32LE(40), 8);
  assert.equal(b.readInt16LE(44 + 6), 32767);
});

test("☁️ 走哪：默认本机；选了云端还要有 key、隐私模式没开", () => {
  const was = asrSettings();
  try {
    asrSettingsForTest({ finalize: "local" });
    assert.equal(withKey(() => finalizeRoute().mode), "local");
    asrSettingsForTest({ finalize: "cloud" });
    assert.equal(withKey(() => finalizeRoute().mode), "cloud");
    const before = process.env.SILICONFLOW_API_KEY; delete process.env.SILICONFLOW_API_KEY;
    assert.match(finalizeRoute().why, /没配硅基/);
    if (before !== undefined) process.env.SILICONFLOW_API_KEY = before;
    setPrivacy(true);
    assert.deepEqual(withKey(() => finalizeRoute()), { mode: "local", why: "隐私模式开着，只用本机" });
  } finally { setPrivacy(false); asrSettingsForTest(was); }
});

test("☁️ 云端认一句：成功给文字；出错 / 没 key 给 null（调用方退回本机或流式）", async () => {
  const ok = (async () => new Response(JSON.stringify({ text: " 帮我看下这个 " }), { status: 200 })) as typeof fetch;
  const bad = (async () => new Response("{}", { status: 500 })) as typeof fetch;
  const boom = (async () => { throw new Error("网断了"); }) as typeof fetch;
  const s = new Float32Array(16000).fill(0.05);
  const before = process.env.SILICONFLOW_API_KEY;
  process.env.SILICONFLOW_API_KEY = KEY;
  try {
    assert.equal(await recognizeCloud(s, 1000, ok), "帮我看下这个");
    assert.equal(await recognizeCloud(s, 1000, bad), null);
    assert.equal(await recognizeCloud(s, 1000, boom), null);
    delete process.env.SILICONFLOW_API_KEY;
    assert.equal(await recognizeCloud(s, 1000, ok), null);
  } finally { if (before === undefined) delete process.env.SILICONFLOW_API_KEY; else process.env.SILICONFLOW_API_KEY = before; }
});
