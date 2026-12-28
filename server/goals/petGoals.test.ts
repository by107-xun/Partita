import assert from "node:assert/strict";
import { test } from "node:test";
import { createAttentionShadow } from "../attention/run";
import { describeFocus } from "../state/attentionNow";
import { CURIOUS_RAISE_ANY_MS, type EpisodeLike, aboutOwnerTodo, PROMISE_RAISE_ANY_MS, armFreshPromiseAsk, classifyCuriousReply, curiousResolvedByLater, isEphemeralDeviceCurious, keptPromiseIdsFrom, notePromiseAsked, promiseKindOf, curiousExpired, curiousRelevant, curiousToRaise, isHollowCuriousStatement, isPromise, noteOwnerReplyForCurious, petGoalMarks, petGoalsForReply, petGoalsFrom, petGoalsLine, promiseKept, promiseToRaise, resetPetGoalsForTest, staleCuriousEpisode } from "./petGoals";

const DAY = 86_400_000;
const T = Date.parse("2026-10-02T12:00:00+08:00");
const ep = (id: number, daysAgo: number, over: Partial<EpisodeLike>): EpisodeLike => ({
  id, content: `第 ${id} 条`, self_gist: "", kind: "互动", emotion: "neutral",
  created_at: new Date(T - daysAgo * DAY).toISOString(), ...over,
});
const none = { closed: {}, raised: {} };

function muted<R>(fn: () => R): R {
  const real = console.log;
  console.log = () => {};
  try { return fn(); } finally { console.log = real; }
}

test("🐾 答应他的：self_gist 里带「答应 / 说好…」才算；推荐、表态不算", () => {
  assert.equal(isPromise("答应帮他查旅行伴手礼"), true);
  assert.equal(isPromise("说好明天提醒他喝水"), true);
  assert.equal(isPromise("推荐了拉面馆"), false);
  assert.equal(isPromise("帮他查到了旅行伴手礼"), false);
});

test("答应的事：后来有一条说的是同一件事、而且不再是「答应」→ 当兑现了", () => {
  const p = ep(1, 2, { self_gist: "答应帮他查旅行伴手礼" });
  const kept = ep(2, 1, { self_gist: "帮他查到了旅行伴手礼的几家老店" });
  const other = ep(3, 1, { self_gist: "推荐了拉面馆" });
  assert.equal(promiseKept(p, [p, other]), null);
  assert.equal(promiseKept(p, [p, other, kept])?.id, 2);
  assert.deepEqual(petGoalsFrom([p, other, kept], none, T), []);
});

test("眼下惦记着的：7 天内答应的 + 3 天内好奇的；关掉的不算；同一件答应好几轮只留一条", () => {
  const eps = [
    ep(1, 1, { self_gist: "答应帮他查旅行伴手礼" }),
    ep(2, 0.5, { self_gist: "又答应帮他查旅行伴手礼" }),
    ep(3, 9, { self_gist: "答应教他做红烧肉" }),
    ep(4, 1, { kind: "自我", emotion: "curious", content: "猫为什么喜欢纸箱" }),
    ep(5, 5, { kind: "自我", emotion: "curious", content: "很久以前好奇的" }),
    ep(6, 1, { kind: "自我", emotion: "happy", content: "开心的念头" }),
    ep(7, 1, { self_gist: "说好周末陪他看电影" }),
  ];
  const g = petGoalsFrom(eps, none, T);
  assert.deepEqual(g.map((x) => `${x.source}:${x.statement}`), ["答应他的:又答应帮他查旅行伴手礼", "答应他的:说好周末陪他看电影", "好奇的:猫为什么喜欢纸箱"]);
  const closed = petGoalsFrom(eps, { closed: { "promise:7": { at: T, how: "dropped" } }, raised: {} }, T);
  assert.equal(closed.some((x) => x.id === "promise:7"), false);
});

test("给它看的那句：答应的一律写「还没兑现」；没有就空", () => {
  assert.equal(petGoalsLine([], T), "");
  const line = petGoalsLine(petGoalsFrom([ep(1, 1, { self_gist: "答应帮他查旅行伴手礼" })], none, T), T);
  assert.match(line, /昨天答应他的「答应帮他查旅行伴手礼」（还没兑现）/);
  assert.match(line, /绝不说成办好了/);
});

test("主动提答应的事：同一件一天一次，随便哪件提过四小时内不再提", () => {
  const g = petGoalsFrom([ep(1, 1, { self_gist: "答应帮他查旅行伴手礼" }), ep(2, 1, { self_gist: "说好周末陪他看电影" })], none, T);
  assert.equal(promiseToRaise(g, {}, T)?.id, "promise:1");
  assert.equal(promiseToRaise(g, { "promise:1": T - 3600_000 }, T), null, "四小时总冷却");
  assert.equal(promiseToRaise(g, { "promise:1": T - PROMISE_RAISE_ANY_MS - 1 }, T)?.id, "promise:2", "提过的那件一天内不再提");
});

test("它这会儿心思在哪：trace 的 signature 翻成人话；认不出就不说", () => {
  assert.equal(describeFocus("owner-doing/probed/写代码", "写代码：小鱼塘"), "主人在做的事（写代码：小鱼塘）");
  assert.equal(describeFocus("user/spoke", ""), "主人刚跟你说的话");
  assert.equal(describeFocus("pet-promise/答应帮他查", "答应帮他查"), "你答应过他的「答应帮他查」");
  assert.equal(describeFocus("什么奇怪的东西", "x"), "");
});

test("🎯 注意力：它答应的 / 好奇的都走 GOAL（不吃 OBLIGATION 的地板），signature 带 pet- 前缀；分量压不过主人在做的事", () => {
  const goals = petGoalsFrom([ep(1, 1, { self_gist: "答应帮他查旅行伴手礼" }), ep(4, 1, { kind: "自我", emotion: "curious", content: "猫为什么喜欢纸箱" })], none, T);
  const a = createAttentionShadow();
  const d = muted(() => a.tick(T, {
    lastOwnerSpokeAt: 0, pendingFollowUp: null, envCategory: "写代码", envFresh: true, ongoing: null,
    ownerState: { label: "写代码：小鱼塘", basis: "probed", activity: "写代码", since: T, updatedAt: T, freshness: "active", urgency: 0.1 },
    petGoals: goals,
  }));
  const pet = d.scored.filter((c) => c.signature.startsWith("pet-"));
  assert.deepEqual(pet.map((c) => `${c.source}/${c.signature}`).sort(), ["GOAL/pet-curious/猫为什么喜欢纸箱", "GOAL/pet-promise/答应帮他查旅行伴手礼"]);
  assert.equal(d.winner?.signature, "owner-doing/probed/写代码");
});

test("★ 隔离大脑实测那一格：他在刷网页（最轻的一类），好几轮下来它的心思也得在他身上，不在自己答应的事上", () => {
  const goals = petGoalsFrom([ep(1, 1, { self_gist: "答应帮他查旅行伴手礼" }), ep(4, 1, { kind: "自我", emotion: "curious", content: "猫为什么喜欢纸箱" })], none, T);
  const a = createAttentionShadow();
  const browsing = (at: number) => ({
    lastOwnerSpokeAt: 0, pendingFollowUp: null, envCategory: "上网", envFresh: true, ongoing: null,
    ownerState: { label: "上网", basis: "probed" as const, activity: "上网", since: T, updatedAt: at, freshness: "active" as const, urgency: 0.1 },
    petGoals: goals,
  });
  for (let k = 0; k < 6; k++) muted(() => a.tick(T + k * 30_000, browsing(T + k * 30_000)));
  assert.equal(a.peek()?.signature, "owner-doing/probed/上网");
});

test("🐾 答应的事账上办成了就算兑现：时间对得上、说的沾边（字面不像也行），别再挂着「还没兑现」", async () => {
  const { promiseDoneByWork, promiseTask } = await import("./petGoals");
  const at = (min: number) => Date.parse("2026-10-10T03:55:00Z") + min * 60_000;
  const p: EpisodeLike = { id: 1, content: "", self_gist: "答应把小李发的「提纲.docx」复制到桌面", kind: "互动", emotion: "neutral", created_at: new Date(at(0)).toISOString() };
  const doneSoon = [{ what: "自己动手（帮我把群里的大纲复制一份到桌面）", at: at(2) }];
  assert.ok(promiseDoneByWork(p, doneSoon), "答应时活正在跑、两分钟后办完 → 算兑现");
  assert.ok(promiseDoneByWork(p, [{ what: "自己动手（帮我把群里的大纲复制一份到桌面）", at: at(-60) }]), "早就办完了又顺嘴答应一遍 → 也算");
  assert.equal(promiseDoneByWork(p, [{ what: "自己动手（查明天天气）", at: at(2) }]), null, "不沾边的活不算");
  assert.equal(promiseDoneByWork(p, [{ what: "自己动手（帮我在桌面建个记事本）", at: at(300) }]), null, "隔了很久、只沾一点边 → 不算");
  const goals = petGoalsFrom([{ ...p, id: 7 }], { closed: {}, raised: {} }, at(10), doneSoon);
  assert.equal(goals.filter((g) => g.source === "答应他的").length, 0);
  assert.equal(promiseTask("答应帮主人把学术提纲复制到桌面，正在执行"), "把学术提纲复制到桌面");
  assert.equal(promiseTask("说好给他查旅行伴手礼"), "查旅行伴手礼");
});

const at = (s: string) => Date.parse(`${s}+08:00`);

test("① 时间失效：「今晚…」过了午夜就不算；「明天…」过了第二天才不算；没时间词的不受影响", () => {
  const eve = at("2026-10-09T21:00:00");
  assert.equal(curiousExpired("他今晚到底打不打瓦", eve, at("2026-10-09T23:59:00")), false, "当天还算");
  assert.equal(curiousExpired("他今晚到底打不打瓦", eve, at("2026-10-10T00:30:00")), true, "过了午夜就不是当下的问题");
  assert.equal(curiousExpired("明天的比赛他会不会去看", eve, at("2026-10-10T20:00:00")), false, "「明天」那天还算");
  assert.equal(curiousExpired("明天的比赛他会不会去看", eve, at("2026-10-11T08:00:00")), true);
  assert.equal(curiousExpired("小蜜蜂比赛到底哪天打", eve, at("2026-10-11T20:00:00")), false, "普通好奇交给 3 天兜底");
  assert.equal(staleCuriousEpisode({ emotion: "curious", content: "刚才那首歌叫什么", created_at: new Date(eve).toISOString() }, at("2026-10-10T09:00:00")), true);
  assert.equal(staleCuriousEpisode({ emotion: "calm", content: "刚才那首歌叫什么", created_at: new Date(eve).toISOString() }, at("2026-10-10T09:00:00")), false, "只管标了 curious 的");
});

test("① 过时的好奇不进「惦记着的事」，3 天内普通好奇照旧在", () => {
  const now = at("2026-10-10T10:00:00");
  const eps: EpisodeLike[] = [
    { id: 1, content: "他今晚打不打瓦呢", self_gist: "", kind: "自我·独处", emotion: "curious", created_at: new Date(at("2026-10-09T20:00:00")).toISOString() },
    { id: 2, content: "那个拼图游戏后来拼完没有", self_gist: "", kind: "自我·独处", emotion: "curious", created_at: new Date(at("2026-10-08T20:00:00")).toISOString() },
  ];
  assert.deepEqual(petGoalsFrom(eps, none, now).map((g) => g.id), ["curious:2"]);
});

test("回他话时：答应的照摆，好奇的只摆沾边的；主动开口那轮一件好奇的都不摆", () => {
  const goals = [
    { id: "promise:1", statement: "答应帮他把提纲放桌面", source: "答应他的" as const, evidence: "", at: T },
    { id: "curious:2", statement: "小蜜蜂比赛到底哪天打", source: "好奇的" as const, evidence: "", at: T },
  ];
  assert.deepEqual(petGoalsForReply(goals, "今天好累啊").map((g) => g.id), ["promise:1"], "不沾边的好奇不摆");
  assert.deepEqual(petGoalsForReply(goals, "小蜜蜂那场比赛你看了吗").map((g) => g.id), ["promise:1", "curious:2"]);
  assert.deepEqual(petGoalsForReply(goals, null).map((g) => g.id), ["promise:1"]);
  assert.equal(curiousRelevant("小蜜蜂比赛到底哪天打", "你在干嘛呢"), false, "虚字撞上不算");
});

test("主动拿好奇的事开口：同一件一天一次，随便哪件提过三小时内不再提；提好奇的不压答应的", () => {
  const g = [
    { id: "curious:1", statement: "a", source: "好奇的" as const, evidence: "", at: T },
    { id: "curious:2", statement: "b", source: "好奇的" as const, evidence: "", at: T },
    { id: "promise:3", statement: "c", source: "答应他的" as const, evidence: "", at: T },
  ];
  assert.equal(curiousToRaise(g, {}, T)?.id, "curious:1");
  assert.equal(curiousToRaise(g, { "curious:1": T - 3600_000 }, T), null, "三小时总冷却");
  assert.equal(curiousToRaise(g, { "curious:1": T - CURIOUS_RAISE_ANY_MS - 1 }, T)?.id, "curious:2", "提过的那件一天内不再提");
  assert.equal(promiseToRaise(g, { "curious:1": T - 60_000 }, T)?.id, "promise:3", "刚提过好奇的，欠着的事照样能提");
});

test("他的回话算什么：叫别问 / 还没定 / 光嗯一声 / 答了", () => {
  assert.equal(classifyCuriousReply("别问这个了"), "refused");
  assert.equal(classifyCuriousReply("不用再问了哈"), "refused");
  assert.equal(classifyCuriousReply("还在做呢"), "pending");
  assert.equal(classifyCuriousReply("回头再说吧"), "pending");
  assert.equal(classifyCuriousReply("嗯"), "ack");
  assert.equal(classifyCuriousReply("哦哦。"), "ack");
  assert.equal(classifyCuriousReply("周六下午打"), "answered");
});

test("② ③ 问过之后：答了 → 关（answered）；还在做 → 不关；叫别问 → 关（dropped）；只认第一句当回答", () => {
  const t0 = T;
  resetPetGoalsForTest({ closed: {}, raised: {}, asked: { id: "curious:1", at: t0 } });
  assert.equal(noteOwnerReplyForCurious("周六下午打", t0 + 60_000)?.reply, "answered");
  assert.equal(petGoalMarks().closed["curious:1"]?.how, "answered");

  resetPetGoalsForTest({ closed: {}, raised: {}, asked: { id: "curious:2", at: t0 } });
  assert.equal(noteOwnerReplyForCurious("还在做呢", t0 + 60_000)?.reply, "pending");
  assert.equal(petGoalMarks().closed["curious:2"], undefined, "问过 ≠ 有答案，不关");
  assert.equal(noteOwnerReplyForCurious("我去吃饭了", t0 + 120_000), null, "第二句不当回答");
  assert.equal(petGoalMarks().closed["curious:2"], undefined);
  assert.equal(noteOwnerReplyForCurious("这个别问了", t0 + 20 * 60_000)?.reply, "refused", "叫别问半小时内都认");
  assert.equal(petGoalMarks().closed["curious:2"]?.how, "dropped");

  resetPetGoalsForTest({ closed: {}, raised: {}, asked: { id: "curious:3", at: t0 } });
  assert.equal(noteOwnerReplyForCurious("周六", t0 + 40 * 60_000), null, "过了半小时就不认了");
  assert.equal(petGoalMarks().asked, undefined);
});

test("空壳无指代的好奇念头不进目标表；主人反问「什么？/哪句？」不算答完、不关掉目标", () => {
  assert.equal(isHollowCuriousStatement("那次在聊天记录里翻到的东西，现在想起来还有点意思。"), true);
  assert.equal(isHollowCuriousStatement("之前翻到个挺有意思的东西，现在还有点好奇。"), true);
  assert.equal(isHollowCuriousStatement("猫为什么喜欢纸箱"), false);
  assert.equal(isHollowCuriousStatement("翻到「周末去爬山」那条旧记录时，忽然有点想知道后来去了没"), false);

  const eps: EpisodeLike[] = [
    ep(10, 0.2, { kind: "自我念想", emotion: "curious", content: "那次在聊天记录里翻到的东西，现在想起来还有点意思。" }),
    ep(11, 0.2, { kind: "自我念想", emotion: "curious", content: "不知道那套咖啡滤杯后来用着顺手不" }),
  ];
  assert.deepEqual(petGoalsFrom(eps, none, T).map((g) => g.id), ["curious:11"]);

  for (const q of ["什么？", "啥？", "哪句？", "怎么了？", "展开说说", "翻着啥了？"]) {
    assert.equal(classifyCuriousReply(q), "pending", `追问「${q}」应判为 pending 而非 answered`);
  }
  resetPetGoalsForTest({ closed: {}, raised: {}, asked: { id: "curious:11", at: T } });
  assert.equal(noteOwnerReplyForCurious("什么？", T + 20_000)?.reply, "pending");
  assert.equal(petGoalMarks().closed["curious:11"], undefined, "主人反问「什么？」绝不能当成已回答把目标关掉");
});

test("❓ 答应的事分三种：问他的 / 记待办的 / 要动手的", () => {
  assert.deepEqual(promiseKindOf("答应把买牛奶挂进待办，并追问是几点下班"), { kind: "ask", question: "是几点下班" });
  assert.deepEqual(promiseKindOf("答应问他周几有空"), { kind: "ask", question: "周几有空" });
  assert.deepEqual(promiseKindOf("答应跟他确认一下聚餐地点"), { kind: "ask", question: "聚餐地点" });
  assert.equal(promiseKindOf("答应两分钟后提醒主人开会"), null, "提醒他＝待办那一路的事，不算它欠着的活");
  assert.equal(promiseKindOf("答应删掉「交周报」那条待办"), null);
  assert.deepEqual(promiseKindOf("答应把文件换成 a.md，并追问 b.md 还要不要建"), { kind: "do" }, "有要动手的 → 照旧问要不要现在弄");
  assert.deepEqual(promiseKindOf("答应帮他查旅行伴手礼"), { kind: "do" });
  assert.deepEqual(promiseKindOf("答应帮他问问店里几点关门"), { kind: "do" }, "替他去问别人是活，不是问他");
  assert.equal(promiseKindOf("答应把这些事记下来，回头给主人列成清单"), null);
  assert.equal(promiseKindOf("答应下次用户喊一声就及时跟上，不再发呆"), null);
  assert.equal(promiseKindOf("答应盯另一侧，让主人专心对付中路"), null);
  assert.equal(promiseKindOf("答应帮他盯住身后方向，让他别回头"), null);
  assert.deepEqual(promiseKindOf("答应把找到的「汇总表.xlsx」复制一份到桌面"), { kind: "do" }, "明确文件任务照旧保留");
  assert.deepEqual(promiseKindOf("答应帮主人接入新设备，并问设备平时叫什么名字"), { kind: "ask", question: "设备平时叫什么名字" });
  assert.deepEqual(promiseKindOf("答应接入某智能设备，并询问是否归自己管、设备叫什么名字"), { kind: "ask", question: "是否归自己管、设备叫什么名字" });
  assert.equal(promiseKindOf("答应据此推进 HA 接入并出二维码"), null);
  assert.equal(promiseKindOf("答应帮主人打开副屏并切到极暗时钟模式"), null);
  assert.equal(promiseKindOf("答应再试一次推 PIR 的码，并让主人先别扫别的"), null);
  assert.equal(promiseKindOf("答应二维码一出来就第一时间发给用户，让他先别扫别的"), null);
  assert.equal(promiseKindOf("答应重新推送门磁传感器的配对码，叫主人稍等一下"), null);
});

test("❓ 问他的：不拿后面的要点 / 待办去认兑现，只看他答没答；隔天不再追", () => {
  const p = ep(20, 0.01, { self_gist: "答应把买牛奶挂进待办，并追问是几点下班", content: "打算下班后去买牛奶" });
  const later = ep(21, 0.005, { self_gist: "把买牛奶挂到晚上六点（下班后）", content: "打算六点下班后买牛奶" });
  const goals = petGoalsFrom([p, later], none, T);
  assert.equal(goals.length, 1);
  assert.equal(goals[0].promiseKind, "ask");
  assert.equal(goals[0].question, "是几点下班");
  assert.match(petGoalsLine(goals, T), /问过他「是几点下班」（他还没答）/);
  assert.doesNotMatch(petGoalsLine(goals, T), /答应/);
  assert.deepEqual(petGoalsFrom([p], { closed: { "promise:20": { at: T, how: "answered" } }, raised: {} }, T), [], "答了就关");
  assert.deepEqual(petGoalsFrom([p], none, T + DAY), [], "隔天不追");
  assert.deepEqual(petGoalsFrom([ep(22, 0.01, { self_gist: "答应两分钟后提醒主人开会" })], none, T), [], "只是提醒的不进表");
});

test("❓ 它刚问出口、他下一句就是回答：答了就关；只「嗯」一声不关；同一件不判第二次", () => {
  const p = ep(30, 0, { self_gist: "答应把买牛奶挂进待办，并追问是几点下班" });
  const at = Date.parse(p.created_at);
  resetPetGoalsForTest();
  const goals = petGoalsFrom([p], petGoalMarks(), at + 10_000);
  assert.equal(armFreshPromiseAsk(at + 10_000, goals), "promise:30");
  assert.equal(noteOwnerReplyForCurious("六点", at + 10_000)?.reply, "answered");
  assert.equal(petGoalMarks().closed["promise:30"]?.how, "answered");

  resetPetGoalsForTest();
  const g2 = petGoalsFrom([p], petGoalMarks(), at + 10_000);
  assert.equal(armFreshPromiseAsk(at + 10_000, g2), "promise:30");
  assert.equal(noteOwnerReplyForCurious("嗯", at + 10_000)?.reply, "ack");
  assert.equal(petGoalMarks().closed["promise:30"], undefined);
  assert.equal(armFreshPromiseAsk(at + 60_000, g2), null, "判过一次就不再拿下一句当回答");
  assert.equal(armFreshPromiseAsk(at + 11 * 60_000, petGoalsFrom([ep(31, 0, { self_gist: "答应问他周几有空" })], { closed: {}, raised: {} }, at + 11 * 60_000)), null, "10 分钟以前问的不认");

  resetPetGoalsForTest();
  notePromiseAsked("promise:30", at + 3600_000);
  assert.equal(noteOwnerReplyForCurious("六点半", at + 3600_000 + 20_000)?.reply, "answered");
  assert.equal(petGoalMarks().closed["promise:30"]?.how, "answered");
});

test("★★ 他的差事不算它好奇的事：念头撞上待办（开着的、办完的都算）就不拿来开口（主人 2026-12-01）", () => {
  const thought = ep(40, 0.1, { kind: "自我事件", emotion: "curious", content: "他下班应该会记得顺路买牛奶吧" });
  const other = ep(41, 0.1, { kind: "自我事件", emotion: "curious", content: "窗外那只猫今天怎么没来晒太阳" });
  assert.equal(aboutOwnerTodo(thought.content, ["去买牛奶"]), true);
  assert.equal(aboutOwnerTodo(other.content, ["去买牛奶"]), false);
  assert.deepEqual(petGoalsFrom([thought, other], none, T, [], ["去买牛奶"]).map((g) => g.id), ["curious:41"]);
  assert.deepEqual(petGoalsFrom([thought, other], none, T).map((g) => g.id), ["curious:40", "curious:41"], "没给待办就照旧");
});

test("🧟 5 天前答应并当场办完的活：识别为 kept 并落盘封存，绝不在 2 天内存窗口过期后反复复活（2026-12-08）", () => {
  const oldPromise = ep(50, 5, { self_gist: "答应把找到的「星图数据表.xlsx」复制一份到桌面" });
  const doneAt = Date.parse(oldPromise.created_at) + 5_000;
  const doneWork = [{ what: "自己动手（把找到的星图数据表.xlsx复制一份到桌面）", at: doneAt }];
  const kept = keptPromiseIdsFrom([oldPromise], none, T, doneWork);
  assert.deepEqual(kept, ["promise:50"], "5 天前办完的活必须在 7 天承诺窗内被认出已兑现");
  const marksAfter = { closed: { "promise:50": { at: T, how: "kept" as const } }, raised: {} };
  assert.deepEqual(petGoalsFrom([oldPromise], marksAfter, T + DAY, []), [], "落盘 closed.kept 后即使后续 done 为空也永不复活");
});

test("✅ 同场 45 分钟内的明确完成互动（即便 self_gist 为空）自动认定原承诺已兑现，绝不再隔天反复追问", () => {
  const baseMs = Date.parse("2026-12-15T04:46:00Z");
  const p: EpisodeLike = {
    id: 60,
    content: "让助手帮着调试 API 回调脚本",
    self_gist: "答应再试一次跑通 API 回调脚本",
    kind: "互动",
    emotion: "neutral",
    created_at: new Date(baseMs).toISOString(),
  };
  const doneEp: EpisodeLike = {
    id: 61,
    content: "API 回调脚本已配置完成并通过自检",
    self_gist: "",
    kind: "互动",
    emotion: "calm",
    created_at: new Date(baseMs + 10 * 60_000).toISOString(),
  };
  assert.equal(promiseKept(p, [p, doneEp])?.id, 61);
  assert.deepEqual(petGoalsFrom([p, doneEp], none, baseMs + DAY), []);
});

test("🧹 临时设备配对/扫码好奇 & 已被后续互动办结的好奇自动过滤，不误伤普通拟人好奇", () => {
  const baseMs = Date.parse("2026-12-15T12:00:00Z");
  const deviceCur: EpisodeLike = {
    id: 70,
    content: "那个感应器的码，最后扫上了没有呢……",
    self_gist: "",
    kind: "自我事件",
    emotion: "curious",
    created_at: new Date(baseMs).toISOString(),
  };
  const playfulCur: EpisodeLike = {
    id: 71,
    content: "床头灯和充电站屏幕，它俩到底谁更委屈呢。",
    self_gist: "",
    kind: "自我事件",
    emotion: "curious",
    created_at: new Date(baseMs + 3600_000).toISOString(),
  };
  const resolvedCur: EpisodeLike = {
    id: 72,
    content: "那份会议纪要模板最后整理完没有呢",
    self_gist: "",
    kind: "自我事件",
    emotion: "curious",
    created_at: new Date(baseMs).toISOString(),
  };
  const laterDone: EpisodeLike = {
    id: 73,
    content: "会议纪要模板已完成并归档",
    self_gist: "",
    kind: "互动",
    emotion: "calm",
    created_at: new Date(baseMs + 2 * 3600_000).toISOString(),
  };
  assert.equal(isEphemeralDeviceCurious(deviceCur.content), true);
  assert.equal(isEphemeralDeviceCurious(playfulCur.content), false);
  assert.equal(curiousResolvedByLater(resolvedCur, [resolvedCur, laterDone]), true);
  assert.deepEqual(
    petGoalsFrom([deviceCur, playfulCur, resolvedCur, laterDone], none, baseMs + DAY).map((g) => g.id),
    ["curious:71"],
  );
});

test("🎮 游戏局内动作与陪玩约定只留共同回忆，绝不升级成「之前答应你的…要现在弄吗？」或电脑帮办工单", async () => {
  const { isInGameActionPromise } = await import("./petGoals");
  const { offerSafe } = await import("./workOffer");

  const gameEps: EpisodeLike[] = [
    ep(80, 0.2, { self_gist: "答应帮主人砍树、把木头攒起来", content: "一起在星露谷里清理农场，用户让去砍树" }),
    ep(81, 0.2, { self_gist: "答应了帮主人打理星露谷农场", content: "在星露谷里把农场交给AI打理" }),
    ep(82, 0.2, { self_gist: "答应接手星露谷存档，帮忙清理农场石头和杂草", content: "玩星露谷物语，清理农场里的石头和杂草" }),
    ep(83, 0.2, { self_gist: "答应去开星露谷，和主人一起玩", content: "提议一起玩星露谷物语，答应去把游戏开起来" }),
    ep(84, 0.2, { self_gist: "答应帮主人去挖铁矿和撸木头", content: "在 Minecraft 世界里联机生存" }),
  ];
  const realGuideEp = ep(85, 0.2, { self_gist: "答应帮主人查一下星露谷钓鱼攻略并整理成笔记", content: "问星露谷雨天钓什么鱼好" });
  const realWorkEp = ep(86, 0.2, { self_gist: "答应帮主人把季度汇报提纲整理成文档", content: "让帮忙整理汇报提纲" });

  for (const g of gameEps) {
    assert.equal(isInGameActionPromise(g.self_gist, g.content), true, `应拦截游戏局内承诺：${g.self_gist}`);
  }
  assert.equal(isInGameActionPromise(realGuideEp.self_gist, realGuideEp.content), false, "查攻略整理笔记仍是正当电脑帮办");
  assert.equal(isInGameActionPromise(realWorkEp.self_gist, realWorkEp.content), false);

  const keptGoals = petGoalsFrom([...gameEps, realGuideEp, realWorkEp], none, T);
  assert.deepEqual(keptGoals.map((g) => g.id).sort(), ["promise:85", "promise:86"]);

  assert.equal(offerSafe({ ask: "要我现在去帮你砍树攒木头吗？", task: "去星露谷农场砍树并把木头攒起来" }), false);
  assert.equal(offerSafe({ ask: "要我先帮你打理农场吗？", task: "打开星露谷帮忙打理农场浇水收菜" }), false);
  assert.equal(offerSafe({ ask: "要我帮你查一下星露谷钓鱼攻略吗？", task: "上网检索星露谷雨天高收益钓鱼攻略并整理成清单" }), true);
});

test("🛑 即时系统/蓝牙查看不入 7 天帮办工单 + 用户叫停/取消后立即判定任务结束 + promiseTask 去「用户」前缀", async () => {
  const { promiseTask, promiseKindOf } = await import("./petGoals");
  assert.equal(promiseTask("答应帮用户把项目资料整理成文档"), "把项目资料整理成文档");

  const btEp = ep(90, 0.2, { self_gist: "答应帮用户查看电脑上已连接的蓝牙设备", content: "用户想看看电脑连了什么蓝牙设备" });
  const guideEp = ep(91, 0.2, { self_gist: "答应帮用户在屏幕上标注声音设置怎么打开", content: "开启桌面标注引导找声音设置" });
  assert.equal(promiseKindOf(btEp.self_gist, btEp.content), null);
  assert.equal(promiseKindOf(guideEp.self_gist, guideEp.content), null);
  assert.deepEqual(petGoalsFrom([btEp, guideEp], none, T), []);

  const docEp = ep(92, 0.5, { self_gist: "答应帮用户整理一份实验数据表格", content: "让整理实验数据表格" });
  const stopEp = ep(93, 0.4, { self_gist: "", content: "用户说先停下不用弄了，实验数据表格算了" });
  assert.ok(promiseKept(docEp, [stopEp]));
  assert.deepEqual(petGoalsFrom([docEp, stopEp], none, T), []);

  const recentDoc = ep(94, 0.1, { self_gist: "答应帮用户导出本周学习笔记", content: "让导出本周学习笔记" });
  const quickStop = ep(95, 0.095, { self_gist: "", content: "用户叫停了，说算了不用了" });
  assert.ok(promiseKept(recentDoc, [quickStop]));
  assert.deepEqual(petGoalsFrom([recentDoc, quickStop], none, T), []);

  const guiBili = ep(96, 0.05, { self_gist: "答应帮用户打开任务栏里的视频客户端", content: "让助手打开任务栏里的视频客户端" });
  const guiChrome = ep(97, 0.05, { self_gist: "答应帮用户打开任务栏左侧的谷歌浏览器", content: "让助手打开任务栏左侧的谷歌浏览器" });
  const guiVol = ep(98, 0.05, { self_gist: "答应帮用户把系统音量调低一点", content: "用户说音量降一点" });
  assert.equal(promiseKindOf(guiBili.self_gist, guiBili.content), null);
  assert.equal(promiseKindOf(guiChrome.self_gist, guiChrome.content), null);
  assert.equal(promiseKindOf(guiVol.self_gist, guiVol.content), null);
  assert.deepEqual(petGoalsFrom([guiBili, guiChrome, guiVol], none, T), []);

  const lateCreatedMs = T + 5_000;
  const lateEp: EpisodeLike = {
    id: 99,
    content: "让助手按顺序把4个课后练习题一个个做完",
    self_gist: "答应按顺序把4个课后练习题一个个做完",
    kind: "互动",
    emotion: "neutral",
    created_at: new Date(lateCreatedMs).toISOString(),
  };
  const marksWithHint = { closed: {}, raised: {}, dismissedHints: [{ hint: "按顺序把4个课后练习题一个个做完", at: T }] };
  assert.deepEqual(petGoalsFrom([lateEp], marksWithHint, T + 3600_000), [], "先叫停后落盘的记忆承诺必须自动销账");
  assert.deepEqual(keptPromiseIdsFrom([lateEp], marksWithHint, T + 3600_000), ["promise:99"]);
});
