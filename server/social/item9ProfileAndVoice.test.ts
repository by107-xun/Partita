import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  closePeopleForTest,
  getPersonProfileCard,
  initPeople,
  nearfieldVoiceprints,
  peopleDb,
} from "../people";
import { personDetail } from "../peopleGraph";
import { avatarFile, clearPersonAvatar, clearPersonFace, faceFile } from "../personFace";
import { replyPrompt } from "../wechat/replySuggest";
import { PROFILE_CARD_VOICE_PROMPTS } from "../../shared/protocol";
import { validateSingleFaceImage } from "../ownerFace";
import {
  _setProfileCardDirForTest,
  commitImportedProfileCard,
  EMPTY_PROFILE_CARD_MESSAGE,
  encodeInlineProfileCard,
  formatProfileCardForPrompt,
  inspectProfileCard,
  loadOwnerProfileCard,
  pcm16BufferToFloat32,
  previewImportedProfileCard,
  publishOwnerProfileCardShare,
  resolveProfileCardInput,
  saveOwnerProfileCard,
  setOwnerCardImage,
} from "./profileCard";
import { formatRoomPeopleContext } from "./roomPeople";
import { splitNonOverlappingTurns } from "../voice/sortformerAdapter";
import {
  _setPresenceCalFileForTest,
  analyzeOwnerPresence,
  measurePresenceCondition,
  presenceWindows,
  recordOwnerPresenceAnswer,
} from "../voice/ownerPresence";

const TINY_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII=";
const TINY_PNG_BUF = Buffer.from(TINY_PNG_B64, "base64");

function makeUnitVec(seed: number, dim = 192): number[] {
  const arr = Array.from({ length: dim }, (_, i) => Math.sin((i + 1) * seed));
  const norm = Math.sqrt(arr.reduce((s, x) => s + x * x, 0)) || 1;
  return arr.map((x) => Number((x / norm).toFixed(4)));
}

test("🪪 个人资料卡：空卡严格拦截零写入 + 双图(头像/人脸)分离 + 声纹向量导入 + 不覆盖已有主人备注", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-pcard-"));
  _setProfileCardDirForTest(tmpDir);
  closePeopleForTest();
  assert.equal(initPeople(":memory:"), true);

  let createdId = 0;
  let mergedTargetId = 0;
  try {
    const emptyShare = publishOwnerProfileCardShare({ baseUrl: "http://192.168.1.9:18765" });
    assert.equal(emptyShare.isEmpty, true);
    const prevEmpty = previewImportedProfileCard(emptyShare.payload);
    assert.equal(prevEmpty.ok, false);
    assert.equal(prevEmpty.empty, true);
    assert.equal(prevEmpty.message, EMPTY_PROFILE_CARD_MESSAGE);

    const commitEmpty = await commitImportedProfileCard(emptyShare.payload);
    assert.equal(commitEmpty.ok, false);
    assert.equal(commitEmpty.empty, true);
    assert.equal(commitEmpty.message, EMPTY_PROFILE_CARD_MESSAGE);
    const countAfterEmpty = (peopleDb()!.prepare("select count(*) as n from people where is_owner = 0").get() as { n: number }).n;
    assert.equal(countAfterEmpty, 0, "空资料卡绝不能向人物库写入任何记录");

    saveOwnerProfileCard({
      nickname: "小橙",
      preferredCalling: "阿橙",
      bio: "喜欢种田和摄影的夜猫子",
      likes: ["星露谷", "手冲咖啡"],
      dislikes: ["香菜"],
      basicInfo: { city: "杭州", mbti: "INFP" },
    });
    assert.equal((await setOwnerCardImage("avatar", TINY_PNG_BUF)).ok, true);
    const fakeSingleFace = async () => [{ box: [10, 10, 120, 120] as [number, number, number, number], score: 0.96, vec: makeUnitVec(3.1, 128) }];
    const fakeNoFace = async () => [];
    const fakeMultiFace = async () => [
      { box: [10, 10, 120, 120] as [number, number, number, number], score: 0.95, vec: makeUnitVec(3.1, 128) },
      { box: [180, 10, 120, 120] as [number, number, number, number], score: 0.92, vec: makeUnitVec(4.2, 128) },
    ];
    const rejNoFace = await setOwnerCardImage("face", TINY_PNG_BUF, { faceExtractor: fakeNoFace });
    assert.equal(rejNoFace.ok, false);
    assert.match(rejNoFace.error || "", /没检测到清晰正脸/);
    const rejMulti = await setOwnerCardImage("face", TINY_PNG_BUF, { faceExtractor: fakeMultiFace });
    assert.equal(rejMulti.ok, false);
    assert.match(rejMulti.error || "", /2 张人脸/);
    assert.equal(loadOwnerProfileCard().hasFace, false, "未通过核验的照片绝不能落盘成为识别人脸照");

    const okFace = await setOwnerCardImage("face", TINY_PNG_BUF, { faceExtractor: fakeSingleFace });
    assert.equal(okFace.ok, true);
    const st = loadOwnerProfileCard();
    assert.equal(st.hasAvatar, true);
    assert.equal(st.hasFace, true);

    const vec = makeUnitVec(1.7);
    const incoming = {
      v: 1 as const,
      nickname: "小橙",
      preferredCalling: "阿橙",
      bio: "喜欢种田和摄影的夜猫子",
      likes: ["星露谷", "手冲咖啡"],
      dislikes: ["香菜"],
      basicInfo: { city: "杭州", mbti: "INFP" },
      avatarBase64: TINY_PNG_B64,
      faceBase64: TINY_PNG_B64,
      voiceprintVecs: [vec],
    };
    const insp = inspectProfileCard(incoming);
    assert.equal(insp.isEmpty, false);
    assert.ok(insp.modules.includes("avatar"));
    assert.ok(insp.modules.includes("face"));
    assert.ok(insp.modules.includes("voiceprint"));

    const prev = previewImportedProfileCard(incoming);
    assert.equal(prev.ok, true);
    assert.equal(prev.preview?.hasAvatar, true);
    assert.equal(prev.preview?.hasFace, true);
    assert.equal(prev.preview?.voiceprintCount, 1);

    const committed = await commitImportedProfileCard(incoming, { faceExtractor: fakeSingleFace });
    assert.equal(committed.ok, true);
    assert.equal(committed.created, true);
    assert.ok(committed.personId && committed.personId > 0);
    createdId = committed.personId!;
    assert.match(committed.message, /头像/);
    assert.match(committed.message, /自拍/);
    assert.match(committed.message, /声纹/);
    assert.match(committed.message, /喜好/);

    const badFaceCommit = await commitImportedProfileCard(
      { v: 1, nickname: "小蓝", likes: ["电影"], faceBase64: TINY_PNG_B64 },
      { faceExtractor: fakeNoFace },
    );
    assert.equal(badFaceCommit.ok, true);
    assert.ok(!badFaceCommit.modules.includes("face"), "非人脸图不得录入人脸模块");
    assert.match(badFaceCommit.message, /未通过单人正脸核验/);
    if (badFaceCommit.personId) {
      assert.equal(faceFile(badFaceCommit.personId), null, "被拦下的人脸图不得落盘到 people-faces");
    }

    assert.ok(avatarFile(createdId), "展示头像应独立落盘");
    assert.ok(faceFile(createdId), "识别人脸照应独立落盘");
    assert.notEqual(avatarFile(createdId), faceFile(createdId));

    const nfs = nearfieldVoiceprints().filter((v) => v.personId === createdId);
    assert.equal(nfs.length, 1);
    assert.equal(nfs[0].source, "profile_card");
    const savedCard = getPersonProfileCard(createdId);
    assert.equal(savedCard?.preferredCalling, "阿橙");
    assert.deepEqual(savedCard?.likes, ["星露谷", "手冲咖啡"]);
    assert.deepEqual(savedCard?.dislikes, ["香菜"]);

    const detail = personDetail(createdId);
    assert.equal(detail?.hasAvatar, true);
    assert.equal(detail?.hasFace, true);
    assert.equal(detail?.profileCard?.bio, "喜欢种田和摄影的夜猫子");

    const now = new Date().toISOString();
    mergedTargetId = Number(
      peopleDb()!.prepare(
        "insert into people (label, named_by_owner, is_owner, first_heard_at, last_heard_at, encounter_count, label_source) values ('老同学备注', 1, 0, ?, ?, 0, 'owner')",
      ).run(now, now).lastInsertRowid,
    );
    const merged = await commitImportedProfileCard({ v: 1, nickname: "新网名", bio: "最近在学吉他" }, { targetPersonId: mergedTargetId });
    assert.equal(merged.ok, true);
    assert.equal(merged.created, false);
    assert.equal(merged.personLabel, "老同学备注", "合并导入不得覆盖主人手动设置的备注名");

    const code = encodeInlineProfileCard({ v: 1, nickname: "阿青", likes: ["桌游"] });
    const decoded = await resolveProfileCardInput(code);
    assert.equal(decoded.ok, true);
    if (decoded.ok) assert.equal(decoded.payload.nickname, "阿青");
  } finally {
    if (createdId) { clearPersonAvatar(createdId); clearPersonFace(createdId); }
    if (mergedTargetId) { clearPersonAvatar(mergedTargetId); clearPersonFace(mergedTargetId); }
    closePeopleForTest();
    _setProfileCardDirForTest(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("🗣 Sortformer v2.1 分段切片：重叠语音显式标 overlap 且绝不丢失单人轮换边界", () => {
  const { segments, overlaps } = splitNonOverlappingTurns([
    { start: 0.0, end: 3.0, speaker: 0 },
    { start: 2.0, end: 5.0, speaker: 1 },
    { start: 6.0, end: 8.5, speaker: 0 },
  ]);
  assert.equal(segments.length, 4);
  assert.deepEqual(segments[0], { start: 0, end: 2, speaker: 0, overlap: false, speakers: [0] });
  assert.deepEqual(segments[1], { start: 2, end: 3, speaker: -1, overlap: true, speakers: [0, 1] });
  assert.deepEqual(segments[2], { start: 3, end: 5, speaker: 1, overlap: false, speakers: [1] });
  assert.deepEqual(segments[3], { start: 6, end: 8.5, speaker: 0, overlap: false, speakers: [0] });
  assert.equal(overlaps.length, 1);
  assert.deepEqual(overlaps[0], { start: 2, end: 3, speakers: [0, 1] });
});

test("👂 3s 短窗主人在场：未校准绝不虚报 present + 攒够跨日正负例后自动校准命中", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-pres-"));
  const calPath = path.join(tmpDir, "owner-presence-cal.json");
  _setPresenceCalFileForTest(calPath);
  try {
    const spans = presenceWindows(16000 * 6);
    assert.equal(spans.length, 3);

    const pcm = new Float32Array(16000 * 5);
    for (let i = 0; i < pcm.length; i++) {
      pcm[i] = i < 8000 ? 0.001 : 0.2 * Math.sin((2 * Math.PI * 440 * i) / 16000);
    }
    const cond = measurePresenceCondition(pcm.subarray(0, 16000 * 3), "phone");
    assert.equal(cond.field, "near");
    assert.equal(cond.noise, "quiet");

    const ownerVec = Float32Array.from(makeUnitVec(2.3));
    const fakeEmbed = () => Float32Array.from(ownerVec);

    const uncal = analyzeOwnerPresence(pcm, [ownerVec], { device: "phone", embedFn: fakeEmbed });
    assert.equal(uncal.calibrated, false);
    assert.equal(uncal.present, false);
    assert.ok(uncal.peakSim > 0.99);

    for (let i = 0; i < 5; i++) {
      recordOwnerPresenceAnswer({ conditionKey: cond.key, sim: 0.45 + i * 0.02, answer: "yes", dayKey: i < 3 ? "2026-12-18" : "2026-12-19" });
      recordOwnerPresenceAnswer({ conditionKey: cond.key, sim: 0.14 + i * 0.02, answer: "no", dayKey: i < 3 ? "2026-12-18" : "2026-12-19" });
    }
    const calRes = analyzeOwnerPresence(pcm, [ownerVec], { device: "phone", embedFn: fakeEmbed });
    assert.equal(calRes.calibrated, true);
    assert.equal(calRes.present, true);
    assert.ok(calRes.hitCount >= 1);
  } finally {
    _setPresenceCalFileForTest(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("💬 回复推荐 & 多人屋里语境：自动注入对方自填资料卡喜好/避雷 + 访客上次记忆 + 多人节奏提示", () => {
  const card = {
    nickname: "阿明",
    preferredCalling: "明明",
    bio: "爱喝美式的游戏玩家",
    likes: ["星露谷", "桌游"],
    dislikes: ["香菜"],
    modules: ["nickname", "likes", "dislikes"],
    source: "self_card" as const,
    importedAt: "2026-12-19T00:00:00Z",
  };
  const cardLine = formatProfileCardForPrompt(card);
  assert.match(cardLine, /希望称呼：明明/);
  assert.match(cardLine, /喜好\/常聊：星露谷、桌游/);
  assert.match(cardLine, /不太聊\/避雷：香菜/);

  const prompt = replyPrompt({
    who: "阿明",
    relation: "朋友",
    recent: ["阿明 [12-19 18:00]：晚上吃什么呀"],
    mine: ["都可以"],
    tone: [],
    selfProfileCard: cardLine,
  });
  assert.match(prompt, /对方通过 Partita 资料卡自填的偏好、称呼与避雷/);
  assert.match(prompt, /香菜/);

  const roomCtx = formatRoomPeopleContext(
    [
      { role: "guest", personId: 10, label: "阿明", lastActive: Date.now() },
      { role: "stranger", personId: 11, label: "小周", lastActive: Date.now() },
    ],
    (pid) => ({
      id: pid,
      label: pid === 10 ? "阿明" : "小周",
      namedByOwner: true,
      isFirstTime: false,
      encounterCount: 3,
      firstHeardAt: "2026-12-01T00:00:00Z",
      lastHeardAt: "2026-12-19T00:00:00Z",
      frequencyHint: "最近常听见（共 3 次）",
    }),
    Date.now(),
    {
      lookupProfileCard: (pid) => (pid === 10 ? card : null),
      lookupRecentMemories: (pid) => (pid === 10 ? ["阿明在场说：周末想去逛展"] : []),
    },
  );
  assert.match(roomCtx, /自填资料卡：/);
  assert.match(roomCtx, /此前在场聊过：阿明在场说：周末想去逛展/);
  assert.match(roomCtx, /多人交谈节奏：/);
});

test("🛡 人脸核验细粒度拦截（小脸/模糊/0脸/多人）+ 公开示范朗读句 + PCM16 解码", async () => {
  assert.ok(PROFILE_CARD_VOICE_PROMPTS.length >= 3);
  assert.equal(PROFILE_CARD_VOICE_PROMPTS[0], "东南西北，春夏秋冬，甲乙丙丁，一二三四五六。", "默认声纹示范句应为第三组中性词数字串");
  for (const s of PROFILE_CARD_VOICE_PROMPTS) {
    assert.ok(s.length >= 16 && s.length <= 45, "示范句长度应适中、适合 3~5 秒自然读完");
  }

  const smallFace = await validateSingleFaceImage(TINY_PNG_BUF, {
    extractor: async () => [{ box: [0, 0, 32, 32], score: 0.95, vec: makeUnitVec(1.1, 128) }],
  });
  assert.equal(smallFace.ok, false);
  assert.equal(smallFace.reason, "face_too_small_or_blurry");

  const lowScore = await validateSingleFaceImage(TINY_PNG_BUF, {
    extractor: async () => [{ box: [0, 0, 100, 100], score: 0.52, vec: makeUnitVec(1.1, 128) }],
  });
  assert.equal(lowScore.ok, false);
  assert.equal(lowScore.reason, "face_too_small_or_blurry");

  const good = await validateSingleFaceImage(TINY_PNG_BUF, {
    extractor: async () => [{ box: [0, 0, 100, 100], score: 0.94, vec: makeUnitVec(1.1, 128) }],
  });
  assert.equal(good.ok, true);
  assert.equal(good.faceCount, 1);

  const rawPcm = Buffer.alloc(8);
  rawPcm.writeInt16LE(16384, 0);
  rawPcm.writeInt16LE(-16384, 2);
  rawPcm.writeInt16LE(0, 4);
  rawPcm.writeInt16LE(32767, 6);
  const f32 = pcm16BufferToFloat32(rawPcm);
  assert.equal(f32.length, 4);
  assert.ok(Math.abs(f32[0] - 0.5) < 0.01);
  assert.ok(Math.abs(f32[1] + 0.5) < 0.01);
});
