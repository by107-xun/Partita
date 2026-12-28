import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pruneDirByAge } from "./maintenance/diskGc";
import {
  addPerson,
  addVoiceprint,
  closePeopleForTest,
  initPeople,
  loadPeople,
  MAX_LIVE_VOICEPRINTS_PER_PERSON,
} from "./people";
import { setPrivacy } from "./privacy";
import {
  closeRecordingsMetaForTest,
  listRecordings,
  phoneRecordingById,
  pruneOldPhoneRecordings,
} from "./recordings";
import { _resetCameraAmbientForTest, handleAmbientCameraFrame } from "./cameraAmbient";

test("🧹 pruneDirByAge：精准回收超期文件与空子目录，保留新鲜文件与受保护文件名", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-gc-dir-"));
  const now = Date.parse("2026-12-07T12:00:00+08:00");
  const oldTime = new Date(now - 20 * 86_400_000);
  const freshTime = new Date(now - 2 * 86_400_000);
  try {
    const subOld = path.join(dir, "2026-11-10");
    const subFresh = path.join(dir, "2026-12-06");
    fs.mkdirSync(subOld, { recursive: true });
    fs.mkdirSync(subFresh, { recursive: true });

    const fOld = path.join(subOld, "stale.jpg");
    const fKeep = path.join(dir, "keep.lock");
    const fFresh = path.join(subFresh, "fresh.jpg");
    fs.writeFileSync(fOld, "old-bytes-123456");
    fs.writeFileSync(fKeep, "protected");
    fs.writeFileSync(fFresh, "fresh-bytes");

    fs.utimesSync(fOld, oldTime, oldTime);
    fs.utimesSync(subOld, oldTime, oldTime);
    fs.utimesSync(fKeep, oldTime, oldTime);
    fs.utimesSync(fFresh, freshTime, freshTime);

    const res = pruneDirByAge(dir, 7 * 86_400_000, {
      now,
      keepNames: new Set(["keep.lock"]),
    });
    assert.equal(res.removedFiles, 1);
    assert.equal(res.removedDirs, 1);
    assert.ok(res.freedBytes > 0);
    assert.equal(fs.existsSync(fOld), false);
    assert.equal(fs.existsSync(subOld), false);
    assert.equal(fs.existsSync(fKeep), true);
    assert.equal(fs.existsSync(fFresh), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🧠 people.ts：fromBlob 返回独立对齐 ArrayBuffer（不钉死 Node 8KB Buffer 池），且单人声纹上限封顶", () => {
  setPrivacy(false);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-people-gc-"));
  try {
    assert.equal(initPeople(path.join(dir, "people.db")), true);
    const pid = addPerson("测试路人甲");
    assert.ok(pid > 0);
    for (let i = 0; i < MAX_LIVE_VOICEPRINTS_PER_PERSON + 8; i++) {
      const vec = new Float32Array(192);
      vec[0] = i / 100;
      addVoiceprint(pid, vec, i * 0.01);
    }
    const list = loadPeople();
    const target = list.find((p) => p.id === pid);
    assert.ok(target);
    assert.equal(target.vecs.length, MAX_LIVE_VOICEPRINTS_PER_PERSON, "单人 voiceprints 必须封顶防无限增长");
    assert.equal(target.vecs[0].buffer.byteLength, 192 * 4);
    assert.equal(target.vecs[0].byteOffset, 0);
  } finally {
    closePeopleForTest();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🎙 recordings.ts：phoneRecordingById O(1) 命中 + pruneOldPhoneRecordings 仅清理超期且已删音频的随身听记录，不动人工上传", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-rec-gc-"));
  const recDir = path.join(dir, "recordings");
  fs.mkdirSync(recDir, { recursive: true });
  const oldDataDir = process.env.PARTITA_DATA_DIR;
  process.env.PARTITA_DATA_DIR = dir;
  closeRecordingsMetaForTest();
  try {
    const now = Date.parse("2026-12-07T12:00:00+08:00");
    const oldIso = new Date(now - 45 * 86_400_000).toISOString();
    const freshIso = new Date(now - 3 * 86_400_000).toISOString();

    const oldPhoneFile = path.join(recDir, "aaaaaaaa-watch.wav");
    const oldPhoneJsonl = path.join(recDir, "aaaaaaaa-watch_转写.jsonl");
    const oldPhoneSvTxt = path.join(recDir, "aaaaaaaa-watch_转写_SenseVoice.txt");
    fs.writeFileSync(oldPhoneJsonl, "{}\n");
    fs.writeFileSync(oldPhoneSvTxt, "测试\n");
    fs.writeFileSync(path.join(recDir, "aaaaaaaa.json"), JSON.stringify({
      id: "aaaaaaaa", name: "手表_旧段.wav", file: oldPhoneFile, bytes: 128,
      uploadedAt: oldIso, givenAt: oldIso, state: "done", progress: 1,
      origin: "phone", deviceKind: "watch", audioGone: true,
    }));

    const freshPhoneFile = path.join(recDir, "bbbbbbbb-phone.wav");
    fs.writeFileSync(path.join(recDir, "bbbbbbbb.json"), JSON.stringify({
      id: "bbbbbbbb", name: "手机_新段.wav", file: freshPhoneFile, bytes: 128,
      uploadedAt: freshIso, givenAt: freshIso, state: "done", progress: 1,
      origin: "phone", deviceKind: "phone", audioGone: true,
    }));

    const manualFile = path.join(recDir, "cccccccc-manual.wav");
    fs.writeFileSync(path.join(recDir, "cccccccc.json"), JSON.stringify({
      id: "cccccccc", name: "手工会议录音.wav", file: manualFile, bytes: 2048,
      uploadedAt: oldIso, givenAt: oldIso, state: "done", progress: 1,
    }));

    const hit = phoneRecordingById("aaaaaaaa");
    assert.ok(hit);
    assert.equal(hit.device, "watch");
    assert.equal(phoneRecordingById("cccccccc"), null, "非随身听人工录音不应出现在 phoneRecordingById");
    assert.equal(phoneRecordingById("zzzzzzzz"), null);

    const pruned = pruneOldPhoneRecordings(30 * 86_400_000, now);
    assert.equal(pruned, 1, "只清理 45 天前且 audioGone 的随身听记录");
    assert.equal(phoneRecordingById("aaaaaaaa"), null);
    assert.equal(fs.existsSync(oldPhoneJsonl), false, "过期随身听原始转写切片一并回收");
    assert.equal(fs.existsSync(oldPhoneSvTxt), false, "过期随身听 _转写_SenseVoice.txt 一并回收");
    assert.ok(phoneRecordingById("bbbbbbbb"), "3 天内的随身听记录必须保留");
    assert.equal(listRecordings().some((r) => r.id === "cccccccc"), true, "人工上传录音哪怕超过 30 天也绝不删除");
  } finally {
    closeRecordingsMetaForTest();
    if (oldDataDir === undefined) delete process.env.PARTITA_DATA_DIR;
    else process.env.PARTITA_DATA_DIR = oldDataDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🧹 cameraAmbient：低价值/糊图帧被丢弃时自动删除刚落盘的暂存图片，不留磁盘垃圾", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-amb-gc-"));
  const oldDataDir = process.env.PARTITA_DATA_DIR;
  process.env.PARTITA_DATA_DIR = dir;
  setPrivacy(false);
  _resetCameraAmbientForTest();
  try {
    const res = await handleAmbientCameraFrame(
      {
        via: "pc",
        trigger: "slide_flip",
        scene: "classroom",
        imageDataUrl: "data:image/jpeg;base64,/9j/4AAQSkZJRg==",
        now: Date.parse("2026-12-07T10:00:00+08:00"),
      },
      {
        persist: true,
        analyze: async () => ({
          worth: false,
          title: "糊图",
          summary: "",
          text: "",
          uncertainties: ["模糊"],
          sensitive: false,
          providerLabel: "local",
        }),
      },
    );
    assert.equal(res.reason, "low_value");
    const dayDir = path.join(dir, "ambient-frames", "2026-12-07");
    const jpgs = fs.existsSync(dayDir) ? fs.readdirSync(dayDir).filter((f) => f.endsWith(".jpg")) : [];
    assert.equal(jpgs.length, 0, "low_value 丢弃的帧图片应立即删除，不留在 ambient-frames 目录");
  } finally {
    if (oldDataDir === undefined) delete process.env.PARTITA_DATA_DIR;
    else process.env.PARTITA_DATA_DIR = oldDataDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
