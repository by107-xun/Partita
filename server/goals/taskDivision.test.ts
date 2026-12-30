import assert from "node:assert/strict";
import { test } from "node:test";
import {
  extractAllDivisionSlots,
  forbiddenPeerDivisionMutation,
  formatDivisionForPrompt,
  formatDivisionLedger,
  hasOwnerAcceptedReassignment,
  inferDivisionLedgerFromChat,
  isPeerAckDownstreamHandoff,
  isPeerFirstPersonCommitment,
  ledgerFromTodo,
  parseDivisionLedger,
  parseNumberedClaims,
  stripPeerDownstreamClauseForNotYet,
} from "./taskDivision";

test("🧩 任务起手分工建账：自动识别抽签截图、群友自揽下游角色与群友交文件，并往返序列化", () => {
  const lines = [
    "手机截图：群抽签分工 Part1 1/1 Part2 1/1 Part3 1/1 已抽中 您已完成分工",
    "队友甲：那我做摘要和格式整理或者我做part2都可以",
    "队友丙 发来文件：Group2_Part1核心规则.docx",
  ];
  const ledger = inferDivisionLedgerFromChat(lines, ["林小橙"], "完成课程B小组作业 Part3（英文分析报告）");
  assert.ok(ledger.ownerSlots.has("part:3"));
  assert.ok(!ledger.ownerSlots.has("role:format"));
  assert.ok(!ledger.ownerSlots.has("role:abstract"));
  assert.equal(ledger.peerSlots.get("role:format"), "队友甲");
  assert.equal(ledger.peerSlots.get("role:abstract"), "队友甲");
  assert.equal(ledger.peerSlots.get("part:1"), "队友丙");
  assert.ok(ledger.peerSlots.has("part:2"));

  const tag = formatDivisionLedger(ledger);
  assert.match(tag, /^\[分工归属\|本人:Part3\|他人:/);
  assert.match(tag, /格式整合=队友甲/);
  assert.match(tag, /摘要=队友甲/);

  const reparsed = parseDivisionLedger(`关键口径：${tag}`);
  assert.deepEqual([...reparsed.ownerSlots], ["part:3"]);
  assert.equal(reparsed.peerSlots.get("role:format"), "队友甲");
  assert.equal(reparsed.peerSlots.get("part:1"), "队友丙");

  const promptText = formatDivisionForPrompt(reparsed);
  assert.match(promptText, /本人负责：Part3/);
  assert.match(promptText, /格式整合\(队友甲\)/);
});

test("🛡 反改派铁律：他人分工必须「明确重新分工给主人 + 主人亲口同意接受」才放行", () => {
  const formatSlot = new Set(["role:format"]);

  assert.equal(
    hasOwnerAcceptedReassignment(
      formatSlot,
      ["队友甲：收到收到 我明天下午前整合好发在群里哦"],
      ["林小橙"],
    ),
    false,
  );

  assert.equal(
    hasOwnerAcceptedReassignment(
      formatSlot,
      ["队友甲：那我做摘要和格式整理吧", "我（主人自己）：好的辛苦啦"],
      ["林小橙"],
    ),
    false,
  );

  assert.equal(
    hasOwnerAcceptedReassignment(
      formatSlot,
      ["队友甲：@林小橙 我明天有事，格式整合要不换你来做？"],
      ["林小橙"],
    ),
    false,
  );

  assert.equal(
    hasOwnerAcceptedReassignment(
      formatSlot,
      ["队友甲：@林小橙 我明天有事，格式整合换你来做吧", "我（主人自己）：我明天满课没空呀"],
      ["林小橙"],
    ),
    false,
  );

  assert.equal(
    hasOwnerAcceptedReassignment(
      formatSlot,
      ["队友甲：@林小橙 我明天有事，格式整合换你来做吧", "我（主人自己）：好呀没问题，发我吧我来整合"],
      ["林小橙"],
    ),
    true,
  );

  assert.equal(
    hasOwnerAcceptedReassignment(
      formatSlot,
      ["我（主人自己）：最后格式整合交给我来弄吧"],
      ["林小橙"],
    ),
    true,
  );
});

test("📥 群友确认收到并接手下游整合识别 & NOT_YET 剥离（不因群友自己的「明天」误拦主人销账）", () => {
  const handoff = "队友甲：收到收到 我明天下午前整合好发在群里哦";
  assert.equal(isPeerFirstPersonCommitment(handoff), true);
  assert.equal(isPeerAckDownstreamHandoff(handoff), true);
  assert.equal(stripPeerDownstreamClauseForNotYet(handoff), "队友甲：收到收到");

  assert.equal(isPeerFirstPersonCommitment("队友甲：格式整合不是你来，我来做"), true);

  assert.equal(isPeerAckDownstreamHandoff("队友甲：收到了，但第二段有点问题你改一下，我明天再整合"), false);
  assert.equal(isPeerAckDownstreamHandoff("队友甲：收到，明天你再补发一版吧"), false);
  assert.equal(isPeerAckDownstreamHandoff("我（主人自己）：收到收到 我明天整合好"), false);
});

test("🛡 forbiddenPeerDivisionMutation：拦下把他人格式整合/时间或 Part2 内容嫁接到主人 Part3 待办", () => {
  const ledger = ledgerFromTodo(
    "完成课程B小组作业 Part3（英文分析报告）",
    "关键口径：[分工归属|本人:Part3|他人:格式整合=队友甲,摘要=队友甲,Part1,Part2]",
  );

  const b1 = forbiddenPeerDivisionMutation({
    oldWhat: "完成课程B小组作业 Part3（英文分析报告）",
    newWhat: "完成课程B Part3分析报告（待整合格式）",
    quote: "队友甲：收到收到 我明天下午前整合好发在群里哦",
    ledger,
    contextLines: ["队友甲：收到收到 我明天下午前整合好发在群里哦"],
    aliases: ["林小橙"],
  });
  assert.ok(b1.length > 0);

  const b2 = forbiddenPeerDivisionMutation({
    oldWhat: "完成课程B小组作业 Part3（英文分析报告）",
    newWhat: "完成课程B Part3案例对比分析报告",
    quote: "Part2 案例对比分析",
    evidenceText: "队友乙：Part2 案例对比分析，需要放四组对比句式",
    ledger,
    contextLines: ["队友乙：Part2 案例对比分析，需要放四组对比句式"],
    aliases: ["林小橙"],
  });
  assert.ok(b2.length > 0);

  const ok = forbiddenPeerDivisionMutation({
    oldWhat: "完成课程B小组作业 Part3（英文分析报告）",
    newWhat: "完成课程B小组作业 Part3（英文分析报告，含3个维度）",
    quote: "队友丁：Part3 英文分析报告要包含3个维度",
    evidenceText: "队友丁：Part3 英文分析报告要包含3个维度",
    ledger,
    contextLines: ["队友丁：Part3 英文分析报告要包含3个维度"],
    aliases: ["林小橙"],
  });
  assert.equal(ok, "");
  assert.ok(extractAllDivisionSlots("待整合格式").has("role:format"));
});

test("🎲 普通数字分工表 + 语气词认领 + 改抽签覆盖：不把协调人总表误判成他人独揽，抽签中签可合法改派", () => {
  const divisionAnnounce = "队友甲：我们分工如下：1.负责1、2、3部分、封面、标明分工 2.负责4、5、6部分 3.负责7、8、9部分 4.负责10以及最后PPT的汇总";

  assert.equal(isPeerFirstPersonCommitment(divisionAnnounce), false);
  const initialLedger = inferDivisionLedgerFromChat([divisionAnnounce, "队友甲：@所有人 大家记得领取一下分工"], ["林小橙"], "领取课程A PPT 分工（1-3/4-6/7-9/10+汇总）");
  assert.equal(initialLedger.peerSlots.size, 0, "总分工公告不得产生他人独揽记录");
  assert.equal(initialLedger.ownerSlots.size, 0, "待认领占位标题不抢占槽位");

  const replyClaims = parseNumberedClaims([divisionAnnounce, "我（主人自己）：3吧"]);
  assert.equal(replyClaims.length, 1);
  assert.equal(replyClaims[0].num, 3);
  assert.match(replyClaims[0].claimedItem, /7、8、9部分/);
  assert.deepEqual(parseNumberedClaims(["队友甲：昨天1.5小时，今天2.5小时", "我（主人自己）：2"]), [], "小数 1.5/2.5 不算编号清单");
  assert.deepEqual(parseNumberedClaims(["队友甲：12.27截止，12.29汇报", "我（主人自己）：2"]), [], "日期 12.27/12.29 不算编号清单");

  const lotteryShot = "截图：手机屏幕上显示“抽签助手”小程序的PPT制作抽签结果页面，用户抽中了选项1。图上的字：「18:30 / 抽签助手 / PPT制作 / 进行中 已抽1/4 / 1 / ×1 我抽中该项 / 2 / ×1 / 3 / ×1 / 4 / ×1」";
  const timeline = [divisionAnnounce, "我（主人自己）：3吧", lotteryShot];
  const allClaims = parseNumberedClaims(timeline);
  assert.equal(allClaims.length, 2);
  assert.equal(allClaims[1].via, "lottery");
  assert.equal(allClaims[1].num, 1);
  assert.match(allClaims[1].claimedItem, /1、2、3部分、封面、标明分工/);

  const afterLottery = inferDivisionLedgerFromChat(timeline, ["林小橙"]);
  assert.ok(afterLottery.ownerSlots.has("part:1") && afterLottery.ownerSlots.has("part:2") && afterLottery.ownerSlots.has("part:3"));
  assert.ok(!afterLottery.ownerSlots.has("part:7") && !afterLottery.ownerSlots.has("part:8") && !afterLottery.ownerSlots.has("part:9"));

  assert.equal(hasOwnerAcceptedReassignment(new Set(["part:1", "part:2"]), timeline, ["林小橙"]), true);
  assert.equal(hasOwnerAcceptedReassignment(new Set(["role:format"]), timeline, ["林小橙"]), false);
  const oldStaleLedger = ledgerFromTodo(
    "课程A PPT 第 3 部分制作",
    "关键口径：[分工归属|他人:Part2=队友甲]",
  );
  assert.equal(
    forbiddenPeerDivisionMutation({
      oldWhat: "课程A PPT 第 3 部分制作",
      newWhat: "课程A PPT 第 1-3 部分制作、封面与标明分工",
      quote: "×1 我抽中该项",
      evidenceText: lotteryShot,
      ledger: oldStaleLedger,
      contextLines: timeline,
      aliases: ["林小橙"],
    }),
    "",
    "抽签中签选项1后应允许从旧的第3部分更新为第1-3部分",
  );
});

test("📋 群接龙逐行认领：即使由队友续接发出整张接龙，含主人别名的行必须归属 ownerSlots 而非 peerSlots", () => {
  const solitaireMsg = [
    "队友甲：#接龙 大家分工接一下龙",
    "1. 队友甲 2026000011 Part1",
    "2. 队友乙 2026000012 Part2",
    "3. 队友丙 2026000013 摘要与格式整理",
    "5. 林小橙 2026000015 Part3",
  ].join("\n");

  const ledger = inferDivisionLedgerFromChat([solitaireMsg], ["林小橙"]);
  assert.ok(ledger.ownerSlots.has("part:3"), "含主人别名的接龙行必须记入 ownerSlots");
  assert.ok(!ledger.peerSlots.has("part:3"), "绝不能把主人接龙的 Part3 误记成群友已认领");
  assert.equal(ledger.peerSlots.get("part:1"), "队友甲");
  assert.equal(ledger.peerSlots.get("part:2"), "队友乙");
  assert.ok(ledger.peerSlots.has("role:format"));
  assert.equal(hasOwnerAcceptedReassignment(new Set(["part:3"]), [solitaireMsg], ["林小橙"]), true);
  assert.equal(hasOwnerAcceptedReassignment(new Set(["part:1"]), [solitaireMsg], ["林小橙"]), false);
});

test("🎤 汇报人归属准确识别：标题含「PPT讲稿已发群」且原委写明他人为汇报人时，绝不误判主人为汇报主讲", () => {
  const what = "行业法规21组汇报：核心制度PPT讲稿已发群，到场纸质手签";
  const note = "微信原话（微信群「行业法规小组」，2026/12/29 12:43）：已发成品PPT与19页讲稿（汇报人：赵同学，12月30日09:55上课）";

  const ledger = ledgerFromTodo(what, note, ["林小橙"]);
  assert.equal(ledger.ownerSlots.has("role:present"), false, "仅说讲稿已发群且汇报人是队友，绝不能算主人负责汇报主讲");
  assert.equal(ledger.peerSlots.get("role:present"), "赵同学", "应把显式具名汇报人归到 peerSlots");

  const selfPresenting = ledgerFromTodo(
    "12.29政策分析18组汇报：本人负责第二章上台，PPT补学号",
    "微信原话：汇报人：林小橙",
    ["林小橙"],
  );
  assert.equal(selfPresenting.ownerSlots.has("role:present"), true, "明确由主人上台/汇报人为主人时仍正常标记 role:present");
});
