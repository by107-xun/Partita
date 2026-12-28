import assert from "node:assert/strict";
import { test } from "node:test";
import { closePeopleForTest, initPeople, peopleDb } from "./people";
import { mergePersons } from "./peopleGraph";
import { setPrivacy } from "./privacy";
import {
  addShared, chunksOf, datedLines, deleteShared, listShared, mergeShared, parseShared, recallShared, sameShared, sharedLine, sharedSystem,
  SHARED_MAX, type SharedMemory,
} from "./sharedMemories";
import { WX_TYPE, type WxMessage } from "./wechat/pullClient";

const T0 = 1_760_000_000;
const NOW = 1_795_000_000_000;
let n = 0;
const m = (self: boolean, ts: number, content: string): WxMessage =>
  ({ id: `s:${++n}`, sender: self ? "me" : "wxid_c", name: self ? "我" : "老林", ts, type: WX_TYPE.TEXT, content, self });

const OLD_CHAT = [
  m(false, T0, "周末一起在蒸汽平台玩那个双人解谜《月台回声》吧"),
  m(true, T0 + 60, "好啊我买了，晚上开黑"),
  m(false, T0 + 3600, "你上次安利的番茄钟软件真好用"),
];

const mem = (p: Partial<SharedMemory> & Pick<SharedMemory, "summary">): SharedMemory =>
  ({ category: "game_played", anchors: ["月台回声"], evidenceAt: T0 * 1000, updatedAt: NOW, ...p });

test("🤝 parseShared：原话对不上整条扔；锚点只留聊天里出现过的，一个不剩也扔；类别不认识扔；evidenceAt = 原话那句的时刻", () => {
  const raw = JSON.stringify({ shared: [
    { category: "game_played", summary: "一起在蒸汽平台玩过双人解谜《月台回声》", anchors: ["月台回声", "蒸汽平台", "没出现的词"], quote: "好啊我买了，晚上开黑" },
    { category: "recommended", summary: "你给他安利过番茄钟软件", anchors: ["番茄钟"], quote: "你上次安利的番茄钟软件真好用" },
    { category: "shared_place", summary: "一起去过海边", anchors: ["海边"], quote: "编出来的原话" },
    { category: "game_played", summary: "锚点全是编的那条", anchors: ["不存在"], quote: "好啊我买了，晚上开黑" },
    { category: "weird", summary: "类别不认识", anchors: ["番茄钟"], quote: "你上次安利的番茄钟软件真好用" },
  ] });
  const got = parseShared(raw, OLD_CHAT, NOW);
  assert.equal(got.length, 2);
  assert.deepEqual(got[0].anchors, ["月台回声", "蒸汽平台"]);
  assert.equal(got[0].evidenceAt, (T0 + 60) * 1000);
  assert.equal(got[1].category, "recommended");
  assert.deepEqual(parseShared("乱的", OLD_CHAT, NOW), []);
});

test("🤝 合并：同一件事并锚点、留更早的出处和旧摘要；新的事追加；★ 只增不覆盖；超上限挤掉最久没被提起的", () => {
  const old = [mem({ summary: "一起在蒸汽平台玩过双人解谜《月台回声》", anchors: ["月台回声"], updatedAt: NOW - 1000 })];
  const fresh = [
    mem({ summary: "又一起玩了《月台回声》第二章", anchors: ["月台回声", "第二章", "蒸汽平台"], evidenceAt: (T0 + 9e6) * 1000, updatedAt: NOW }),
    mem({ category: "inside_joke", summary: "老说「发车了」当集合暗号", anchors: ["发车了"], updatedAt: NOW }),
  ];
  assert.equal(sameShared(old[0], fresh[0]), false, "只共用 1 个锚点、摘要也不够像 → 不算同一件");
  const r = mergeShared(old, fresh);
  assert.equal(r.items.length, 3);
  const again = mergeShared(r.items, [mem({ summary: "完全换个说法的同一件事", anchors: ["月台回声", "第二章"], evidenceAt: T0 * 1000 - 5, updatedAt: NOW + 5 })]);
  assert.equal(again.added, 0);
  assert.equal(again.merged, 1);
  const hit = again.items.find((x) => x.anchors.includes("第二章"))!;
  assert.equal(hit.summary, "又一起玩了《月台回声》第二章", "摘要留旧的");
  assert.equal(hit.evidenceAt, T0 * 1000 - 5, "出处取更早的");
  const many = Array.from({ length: SHARED_MAX + 3 }, (_, i) => mem({ category: "project", summary: Array.from({ length: 6 }, (_, k) => String.fromCharCode(0x4e00 + 200 + i * 6 + k)).join(""), anchors: [`锚${i}`], updatedAt: NOW + i }));
  const capped = mergeShared([], many);
  assert.equal(capped.items.length, SHARED_MAX);
  assert.ok(!capped.items.some((x) => x.anchors[0] === "锚0"), "最久没被提起的先挤掉");
});

test("🤝 召回：锚点在话里 → 命中；只说了游戏平台没点名 → 想起一起玩过 / 安利过的；不相干 → 空", () => {
  const items = [
    mem({ summary: "一起玩过双人解谜《月台回声》", anchors: ["月台回声", "蒸汽平台"] }),
    mem({ category: "recommended", summary: "你安利过他番茄钟软件", anchors: ["番茄钟"], updatedAt: NOW - 10 }),
    mem({ category: "shared_place", summary: "一起去过湖边露营", anchors: ["湖边露营"] }),
  ];
  const byAnchor = recallShared(items, ["今天又打开蒸汽平台了"]);
  assert.equal(byAnchor[0].item.summary, "一起玩过双人解谜《月台回声》");
  assert.equal(byAnchor[0].by, "蒸汽平台");
  const byPlatform = recallShared(items, ["今天上 Steam 看到打折了"]);
  assert.deepEqual(byPlatform.map((x) => x.item.category).sort(), ["game_played", "recommended"]);
  assert.equal(byPlatform.find((x) => x.item.category === "game_played")!.by, "同类（游戏平台）");
  assert.deepEqual(recallShared(items, ["明天交作业"]), []);
  assert.match(sharedLine(byAnchor[0]), /一起玩过 \/ 买过的游戏：一起玩过双人解谜《月台回声》（最早 \d{4}-\d{2}，这次因为提到「蒸汽平台」想起来的）/);
});

test("🤝 召回够快：20 条共同记忆、一句话，1000 次 < 200ms（每次 < 0.2ms）", () => {
  const items = Array.from({ length: 20 }, (_, i) => mem({ summary: `事情${i}`, anchors: [`锚点${i}`, `别名${i}`] }));
  const t = performance.now();
  for (let i = 0; i < 1000; i++) recallShared(items, ["今天上蒸汽平台看到锚点7又打折了"]);
  assert.ok(performance.now() - t < 200);
});

test("🤝 存取：只增不覆盖、删一条、并人跟着走、删人级联删；隐私模式开着不写", () => {
  closePeopleForTest(); assert.ok(initPeople(":memory:"));
  const db = peopleDb()!;
  const mk = (label: string) => Number(db.prepare("insert into people (label, first_heard_at, last_heard_at) values (?, ?, ?)").run(label, "2026-11-28T00:00:00Z", "2026-11-28T00:00:00Z").lastInsertRowid);
  const a = mk("老林"), b = mk("林同学");
  assert.deepEqual(addShared(a, [mem({ summary: "一起玩过双人解谜《月台回声》" })]), { added: 1, merged: 0 });
  addShared(a, [mem({ category: "inside_joke", summary: "老说「发车了」当集合暗号", anchors: ["发车了"] })]);
  assert.equal(listShared(a).length, 2, "第二次没把第一次的洗掉");
  addShared(b, [mem({ category: "shared_place", summary: "一起去过湖边露营", anchors: ["湖边露营"] })]);
  assert.ok(mergePersons(a, b));
  assert.equal(listShared(a).length, 3, "并人时共同记忆跟着过来");
  assert.ok(deleteShared(a, listShared(a)[0].id!));
  assert.equal(listShared(a).length, 2);
  setPrivacy(true);
  try { assert.deepEqual(addShared(a, [mem({ category: "project", summary: "隐私模式下抽到的", anchors: ["某项目"] })]), { added: 0, merged: 0 }); }
  finally { setPrivacy(false); }
  db.prepare("delete from people where id = ?").run(a);
  assert.deepEqual(listShared(a), [], "删人级联删");
  closePeopleForTest();
});

test("🤝 深挖的材料：带完整日期分段；system 写明只记有依据的、不写原话", () => {
  const lines = datedLines(OLD_CHAT);
  assert.match(lines[0], /^他 \[\d{4}-\d{2}-\d{2} \d{2}:\d{2}\]：周末一起/);
  assert.deepEqual(chunksOf([1, 2, 3, 4, 5], 2, 2), [[1, 2], [3, 4]], "段数有上限");
  const sys = sharedSystem("老林");
  assert.match(sys, /「一起」要有依据/);
  assert.match(sys, /不写原话、不编/);
});
