import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { FollowItem } from "./chatFollowup";
import {
  buildFollowupRefereePrompt,
  buildRichFollowupContext,
  disambiguateSentFiles,
  parseFileDisambigResult,
  pickFollowupRefereeSlot,
  runFollowupReferee,
  shouldRunFollowupReferee,
} from "./followupReferee";
import { noteSentFiles, resetSentDoneForTest, sentDoneFor } from "./sentDone";
import { _setProofFile } from "../tickets/proofs";

const NOW = Date.parse("2026-10-22T15:00:00+08:00");

function makeItem(overrides: Partial<FollowItem> & Pick<FollowItem, "ref" | "id" | "what">): FollowItem {
  return {
    kind: "todo",
    quote: overrides.what,
    hasDue: false,
    createdAt: NOW - 4 * 3600_000,
    ...overrides,
  };
}

test("⚖️ 零成本预筛：纯他人闲聊直接跳过，主人发言/触发词/未定时间补时刻才会唤醒裁判", () => {
  const one = [makeItem({ ref: 1, id: 101, what: "帮小林晚上课程签到" })];
  assert.equal(shouldRunFollowupReferee(one, ["小林：食堂红烧肉真不错", "小林：图书馆空调挺凉快"]), false);
  assert.equal(shouldRunFollowupReferee(one, ["小林：周四下午3点开始"]), true, "未定时间待办遇到时间词应唤醒裁判");
  assert.equal(shouldRunFollowupReferee(one, ["我（主人自己）：签好了"]), true);
  assert.equal(shouldRunFollowupReferee(one, ["小林：已经收到啦，谢谢"]), true);
  assert.equal(shouldRunFollowupReferee(one, ["小林：改到周四下午3点"]), true);
  const timed = [makeItem({ ref: 1, id: 102, what: "明天开会", hasDue: true, dueAt: "2026-10-23T10:00:00+08:00" })];
  assert.equal(shouldRunFollowupReferee(timed, ["小林：今天食堂红烧肉不错", "小林：下午去图书馆吗"]), false, "已定时间待办遇普通时间闲聊不误唤醒");
});

test("⚖️ 分档路由：简单单条私聊走 fast_judge；多待办/跨会话/发文件/长批次/群聊走 social_todo", () => {
  const one = [makeItem({ ref: 1, id: 101, what: "帮小林晚上课程签到" })];
  assert.equal(pickFollowupRefereeSlot(one, ["我（主人自己）：签好了"], "微信·小林"), "fast_judge");

  const two = [
    makeItem({ ref: 1, id: 201, what: "星火项目 ANOVA 回归模型结果发给陈顾问" }),
    makeItem({ ref: 2, id: 202, what: "星火项目季度数据汇总表发给陈顾问" }),
  ];
  assert.equal(pickFollowupRefereeSlot(two, ["我（主人自己）：发你了"], "微信·陈顾问"), "social_todo");
  assert.equal(
    pickFollowupRefereeSlot([makeItem({ ref: 1, id: 103, what: "给阿明调好海报脚本", crossChat: true })], ["我（主人自己）：弄完了"], "微信·小林"),
    "social_todo",
  );
  assert.equal(
    pickFollowupRefereeSlot(one, ["我（主人自己） 发来文件：签到记录.xlsx"], "微信·小林"),
    "social_todo",
  );
  assert.equal(
    pickFollowupRefereeSlot(one, Array.from({ length: 18 }, (_, i) => `小林：消息${i}`), "微信·小林"),
    "social_todo",
  );
  assert.equal(
    pickFollowupRefereeSlot(one, ["我（主人自己）：签好了"], "微信群「天文社团」"),
    "social_todo",
  );
});

test("⚖️ 充足上下文构造：重启后 seg.before 为空也能用 48h 见闻历史补齐前文；长批次保留锚点 ±4 句且不丢末尾", () => {
  const item = makeItem({ ref: 1, id: 101, what: "给阿明把活动报名系统调通" });
  const ctx1 = buildRichFollowupContext({
    points: ["我（主人自己）：签好了"],
    before: [],
    historyLines: ["小林：今晚七点课帮我签个到", "我（主人自己）：行，我记得", "我（主人自己）：签好了"],
    items: [item],
  });
  assert.deepEqual(ctx1.priorLines, ["小林：今晚七点课帮我签个到", "我（主人自己）：行，我记得"]);
  assert.deepEqual(ctx1.batchLines, ["我（主人自己）：签好了"]);

  const longPts = Array.from({ length: 50 }, (_, i) => `小林：日常闲聊第${i}句`);
  longPts[19] = "小林：你几点回宿舍呀";
  longPts[20] = "我（主人自己）：第一节给阿明干完活就回了";
  longPts[21] = "小林：那你路上慢点";
  longPts[49] = "小林：晚安明天见";
  const ctx2 = buildRichFollowupContext({ points: longPts, before: [], historyLines: [], items: [item] });
  assert.ok(ctx2.batchLines.includes("小林：你几点回宿舍呀"), "保留锚点前文");
  assert.ok(ctx2.batchLines.includes("我（主人自己）：第一节给阿明干完活就回了"), "保留锚点本身");
  assert.ok(ctx2.batchLines.includes("小林：那你路上慢点"), "保留锚点后文");
  assert.ok(ctx2.batchLines.includes("小林：晚安明天见"), "末尾 10 句绝不丢失");
  assert.ok(ctx2.batchLines.some((l) => l.includes("省略无关闲聊")), "中间无关闲聊被折叠");
});

test("⚖️ 独立裁判（简单私聊）：走 fast_judge，看到历史前文并正确销账", async () => {
  const calls: { slot: string; user: string }[] = [];
  const res = await runFollowupReferee({
    from: "微信·小林",
    points: ["我（主人自己）：签好了"],
    before: [],
    historyLines: ["小林：今晚选修课帮我签个到哈", "我（主人自己）：好嘞"],
    items: [makeItem({ ref: 1, id: 120, what: "帮小林晚上上课签到" })],
    saidAt: NOW,
    now: NOW,
    chat: async (slot, msgs) => {
      calls.push({ slot, user: msgs[1].content });
      return JSON.stringify({
        followups: [{ ref: 1, state: "done", quote: "我（主人自己）：签好了", why: "结合前文签到约定，主人确认已签好" }],
      });
    },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].slot, "fast_judge");
  assert.ok(calls[0].user.includes("今晚选修课帮我签个到哈"), "历史前文必须注入 prompt");
  assert.equal(res.slot, "fast_judge");
  assert.equal(res.followups.length, 1);
  assert.equal(res.followups[0].item.id, 120);
  assert.equal(res.followups[0].state, "done");
});

test("⚖️ 独立裁判自动升级：fast_judge 格式飘或报错时自动升级 social_todo 重判一次", async () => {
  const slots: string[] = [];
  const res = await runFollowupReferee({
    from: "微信·小林",
    points: ["小林：表格已经收到啦，没问题"],
    historyLines: ["小林：把报销明细发我下"],
    items: [makeItem({ ref: 1, id: 130, what: "把报销明细发给小林" })],
    saidAt: NOW,
    now: NOW,
    chat: async (slot) => {
      slots.push(slot);
      if (slot === "fast_judge") return "看起来应该是完成了";
      return JSON.stringify({
        followups: [{ ref: 1, state: "done", quote: "小林：表格已经收到啦，没问题", why: "对方确认收到且无修改要求" }],
      });
    },
  });
  assert.deepEqual(slots, ["fast_judge", "social_todo"]);
  assert.equal(res.slot, "social_todo");
  assert.equal(res.followups.length, 1);
  assert.equal(res.followups[0].item.id, 130);
});

test("⚖️ 独立裁判全挂兜底：模型调用全部失败时退回 fallback_only，代码确定性规则仍能兜底销账", async () => {
  const res = await runFollowupReferee({
    from: "微信·小林",
    points: ["我（主人自己）：签好了"],
    historyLines: ["小林：帮我签个到"],
    items: [makeItem({ ref: 1, id: 140, what: "帮小林晚上上课签到" })],
    saidAt: NOW,
    now: NOW,
    chat: async () => { throw new Error("mock timeout"); },
  });
  assert.equal(res.slot, "fallback_only");
  assert.equal(res.followups.length, 1);
  assert.equal(res.followups[0].item.id, 140);
  assert.equal(res.followups[0].state, "done");
});

test("⚖️ 独立裁判 + 代码护栏：同会话三兄弟待办发交付表时，即便模型幻觉错标兄弟项也被护栏拦住，只销正确那条", async () => {
  const slots: string[] = [];
  const items = [
    makeItem({ ref: 1, id: 201, what: "整理星火项目 ANOVA 模型分析结果发给陈顾问" }),
    makeItem({ ref: 2, id: 202, what: "核对星火项目文献综述目录发给陈顾问" }),
    makeItem({ ref: 3, id: 203, what: "整理星火项目季度数据分布汇总表发给陈顾问" }),
  ];
  const points = [
    "我（主人自己） 发来文件：星火项目_季度数据分布汇总表.xlsx",
    "我（主人自己）：陈顾问，这里是星火项目季度数据分布汇总表，如果有遗漏我再改",
  ];
  const res = await runFollowupReferee({
    from: "微信·陈顾问",
    points,
    historyLines: ["陈顾问：这周分别要做数据分布汇总表、文献综述目录和 ANOVA 模型分析"],
    items,
    saidAt: NOW,
    now: NOW,
    chat: async (slot) => {
      slots.push(slot);
      return JSON.stringify({
        followups: [
          { ref: 1, state: "done", quote: points[0], why: "错把汇总表算成模型结果" },
          { ref: 3, state: "done", quote: points[1], why: "交了季度数据分布汇总表并说明查收" },
        ],
      });
    },
  });
  assert.deepEqual(slots, ["social_todo"]);
  assert.deepEqual(res.followups.map((f) => f.item.id), [203], "护栏必须拦下错配的 201，只销 203");
  assert.deepEqual(res.followups[0].deliveredFiles, ["星火项目_季度数据分布汇总表.xlsx"]);
});

test("⚖️ 独立裁判重启后群回「1」：seg.before 为空但见闻历史里有「投完票回 1」，仍能安全通过核验", async () => {
  const res = await runFollowupReferee({
    from: "微信群「23级研究生群」",
    points: ["我（主人自己）：1"],
    before: [],
    historyLines: ["林班长：麻烦大家把年度评优投票投完的回复 1"],
    items: [makeItem({ ref: 1, id: 150, what: "完成年度评优投票" })],
    saidAt: NOW,
    now: NOW,
    chat: async () => JSON.stringify({
      followups: [{ ref: 1, state: "done", quote: "我（主人自己）：1", why: "前文要求投完回复1，主人已回复1" }],
    }),
  });
  assert.equal(res.followups.length, 1);
  assert.equal(res.followups[0].item.id, 150);
});

test("📤 交付文件归属裁判（sentDone 复用）：语义消歧命中具体待办、判 null 抑制误问、错配幻觉被底线拦住", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-ref-sent-"));
  _setProofFile(path.join(dir, "proofs.jsonl"));
  const todos = [
    { id: 201, what: "整理星火项目 ANOVA 模型分析结果发给陈顾问" },
    { id: 202, what: "核对星火项目文献综述目录发给陈顾问" },
    { id: 203, what: "整理星火项目季度数据分布汇总表发给陈顾问" },
  ];

  resetSentDoneForTest();
  const picks1 = await disambiguateSentFiles({
    from: "微信·陈顾问",
    files: ["最终整理版.xlsx"],
    candidates: todos,
    points: ["我（主人自己） 发来文件：最终整理版.xlsx"],
    historyLines: ["陈顾问：数据分布汇总表做好了先发我看看"],
    now: NOW,
    chat: async () => JSON.stringify({
      matches: [{ file: "最终整理版.xlsx", todoId: 203, reason: "前文刚催数据分布汇总表" }],
    }),
  });
  assert.equal(picks1.get("最终整理版.xlsx"), 203);
  assert.equal(
    noteSentFiles(["我（主人自己） 发来文件：最终整理版.xlsx"], "微信·陈顾问", todos, NOW, { refereePicks: picks1 }),
    1,
  );
  assert.equal(sentDoneFor(203)?.name, "最终整理版.xlsx");
  assert.equal(sentDoneFor(201), undefined);

  resetSentDoneForTest();
  const picks2 = parseFileDisambigResult(
    JSON.stringify({ matches: [{ file: "星火项目_参考模板.xlsx", todoId: null, reason: "参考模板非交付成品" }] }),
    ["星火项目_参考模板.xlsx"],
    todos,
  );
  assert.equal(picks2.get("星火项目_参考模板.xlsx"), null);
  assert.equal(
    noteSentFiles(["我（主人自己） 发来文件：星火项目_参考模板.xlsx"], "微信·陈顾问", todos, NOW, { refereePicks: picks2 }),
    0,
  );

  resetSentDoneForTest();
  const badPick = new Map<string, number | null>([["星火项目_数据分布表.xlsx", 201]]);
  assert.equal(
    noteSentFiles(["我（主人自己） 发来文件：星火项目_数据分布表.xlsx"], "微信·陈顾问", todos, NOW, { refereePicks: badPick }),
    0,
  );
  assert.equal(sentDoneFor(201), undefined);

  resetSentDoneForTest();
  const fallbackPicks = await disambiguateSentFiles({
    from: "微信·陈顾问",
    files: ["星火项目_季度数据分布汇总表.xlsx"],
    candidates: todos,
    points: ["我（主人自己） 发来文件：星火项目_季度数据分布汇总表.xlsx"],
    now: NOW,
    chat: async () => { throw new Error("network down"); },
  });
  assert.equal(fallbackPicks.size, 0);
  assert.equal(
    noteSentFiles(["我（主人自己） 发来文件：星火项目_季度数据分布汇总表.xlsx"], "微信·陈顾问", todos, NOW, { refereePicks: fallbackPicks }),
    1,
  );
  assert.equal(sentDoneFor(203)?.name, "星火项目_季度数据分布汇总表.xlsx");
});

test("🙅 消账裁判提示词明确覆盖礼貌婉拒邀约并能落出 offerItem 的 cancelled 判定", async () => {
  const offer: FollowItem = {
    ref: 1,
    kind: "offerItem",
    id: 9002,
    idx: 0,
    what: "客户B约明天去新园区观摩拍摄",
    quote: "客户B：明天有空可以来看看",
    hasDue: true,
    dueAt: new Date(NOW + 24 * 3600_000).toISOString(),
  };
  const replyLine = "我（主人自己）：过去不是太方便，后续还是倾向保持线上合作，下次近一点再看时间过去";
  const prompt = buildFollowupRefereePrompt({
    from: "微信·客户B",
    items: [offer],
    priorLines: ["客户B：明天有空可以来看看"],
    batchLines: [replyLine, "客户B：OK"],
    sentFiles: [],
    now: NOW,
  });
  assert.match(prompt.system, /礼貌婉拒/);

  const res = await runFollowupReferee({
    from: "微信·客户B",
    points: [replyLine, "客户B：OK"],
    items: [offer],
    saidAt: NOW - 60_000,
    now: NOW,
    chat: async () => JSON.stringify({
      followups: [{ ref: 1, state: "cancelled", what: "", when: "", quote: replyLine, why: "主人以距离远不太方便为由礼貌婉拒现场观摩" }],
    }),
  });
  assert.equal(res.followups.length, 1);
  assert.equal(res.followups[0].state, "cancelled");
  assert.equal(res.followups[0].item.kind, "offerItem");
});

test("跨会话交付：仅核实身份、有人交图并获对方回应时销账，不能用客套或草稿充数", async () => {
  const { runFollowupReferee } = await import("./followupReferee");
  const item = { kind: "todo" as const, ref: 1, id: 98, what: "北风要求：把展板照片私发给我", hasDue: true, quote: "拍照后私发给我", crossChat: true, recipient: "北风" };
  const image = "我（主人自己） 发了图片：[图片·还没看]";
  const run = async (historyLines: string[], ack: string, items = [item]) =>
    (await runFollowupReferee({ items, historyLines, points: [ack], from: "微信·小蓝", saidAt: 10000, chat: async () => '{"followups":[]}' })).followups;
  const history = [image, "我（主人自己）：拍了一份"];
  assert.equal((await run(history, "小蓝：谢谢！"))[0]?.state, "done");
  assert.deepEqual(await run([], "小蓝：谢谢！"), []);
  assert.deepEqual(await run([image], "小蓝：谢谢！"), []);
  assert.deepEqual(await run(history, "小蓝：收到了，重新拍吧"), []);
  assert.deepEqual(await run(history, "小蓝：谢谢！", [item, { ...item, ref: 2, id: 99 }]), []);
  assert.deepEqual(await run(history, "小蓝：谢谢！", [{ ...item, recipient: "" }]), []);
});

test("多批文件交齐只划去交付步骤，少发、错群或草稿都保留", async () => {
  const { fileMilestoneUpdates, requestedByPeer, reviewedReceipt } = await import("./deliveryEvidence");
  const item = { kind: "todo" as const, ref: 1, id: 78, what: "工坊：周三前把XYZ策展PPT和报价表发群，周四布展", hasDue: true, quote: "", destination: true };
  const prior = [{ text: "我（主人自己） 发来文件：城市(XYZ)策展.pptx", atMs: 100 }];
  const batch = ["我（主人自己） 发来文件：城市策展_报价表.xlsx"];
  assert.equal(fileMilestoneUpdates([item], batch, prior)[0]?.what, "工坊：周四布展");
  assert.deepEqual(fileMilestoneUpdates([item], batch, []), []);
  assert.deepEqual(fileMilestoneUpdates([item], [...batch, "我（主人自己）：是草稿"], prior), []);
  assert.deepEqual(fileMilestoneUpdates([{ ...item, destination: false }], batch, prior), []);
  assert.ok(requestedByPeer("🍃要求：交资料", "", "🍃"));
  assert.equal(requestedByPeer("🍃要求：交资料", "请私发给另一位负责人", "🍃"), false);
  assert.equal(requestedByPeer("🍃🍎要求：交资料", "", "🍃"), false);
  const recipient = { ...item, recipient: "小蓝", what: "把核验链接给负责人" };
  const sent = "我（主人自己）：这边是核验入口 https://example.org/entry";
  const ack = "小蓝：后台核验完毕，可归档";
  const raw = JSON.stringify({receipt:{ref:1, complete:true,recipientConfirmed:true,sent,ack,requirement:"核验链接"}});
  assert.equal(reviewedReceipt(raw, [recipient], [ack], [sent])?.state, "done");
  assert.equal(reviewedReceipt(raw, [recipient], [ack], []), null);
});

test("改期可由明确替代原句支撑，旧时间、猜测、主题错配不改", async () => {
  const { parseFollowups } = await import("./chatFollowup");
  const item = makeItem({ ref: 1, id: 55, what: "参加插画交流会", destination: true, hasDue: true, dueAt: "2026-10-23T10:00:00+08:00" });
  const run = (line: string, subject = "插画交流会") => parseFollowups(JSON.stringify({ followups: [{
    state: "time", ref: 1, when: "明天下午三点", quote: line, subject, replacement: line, confirmedChange: true,
  }] }), ["小蓝：" + line], [item], NOW, NOW);
  assert.equal(run("插画交流会以明天下午三点为准")[0]?.state, "time");
  assert.deepEqual(run("插画交流会以明天下午三点为准吗"), []);
  assert.deepEqual(run("插画交流会以明天下午三点为准", "烘焙课"), []);
  assert.deepEqual(run("插画交流会以明天下午两点为准"), []);
});

test("🍽 消账裁判预筛与提示词：仅定日期(dayOnlyDue)待办收到「晚饭吃 / 五点后再说」必须放行裁判并标注未定具体几点", () => {
  const dayOnlyItem: FollowItem = {
    ref: 1,
    kind: "todo",
    id: 701,
    what: "周四和好友去吃烤肉",
    quote: "好友：周四去",
    hasDue: true,
    dayOnlyDue: true,
    dueAt: "2026-12-17T01:00:00.000Z",
    createdAt: Date.parse("2026-12-16T01:00:00.000Z"),
    destination: true,
  };
  assert.equal(shouldRunFollowupReferee([dayOnlyItem], ["好友：晚饭吃"]), true, "单句「晚饭吃」必须过预筛进入裁判");
  assert.equal(shouldRunFollowupReferee([dayOnlyItem], ["好友：五点后再说"]), true, "中文钟点「五点」必须过预筛进入裁判");
  const prompt = buildFollowupRefereePrompt({
    from: "微信群「老友群」",
    items: [dayOnlyItem],
    priorLines: [],
    batchLines: ["好友：晚饭吃"],
    sentFiles: [],
    now: Date.parse("2026-12-17T13:25:00+08:00"),
  });
  assert.match(prompt.user, /未定具体几点/);
  assert.match(prompt.system, /未定具体几点/);
});

test("🧭 消账账本升级：相对时长预筛唤醒、wxid群昵称放行、省略说话人前缀补全与非贪婪跨聊人名兜底", async () => {
  const dayOnly: FollowItem = makeItem({
    ref: 1,
    id: 801,
    what: "今天去老周工位拿实验材料",
    hasDue: true,
    dayOnlyDue: true,
    dueAt: new Date(NOW - 5 * 3600_000).toISOString(),
    destination: true,
  });
  assert.equal(shouldRunFollowupReferee([dayOnly], ["老周：半个小时后过来拿吧"]), true);
  assert.equal(shouldRunFollowupReferee([dayOnly], ["老周：过20分钟来拿"]), true);

  const grpItem = makeItem({ ref: 1, id: 802, what: "把报名汇总表交给晴空小组组长" });
  const grpRes = await runFollowupReferee({
    from: "微信群「晴空小组」",
    points: ["组长：@外联小橙 你的报名汇总表已经收到登记完毕了"],
    historyLines: ["组长：请大家把报名汇总表发一下"],
    items: [grpItem],
    aliases: ["林小橙", "外联小橙"],
    saidAt: NOW,
    now: NOW,
    chat: async () => "```json\n" + JSON.stringify({
      followups: [{ ref: 1, state: "done", quote: "组长：@外联小橙 你的报名汇总表已经收到登记完毕了", why: "组长点名群昵称确认收讫" }],
    }) + "\n```",
  });
  assert.equal(grpRes.followups.length, 1);
  assert.equal(grpRes.followups[0].state, "done");

  const crossItem = makeItem({ ref: 1, id: 803, what: "帮老周把报名统计系统调通", crossChat: true, requesters: ["老周"] });
  const crossRes = await runFollowupReferee({
    from: "微信·阿明",
    points: ["我（主人自己）：刚给老周把活干完了，现在就回宿舍"],
    historyLines: ["阿明：你什么时候回宿舍"],
    items: [crossItem],
    saidAt: NOW,
    now: NOW,
    chat: async () => JSON.stringify({
      followups: [{ ref: 1, state: "done", quote: "刚给老周把活干完了，现在就回宿舍", why: "主人确认已给老周干完活" }],
    }),
  });
  assert.equal(crossRes.followups.length, 1);
  assert.equal(crossRes.followups[0].state, "done");

  const crossFallback = await runFollowupReferee({
    from: "微信·阿明",
    points: ["我（主人自己）：刚给老周把活干完了，现在就回宿舍"],
    historyLines: ["阿明：你什么时候回宿舍"],
    items: [crossItem],
    saidAt: NOW,
    now: NOW,
    chat: async () => '{"followups":[]}',
  });
  assert.equal(crossFallback.followups.length, 1);
  assert.equal(crossFallback.followups[0].state, "done");
});
