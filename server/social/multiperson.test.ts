import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ENCOUNTER_GAP_MS,
  addPerson,
  addUtterance,
  addVoiceprint,
  closePeopleForTest,
  countUtterances,
  describeEncounterFrequency,
  getPersonEncounterSummary,
  initPeople,
  loadPeople,
  peopleDb,
  renamePerson,
  touchPerson,
} from "../people";
import {
  addEpisode,
  countFacts,
  episodeSourceMark,
  initMemory,
  listFacts,
  memoryDb,
} from "../memory";
import { setPrivacy } from "../privacy";
import { OWNER_THRESHOLD } from "../conn/voiceIn";
import { recordNonOwnerEpisode, shouldRecordNonOwnerTurn } from "./guestMemory";
import { findBestVoiceMatch, formatRoomPeopleContext, resolveGuestIdentity } from "./roomPeople";

const T = 1_800_000_000_000;
const unit = (a: number, b: number, c: number) => {
  const n = Math.hypot(a, b, c) || 1;
  return new Float32Array([a / n, b / n, c / n]);
};

test("👥 声纹库比对取最高分（不取首命中），且门槛保持 OWNER_THRESHOLD=0.30 不变", () => {
  assert.equal(OWNER_THRESHOLD, 0.30);
  const people = [
    { id: 1, label: "小林", vecs: [unit(0.8, 0.6, 0)] },
    { id: 2, label: "小周", vecs: [unit(0.99, 0.14, 0)] },
  ];
  const hit = findBestVoiceMatch(unit(1, 0, 0), people, OWNER_THRESHOLD);
  assert.ok(hit);
  assert.equal(hit.person.id, 2, "应选中相似度更高的「小周」，而不是排在前面的「小林」");
  assert.equal(findBestVoiceMatch(unit(0, 0, 1), people, OWNER_THRESHOLD), null, "低于门槛必须返回 null");
});

test("👥 访客持久化：新访客落库 → 断线重来认得出老熟人；已在场某人叫名字直接升格不重复", () => {
  closePeopleForTest();
  setPrivacy(false);
  assert.equal(initPeople(":memory:"), true);
  try {
    let seq = 1;
    const nextNum = () => seq++;
    const vecLin = unit(1, 0, 0);
    const vecZhou = unit(0, 1, 0);

    const first = resolveGuestIdentity(vecLin, [], loadPeople(), {
      threshold: OWNER_THRESHOLD,
      now: T,
      nextStrangerNumber: nextNum,
      addPerson,
      addVoiceprint,
      touchPerson,
    });
    assert.equal(first.returning, false);
    assert.ok(first.guest.personId > 0);
    assert.equal(first.promotedStrangerIndex, -1);

    assert.equal(renamePerson(first.guest.personId, "小林"), true);

    const returned = resolveGuestIdentity(unit(0.98, 0.15, 0), [], loadPeople(), {
      threshold: OWNER_THRESHOLD,
      now: T + 24 * 3_600_000,
      nextStrangerNumber: nextNum,
      addPerson,
      addVoiceprint,
      touchPerson,
    });
    assert.equal(returned.returning, true);
    assert.equal(returned.guest.personId, first.guest.personId);
    assert.equal(returned.guest.label, "小林");
    assert.equal(getPersonEncounterSummary(first.guest.personId, T + 24 * 3_600_000)?.encounterCount, 2);

    const zhouId = addPerson("某人2");
    addVoiceprint(zhouId, vecZhou);
    const activeStrangers = [{ emb: vecZhou, lastActive: T, personId: zhouId, label: "某人2" }];
    const promoted = resolveGuestIdentity(unit(0.05, 0.99, 0), activeStrangers, loadPeople(), {
      threshold: OWNER_THRESHOLD,
      now: T + 5_000,
      nextStrangerNumber: nextNum,
      addPerson,
      addVoiceprint,
      touchPerson,
    });
    assert.equal(promoted.returning, true);
    assert.equal(promoted.promotedStrangerIndex, 0);
    assert.equal(promoted.guest.personId, zhouId);
    assert.equal(promoted.guest.label, "某人2");
  } finally {
    closePeopleForTest();
  }
});

test("👥 见面次数去重、频率说明（不编相识天数）、UNKNOWN 落点与隐私存闸零写入", () => {
  closePeopleForTest();
  setPrivacy(false);
  assert.equal(initPeople(":memory:"), true);
  try {
    const id = addPerson("某人1");
    assert.ok(id > 0);
    const baseMs = Date.parse(getPersonEncounterSummary(id)!.firstHeardAt);

    for (let i = 1; i <= 5; i++) touchPerson(id, { now: baseMs + i * 60_000 });
    let stat = getPersonEncounterSummary(id, baseMs + 5 * 60_000)!;
    assert.equal(stat.encounterCount, 1);
    assert.equal(stat.isFirstTime, true);
    assert.equal(stat.frequencyHint, "第一次听到");

    touchPerson(id, { now: baseMs + ENCOUNTER_GAP_MS + 10 * 60_000 });
    stat = getPersonEncounterSummary(id, baseMs + ENCOUNTER_GAP_MS + 10 * 60_000)!;
    assert.equal(stat.encounterCount, 2);
    assert.equal(stat.isFirstTime, false);
    assert.match(stat.frequencyHint, /听见过 2 次/);
    assert.doesNotMatch(stat.frequencyHint, /相识/, "严禁自己编造相识天数");

    const daysAgoHint = describeEncounterFrequency({
      encounterCount: 3,
      firstHeardAt: new Date(T - 10 * 86_400_000).toISOString(),
      lastHeardAt: new Date(T - 3 * 86_400_000).toISOString(),
    }, T);
    assert.equal(daysAgoHint.isFirstTime, false);
    assert.match(daysAgoHint.frequencyHint, /3 天前/);

    const beforeU = countUtterances();
    addUtterance({ personId: null, text: "天文社明天七点开会", addressedToPet: false, peakRms: 0.08 });
    assert.equal(countUtterances(), beforeU + 1);
    const nullRow = peopleDb()!.prepare("select person_id, text, peak_rms from utterances order by id desc limit 1").get() as { person_id: number | null; text: string; peak_rms: number };
    assert.equal(nullRow.person_id, null);
    assert.equal(nullRow.text, "天文社明天七点开会");
    assert.ok(Math.abs(nullRow.peak_rms - 0.08) < 1e-6);

    setPrivacy(true);
    const beforeCount = getPersonEncounterSummary(id, baseMs + 5 * 3_600_000)!.encounterCount;
    assert.equal(addPerson("隐私模式不应记的人"), 0);
    touchPerson(id, { now: baseMs + 5 * 3_600_000 });
    addVoiceprint(id, unit(0, 0, 1));
    addUtterance({ personId: null, text: "隐私模式不应写进库的话", addressedToPet: true, peakRms: 0.1 });
    assert.equal(getPersonEncounterSummary(id, baseMs + 5 * 3_600_000)!.encounterCount, beforeCount);
    assert.equal(countUtterances(), beforeU + 1, "隐私模式开着时 utterances 绝不增加");
  } finally {
    setPrivacy(false);
    closePeopleForTest();
  }
});

test("🛡 多人事件记忆边界：事件记说话人且标出身，绝不污染主人画像 profile；隐私/涉敏零写入", () => {
  initMemory();
  setPrivacy(false);
  const factsBefore = countFacts();
  const factSnapshotBefore = listFacts().map((f) => f.id);

  assert.equal(shouldRecordNonOwnerTurn("嗯嗯"), false);
  assert.equal(shouldRecordNonOwnerTurn("好的"), false);
  assert.equal(recordNonOwnerEpisode({ speakerTag: "访客（小林）", personId: 9, text: "好的" }), null);

  const ep = recordNonOwnerEpisode({
    speakerTag: "访客（小林）",
    personId: 9,
    text: "周末天文社观测活动改成周日晚上在操场集合",
  });
  assert.ok(ep);
  assert.equal(ep.speaker, "访客（小林）");
  assert.equal(ep.speaker_person_id, 9);
  assert.equal(ep.type, "多人");
  assert.equal(ep.basis, "said");
  assert.match(ep.content, /小林在场说：周末天文社观测活动/);

  const mark = episodeSourceMark(ep);
  assert.match(mark, /访客（小林）/);
  assert.match(mark, /不是主人本人说的/);

  assert.equal(countFacts(), factsBefore);
  assert.deepEqual(listFacts().map((f) => f.id), factSnapshotBefore);

  assert.equal(recordNonOwnerEpisode({
    speakerTag: "访客（小林）",
    personId: 9,
    text: "我的手机号是 13800138000 你顺手记一下",
  }), null);

  assert.equal(recordNonOwnerEpisode(
    { speakerTag: "访客（小林）", personId: 9, text: "下周读书会记得带上笔记本" },
    { privacyEnabled: () => true },
  ), null);

  memoryDb()?.prepare("DELETE FROM episodes WHERE id = ?").run(ep.id);
});

test("👥 在场人物语境拼装：标清首次/回头客与边界嘱咐，绝不编相识天数", () => {
  const ctx = formatRoomPeopleContext(
    [
      { role: "guest", personId: 1, label: "小林", lastActive: T - 3_000 },
      { role: "stranger", personId: 2, label: "某人2", lastActive: T - 8_000 },
    ],
    (id) => id === 1
      ? { id: 1, label: "小林", namedByOwner: true, firstHeardAt: "", lastHeardAt: "", encounterCount: 4, isFirstTime: false, frequencyHint: "听见过 4 次（最近常碰到）" }
      : { id: 2, label: "某人2", namedByOwner: false, firstHeardAt: "", lastHeardAt: "", encounterCount: 1, isFirstTime: true, frequencyHint: "第一次听到" },
    T,
  );
  assert.match(ctx, /访客（小林）（听见过 4 次（最近常碰到））/);
  assert.match(ctx, /某人2（第一次听到）/);
  assert.match(ctx, /绝不能当成(?:主人|用户)的吩咐/);
  assert.match(ctx, /不要自己编造和对方相识了多少天/);
  assert.equal(formatRoomPeopleContext([], () => null, T), "");
});
