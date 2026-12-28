import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import Database from "better-sqlite3";
import {
  _setLiveVoiceClipsDirForTest,
  countLiveVoiceClipsByPerson,
  encodePcm16Wav,
  listLiveVoiceClips,
  MAX_LIVE_CLIPS_PER_PERSON,
  recentPersonUtterances,
  saveLiveVoiceClip,
} from "./liveVoiceClips";
import {
  addPerson,
  addUtterance,
  addVoiceprint,
  closePeopleForTest,
  initPeople,
  knownAndIgnoredNames,
  listAmbiguousNames,
  markAmbiguousName,
  peopleDb,
  renamePerson,
  setPersonStatus,
  unmarkAmbiguousName,
} from "./people";
import {
  createOfflinePerson,
  deletePerson,
  importAddressBook,
  listPeopleCards,
  mentionBriefs,
  mergePersons,
  noteOwnerWxid,
  peopleMentioned,
  personDetail,
  personForWechat,
  recordWechatMessages,
  setCalledAs,
} from "./peopleGraph";
import { setPrivacy } from "./privacy";
import { findOwnerSentPrivateWxids, syncWechatInteractionVisibility } from "./wechat/ownerInteract";
import { WX_TYPE, type WxMessage } from "./wechat/pullClient";

function setupTempEnv(): { dir: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-people-mgr-"));
  const clipsDir = path.join(dir, "live-voice-clips");
  _setLiveVoiceClipsDirForTest(clipsDir);
  closePeopleForTest();
  assert.ok(initPeople(":memory:"));
  return {
    dir,
    cleanup: () => {
      closePeopleForTest();
      _setLiveVoiceClipsDirForTest(null);
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("🎙 电脑麦试听语音留存（≤3条/人、WAV头正确、删人连音频一起清）与「无法判断」暂存状态", () => {
  const env = setupTempEnv();
  try {
    const pid = addPerson("某人1");
    assert.ok(pid > 0);
    addVoiceprint(pid, new Float32Array(192).fill(0.1));
    addUtterance({ personId: pid, text: "下周二开会吗", addressedToPet: false, peakRms: 0.08 });

    const tone = new Float32Array(16000).fill(0.2);
    const wav = encodePcm16Wav(tone);
    assert.equal(wav.toString("ascii", 0, 4), "RIFF");
    assert.equal(wav.toString("ascii", 8, 12), "WAVE");
    assert.equal(wav.length, 44 + 16000 * 2);

    setPrivacy(true);
    assert.equal(saveLiveVoiceClip(pid, tone, "隐私不留", 0.09, 1000), 0);
    setPrivacy(false);

    assert.equal(saveLiveVoiceClip(pid, new Float32Array(Math.floor(16000 * 0.3)).fill(0.1), "太短", 0.08, 1200), 0);

    for (let i = 1; i <= 4; i++) {
      const id = saveLiveVoiceClip(pid, new Float32Array(Math.floor(16000 * (0.8 + i * 0.3))).fill(0.1), `第${i}句示例`, 0.05 * i, 1000 + i * 1000);
      assert.ok(id > 0);
    }
    const clips = listLiveVoiceClips(pid);
    assert.equal(clips.length, MAX_LIVE_CLIPS_PER_PERSON);
    assert.equal(countLiveVoiceClipsByPerson().get(pid), MAX_LIVE_CLIPS_PER_PERSON);
    assert.equal(recentPersonUtterances(pid, 5)[0]?.text, "下周二开会吗");

    let card = listPeopleCards().find((c) => c.id === pid)!;
    assert.equal(card.unclaimedLiveVoice, true);
    assert.equal(card.status, "active");
    assert.equal(card.clipCount, MAX_LIVE_CLIPS_PER_PERSON);

    assert.equal(setPersonStatus(pid, "uncertain"), true);
    card = listPeopleCards().find((c) => c.id === pid)!;
    assert.equal(card.status, "uncertain");
    assert.equal(card.unclaimedLiveVoice, false, "标无法判断后不再占待认领电脑麦角标");
    assert.equal(personDetail(pid)?.liveClips?.length, MAX_LIVE_CLIPS_PER_PERSON);

    assert.equal(renamePerson(pid, "阿木"), true);
    assert.equal(listPeopleCards().find((c) => c.id === pid)?.status, "active");

    assert.equal(deletePerson(pid, false), true);
    assert.equal(fs.readdirSync(path.join(env.dir, "live-voice-clips")).length, 0);
  } finally {
    env.cleanup();
  }
});

test("🏷 多人共用称呼（按场景区分）与无微信线下人物：绝不把同名两位老师强绑成同一位", () => {
  const env = setupTempEnv();
  try {
    assert.equal(markAmbiguousName(["周老师"], "multi", "涉及两位不同课程的老师"), true);
    assert.ok(knownAndIgnoredNames().ignored.has("周老师"));
    assert.equal(listAmbiguousNames()[0]?.mode, "multi");

    const wxPid = personForWechat("wxid_prof_a", "周明", "address_book", true);
    assert.deepEqual(setCalledAs(wxPid, "周老师", true, { allowShared: true, sceneHint: "统计课" }), { ok: true });

    const noScene = peopleMentioned("周老师明天要收作业", 4);
    assert.equal(noScene.length, 1);
    assert.equal(noScene[0].ambiguousMulti, true);
    assert.match(mentionBriefs("周老师明天要收作业")[0] ?? "", /多人共用称呼/);

    const withSceneA = peopleMentioned("统计课的周老师明天收作业", 4);
    assert.equal(withSceneA.length, 1);
    assert.equal(withSceneA[0].id, wxPid);
    assert.equal(withSceneA[0].ambiguousMulti, undefined);

    const offPid = createOfflinePerson("周老师（实验课）", "周老师", "实验课");
    assert.ok(offPid > 0);
    const detailB = personDetail(offPid)!;
    assert.deepEqual(detailB.wechatIds, [], "线下人物不需要微信号");
    assert.ok(detailB.callings?.some((c) => c.calling === "周老师" && c.sceneHint === "实验课" && c.sharedWith.includes("周明")));

    const hitB = peopleMentioned("实验课周老师说不用带纸质表", 4);
    assert.equal(hitB.length, 1);
    assert.equal(hitB[0].id, offPid);
    assert.equal(hitB[0].others.length, 0);

    const both = peopleMentioned("周老师发消息了", 4);
    assert.equal(both[0].others.length, 1);
    assert.equal(both[0].ambiguousMulti, true);

    assert.equal(unmarkAmbiguousName("周老师"), true);
    assert.equal(listAmbiguousNames().length, 0);
  } finally {
    env.cleanup();
  }
});

test("🧹 按主人是否主动发消息/回复过滤零交集微信联系人（不删声纹，发消息后自动回主列表）", () => {
  const env = setupTempEnv();
  try {
    const ownerWx = "wxid_owner_demo";
    const friendWx = "wxid_friend_active";
    const oneWayWx = "wxid_stranger_oneway";
    const voiceBookWx = "wxid_group_voice_only";

    noteOwnerWxid(ownerWx);
    importAddressBook([
      { wxid: friendWx, remark: "常聊好友", msg_count: 15 },
      { wxid: oneWayWx, remark: "单向群发号", msg_count: 3 },
    ]);
    const vbPid = personForWechat(voiceBookWx, "大群路人", "voice_book", false);
    assert.ok(vbPid > 0);
    assert.equal(listPeopleCards().some((c) => c.id === vbPid), false, "voice_book 新建人默认不放主列表");

    const decRoot = path.join(env.dir, "decrypted");
    const msgDir = path.join(decRoot, "message");
    fs.mkdirSync(msgDir, { recursive: true });
    const mdb = new Database(path.join(msgDir, "message_0.db"));
    mdb.exec("CREATE TABLE Name2Id (user_name TEXT)");
    const ownerRowId = Number(mdb.prepare("INSERT INTO Name2Id (user_name) VALUES (?)").run(ownerWx).lastInsertRowid);
    const friendRowId = Number(mdb.prepare("INSERT INTO Name2Id (user_name) VALUES (?)").run(friendWx).lastInsertRowid);
    const oneWayRowId = Number(mdb.prepare("INSERT INTO Name2Id (user_name) VALUES (?)").run(oneWayWx).lastInsertRowid);

    const md5 = (s: string) => crypto.createHash("md5").update(s).digest("hex");
    const tFriend = `Msg_${md5(friendWx)}`;
    const tOneWay = `Msg_${md5(oneWayWx)}`;
    mdb.exec(`CREATE TABLE [${tFriend}] (real_sender_id INTEGER, local_type INTEGER, create_time INTEGER)`);
    mdb.exec(`CREATE TABLE [${tOneWay}] (real_sender_id INTEGER, local_type INTEGER, create_time INTEGER)`);
    mdb.prepare(`INSERT INTO [${tFriend}] VALUES (?, 1, 1795000000)`).run(friendRowId);
    mdb.prepare(`INSERT INTO [${tFriend}] VALUES (?, 1, 1795000010)`).run(ownerRowId);
    mdb.prepare(`INSERT INTO [${tOneWay}] VALUES (?, 1, 1795000000)`).run(oneWayRowId);
    mdb.prepare(`INSERT INTO [${tOneWay}] VALUES (?, 10000, 1795000005)`).run(ownerRowId);
    mdb.close();

    const sent = findOwnerSentPrivateWxids(decRoot, new Set([ownerWx]), [friendWx, oneWayWx, voiceBookWx]);
    assert.equal(sent.has(friendWx), true);
    assert.equal(sent.has(oneWayWx), false);
    assert.equal(sent.has(voiceBookWx), false);

    const res = syncWechatInteractionVisibility({ decrypted: decRoot });
    assert.equal(res.usedDecryptedDb, true);
    assert.equal(res.main, 1);
    assert.equal(res.background, 2);

    assert.deepEqual(listPeopleCards().map((c) => c.label), ["常聊好友"]);
    assert.equal(listPeopleCards({ includeBackground: true }).length, 3);

    const replyMsg: WxMessage = {
      id: "m1",
      sender: ownerWx,
      name: "我",
      ts: 1795900000,
      type: WX_TYPE.TEXT,
      content: "收到谢谢",
      self: true,
    };
    recordWechatMessages({ id: oneWayWx, name: "单向群发号", isGroup: false }, [replyMsg]);
    assert.deepEqual(listPeopleCards().map((c) => c.label).sort(), ["单向群发号", "常聊好友"]);

    const guestId = addPerson("某人9");
    saveLiveVoiceClip(guestId, new Float32Array(16000).fill(0.15), "你好呀", 0.08, 2000);
    const friendId = listPeopleCards().find((c) => c.label === "常聊好友")!.id;
    assert.equal(mergePersons(friendId, guestId), true);
    assert.equal(personDetail(friendId)?.liveClips?.length, 1);
  } finally {
    env.cleanup();
  }
});
