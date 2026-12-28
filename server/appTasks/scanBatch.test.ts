import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import type { BrainToPhone } from "../../shared/protocol";
import type { PhoneSession } from "../phone/session";
import { privacyOn, setPrivacy } from "../privacy";
import {
  _resetScanBatchForTest,
  deleteScanPage,
  finalizeScanBatch,
  handleScanPage,
  listScanBatchesView,
  looksLikeScanMaterialCommand,
  startScanBatch,
} from "./scanBatch";
import {
  buildPdfFromJpegs,
  enhanceScannedPage,
  isValidQuad,
  solveHomography,
} from "./scanEnhance";

async function makeSyntheticDocumentJpeg(opts: {
  width?: number;
  height?: number;
  clippedRight?: boolean;
  blurry?: boolean;
  shadowLeft?: boolean;
} = {}): Promise<Buffer> {
  const w = opts.width ?? 400;
  const h = opts.height ?? 520;
  const rgb = Buffer.alloc(w * h * 3);

  const px0 = 50;
  const py0 = 50;
  const px1 = opts.clippedRight ? w - 1 : w - 50;
  const py1 = h - 50;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 3;
      const inPaper = x >= px0 && x <= px1 && y >= py0 && y <= py1;
      if (!inPaper) {
        rgb[idx] = 48;
        rgb[idx + 1] = 40;
        rgb[idx + 2] = 35;
        continue;
      }
      const shade = opts.shadowLeft && x < px0 + 130 ? 0.62 : 1.0;
      let r = Math.round(238 * shade);
      let g = Math.round(235 * shade);
      let b = Math.round(230 * shade);

      if (y > py0 + 40 && y < py1 - 120 && y % 22 < 5 && x > px0 + 24 && x < px1 - 24 && (x % 14) < 10) {
        r = 25; g = 25; b = 28;
      }
      const dx = x - (px1 - 65);
      const dy = y - (py1 - 65);
      if (dx * dx + dy * dy <= 28 * 28) {
        r = Math.round(215 * shade);
        g = Math.round(35 * shade);
        b = Math.round(35 * shade);
      }
      rgb[idx] = r;
      rgb[idx + 1] = g;
      rgb[idx + 2] = b;
    }
  }

  let pipe = sharp(rgb, { raw: { width: w, height: h, channels: 3 } });
  if (opts.blurry) pipe = pipe.blur(8);
  return pipe.jpeg({ quality: 92 }).toBuffer();
}

test("📄 solveHomography + isValidQuad：准确映射四点透视并拦截退化四边形", () => {
  const dst: [{ x: number; y: number }, { x: number; y: number }, { x: number; y: number }, { x: number; y: number }] = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 200 },
    { x: 0, y: 200 },
  ];
  const src: [{ x: number; y: number }, { x: number; y: number }, { x: number; y: number }, { x: number; y: number }] = [
    { x: 20, y: 10 },
    { x: 110, y: 25 },
    { x: 120, y: 215 },
    { x: 10, y: 205 },
  ];
  const H = solveHomography(dst, src);
  assert.ok(H && H.length === 9);
  for (let i = 0; i < 4; i++) {
    const p = dst[i];
    const den = H[6] * p.x + H[7] * p.y + H[8];
    const u = (H[0] * p.x + H[1] * p.y + H[2]) / den;
    const v = (H[3] * p.x + H[4] * p.y + H[5]) / den;
    assert.ok(Math.abs(u - src[i].x) < 1e-4);
    assert.ok(Math.abs(v - src[i].y) < 1e-4);
  }
  assert.equal(isValidQuad([{ x: 0.1, y: 0.1 }, { x: 0.9, y: 0.1 }, { x: 0.9, y: 0.9 }, { x: 0.1, y: 0.9 }]), true);
  assert.equal(isValidQuad([{ x: 0.1, y: 0.1 }, { x: 0.15, y: 0.1 }, { x: 0.15, y: 0.15 }, { x: 0.1, y: 0.15 }]), false);
});

test("📄 enhanceScannedPage：透视拉直、去阴影白底同时保留红章彩色，并准确检出切角与模糊", async () => {
  const normalJpeg = await makeSyntheticDocumentJpeg({ shadowLeft: true });
  const res = await enhanceScannedPage(normalJpeg);
  assert.equal(res.status, "ok");
  assert.equal(res.warped, true, "应检测到暗桌面上的浅色纸张并自动拉直");
  assert.equal(res.clippedEdges.length, 0);
  assert.ok(res.blurScore >= 20, `清晰度分应足够高: ${res.blurScore}`);
  assert.ok(res.enhancedJpeg.length > 1000 && res.previewJpeg.length > 500);

  const { data, info } = await sharp(res.enhancedJpeg).raw().toBuffer({ resolveWithObject: true });
  let vividRedPixels = 0;
  let cleanWhitePixels = 0;
  for (let i = 0; i < data.length; i += 3) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    if (r > 150 && r - g > 70 && r - b > 70) vividRedPixels++;
    if (r > 240 && g > 240 && b > 240) cleanWhitePixels++;
  }
  assert.ok(vividRedPixels > 400, `红章像素应被完整保留，实际=${vividRedPixels}`);
  assert.ok(cleanWhitePixels > info.width * info.height * 0.4, "纸张背景应被拉成干净白底");

  const clippedJpeg = await makeSyntheticDocumentJpeg({ clippedRight: true });
  const clipRes = await enhanceScannedPage(clippedJpeg);
  assert.equal(clipRes.status, "retake");
  assert.ok(clipRes.clippedEdges.includes("right"));
  assert.match(clipRes.issue, /右边缘/);

  const blurryJpeg = await makeSyntheticDocumentJpeg({ blurry: true });
  const blurRes = await enhanceScannedPage(blurryJpeg);
  assert.equal(blurRes.status, "retake");
  assert.match(blurRes.issue, /偏糊/);
});

test("📄 buildPdfFromJpegs + 多页连拍会话闭环：连拍两页、删错页重拍、合并 PDF 并自动交付 RPG 任务验收", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scan-batch-"));
  const prevPrivacy = privacyOn();
  setPrivacy(false);

  const delivered: Array<{ askId: number; kind: string; ext: string; text: string; bytesLen: number }> = [];
  const bubbles: string[] = [];

  _resetScanBatchForTest(dir, {
    ocrPage: async (_jpeg, pageIndex) => `第 ${pageIndex} 页测试正文：季度实验报销表，签字完整`,
    deliverToAsk: async (askId, p) => {
      delivered.push({ askId, kind: p.kind, ext: p.ext, text: p.text, bytesLen: p.bytes.length });
      return true;
    },
    notifyBubble: (t) => bubbles.push(t),
  });

  try {
    assert.equal(looksLikeScanMaterialCommand("帮我连拍材料交上去"), true);
    assert.equal(looksLikeScanMaterialCommand("今天午饭吃什么"), false);

    const sent: BrainToPhone[] = [];
    const fakeSession = {
      id: "phone-scan-1",
      deviceKind: "phone",
      closed: false,
      send(m: BrainToPhone) { sent.push(m); },
    } as unknown as PhoneSession;

    const batch = startScanBatch({ questId: "todo:42", askId: 7, title: "报销签字单", spec: "上传盖章扫描 PDF" });
    assert.equal(batch.status, "capturing");

    const p1 = await makeSyntheticDocumentJpeg();
    const p2 = await makeSyntheticDocumentJpeg({ shadowLeft: true });
    const p3Bad = await makeSyntheticDocumentJpeg({ clippedRight: true });

    const r1 = await handleScanPage({ batchId: batch.batchId, pageIndex: 1 }, p1, fakeSession);
    const r2 = await handleScanPage({ batchId: batch.batchId, pageIndex: 2 }, p2, fakeSession);
    const r3 = await handleScanPage({ batchId: batch.batchId, pageIndex: 3 }, p3Bad, fakeSession);
    assert.equal(r1?.status, "ok");
    assert.equal(r2?.status, "ok");
    assert.equal(r3?.status, "retake");

    const pageResults = sent.filter((x) => x.type === "scan_page_result");
    assert.equal(pageResults.length, 3);
    assert.ok(pageResults[0].type === "scan_page_result" && (pageResults[0].previewB64?.length ?? 0) > 200);

    assert.equal(deleteScanPage(batch.batchId, 3), true);
    assert.equal(listScanBatchesView().batches[0].pages.length, 2);

    const fin = await finalizeScanBatch(batch.batchId, { mergePdf: true }, fakeSession);
    assert.equal(fin.ok, true);
    assert.equal(fin.pageCount, 2);
    assert.equal(fin.verified, true);
    assert.ok(fin.pdfFile && fs.existsSync(fin.pdfFile));

    const pdfBuf = fs.readFileSync(fin.pdfFile!);
    const pdfHead = pdfBuf.subarray(0, 8).toString("ascii");
    const pdfTail = pdfBuf.subarray(pdfBuf.length - 12).toString("ascii");
    assert.equal(pdfHead, "%PDF-1.4");
    assert.match(pdfTail, /%%EOF/);
    assert.ok(pdfBuf.includes(Buffer.from("/Count 2", "ascii")), "PDF 应包含 2 页");

    assert.equal(delivered.length, 1);
    assert.equal(delivered[0].askId, 7);
    assert.equal(delivered[0].ext, ".pdf");
    assert.match(delivered[0].text, /第 1 页测试正文/);
    assert.match(delivered[0].text, /第 2 页测试正文/);
    assert.ok(bubbles.length === 1);
    assert.ok(sent.some((x) => x.type === "scan_batch_done" && x.ok && x.pageCount === 2));

    const miniPdf = buildPdfFromJpegs([{ jpeg: p1, width: 400, height: 520 }]);
    assert.equal(miniPdf.subarray(0, 8).toString("ascii"), "%PDF-1.4");
  } finally {
    setPrivacy(prevPrivacy);
    _resetScanBatchForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
