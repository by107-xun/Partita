import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { zipSync } from "fflate";
import { isShimejiPackFileNames, planShimejiPackMapping } from "../../shared/embodiment/shimejiImport";
import { importShimejiZipToDir } from "./spritePackImport";
import {
  _setVideoGenConfigPathForTest,
  buildAutoVideoSlotPrompt,
  generateVideoAndInstallSlot,
  getPublicVideoGenConfig,
  saveVideoGenConfig,
} from "../motionLearn/videoGenAutoSlot";

test("🐾 Shimeji 贴图包自动识别与一键解包落盘：映射编号帧与多变体且保底 default", async () => {
  const names = [
    "img/shime1.png",
    "img/shime2.png",
    "img/shime3.png",
    "img/shime5.png",
    "img/shime11.png",
    "img/shime32.png",
    "img/readme.txt",
  ];
  assert.equal(isShimejiPackFileNames(names), true);
  const plan = planShimejiPackMapping(names);
  assert.equal(plan.mapped.find((m) => m.originalName === "img/shime1.png")?.slotKey, "default");
  assert.equal(plan.mapped.find((m) => m.originalName === "img/shime2.png")?.slotKey, "walk");
  assert.equal(plan.mapped.find((m) => m.originalName === "img/shime3.png")?.variantIdx, 2);
  assert.equal(plan.mapped.find((m) => m.originalName === "img/shime11.png")?.slotKey, "sit");

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-shimeji-"));
  try {
    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const zipBytes = zipSync({
      "img/shime1.png": fakePng,
      "img/shime2.png": fakePng,
      "img/shime3.png": fakePng,
      "img/shime11.png": fakePng,
      "img/shime32.png": fakePng,
    });
    const res = await importShimejiZipToDir(Buffer.from(zipBytes), tmpDir, "像素猫");
    assert.equal(res.stateCount, 4);
    assert.equal(res.variantCount, 1);
    const manifest = JSON.parse(fs.readFileSync(path.join(tmpDir, res.id, "sprite.json"), "utf8"));
    assert.equal(manifest.states.default, "default.png");
    assert.equal(manifest.states.walk, "walk.png");
    assert.deepEqual(manifest.variants.walk, ["walk_2.png"]);
    assert.equal(manifest.states.sit, "sit.png");
    assert.equal(manifest.states.happy, "happy.png");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("🎬 生视频 API 自动生成并抠图入槽：配置脱敏、提交轮询、抠图转 WebP 与写入 sprite.json 闭环", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-vgen-"));
  const cfgFile = path.join(tmpDir, "video-gen-config.json");
  const avatarDir = path.join(tmpDir, "avatar1");
  fs.mkdirSync(avatarDir, { recursive: true });
  fs.writeFileSync(path.join(avatarDir, "default.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  fs.writeFileSync(path.join(avatarDir, "sprite.json"), JSON.stringify({ name: "测试形象", states: { default: "default.png" } }));

  _setVideoGenConfigPathForTest(cfgFile);
  try {
    const saved = saveVideoGenConfig({
      provider: "siliconflow",
      apiKey: "sk-test-video-1234567890",
      model: "Wan-AI/Wan2.1-I2V-14B-720P",
      chromaMode: "magenta",
    });
    assert.equal(saved.hasKey, true);
    assert.match(saved.keyPreview, /^sk-t…7890$/);
    assert.equal(getPublicVideoGenConfig().hasKey, true);

    const prompt = buildAutoVideoSlotPrompt({ slotKey: "wave", character: "银发少女", chromaMode: "magenta" });
    assert.match(prompt, /FF00FF|品红/);

    let pollCount = 0;
    const mockFetch: typeof fetch = (async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes("/submit")) {
        return new Response(JSON.stringify({ requestId: "req-vgen-01" }), { status: 200 });
      }
      if (u.includes("/status")) {
        pollCount++;
        if (pollCount === 1) return new Response(JSON.stringify({ status: "IN_PROGRESS" }), { status: 200 });
        return new Response(
          JSON.stringify({ status: "SUCCEED", results: { videos: [{ url: "https://mock.local/out.mp4" }] } }),
          { status: 200 },
        );
      }
      if (u === "https://mock.local/out.mp4") {
        return new Response(new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const fakeWebp = Buffer.from("RIFFxxxxWEBP");
    const result = await generateVideoAndInstallSlot(
      { avatarDir, slotKey: "wave", character: "银发少女" },
      {
        fetchFn: mockFetch,
        convertFn: async () => ({ data: fakeWebp, ext: ".webp", converted: true, chroma: "magenta" }),
        pollIntervalMs: 1,
        maxPollAttempts: 5,
      },
    );
    assert.equal(result.ok, true);
    assert.equal(result.fileName, "wave.webp");
    assert.equal(result.chroma, "magenta");
    assert.equal(pollCount, 2);

    const updated = JSON.parse(fs.readFileSync(path.join(avatarDir, "sprite.json"), "utf8"));
    assert.equal(updated.states.wave, "wave.webp");
    assert.equal(fs.existsSync(path.join(avatarDir, "wave.webp")), true);
  } finally {
    _setVideoGenConfigPathForTest(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
