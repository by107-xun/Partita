import assert from "node:assert/strict";
import { test } from "node:test";
import sharp from "sharp";
import { setPrivacy } from "../privacy";
import { classifyTextDenseFrame, formatLocalOcrHint, runLocalOcr } from "./localOcr";

test("🔤⚡ 本机离线 CPU OCR（RapidOCR / WinRT）：文字密集判定、提示块格式化、隐私闸与实图离线识别", async () => {
  const rich = classifyTextDenseFrame({
    ok: true,
    engine: "rapidocr",
    text: "周三上午09:55 统计分析实务 教B203\n提交截止时间：周五下午17:00前提交实验报告\n备注：请附原始数据表格与分析代码截图",
    lines: [
      { text: "周三上午09:55 统计分析实务 教B203", score: 0.94 },
      { text: "提交截止时间：周五下午17:00前提交实验报告", score: 0.92 },
      { text: "备注：请附原始数据表格与分析代码截图", score: 0.91 },
    ],
    avgScore: 0.923,
    charCount: 65,
    elapsedMs: 120,
  });
  assert.equal(rich.textDense, true);
  assert.equal(rich.canSkipVlmForTextOnly, true);

  const sparse = classifyTextDenseFrame({
    ok: true,
    engine: "rapidocr",
    text: "OK",
    lines: [{ text: "OK", score: 0.9 }],
    avgScore: 0.9,
    charCount: 2,
    elapsedMs: 80,
  });
  assert.equal(sparse.textDense, false);
  assert.equal(sparse.canSkipVlmForTextOnly, false);

  const hint = formatLocalOcrHint({
    ok: true,
    engine: "rapidocr",
    text: "Partita Schedule 2026",
    lines: [{ text: "Partita Schedule 2026", score: 0.95 }],
    avgScore: 0.95,
    charCount: 21,
    elapsedMs: 90,
  });
  assert.match(hint, /本机离线 OCR 逐字提取（rapidocr/);
  assert.match(hint, /Partita Schedule 2026/);

  const svg = Buffer.from(
    `<svg width="520" height="140" xmlns="http://www.w3.org/2000/svg">`
    + `<rect width="520" height="140" fill="#ffffff"/>`
    + `<text x="28" y="64" font-family="Arial, sans-serif" font-size="36" fill="#111111">PARTITA OCR 2026</text>`
    + `<text x="28" y="114" font-family="Arial, sans-serif" font-size="28" fill="#111111">MEETING ROOM B304 14:30</text>`
    + `</svg>`,
  );
  const pngBuf = await sharp(svg).png().toBuffer();

  setPrivacy(true);
  try {
    const blocked = await runLocalOcr(pngBuf);
    assert.equal(blocked.ok, false);
    assert.equal(blocked.error, "privacy_on");
  } finally {
    setPrivacy(false);
  }

  const res = await runLocalOcr(pngBuf, { timeoutMs: 12_000 });
  assert.equal(res.ok, true, `local OCR should succeed, got error=${res.error}`);
  assert.ok(res.engine === "rapidocr" || res.engine === "winrt");
  assert.match(res.text.toUpperCase(), /PARTITA|2026|B304|14:30/);
});
