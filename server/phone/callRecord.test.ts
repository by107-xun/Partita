import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  _registerCallRecordForTest,
  _setCallRecordStoreForTest,
  attributeCallLines,
  cleanCallContactName,
  isCallRecordItem,
  onCallRecordingTranscribed,
  parseCallRecordingMeta,
} from "./callRecord";
import type { Piece } from "../screenrec/logic";

test("📞 跨品牌通话录音文件名与结构化前缀解析：覆盖 vivo/小米/OPPO/华为 电话、微信语音与 QQ 语音", () => {
  const wechatHint = parseCallRecordingMeta("callrec__wechat__%E5%90%8C%E5%AD%A6%E7%94%B2__微信_20261220_180512.m4a");
  assert.equal(wechatHint.channel, "wechat_call");
  assert.equal(wechatHint.channelLabel, "微信语音");
  assert.equal(wechatHint.contact, "同学甲");
  assert.equal(wechatHint.sourceLabel, "微信语音·同学甲");

  const qqNoContact = parseCallRecordingMeta("callrec__qq__unknown__QQ_20261220_190000.m4a");
  assert.equal(qqNoContact.channel, "qq_call");
  assert.equal(qqNoContact.contact, undefined);
  assert.equal(qqNoContact.sourceLabel, "QQ语音");

  const vivoPhone = parseCallRecordingMeta("张老师(13800138000)_20261220180512.m4a");
  assert.equal(vivoPhone.channel, "phone_call");
  assert.equal(vivoPhone.contact, "张老师");
  assert.equal(vivoPhone.sourceLabel, "电话录音·张老师");

  const vivoWechat = parseCallRecordingMeta("微信_20261220_180512.m4a");
  assert.equal(vivoWechat.channel, "wechat_call");
  assert.equal(vivoWechat.contact, undefined);
  assert.equal(vivoWechat.sourceLabel, "微信语音");

  const miPhone = parseCallRecordingMeta("通话录音@王经理(13912345678)_20261220180512.mp3");
  assert.equal(miPhone.channel, "phone_call");
  assert.equal(miPhone.contact, "王经理");
  assert.equal(miPhone.sourceLabel, "电话录音·王经理");

  assert.equal(cleanCallContactName("13800138000_20261220_1805"), undefined);
  assert.equal(cleanCallContactName("通话录音_20261220"), undefined);

  assert.equal(isCallRecordItem({ origin: "call_record", name: "a.m4a" }), true);
  assert.equal(isCallRecordItem({ origin: undefined, name: "callrec__phone__x__a.m4a" }), true);
  assert.equal(isCallRecordItem({ origin: undefined, name: "mic-1797000000.m4a" }), false);
});

test("📞 1 对 1 通话录音转写后完整闭环：自动补全对方称呼 → 见闻整理 → 已办核销 → 待办抽取，且幂等不重复跑", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-callrec-"));
  const storePath = path.join(tmpDir, "phone-call-records.json");
  _setCallRecordStoreForTest(storePath);

  try {
    const t0 = Date.parse("2026-12-20T12:00:00.000Z");
    const meta = parseCallRecordingMeta("callrec__wechat__%E5%90%8C%E4%BA%8B%E4%B9%99__微信_20261220_2000.m4a", t0);
    _registerCallRecordForTest("rec_call_1", meta, t0);

    const pre: Piece[] = [
      { atMs: t0, text: "喂听得到吗", event: "", self: true, device: "phone" },
      { atMs: t0 + 3000, text: "明天上午十点把终版发我", event: "", device: "phone" },
      { atMs: t0 + 6000, text: "我也顺便看下", event: "", who: "同事丙", device: "phone" },
    ];
    const attributed = attributeCallLines(pre, "同事乙");
    assert.equal(attributed[0].who, undefined);
    assert.equal(attributed[1].who, "同事乙");
    assert.equal(attributed[2].who, "同事丙");

    let extractedLabel = "";
    let extractedPieces: Piece[] = [];
    let consideredLabel = "";
    let closedLines: string[] = [];
    let mentionedLabel = "";

    const ok = await onCallRecordingTranscribed("rec_call_1", "phone", {
      now: t0 + 60_000,
      readTranscript: () => ({
        id: "rec_call_1",
        name: "微信语音-200000.m4a",
        recordedAt: new Date(t0).toISOString(),
        speakersReliable: true,
        ownerLines: 1,
        durationSec: 12,
        lines: [
          { from: 0, to: 3, at: new Date(t0).toISOString(), speaker: "spk0", isOwner: true, text: "刚那份初稿我已经发你邮箱了" },
          { from: 4, to: 9, at: new Date(t0 + 4000).toISOString(), speaker: "spk1", isOwner: false, text: "收到啦，那明天上午十点前把终版报价再发我一份" },
        ],
      }),
      voiceNames: async () => new Map(),
      extractWindow: async (w, label) => {
        extractedLabel = label;
        extractedPieces = w;
        return { doing: "微信语音沟通报价终版", points: ["明天上午十点前发终版报价"], blocked: false };
      },
      considerWindow: async (_w, label) => { consideredLabel = label; },
      closeFromRecording: async (_from, lines) => { closedLines = [...lines]; },
      noteMentions: (_txt, label) => { mentionedLabel = label; },
      noteHeardLines: () => {},
      reportEvidence: () => {},
    });

    assert.equal(ok, true);
    assert.equal(extractedLabel, "微信语音·同事乙");
    assert.equal(consideredLabel, "微信语音·同事乙");
    assert.equal(mentionedLabel, "微信语音·同事乙");
    assert.equal(extractedPieces.length, 2);
    assert.equal(extractedPieces[0].self, true);
    assert.equal(extractedPieces[1].who, "同事乙");
    assert.ok(closedLines.some((l) => l.startsWith("同事乙：")));

    const second = await onCallRecordingTranscribed("rec_call_1", "phone", {
      now: t0 + 70_000,
      readTranscript: () => { throw new Error("should not re-read done record"); },
    });
    assert.equal(second, false);
  } finally {
    _setCallRecordStoreForTest(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
