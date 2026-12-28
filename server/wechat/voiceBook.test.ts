import assert from "node:assert/strict";
import { test } from "node:test";
import { VOICE_BOOK_EVERY_MS, realWxid, voiceBookDue } from "./voiceBook";
import { MIN_CLIPS, OTHER_CLIPS, estimateSlices, meanUnit, pickClips, pickSenderNames, readWav, sliceVoicePcm, splitCsvLine } from "./voiceBookWorker";

test("🎙 声音名册：CSV 拆格子认引号里的逗号", () => {
  assert.deepEqual(splitCsvLine('a,"b,c",d'), ["a", "b,c", "d"]);
  assert.deepEqual(splitCsvLine('"他说""好""",x'), ['他说"好"', "x"]);
});

test("🎙 声音名册：每人挑最近的、太短太长的不要、少于 8 条的人不算、主人多挑", () => {
  const head = "sender_name,sender_id,chat_name,chat_id,datetime,duration_s,sample_rate,file,merged_file,offset_start,offset_end,transcript,status";
  const row = (id: string, day: number, dur: number, ok = "ok") => `某人,${id},"群,一",c,2026-01-${String(day).padStart(2, "0")} 10:00:00,${dur},24000,audio/${id}/${day}.wav,,0,${dur},,${ok}`;
  const lines = [head];
  for (let d = 1; d <= 28; d++) lines.push(row("wxid_me", d, 5));
  for (let d = 1; d <= 9; d++) lines.push(row("wxid_a", d, d === 1 ? 1 : 5));
  for (let d = 1; d <= 7; d++) lines.push(row("wxid_b", d, 5));
  lines.push(row("wxid_a", 20, 5, "missing"));
  const got = pickClips(`﻿${lines.join("\r\n")}`, "wxid_me");
  assert.equal(got.get("wxid_a")?.length, 8);
  assert.equal(got.get("wxid_a")?.[0], "audio/wxid_a/9.wav", "新的先");
  assert.equal(got.has("wxid_b"), false, `少于 ${MIN_CLIPS} 条不算`);
  assert.equal(got.get("wxid_me")?.length, 28, `主人不止 ${OTHER_CLIPS} 条也全要`);
  assert.equal(pickClips("乱的", "x").size, 0);
});

test("🎙 声音名册：读 16 位 wav、平均声纹归一化", () => {
  const n = 4, buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write("WAVE", 8);
  buf.write("fmt ", 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(24000, 24); buf.writeUInt32LE(48000, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write("data", 36); buf.writeUInt32LE(n * 2, 40); buf.writeInt16LE(16384, 44); buf.writeInt16LE(-16384, 46);
  const w = readWav(buf);
  assert.equal(w?.sr, 24000);
  assert.equal(w?.pcm[0], 0.5);
  assert.equal(w?.pcm[1], -0.5);
  assert.equal(readWav(Buffer.from("不是 wav")), null);
  const m = meanUnit([[3, 0], [0, 4]]);
  assert.ok(Math.abs(m[0] - Math.SQRT1_2) < 1e-4 && Math.abs(m[1] - Math.SQRT1_2) < 1e-4, "各自先归一化再平均：响的不压过轻的");
});

test("🎙 声音名册：一周一次；工具的纯数字编号不算微信号", () => {
  assert.equal(voiceBookDue(null, 1000), true);
  assert.equal(voiceBookDue(1000, 1000 + VOICE_BOOK_EVERY_MS - 1), false);
  assert.equal(voiceBookDue(1000, 1000 + VOICE_BOOK_EVERY_MS), true);
  assert.equal(realWxid("wxid_abc123"), true);
  assert.equal(realWxid("22"), false);
  assert.equal(realWxid("123@chatroom"), false);
});

test("🎙 声音名册：长语音滑窗切片（≤60s不丢弃、4条20s长语音可凑够切片达标、静音段跳过）", () => {
  assert.equal(estimateSlices(5), 1);
  assert.equal(estimateSlices(20), 5);
  assert.equal(estimateSlices(60), 6, "单条长语音最多切 6 段，避免单条垄断");

  const sr = 16000;
  const loud = new Float32Array(sr * 20).fill(0.1);
  const segs = sliceVoicePcm(loud, sr);
  assert.equal(segs.length, 5);
  assert.equal(segs[0].length, sr * 5);

  const short = new Float32Array(sr * 6).fill(0.1);
  assert.equal(sliceVoicePcm(short, sr).length, 1);

  const head = "sender_name,sender_id,chat_name,chat_id,datetime,duration_s,sample_rate,file,merged_file,offset_start,offset_end,transcript,status";
  const row = (name: string, id: string, day: number, dur: number) => `${name},${id},群一,c,2026-01-${String(day).padStart(2, "0")} 10:00:00,${dur},24000,audio/${id}/${day}.wav,,0,${dur},,ok`;
  const csv = [head, row("阿木", "wxid_long", 1, 20), row("阿木", "wxid_long", 2, 20), row("阿木", "wxid_long", 3, 45), row("阿木", "wxid_long", 4, 15)].join("\n");
  const got = pickClips(csv, "wxid_me");
  assert.equal(got.get("wxid_long")?.length, 4);
  assert.equal(pickSenderNames(csv).get("wxid_long"), "阿木");
});
