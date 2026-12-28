import assert from "node:assert/strict";
import { test } from "node:test";
import {
  allowedOrigin, crashReason, crashRetry, crashedMidway, friendlyError, isLoopback, newRecordingId, progressOf, safeRecordingName, shouldYieldPhoneTranscribe, transcriptView,
} from "./recordings";
import { clockFromName } from "./voice/recordingClock";

test("★★★ 存盘编号只有字母 —— 不然会被当成录制日期", () => {
  for (let i = 0; i < 200; i++) {
    const id = newRecordingId();
    assert.match(id, /^[a-z]{8}$/);
    assert.equal(clockFromName(`${id}-录音.m4a`), null, id);
  }
  assert.ok(clockFromName(`${newRecordingId()}-录音_2026-09-24_1030.m4a`));
});

test("文件名：只留名字，去掉路径和 Windows 不许的字符", () => {
  assert.equal(safeRecordingName("C:\\Users\\x\\录音 1.m4a"), "录音 1.m4a");
  assert.equal(safeRecordingName("../../etc/passwd"), "passwd");
  assert.equal(safeRecordingName('a<b>c:"d|e?.wav'), "abcde.wav");
  assert.equal(safeRecordingName(""), "录音");
});

test("★★ 上传只收本机：局域网里别的机器不许往里塞录音", () => {
  for (const a of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) assert.ok(isLoopback(a), a);
  for (const a of ["192.168.1.101", "::ffff:192.168.1.5", "10.0.0.2", undefined]) assert.ok(!isLoopback(a), String(a));
});

test("★ 浏览器来源只认自己的控制台 —— 挡住别的网页偷偷往本机端口 POST", () => {
  for (const o of ["http://localhost:1420", "http://127.0.0.1:1420", "tauri://localhost", "http://tauri.localhost", undefined]) {
    assert.ok(allowedOrigin(o), String(o));
  }
  for (const o of ["https://evil.example", "http://localhost.evil.example", "null"]) assert.ok(!allowedOrigin(o), o);
});

test("进度：分说话人占 10%，识别占 90%", () => {
  assert.equal(progressOf("@@progress diarize 0 1"), 0.02);
  assert.equal(progressOf("@@progress diarize 1 1"), 0.1);
  assert.equal(progressOf("@@progress recognize 50 100"), 0.1 + 0.45);
  assert.equal(progressOf("@@progress done 1 1"), 1);
  assert.equal(progressOf("  🗣 分出 12 段"), null, "给人看的行不许当进度解析");
});

test("出错时说人话", () => {
  assert.match(friendlyError("[离线识别] 离线模型没就绪", 1), /模型没装/);
  assert.match(friendlyError("Error: spawn ffmpeg ENOENT", 1), /ffmpeg/);
  assert.match(friendlyError("", 3), /退出码 3/);
});

const row = (from: number, speaker: string, who = "", text = "说了句话") =>
  ({ from, to: from + 2, at: new Date(Date.parse("2026-09-24T02:00:00Z") + from * 1000).toISOString(), speaker, who, text });

test("★★ 说话人并成一坨时不显示「第几个人」—— 那是假信息", () => {
  const mega = transcriptView("abcdefgh", [row(0, "spk0"), row(3, "spk0"), row(6, "spk0"), row(9, "spk0"), row(12, "spk1")]);
  assert.equal(mega.speakersReliable, false);
  assert.ok(mega.lines.every((l) => l.speaker === ""));
  const ok = transcriptView("abcdefgh", [row(0, "spk0"), row(3, "spk1"), row(6, "spk0"), row(9, "spk1")]);
  assert.equal(ok.speakersReliable, true);
  assert.equal(ok.lines[1].speaker, "spk1");
});

test("认出是主人的标出来；没识别出内容的不列", () => {
  const v = transcriptView("abcdefgh", [row(0, "", "主人"), row(3, "", "", "（没识别出内容）"), row(6, "")]);
  assert.equal(v.lines.length, 2);
  assert.equal(v.ownerLines, 1);
  assert.ok(v.lines[0].isOwner);
  assert.equal(v.durationSec, 8);
});

test("🎙 转写进程半路没了：段错误不留 stderr 也算崩了，要重来；我们自己停的、文件没了的不算", () => {
  assert.equal(crashedMidway("", 3221225477), true, "原生段错误，一个字 stderr 都没有");
  assert.deepEqual(crashRetry({}), { fixedClusters: 2 }, "第一次崩：固定两个人再转");
  assert.deepEqual(crashRetry({ fixedClusters: 2 }), { noDiarize: true }, "再崩：不分说话人");
  assert.equal(crashedMidway("ComputeEmbeddings: This segment is too short", 1), true);
  assert.equal(crashedMidway("", null), false, "我们自己 kill 的");
  assert.equal(crashedMidway("", 0), false);
  assert.equal(crashedMidway("录音文件不在了", 1), false);
});

test("🎙 崩溃原因：有 stderr 用最后一行；原生崩溃没字就写退出码", () => {
  assert.equal(crashReason("a\nsegment too short\n", 1), "segment too short");
  assert.equal(crashReason("", 3221225477), "退出码 3221225477");
  assert.equal(crashReason("  ", null), "退出码 未知");
});

test("🎙 手要转的录音：绝对路径、认得的格式、文件真在、文字稿是 .txt 且不覆盖；文字稿不标「主人」（2026-11-09）", async () => {
  const fs = await import("node:fs"), os = await import("node:os"), path = await import("node:path");
  const { toolTranscribeCheck, transcriptText } = await import("./recordings");
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "sl-rec-"));
  try {
    const a = path.join(d, "访谈.m4a"); fs.writeFileSync(a, "x");
    assert.equal(toolTranscribeCheck(a, path.join(d, "访谈.txt")), "");
    assert.match(toolTranscribeCheck("访谈.m4a", path.join(d, "访谈.txt")), /绝对路径/);
    assert.match(toolTranscribeCheck(path.join(d, "没有.m4a"), path.join(d, "x.txt")), /不存在/);
    assert.match(toolTranscribeCheck(path.join(d, "表.xlsx"), path.join(d, "x.txt")), /不认这个格式/);
    assert.match(toolTranscribeCheck(a, path.join(d, "x.docx")), /\.txt/);
    fs.writeFileSync(path.join(d, "有了.txt"), "x");
    assert.match(toolTranscribeCheck(a, path.join(d, "有了.txt")), /不覆盖/);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
  const lines = [{ at: "", from: 5, text: "先说议程", isOwner: true, speaker: "说话人1" }, { at: "", from: 75, text: "好的", isOwner: false, speaker: "说话人2" }];
  const ok = transcriptText("访谈.m4a", { id: "x", lines, speakersReliable: true, ownerLines: 1, durationSec: 80 });
  assert.match(ok, /\[00:05\] 说话人1：先说议程/);
  assert.match(ok, /\[01:15\] 说话人2：好的/);
  assert.doesNotMatch(ok, /主人/);
  assert.match(transcriptText("访谈.m4a", { id: "x", lines, speakersReliable: false, ownerLines: 1, durationSec: 80 }), /\[00:05\] 先说议程/);
});

test("★ 2026-11-26 元数据迁入 meta.db：历史 <id>.json 一次性迁入，后续重启只读单库且不散落新 .json", async () => {
  const fs = await import("node:fs"), os = await import("node:os"), path = await import("node:path");
  const {
    closeRecordingsMetaForTest, deleteRecording, diagnosticAudioFilesOf, dropRecordingAudio, listRecordings, phoneRecordingsIn, prunePhoneDiagnosticWavs,
  } = await import("./recordings");
  const prevDir = process.env.PARTITA_DATA_DIR;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sl-rec-meta-"));
  const recDir = path.join(tmp, "recordings");
  fs.mkdirSync(recDir, { recursive: true });
  const audio = path.join(recDir, "bbbbbbbb-手机麦克风-120000.m4a");
  const diagHit = path.join(recDir, "bbbbbbbb-手机麦克风-120000_像是主人.wav");
  const diagNear = path.join(recDir, "bbbbbbbb-手机麦克风-120000_差一点.wav");
  const manualDiag = path.join(recDir, "aaaaaaaa-会议_像是主人.wav");
  const staleAudioGoneDiag = path.join(recDir, "dddddddd-手表麦克风-030000_差一点.wav");
  fs.writeFileSync(audio, "fake-audio");
  fs.writeFileSync(diagHit, "fake-wav-hit");
  fs.writeFileSync(diagNear, "fake-wav-near");
  fs.writeFileSync(manualDiag, "manual-wav-keep");
  fs.writeFileSync(staleAudioGoneDiag, "stale-watch-wav");
  fs.writeFileSync(path.join(recDir, "aaaaaaaa.json"), JSON.stringify({
    id: "aaaaaaaa", name: "会议.m4a", file: path.join(recDir, "aaaaaaaa-会议.m4a"), bytes: 100,
    uploadedAt: "2026-11-24T09:00:00.000Z", state: "done", progress: 1,
  }));
  fs.writeFileSync(path.join(recDir, "bbbbbbbb.json"), JSON.stringify({
    id: "bbbbbbbb", name: "手机麦克风-120000.m4a", file: audio, bytes: 200,
    uploadedAt: "2026-11-24T09:05:00.000Z", recordedAt: "2026-11-24T09:05:00.000Z",
    state: "done", progress: 1, origin: "phone", deviceKind: "phone",
  }));
  fs.writeFileSync(path.join(recDir, "dddddddd.json"), JSON.stringify({
    id: "dddddddd", name: "手表麦克风-030000.m4a", file: path.join(recDir, "dddddddd-手表麦克风-030000.m4a"), bytes: 150,
    uploadedAt: "2026-11-20T09:05:00.000Z", recordedAt: "2026-11-20T09:05:00.000Z",
    state: "done", progress: 1, origin: "phone", deviceKind: "watch", audioGone: true,
  }));
  fs.writeFileSync(path.join(recDir, "cccccccc.json"), "{corrupt json");
  try {
    process.env.PARTITA_DATA_DIR = tmp;
    closeRecordingsMetaForTest();

    const manual = listRecordings();
    assert.equal(manual.length, 1);
    assert.equal(manual[0].id, "aaaaaaaa");
    const phone = phoneRecordingsIn(0, Number.MAX_SAFE_INTEGER);
    assert.equal(phone.length, 2);
    assert.equal(phone.find((x) => x.id === "bbbbbbbb")?.audioGone, false);
    assert.ok(fs.existsSync(path.join(recDir, "meta.db")));

    assert.equal(diagnosticAudioFilesOf(audio).length, 2);
    dropRecordingAudio("bbbbbbbb");
    assert.equal(fs.existsSync(audio), false);
    assert.equal(fs.existsSync(diagHit), false, "伴随 _像是主人.wav 必须一并删除");
    assert.equal(fs.existsSync(diagNear), false, "伴随 _差一点.wav 必须一并删除");

    const pruned = prunePhoneDiagnosticWavs(3 * 24 * 3600_000, Date.parse("2026-12-05T00:00:00Z"));
    assert.equal(pruned, 1);
    assert.equal(fs.existsSync(staleAudioGoneDiag), false, "历史 audioGone 随身听诊断 .wav 应被补扫清理");
    assert.equal(fs.existsSync(manualDiag), true, "人工上传录音的诊断 .wav 绝不能被随身听清理误删");

    fs.rmSync(path.join(recDir, "aaaaaaaa.json"));
    fs.rmSync(path.join(recDir, "bbbbbbbb.json"));
    fs.rmSync(path.join(recDir, "dddddddd.json"));
    closeRecordingsMetaForTest();

    const phone2 = phoneRecordingsIn(0, Number.MAX_SAFE_INTEGER);
    assert.equal(phone2.length, 2);
    assert.equal(phone2.find((x) => x.id === "bbbbbbbb")?.audioGone, true);
    assert.equal(listRecordings().length, 1);

    assert.equal(deleteRecording("aaaaaaaa"), true);
    closeRecordingsMetaForTest();
    assert.equal(listRecordings().length, 0);
  } finally {
    closeRecordingsMetaForTest();
    if (prevDir === undefined) delete process.env.PARTITA_DATA_DIR;
    else process.env.PARTITA_DATA_DIR = prevDir;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("🎙 手机分段补传让路实时 SenseVoice：实时忙时最多连续让路 4 次，手动上传不让路", async () => {
  assert.equal(shouldYieldPhoneTranscribe("phone", true, 0), true);
  assert.equal(shouldYieldPhoneTranscribe("phone", true, 3), true);
  assert.equal(shouldYieldPhoneTranscribe("phone", true, 4), false, "连续让路达上限后必须推进，防持续开麦饿死队列");
  assert.equal(shouldYieldPhoneTranscribe("phone", false, 0), false);
  assert.equal(shouldYieldPhoneTranscribe(undefined, true, 0), false, "控制台手动上传不让路");
  assert.equal(shouldYieldPhoneTranscribe("help", true, 0), false, "助手代转不让路");
  const { recordingWorkerLane } = await import("./recordings");
  assert.equal(recordingWorkerLane("phone"), "ambient", "手机/手表随身听走常驻随身车道");
  assert.equal(recordingWorkerLane("help"), "manual", "助手代转走独立按需车道，不阻塞随身听");
  assert.equal(recordingWorkerLane(undefined), "manual", "手动上传长录音走独立按需车道");
});

test("🎙 真实不对称对话（如师生讨论 72%/28% 频繁交替）保留说话人，并高置信回填带声纹短句；伪聚类仍拦住", async () => {
  const { isSpeakersReliable } = await import("./voice/relabel");
  const { backfillShortSpeakers, formatSpeakerLabel, transcriptText } = await import("./recordings");
  const realAsym: string[] = [];
  for (let i = 0; i < 10; i++) realAsym.push("spk0", "spk0", "spk1");
  realAsym.push("spk0", "spk0", "spk0", "spk0", "spk0", "spk0");
  assert.equal(isSpeakersReliable(realAsym), true);

  const collapsed = [
    ...Array(80).fill("spk0"),
    ...Array(10).fill("spk1"),
    ...Array(10).fill("spk2"),
  ];
  assert.equal(isSpeakersReliable(collapsed), false);

  const v0 = [1, 0, 0, 0];
  const v1 = [0, 1, 0, 0];
  const rows = [
    { ...row(0, "spk0"), voiceprint: [0.98, 0.1, 0, 0] },
    { ...row(3, "spk1"), voiceprint: [0.1, 0.98, 0, 0] },
    { ...row(6, "spk0"), voiceprint: v0 },
    { ...row(9, "spk1"), voiceprint: v1 },
    { ...row(12, ""), voiceprint: [0.95, 0.15, 0, 0] },
    { ...row(14, ""), voiceprint: [0.6, 0.58, 0, 0] },
    { ...row(16, ""), voiceprint: null },
  ];
  const filled = backfillShortSpeakers(rows);
  assert.equal(filled[4], "spk0");
  assert.equal(filled[5], "");
  assert.equal(filled[6], "");

  const v = transcriptView("abcdefgh", rows);
  assert.equal(v.speakersReliable, true);
  assert.equal(v.lines[4].speaker, "spk0");
  assert.equal(v.lines[5].speaker, "");
  assert.equal(formatSpeakerLabel("spk0"), "第1个人");
  assert.equal(formatSpeakerLabel("spk1"), "第2个人");
  assert.equal(formatSpeakerLabel("说话人1"), "说话人1");
  const out = transcriptText("访谈.mp4", v);
  assert.match(out, /\[00:00\] 第1个人：/);
  assert.match(out, /\[00:03\] 第2个人：/);
  assert.match(out, /\[00:12\] 第1个人：/);
});
