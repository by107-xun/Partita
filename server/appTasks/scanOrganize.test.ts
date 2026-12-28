import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import { extractPageMarker, ocrTextSimilarity, organizeScannedPages } from "./scanOrganize";
import {
  _resetScanBatchForTest,
  confirmScanBatch,
  finalizeScanBatch,
  getReviewingScanBatch,
  handleScanPage,
  looksLikeConfirmProceedCommand,
  looksLikeScanDoneCommand,
  startScanBatch,
} from "./scanBatch";

test("🗂️ 线下连拍整理：自动剔除模糊重拍、按纸面页码重排、识别缺页与多材料自动分卷", () => {
  assert.ok(ocrTextSimilarity("经费报销签字确认单 申请人张三 金额1200元", "经费报销签字确认单 申请人张三 金额1200元 ") > 0.9);
  assert.deepEqual(extractPageMarker("报销确认单\n第 2/4 页"), { num: 2, total: 4 });
  assert.deepEqual(extractPageMarker("签字表正文内容\n- 3 -"), { num: 3 });

  const plan = organizeScannedPages(
    [
      { pageIndex: 1, blurScore: 18, status: "warn", ocrText: "报销签字确认表\n申请人：李四 审批意见：同意\n第 1/3 页" },
      { pageIndex: 2, blurScore: 68, status: "ok", ocrText: "报销签字确认表\n申请人：李四 审批意见：同意\n第 1/3 页" },
      { pageIndex: 3, blurScore: 72, status: "ok", ocrText: "报销签字确认表 领导签字盖章处\n第 3/3 页" },
      { pageIndex: 4, blurScore: 80, status: "ok", ocrText: "增值税电子普通发票\n税号 91320000XXXX 价税合计 1200.00元 开票日期 2026-12-16" },
    ],
    [
      { questId: "todo:9", askId: 101, title: "差旅报销", spec: "请补交报销签字确认表（3页）" },
      { questId: "todo:9", askId: 102, title: "差旅报销", spec: "请补交对应增值税发票" },
    ],
  );

  assert.equal(plan.filteredPages.length, 1);
  assert.equal(plan.filteredPages[0].pageIndex, 1);
  assert.equal(plan.filteredPages[0].keptPageIndex, 2);

  assert.equal(plan.groups.length, 2);
  const gSign = plan.groups.find((g) => g.askId === 101)!;
  const gInv = plan.groups.find((g) => g.askId === 102)!;
  assert.deepEqual(gSign.pageIndices, [2, 3]);
  assert.deepEqual(gSign.missingPages, [2]);
  assert.deepEqual(gInv.pageIndices, [4]);
  assert.match(plan.reviewSummary, /已整理 2 份材料/);
  assert.match(plan.reviewSummary, /已自动剔除 1 张/);
  assert.match(plan.reviewSummary, /缺第 2 页/);
});

test("🗣️ 线下连拍口头指令 + 10 秒核对卡确认后分卷送审", async () => {
  assert.equal(looksLikeScanDoneCommand("我拍完了"), true);
  assert.equal(looksLikeScanDoneCommand("拍好了！"), true);
  assert.equal(looksLikeScanDoneCommand("今天晚饭吃什么"), false);
  assert.equal(looksLikeConfirmProceedCommand("对，接着做"), true);
  assert.equal(looksLikeConfirmProceedCommand("没问题继续"), true);
  assert.equal(looksLikeConfirmProceedCommand("不要继续了"), false);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-scanorg-"));
  const delivered: { askId: number; source: string; ext: string }[] = [];
  try {
    _resetScanBatchForTest(dir, {
      async ocrPage(_jpeg, pageIndex) {
        if (pageIndex === 1) return { text: "签字确认表\n申请人：测试\n第 2/2 页", orientation: 180 };
        if (pageIndex === 2) return { text: "签字确认表\n项目明细说明\n第 1/2 页", orientation: 0 };
        return { text: "增值税发票 价税合计 500元 税号 123456", orientation: 0 };
      },
      listWaitingAsks() {
        return [
          { questId: "todo:88", askId: 201, title: "报销", spec: "签字确认表（2页）" },
          { questId: "todo:88", askId: 202, title: "报销", spec: "增值税发票" },
        ];
      },
      async deliverToAsk(askId, payload) {
        delivered.push({ askId, source: payload.source, ext: payload.ext });
        return true;
      },
      async deliverGeneral() {},
      notifyBubble() {},
    });

    const sampleImg = await sharp({
      create: { width: 400, height: 560, channels: 3, background: { r: 245, g: 245, b: 245 } },
    }).jpeg({ quality: 85 }).toBuffer();

    const batch = startScanBatch({ questId: "todo:88", askId: 201, title: "报销材料" });
    await handleScanPage({ batchId: batch.batchId, pageIndex: 1 }, sampleImg);
    await handleScanPage({ batchId: batch.batchId, pageIndex: 2 }, sampleImg);
    await handleScanPage({ batchId: batch.batchId, pageIndex: 3 }, sampleImg);

    const fin = await finalizeScanBatch(batch.batchId, { mergePdf: true, requireConfirm: true });
    assert.equal(fin.ok, true);
    assert.equal(fin.reviewPending, true);
    assert.equal(delivered.length, 0, "核对卡未确认前绝不擅自送审");
    assert.ok(getReviewingScanBatch());
    const signGroup = fin.plan!.groups.find((g) => g.askId === 201)!;
    assert.deepEqual(signGroup.pageIndices, [2, 1], "倒着拍的 2/2 和 1/2 自动按页码重排为 [2, 1]");

    const conf = await confirmScanBatch();
    assert.equal(conf.ok, true);
    assert.equal(conf.verified, true);
    assert.equal(delivered.length, 2);
    assert.deepEqual(delivered.map((d) => d.askId).sort(), [201, 202]);
    assert.equal(getReviewingScanBatch(), null);
  } finally {
    _resetScanBatchForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
