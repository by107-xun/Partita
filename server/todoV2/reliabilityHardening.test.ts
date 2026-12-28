import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { classifyCloudFastIntent } from "../cloud/chat";
import { emailRequest } from "../google/inbox";
import {
  _clearPendingHelpRetriesForTest,
  askedRecently,
  deliverOfferFor,
  enqueueHelpRetry,
  EVENT_OFFER_TTL_MS,
  flushPendingHelpRetries,
  isTransientHelpError,
  pendingHelpRetryCount,
  pruneOffers,
  resetEventOffersForTest,
  settleTodoOfferHelp,
  type EventOffer,
} from "../goals/eventOffers";
import { directInfoSubmissionLine, ownDoneLine, sentAndAckedDetail, sharesActionVerbDone } from "../goals/ownDone";
import { offerSafe } from "../goals/workOffer";
import { preScreenChatter } from "../judge/contentGate";
import { dropUnsaidTitleTime, dueFromQuote, shiftedWhen, splitWhen, timeSpanAt } from "../judge/todoJudge";
import { classifyNoteIntent } from "../phone/notes";
import { _resetNotifyActionDedupForTest, maybeOfferFromNotification } from "../phone/notifyAction";
import { _setOffersFileForTest, addChatTodoOffer, detectMealOrOutingResolved, isEphemeralPastDueOfferItem, pendingOffers } from "../screenrec/offers";
import { buildGroundingPacket, formatGroundingForPrompt, pickPartnerSharedGroupSignals } from "../context/groundingPacket";
import { openItemsFrom } from "../goals/chatFollowup";
import { buildCommitmentV2UserPrompt, isIncredulousBareTimeQuestion, parseCommitmentV2Output } from "./commitmentExtractor";
import { planPicks } from "../todoSame";
import { WX_TYPE } from "../wechat/pullClient";
import { urgentAllTaskInGroup } from "../wechat/source";

const T0 = Date.parse("2026-12-19T14:00:00+08:00");

test("🛡️ P0 耐久与通知闭环：手机高价值通知真实入库 + 重试队列落盘与退避不重置 + OpenAI连接错误识别", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-rel-notify-"));
  _resetNotifyActionDedupForTest();
  _setOffersFileForTest(path.join(dir, "offers.json"));
  try {
    const notifyNow = Date.now();
    const act = await maybeOfferFromNotification({
      pkg: "com.chaoxing.mobile",
      app: "学习通",
      title: "作业提醒",
      text: "《应用统计》第5次作业将于明天23:00截止提交",
      at: notifyNow,
    }, notifyNow);
    assert.ok(act);
    const list = pendingOffers(notifyNow + 1000);
    assert.equal(list.length, 1, "高价值通知必须真实落盘进入待确认队列");
    assert.match(list[0].items[0].title, /应用统计/);
  } finally {
    _setOffersFileForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }

  assert.equal(isTransientHelpError(new Error("Connection error.")), true);
  assert.equal(isTransientHelpError(new Error("408 Request Timeout")), true);
  assert.equal(isTransientHelpError(new Error("529 overloaded")), true);

  resetEventOffersForTest();
  _clearPendingHelpRetriesForTest();
  try {
    const seg = { groupId: "wx:demo:1", from: "微信·阿明", doing: "微信·阿明", points: ["阿明：明天交报告"], todos: true };
    enqueueHelpRetry(seg, [], T0);
    assert.equal(pendingHelpRetryCount(), 1);
    let runs = 0;
    await flushPendingHelpRetries(T0 + 65_000, async (s, g, n) => {
      runs++;
      enqueueHelpRetry(s, g, n);
      return null;
    });
    assert.equal(runs, 1);
    assert.equal(pendingHelpRetryCount(), 1);
    const ranTooSoon = await flushPendingHelpRetries(T0 + 130_000, async () => { runs++; return null; });
    assert.equal(ranTooSoon, 0, "指数退避生效：第 2 次失败后 65s 内不得重跑");
  } finally {
    _clearPendingHelpRetriesForTest();
  }
});

test("🛡️ P0 入口门卫与多渠道召回：contentGate 前文短确认/附件/英文期限 + 云端自然语序记待办 + 便签/邮件/未勾群@主人", () => {
  assert.equal(preScreenChatter(["阿明 发来文件：表.xls"]), "pass");
  assert.equal(preScreenChatter(["我（主人自己） 发了视频：[视频]"]), "pass");
  assert.equal(preScreenChatter(["我（主人自己）：好的"], { hasContext: true }), "pass");
  assert.equal(preScreenChatter(["我（主人自己）：1"], { hasContext: true }), "pass");
  assert.equal(preScreenChatter(["队友甲：45"], { hasContext: true }), "pass");
  assert.equal(preScreenChatter(["我（主人自己）：我来"]), "pass");
  assert.equal(preScreenChatter(["阿明：明晚见"]), "pass");
  assert.equal(preScreenChatter(["阿明：25号交"]), "pass");
  assert.equal(preScreenChatter(["Alex: by Fri"]), "pass");
  assert.equal(preScreenChatter(["队友：@林小橙 走"]), "pass");

  assert.equal(classifyCloudFastIntent("明天三点开会帮我记一下", false)?.kind, "add_todo");
  assert.equal(classifyCloudFastIntent("周五交报告提醒我", false)?.kind, "add_todo");
  assert.equal(classifyCloudFastIntent("明天下午三点提醒我开会", false)?.kind, "add_todo");
  assert.equal(classifyCloudFastIntent("半小时后叫我拿快递", false)?.kind, "add_todo");
  assert.equal(classifyCloudFastIntent("把实验报告标成做完了。", false)?.kind, "close_todo");
  assert.equal(classifyCloudFastIntent("实验报告做完了哈", false)?.kind, "close_todo");

  assert.equal(classifyNoteIntent("明天下午3点开会", "").kind, "todo");
  assert.equal(classifyNoteIntent("周四14:00面试", "").kind, "todo");

  assert.ok(emailRequest({
    id: "m1",
    threadId: "t1",
    from: "教务处",
    subject: "作业截止通知：本周五前提交实验报告",
    preview: "详情见教务平台。To unsubscribe, click here.",
    at: T0,
    unread: true,
  }));
  assert.ok(emailRequest({
    id: "m2",
    threadId: "t2",
    from: "HR",
    subject: "面试邀请：下周一上午10点技术一面",
    preview: "请准时参加线上会议。",
    at: T0,
    unread: true,
  }));

  const hitAtOwner = urgentAllTaskInGroup(
    { isGroup: true, name: "课题协作小组" },
    [{ id: "1", ts: 1000, self: false, type: WX_TYPE.TEXT, content: "@林小橙 把明天的材料发一下", sender: "组长", name: "组长" }],
    ["林小橙"],
  );
  assert.ok(hitAtOwner, "未勾工作群直接 @主人 必须自动识别");
});

test("🛡️ P1 防误销账与帮办保活：奶茶/条件句/会议号/无关发票绝不误销账 + 暂存帮办72h保活 + 群全体交付帮办 + 安全草稿放行", () => {
  assert.equal(sharesActionVerbDone("我买了杯奶茶", "周末买实验室耗材"), false);
  assert.equal(sharesActionVerbDone("取完了之后发给组长", "取包裹后发给组长"), false);
  assert.equal(ownDoneLine("取包裹后发给组长", "去把包裹取了发给组长", [
    "阿明：去把包裹取了发给组长",
    "我（主人自己）：行，我取完了之后发给组长",
  ]), "");
  assert.equal(directInfoSubmissionLine("周五前发姓名学号", "把姓名学号发群里", [
    "组长：把姓名学号发群里",
    "我（主人自己）：腾讯会议号 823456789",
  ]), "");
  assert.equal(sentAndAckedDetail("下周五交论文初稿", [
    "导师：下周五交论文初稿",
    "我（主人自己） 发来文件：交通发票.pdf",
    "导师：收到",
  ], { requireQuote: true, topic: "下周五交论文初稿" }), null);

  assert.equal(offerSafe({ ask: "要我先帮你起草回复老师的邮件吗？", task: "起草回复老师的邮件初稿放到任务目录（只产出不替他发送）" }), true);
  assert.equal(offerSafe({ ask: "要我帮你直接发给老师吗？", task: "直接发送邮件给老师" }), false);
  assert.equal(offerSafe({ ask: "要我帮你删除桌面旧文件吗？", task: "删除桌面上的旧文件" }), false);

  const gatedOffer: EventOffer = {
    id: "event:wx:demo:1",
    from: "微信·阿明",
    ask: "要我先帮你起草「调研报告」吗？",
    task: "起草调研报告初稿",
    why: "要交报告",
    at: T0 - EVENT_OFFER_TTL_MS - 3_600_000,
    gatedByTodoOfferId: 12345,
  };
  const pruned = pruneOffers([gatedOffer], T0);
  assert.equal(pruned.length, 1, "绑定待确认待办的暂存帮办 13h 后仍须保活");
  const recent = askedRecently([], [gatedOffer], T0);
  assert.equal(recent.asks.length, 0, "未展示的暂存帮办不得占坑阻挡后续提议");

  resetEventOffersForTest();
  const addedHelp = settleTodoOfferHelp({
    todoOfferId: 99999,
    accepted: true,
    source: "微信·阿明",
    acceptedItems: [{ title: "在城西门店对比图中标注直营店", quote: "发来文件：对比图.pdf" }],
    now: T0,
  });
  assert.equal(addedHelp, 1, "点头记待办后 PDF 标注类交付件必须补出帮办");
});

test("🛡️ P0/P1 时间解析、时区一致与批内合并保真：无时区ISO防+13h偏移 + 改期取新时间 + 晚上顺延保PM + 全角冒号不误删 + 合并保dueAt/file", async () => {
  assert.deepEqual(splitWhen("2026-12-20T15:00"), { day: "2026-12-20", time: "15:00" });

  const resched = timeSpanAt("下午三点改到明天上午十点", T0);
  assert.match(resched.seg, /明天上午十点/);
  assert.equal(resched.at, "2026-12-20T02:00:00.000Z");

  const eveningNow = Date.parse("2026-12-19T18:05:00+08:00");
  const shBare = shiftedWhen("7点一起开黑", "7点开黑", ["队友：7点开黑", "队友：往后推1小时"]);
  assert.ok(shBare);
  assert.equal(shBare.when, "8:00");
  assert.equal(dueFromQuote(shBare.when, eveningNow, eveningNow), "2026-12-19T12:00:00.000Z");
  const shEve = shiftedWhen("7点一起开黑", "今晚7点开黑", ["队友：7点开黑", "队友：往后推1小时"]);
  assert.ok(shEve);
  assert.equal(shEve.when, "今天20:00");
  assert.equal(dueFromQuote(shEve.when, eveningNow, eveningNow), "2026-12-19T12:00:00.000Z");

  assert.equal(dropUnsaidTitleTime("晚上7:30和队友五排", ["队友：晚上7：30五排"]), "晚上7:30和队友五排");

  const planned = await planPicks(
    [
      { what: "整理调研报告", quote: "记得整理调研报告", atMs: T0, mine: true },
      { what: "周五交调研报告", quote: "周五交调研报告PPT", atMs: T0 + 1000, dueAt: "2026-12-25T09:00:00.000Z", file: "PPT", mine: true },
    ],
    [],
    async () => 0,
  );
  assert.equal(planned.kept.length, 1);
  assert.equal(planned.kept[0].dueAt, "2026-12-25T09:00:00.000Z");
  assert.equal(planned.kept[0].file, "PPT");
});

test("🍜🎮 时效性短期约饭/娱乐过期消退 + 跨渠道改店/随身听/定位轨迹核销 + 凌晨时间惊讶反问防误抽", () => {
  const proposeAt = Date.parse("2026-12-20T01:44:00+08:00");
  const bbqOffer = {
    title: "去吃烧烤",
    text: "队友甲：走，去吃烧烤",
    atMs: proposeAt,
    dueAt: "2026-12-19T17:46:00.000Z",
    when: "2026-12-20 01:46",
  };
  assert.equal(isEphemeralPastDueOfferItem(bbqOffer, proposeAt, Date.parse("2026-12-20T02:30:00+08:00")), false, "过点未满宽限期时先保留");
  assert.equal(isEphemeralPastDueOfferItem(bbqOffer, proposeAt, Date.parse("2026-12-20T03:30:00+08:00")), true, "即刻约饭过点超 90 分钟应自动消退");
  assert.equal(isEphemeralPastDueOfferItem(bbqOffer, proposeAt, Date.parse("2026-12-20T11:25:00+08:00")), true, "次日中午前必定过期消退");

  const overdueHomework = {
    title: "提交实验报告",
    text: "导师：凌晨两点前提交实验报告",
    atMs: proposeAt,
    dueAt: "2026-12-19T18:00:00.000Z",
    when: "2026-12-20 02:00",
  };
  assert.equal(isEphemeralPastDueOfferItem(overdueHomework, proposeAt, Date.parse("2026-12-20T11:25:00+08:00")), false, "硬交付截止（作业/报告/报销）绝不按短期娱乐自动过期");

  const checkAt = Date.parse("2026-12-20T02:40:00+08:00");
  const crossChatReason = detectMealOrOutingResolved(
    bbqOffer,
    [{ capturedAt: Date.parse("2026-12-20T02:12:00+08:00"), text: "我（主人自己）：带去海底捞了", channel: "chat" }],
    [],
    checkAt,
  );
  assert.ok(crossChatReason && /改换去处|已就餐/.test(crossChatReason), "主人跨私聊说改去海底捞应核销原烧烤提议");

  const otherChatIgnored = detectMealOrOutingResolved(
    bbqOffer,
    [{ capturedAt: Date.parse("2026-12-20T02:12:00+08:00"), text: "群友乙：带去海底捞了", channel: "chat" }],
    [],
    checkAt,
  );
  assert.equal(otherChatIgnored, null, "聊天渠道里别人说去吃火锅不得误销主人的约饭");

  const futurePlanIgnored = detectMealOrOutingResolved(
    bbqOffer,
    [{ capturedAt: Date.parse("2026-12-20T02:12:00+08:00"), text: "我（主人自己）：明天带去海底捞", channel: "chat" }],
    [],
    checkAt,
  );
  assert.equal(futurePlanIgnored, null, "提到明天的聚餐计划不得误销当餐提议");

  const micReason = detectMealOrOutingResolved(
    bbqOffer,
    [{ capturedAt: Date.parse("2026-12-20T02:22:00+08:00"), text: "海底捞火锅两人一百块差不多够吃", channel: "recording" }],
    [],
    checkAt,
  );
  assert.ok(micReason, "随身听录到正在吃火锅应核销原烧烤提议");

  const gpsReason = detectMealOrOutingResolved(
    bbqOffer,
    [],
    [
      { lat: 30.0000, lon: 120.0000, from: Date.parse("2026-12-20T00:30:00+08:00"), last: Date.parse("2026-12-20T01:55:00+08:00"), left: Date.parse("2026-12-20T01:58:00+08:00") },
      { lat: 30.0150, lon: 120.0100, from: Date.parse("2026-12-20T02:10:00+08:00"), last: Date.parse("2026-12-20T03:50:00+08:00"), left: Date.parse("2026-12-20T04:05:00+08:00") },
      { lat: 30.0002, lon: 120.0001, from: Date.parse("2026-12-20T04:20:00+08:00"), last: Date.parse("2026-12-20T04:25:00+08:00") },
    ],
    Date.parse("2026-12-20T04:30:00+08:00"),
  );
  assert.ok(gpsReason && /外出并返程/.test(gpsReason), "定位轨迹外出超过 350m 并返程应核销原即刻约饭");

  const tomorrowMeal = {
    title: "明天去吃烧烤",
    text: "队友甲：明天晚上去吃烧烤",
    atMs: proposeAt,
    dueAt: "2026-12-21T11:00:00.000Z",
  };
  assert.equal(
    detectMealOrOutingResolved(
      tomorrowMeal,
      [{ capturedAt: Date.parse("2026-12-20T02:12:00+08:00"), text: "我（主人自己）：带去海底捞了", channel: "chat" }],
      [],
      checkAt,
    ),
    null,
    "今天去吃火锅绝不得误销明天的约饭",
  );

  const shockedBefore = ["我（主人自己）：[截图] 游戏安全中心封禁反馈 04:43"];
  const shockedPoints = ["队友甲：等会四点？"];
  assert.equal(isIncredulousBareTimeQuestion("队友甲：等会四点？", "等会四点？", shockedPoints, shockedBefore), true);
  assert.equal(isIncredulousBareTimeQuestion("队友甲：四点还没睡？", "四点还没睡？", ["队友甲：四点还没睡？"], shockedBefore), true);

  const parsedHallucinated = parseCommitmentV2Output(
    JSON.stringify({
      commitments: [
        {
          action: "16:00 打无畏契约",
          speech_act: "schedule",
          assignee: "owner",
          requester: "队友甲",
          final_time: "16:00",
          line_idx: 1,
          quote: "等会四点？",
          status_in_batch: "open",
        },
      ],
    }),
    {
      from: "微信·队友甲",
      points: shockedPoints,
      before: shockedBefore,
      aliases: ["主人"],
      atMs: Date.parse("2026-12-20T10:41:00+08:00"),
    },
  );
  assert.equal(parsedHallucinated.length, 0, "无约局上下文的裸时间惊讶反问即使模型脑补也必须被硬护栏拦截");

  const realBefore = ["队友甲：今晚一起打瓦吗", "我（主人自己）：几点"];
  const realPoints = ["队友甲：7:30?"];
  assert.equal(isIncredulousBareTimeQuestion("队友甲：7:30?", "7:30?", realPoints, realBefore), false);
  const parsedReal = parseCommitmentV2Output(
    JSON.stringify({
      commitments: [
        {
          action: "今晚7:30和队友甲打无畏契约",
          speech_act: "schedule",
          assignee: "owner",
          requester: "队友甲",
          final_time: "今晚7:30",
          line_idx: 1,
          quote: "7:30?",
          status_in_batch: "open",
        },
      ],
    }),
    {
      from: "微信·队友甲",
      points: realPoints,
      before: realBefore,
      aliases: ["主人"],
      atMs: Date.parse("2026-12-20T17:00:00+08:00"),
    },
  );
  assert.equal(parsedReal.length, 1, "真实约局语境下的简短时间确认必须保留");

  assert.equal(isIncredulousBareTimeQuestion("队友甲：4点？", "4点？", ["队友甲：4点？"], []), false, "无惊讶措辞的裸时间建议不应被过度拦截");
  assert.equal(isIncredulousBareTimeQuestion("队友甲：7:30?", "7:30?", ["队友甲：7:30?"], []), false);
});

test("🔗 V1 跨渠道能力贯通 V2：crossHints 防张冠李戴 + 共同群聊跨群议题补全 + 待确认清单跨渠道消账", () => {
  const hints = [{ what: "把实验结果发给组长甲", source: "微信·组长甲", quote: "记得把实验结果发我" }];
  const prompt = buildCommitmentV2UserPrompt({
    from: "微信·室友乙",
    points: ["我（主人自己）：睡醒之后把实验结果发过去"],
    aliases: ["主人"],
    crossHints: hints,
    atMs: T0,
  });
  assert.match(prompt, /其他聊天里已挂着的关联事项/, "V2 提示词必须注入 V1 跨群关联事项块");
  const blockedCross = parseCommitmentV2Output(
    JSON.stringify({
      commitments: [
        {
          action: "把实验结果发给室友乙",
          speech_act: "commissive",
          assignee: "owner",
          requester: "室友乙",
          final_time: "",
          line_idx: 1,
          quote: "睡醒之后把实验结果发过去",
          status_in_batch: "open",
        },
      ],
    }),
    {
      from: "微信·室友乙",
      points: ["我（主人自己）：睡醒之后把实验结果发过去"],
      aliases: ["主人"],
      crossHints: hints,
      atMs: T0,
    },
  );
  assert.equal(blockedCross.length, 0, "V2 必须执行 V1 跨群省略对象防张冠李戴护栏");

  const meetAt = Date.parse("2026-12-20T13:15:00+08:00");
  const groupAt = Date.parse("2026-12-17T16:31:00+08:00");
  const gameChatAt = Date.parse("2026-12-20T11:00:00+08:00");
  const candidates = [
    { sourceLabel: "跨境创业小分队", text: "伙伴甲：那就是只要想办法找到供应商然后选品", atMs: groupAt, channel: "chat" },
    { sourceLabel: "跨境创业小分队", text: "伙伴乙：感觉找个时间线下battle一下", atMs: groupAt + 18 * 60_000, channel: "chat" },
    { sourceLabel: "跨境创业小分队", text: "伙伴甲：你们周日有空吗", atMs: groupAt + 133 * 60_000, channel: "chat" },
    { sourceLabel: "跨境创业小分队", text: "我（主人自己）：应该有空，不过周日教室去不了吧，另找地方吧", atMs: groupAt + 134 * 60_000, channel: "chat" },
    { sourceLabel: "活跃开黑群", text: "伙伴甲：这赛季无畏契约新英雄太超模了", atMs: gameChatAt, channel: "chat" },
    { sourceLabel: "活跃开黑群", text: "伙伴甲：刚打完一把逆风翻盘爽死", atMs: gameChatAt + 60_000, channel: "chat" },
    { sourceLabel: "活跃开黑群", text: "我（主人自己）：哈哈我也刚打完", atMs: gameChatAt + 120_000, channel: "chat" },
    { sourceLabel: "无关校友群", text: "路人丙：周末图书馆闭馆维护通知", atMs: groupAt + 120_000, channel: "chat" },
  ];
  const partnerSignals = pickPartnerSharedGroupSignals("微信·伙伴甲", candidates, meetAt);
  assert.ok(partnerSignals.length >= 2, "应召回带未落地线下碰头苗头的共同群聊及其紧邻主题句");
  assert.ok(partnerSignals.every((s) => s.source === "跨境创业小分队"), "绝不把更活跃但无碰头苗头的游戏闲聊群误当议题");
  assert.ok(partnerSignals.some((s) => s.text.includes("供应商") && s.text.includes("选品")), "应附带紧邻前置主题句说明线下讨论内容");
  const pkt = buildGroundingPacket({
    from: "微信·伙伴甲",
    text: "伙伴甲：今天考试封楼吗，我先看会期末，晚上6点，502\n我（主人自己）：OK",
    atMs: meetAt,
    now: meetAt,
    privacyEnabled: false,
    deps: { timetable: [], calendar: [], timedTodos: [], matters: [], nearbyCandidates: candidates, present: { location: "", pcApp: "", pcTitle: "", phoneApp: "", cameraSummary: "" }, daySummary: "" },
  });
  const rendered = formatGroundingForPrompt(pkt, "todo");
  assert.match(rendered, /未定时间\/地点碰头苗头/);
  assert.match(rendered, /供应商然后选品/);
  assert.ok(!rendered.includes("无畏契约"), "不得把日常游戏群闲聊注入私聊约见锚点");

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-cross-offer-"));
  _setOffersFileForTest(path.join(tmpDir, "offers.json"));
  try {
    const switchAt = Date.now();
    const bbqAt = switchAt - 26 * 60_000;
    addChatTodoOffer(
      "微信群「夜宵群」",
      [{ what: "01:46 和队友甲去吃烧烤", quote: "队友甲：去吃烧烤", mine: true, when: "2026-12-20 01:46", dueAt: new Date(bbqAt + 2 * 60_000).toISOString(), atMs: bbqAt }],
      bbqAt,
    );
    const openCross = openItemsFrom(
      "微信·朋友乙",
      switchAt,
      "",
      ["我（主人自己）：带去海底捞了"],
      "",
      ["我（主人自己）：带去海底捞了"],
      switchAt,
    );
    const hit = openCross.find((x) => x.kind === "offerItem" && x.what.includes("烧烤"));
    assert.ok(hit, "跨渠道主人提及改吃海底捞时，别群待确认的烧烤提议必须进入随访消账候选");
    assert.equal(hit?.crossChat, true);
  } finally {
    _setOffersFileForTest(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("🧩 V1 七大实战补丁接入 Todo V2：取消通知/编号认领/转发排除/说别人动作/剥离引用/别人已接/即时小卡复活", () => {
  const cancelNotice = parseCommitmentV2Output(
    JSON.stringify({
      commitments: [
        { action: "明天升旗仪式因雨取消", speech_act: "schedule", assignee: "all", requester: "班长", final_time: "明天", line_idx: 1, quote: "由于下雨，明天升旗仪式先取消，具体另行通知", status_in_batch: "open" },
      ],
    }),
    { from: "微信群「班级群」", points: ["班长：由于下雨，明天升旗仪式先取消，具体另行通知"], aliases: ["主人"], atMs: T0 },
  );
  assert.equal(cancelNotice.length, 0, "纯取消通知不得生成新待办");

  const imperativeCancel = parseCommitmentV2Output(
    JSON.stringify({
      commitments: [
        { action: "取消酒店预订", speech_act: "directive", assignee: "owner", requester: "同伴", final_time: "", line_idx: 1, quote: "记得取消酒店预订", status_in_batch: "open" },
      ],
    }),
    { from: "微信·同伴", points: ["同伴：记得取消酒店预订"], aliases: ["主人"], atMs: T0 },
  );
  assert.equal(imperativeCancel.length, 1, "要求主动取消酒店预订的待办必须保留");

  const claimPrompt = buildCommitmentV2UserPrompt({
    from: "微信群「小组群」",
    before: ["组长：①写引言 ②画流程图和数据表 ③做PPT"],
    points: ["我（主人自己）：2"],
    aliases: ["主人"],
    atMs: T0,
  });
  assert.match(claimPrompt, /代码对出来的编号认领/);
  assert.match(claimPrompt, /画流程图和数据表/);

  const aboutOther = parseCommitmentV2Output(
    JSON.stringify({
      commitments: [
        { action: "周五上去汇报", speech_act: "commissive", assignee: "owner", requester: "", final_time: "周五", line_idx: 1, quote: "那你周五上去汇报吧", status_in_batch: "open" },
      ],
    }),
    { from: "微信·搭档", points: ["我（主人自己）：那你周五上去汇报吧"], aliases: ["主人"], atMs: T0 },
  );
  assert.equal(aboutOther.length, 0, "主人交代对方去做的事不得误抽为主人待办");

  const citedOld = parseCommitmentV2Output(
    JSON.stringify({
      commitments: [
        { action: "交上周的实验报告", speech_act: "directive", assignee: "owner", requester: "搭档", final_time: "", line_idx: 1, quote: "记得交上周的实验报告", status_in_batch: "open" },
      ],
    }),
    { from: "微信·搭档", points: ["搭档：（回复 小明「记得交上周的实验报告」）[引用] 哈哈终于解脱了"], aliases: ["主人"], atMs: T0 },
  );
  assert.equal(citedOld.length, 0, "仅存在于 [引用] 旧消息框里的内容不得当作新待办锚点");

  const peerTook = parseCommitmentV2Output(
    JSON.stringify({
      commitments: [
        { action: "导出一份汇总数据", speech_act: "directive", assignee: "all", requester: "组长", final_time: "", line_idx: 1, quote: "谁方便导出一份汇总数据", status_in_batch: "open", taken: "我来弄好发群里" },
      ],
    }),
    { from: "微信群「项目群」", points: ["组长：谁方便导出一份汇总数据", "小周：我来弄好发群里"], aliases: ["主人"], atMs: T0 },
  );
  assert.equal(peerTook.length, 0, "群里已有别人明确接走的公共活不再塞进主人待办");

  const immRes = parseCommitmentV2Output(
    JSON.stringify({
      commitments: [
        { action: "下楼拿充电器", speech_act: "directive", assignee: "owner", requester: "室友", final_time: "", line_idx: 1, quote: "我在楼下等你，现在下来拿一下充电器", status_in_batch: "open", immediate: true },
        { action: "去行政楼盖章交报销单", speech_act: "directive", assignee: "owner", requester: "师姐", final_time: "", line_idx: 2, quote: "帮忙把报销单拿去行政楼盖章交一下", status_in_batch: "open", immediate: true },
      ],
    }),
    {
      from: "微信·室友",
      points: [
        "室友：我在楼下等你，现在下来拿一下充电器",
        "师姐：帮忙把报销单拿去行政楼盖章交一下",
      ],
      aliases: ["主人"],
      atMs: T0,
    },
  );
  assert.equal(immRes.length, 2);
  assert.equal(immRes[0].immediate, true, "当场顺手碰头应标记 immediate 走 3h 即时小卡");
  assert.equal(immRes[1].immediate, undefined, "盖章交报销单等实质线下跑腿绝不得被归入即时小卡");
});
