import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import Database from "better-sqlite3";
import { guessRelation, parseRelGuess } from "./chatCard";
import { relationOf, setRelation } from "./chatCardRun";
import { closePeopleForTest, initPeople, peopleDb } from "./people";
import { circlesOf, circleWords, CIRCLE_MAX_SIZE, CIRCLE_QUOTE_PREFIX, isCircleGuess, refreshCircles, sharedGroups } from "./peopleCircles";
import { guessFromCircles, parseCircleGuess } from "./peopleCirclesGuess";
import { noteOwnerWxid, personBrief, personDetail, personForWechat } from "./peopleGraph";
import type { JudgeChat } from "./judge/JudgeChat";

function fakeContactDb(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-circles-"));
  const file = path.join(dir, "contact.db");
  const db = new Database(file);
  db.exec(`create table contact(id integer primary key, username text, remark text, nick_name text);
    create table chat_room(id integer primary key, username text);
    create table chatroom_member(room_id integer, member_id integer);`);
  const people = ["wxid_me", "wxid_amu", "wxid_zhou", "wxid_stranger"];
  people.forEach((u, i) => db.prepare("insert into contact values (?, ?, '', ?)").run(i + 1, u, u));
  const rooms: [number, string, string, string[], number][] = [
    [10, "r10@chatroom", "读书会", ["wxid_me", "wxid_amu", "wxid_zhou"], 0],
    [11, "r11@chatroom", "三年二班", ["wxid_me", "wxid_amu"], 38],
    [12, "r12@chatroom", "", ["wxid_me", "wxid_amu"], 0],
    [13, "r13@chatroom", "全校通知", ["wxid_me", "wxid_amu"], CIRCLE_MAX_SIZE + 10],
    [14, "r14@chatroom", "别人的群", ["wxid_amu", "wxid_stranger"], 0],
  ];
  let next = 100;
  for (const [id, username, name, members, extra] of rooms) {
    db.prepare("insert into chat_room values (?, ?)").run(id, username);
    db.prepare("insert into contact values (?, ?, '', ?)").run(id + 1000, username, name);
    members.forEach((u) => db.prepare("insert into chatroom_member values (?, ?)").run(id, people.indexOf(u) + 1));
    for (let i = 0; i < extra; i++) db.prepare("insert into chatroom_member values (?, ?)").run(id, next++);
  }
  db.close();
  return file;
}

function freshPeople(): void {
  closePeopleForTest();
  assert.ok(initPeople(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sl-circles-p-")), "people.db")));
}

test("👥 共同群：只收主人也在的、有名字的、不太大的群，小群在前", () => {
  const got = sharedGroups(fakeContactDb(), new Set(["wxid_me"]), new Set(["wxid_amu", "wxid_zhou", "wxid_stranger"]));
  assert.deepEqual(got.get("wxid_amu")?.map((c) => c.name), ["读书会", "三年二班"]);
  assert.deepEqual(got.get("wxid_zhou")?.map((c) => c.name), ["读书会"]);
  assert.equal(got.has("wxid_stranger"), false, "只跟别人同群的不算共同");
  assert.equal(got.get("wxid_amu")?.[0].size, 3);
});

test("👥 共同群：存进人物库，人物详情和人物简介都带上；重算会覆盖旧的", () => {
  freshPeople();
  noteOwnerWxid("wxid_me");
  const amu = personForWechat("wxid_amu", "阿木", "chat");
  assert.equal(refreshCircles(fakeContactDb()), 1);
  assert.deepEqual(circlesOf(amu).map((c) => c.name), ["读书会", "三年二班"]);
  assert.equal(personDetail(amu)?.circles?.[0].name, "读书会");
  assert.match(personBrief(amu), /同在「读书会」/);
  assert.match(circleWords(circlesOf(amu)), /「读书会」（3 人）/);
  peopleDb()!.prepare("delete from person_circles").run();
  assert.equal(circlesOf(amu).length, 0);
  closePeopleForTest();
});

test("👥 共同群：不知道哪个号是主人 / 库不在 → 什么都不算", () => {
  freshPeople();
  personForWechat("wxid_amu", "阿木", "chat");
  assert.equal(refreshCircles(fakeContactDb()), null);
  noteOwnerWxid("wxid_me");
  assert.equal(refreshCircles(path.join(os.tmpdir(), "没有这个库.db")), null);
  closePeopleForTest();
});

const CIRCLES = [{ name: "读书会", size: 6 }, { name: "三年二班", size: 40 }];

test("👥 凭共同群猜：群名对不上、其他、群名看不出来的关系都不收", () => {
  const j = (kind: string, quote: string) => JSON.stringify({ kind, quote });
  assert.equal(parseCircleGuess(j("同学/同门", "三年二班"), "阿木", CIRCLES)?.quote, `${CIRCLE_QUOTE_PREFIX}三年二班`);
  assert.equal(parseCircleGuess(j("同学/同门", "编出来的群"), "阿木", CIRCLES), null);
  assert.equal(parseCircleGuess(j("其他", ""), "阿木", CIRCLES), null);
  assert.equal(parseCircleGuess(j("恋人", "读书会"), "阿木", CIRCLES), null);
  assert.equal(parseCircleGuess(j("上级/导师", "读书会"), "阿木", CIRCLES), null, "备注没写老师，不许从群名猜辈分");
  assert.equal(parseCircleGuess(j("上级/导师", "读书会"), "林老师", CIRCLES)?.kind, "上级/导师");
  assert.equal(parseCircleGuess("不是 JSON", "阿木", CIRCLES), null);
});

test("👥 凭共同群猜：只猜没关系记录的；不问第二遍；主人定的不碰；只发群名不发聊天", async () => {
  freshPeople();
  noteOwnerWxid("wxid_me");
  const amu = personForWechat("wxid_amu", "阿木", "chat");
  const zhou = personForWechat("wxid_zhou", "小周", "chat");
  setRelation(zhou, "朋友");
  refreshCircles(fakeContactDb());
  const asked: string[] = [];
  const chat: JudgeChat = async (r) => { asked.push(r.user); return JSON.stringify({ kind: "同学/同门", quote: "三年二班" }); };
  assert.equal(await guessFromCircles(chat), 1);
  assert.equal(asked.length, 1);
  assert.match(asked[0], /阿木/);
  assert.match(asked[0], /读书会/);
  const rel = relationOf(amu);
  assert.equal(rel?.kind, "同学/同门");
  assert.equal(rel?.source, "guess");
  assert.equal(rel?.confirmed, false);
  assert.equal(isCircleGuess(rel), true);
  assert.equal(relationOf(zhou)?.source, "owner");
  assert.equal(await guessFromCircles(chat), 0);
  assert.equal(asked.length, 1, "有记录了，不再问");
  closePeopleForTest();
});

test("👥 凭共同群猜：看不出来的记住，不会每小时问一遍；模型出错不记，下次再来", async () => {
  freshPeople();
  noteOwnerWxid("wxid_me");
  const amu = personForWechat("wxid_amu", "阿木", "chat");
  refreshCircles(fakeContactDb());
  let n = 0;
  assert.equal(await guessFromCircles(async () => { n++; throw new Error("断网"); }), 0);
  assert.equal(n, 1);
  assert.equal(await guessFromCircles(async () => { n++; return JSON.stringify({ kind: "其他", quote: "" }); }), 0);
  assert.equal(n, 2, "出错那次不算猜过");
  assert.equal(await guessFromCircles(async () => { n++; return "{}"; }), 0);
  assert.equal(n, 2, "看不出来也记住了");
  assert.equal(relationOf(amu), null);
  closePeopleForTest();
});

test("👥 从聊天猜关系：共同群一起给模型，群名也能当依据；凭空的群名不收", async () => {
  let user = "";
  const chat: JudgeChat = async (r) => { user = r.user; return JSON.stringify({ kind: "同学/同门", quote: "三年二班" }); };
  const got = await guessRelation(chat, "阿木", [], ["我：明天交吗", "他：交"], CIRCLES);
  assert.equal(got?.kind, "同学/同门");
  assert.match(user, /共同的群/);
  assert.equal(parseRelGuess(JSON.stringify({ kind: "同学/同门", quote: "三年二班" }), ["我：明天交吗"]), null);
});
