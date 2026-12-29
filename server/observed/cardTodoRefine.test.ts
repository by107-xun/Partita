import assert from "node:assert/strict";
import { test } from "node:test";
import { lastManualDecisionAt, parseTodoRefinement, type TodoRow } from "../todos";
import { relatedCrossChannelCard } from "./materials";
import {
  CARD_REFINE_SYSTEM,
  type CardForRefine,
  cardRefineUser,
  collectRefineEvidence,
  evidenceSignature,
  extractBridgedEntities,
  extractTopicKeywords,
  needsRefine,
  parseCardRefine,
  refineTodosFromCards,
  selectCrossChannelEvidence,
} from "./cardTodoRefine";

const at = (s: string) => Date.parse(`2026-12-${s}:00+08:00`);

const mkTodo = (o: Partial<TodoRow> = {}): TodoRow => ({
  id: 42,
  what: "给朋友做一分钟样片初稿（等主题）",
  dueAt: "",
  createdAt: new Date(at("09T17:55")).toISOString(),
  origin: "extracted",
  originNote: "微信原话（微信·朋友A，2026/12/9 17:55）：我（主人自己）：确定主题后一天能给初稿",
  confidence: null,
  discharge: "on_say_done",
  state: "open",
  askedAt: "",
  leadMin: 15,
  remindedAt: "",
  closedAt: "",
  closedWhy: "",
  syncUuid: "test-uuid-42",
  ...o,
});

test("跨渠道线索召回：命中新拉群、新私聊与环境旁听，不误命中无关群", () => {
  const chats = ["朋友A"];
  const entities = ["朋友A", "甲公司"];
  assert.equal(
    relatedCrossChannelCard(
      { channel: "chat", label: "朋友A、我、李总", people: ["我"], text: "收到，后续请李总多指教" },
      chats,
      entities,
    ),
    true,
    "包含已知参与人的新拉群应命中",
  );
  assert.equal(
    relatedCrossChannelCard(
      { channel: "ambient", label: "微信", people: [], text: "甲公司那边拍好视频发来剪辑和测试" },
      chats,
      entities,
    ),
    true,
    "环境旁听提到事件实体应命中",
  );
  assert.equal(
    relatedCrossChannelCard(
      { channel: "chat", label: "周末羽毛球群", people: ["路人甲"], text: "明天下午打球吗" },
      chats,
      entities,
    ),
    false,
    "无关群聊不命中",
  );
});

test("collectRefineEvidence 过滤未读图占位、去重并按时间正序排列", () => {
  const card: CardForRefine = {
    id: "card:1",
    title: "样片合作项目",
    at: at("09T11:00"),
    endAt: at("10T12:35"),
    sources: [
      { key: "ask:1", kind: "ask", title: "给朋友做一分钟样片初稿", quote: "确定主题后一天能给初稿", where: "微信·朋友A", atMs: at("09T17:55"), said: "yes" },
      { key: "event:img", kind: "event", title: "查看图片", quote: "朋友A 发了图片：[图片·还没看]", where: "微信·朋友A", atMs: at("10T12:20"), said: "open" },
    ],
    direct: [
      { segId: "s1", atMs: at("10T12:25"), where: "微信·朋友A", use: "明确是两家合作方分别对接", quote: "这是两个合作方" },
    ],
  };
  const extra = [
    { key: "seg:amb1", atMs: at("10T12:36"), where: "环境旁听·微信", text: "两家合作方都是拍好素材发来做视频剪辑和测试", kind: "segment" as const },
  ];
  const items = collectRefineEvidence(card, extra);
  assert.equal(items.length, 3, "未读图片占位应被过滤");
  assert.deepEqual(items.map((x) => x.key), ["src:ask:1", "mat:s1", "seg:amb1"]);
  const filtered = collectRefineEvidence(card, extra, new Set(["ask:1"]));
  assert.deepEqual(filtered.map((x) => x.key), ["mat:s1", "seg:amb1"]);
});

test("needsRefine：证据签名缓存、尊重手动修改与一键还原、直到更新证据到达才重判", () => {
  const td = mkTodo();
  const items = [
    { key: "src:1", atMs: at("09T17:55"), where: "微信·朋友A", text: "确定主题后一天能给初稿", kind: "source" as const },
    { key: "seg:2", atMs: at("10T12:36"), where: "环境旁听·微信", text: "两位老板分别做视频剪辑和测试", kind: "segment" as const },
  ];
  const r1 = needsRefine(td, items);
  assert.equal(r1.run, true);
  assert.equal(needsRefine(td, items, r1.sig).run, false, "签名相同不重跑");

  const manualTodo = mkTodo({ originNote: `${td.originNote}\n[手动改定|${at("10T12:40")}]` });
  assert.equal(needsRefine(manualTodo, items).run, false);

  const newerItems = [...items, { key: "seg:3", atMs: at("10T13:00"), where: "微信·项目群", text: "周五下午三点前给第一版剪辑测试", kind: "segment" as const }];
  assert.equal(needsRefine(manualTodo, newerItems).run, true);
});

test("parseCardRefine：通过有据可查的跨源精炼，拦下编造原话、无实质变更和误关", () => {
  const td = mkTodo();
  const items = [
    { key: "src:1", atMs: at("09T17:55"), where: "微信·朋友A", text: "确定主题后一天能给初稿", kind: "source" as const },
    { key: "mat:2", atMs: at("10T12:25"), where: "微信·朋友A", text: "这是两个合作方", kind: "material" as const },
    { key: "seg:3", atMs: at("10T12:36"), where: "环境旁听·微信", text: "两位老板分别是甲品牌和乙代理，都是拍好素材发来做视频剪辑和测试", kind: "segment" as const },
  ];
  const now = at("10T14:50");

  const ok = parseCardRefine(
    JSON.stringify({
      action: "refine",
      what: "对接甲品牌与乙代理两位老板：跟进视频剪辑与测试",
      dueWhen: "",
      closeState: "",
      summary: "跨源线索明确已演变为两位合作方拍好发来剪辑与测试",
      evidenceIdx: [2, 3],
      quote: "都是拍好素材发来做视频剪辑和测试",
    }),
    td,
    items,
    now,
  );
  assert.equal(ok.action, "refine");
  if (ok.action === "refine") {
    assert.match(ok.what, /视频剪辑/);
    assert.deepEqual(ok.evidenceKeys, ["mat:2", "seg:3"]);
  }

  const hallucinated = parseCardRefine(
    JSON.stringify({
      action: "refine",
      what: "去线下签正式合同并开发票",
      summary: "已经签合同了",
      evidenceIdx: [3],
      quote: "下午两点签正式合同",
    }),
    td,
    items,
    now,
  );
  assert.equal(hallucinated.action, "keep");

  const cosmetic = parseCardRefine(
    JSON.stringify({
      action: "refine",
      what: "给朋友做一分钟样片初稿（等主题定好）",
      summary: "调整了措辞",
      evidenceIdx: [1],
      quote: "确定主题后一天能给初稿",
    }),
    td,
    items,
    now,
  );
  assert.equal(cosmetic.action, "keep");

  const badCancel = parseCardRefine(
    JSON.stringify({
      action: "close",
      closeState: "cancelled",
      summary: "好像不做了",
      evidenceIdx: [2],
      quote: "这是两个合作方",
    }),
    td,
    items,
    now,
  );
  assert.equal(badCancel.action, "keep");

  const badDone = parseCardRefine(
    JSON.stringify({
      action: "close",
      closeState: "done",
      summary: "看起来办完了",
      evidenceIdx: [1],
      quote: "确定主题后一天能给初稿",
    }),
    td,
    items,
    now,
  );
  assert.equal(badDone.action, "keep");
});

test("端到端闭环：refineTodosFromCards 原地更新、缓存防重复、支持一键还原并尊重手动编辑", async () => {
  let current = mkTodo({
    id: 88,
    what: "给朋友A做一分钟视频初稿（等主题）",
    originNote: "微信原话（微信·朋友A，2026/12/9 17:55）：确定主题后一天给初稿",
  });
  const card: CardForRefine = {
    id: "card:video:1",
    title: "视频合作项目",
    at: at("09T17:55"),
    endAt: at("10T12:36"),
    sources: [
      { key: "todo:88", kind: "todo", title: current.what, quote: "确定主题后一天给初稿", where: "微信·朋友A", atMs: at("09T17:55"), said: "yes" },
    ],
    direct: [
      { segId: "m1", atMs: at("10T12:30"), where: "微信·朋友A", use: "确认为两家合作方分别对接", quote: "这是两个合作方，分别沟通剪辑和测试" },
    ],
  };

  let judgeCalls = 0;
  const judge = async () => {
    judgeCalls++;
    return JSON.stringify({
      action: "refine",
      what: "对接两家合作方：跟进视频剪辑与测试需求",
      dueWhen: "",
      closeState: "",
      summary: "结合新进展明确已变为两家合作方的剪辑与测试",
      evidenceIdx: [2],
      quote: "分别沟通剪辑和测试",
    });
  };

  const applyRefine = (_id: number, patch: { what: string; dueAt?: string; cardTitle: string; summary: string; quote: string; now: number }) => {
    const prev = current.what;
    const line = `[事件综合更新|${patch.now}|旧:${prev}] 结合「${patch.cardTitle}」更新：${patch.summary}（依据：${patch.quote}）`;
    current = { ...current, what: patch.what, dueAt: patch.dueAt ?? current.dueAt, originNote: `${current.originNote}\n${line}` };
    return true;
  };

  const now = at("10T14:55");
  const r1 = await refineTodosFromCards({
    todos: [current],
    cards: [card],
    askKeysOf: () => [],
    judge,
    applyRefine,
    applyClose: () => {},
    now,
  });
  assert.deepEqual(r1, { refined: 1, closed: 0, checked: 1 });
  assert.equal(judgeCalls, 1);

  assert.equal(current.what, "对接两家合作方：跟进视频剪辑与测试需求");
  assert.ok(current.originNote.includes("确定主题后一天给初稿"), "原始出处必须完整保留");
  const refInfo = parseTodoRefinement(current.originNote);
  assert.ok(refInfo);
  assert.equal(refInfo!.prevWhat, "给朋友A做一分钟视频初稿（等主题）");
  assert.match(refInfo!.summary, /两家合作方/);

  const r2 = await refineTodosFromCards({
    todos: [current],
    cards: [card],
    askKeysOf: () => [],
    judge,
    applyRefine,
    applyClose: () => {},
    now: now + 60_000,
  });
  assert.deepEqual(r2, { refined: 0, closed: 0, checked: 0 });
  assert.equal(judgeCalls, 1);

  current = {
    ...current,
    what: refInfo!.prevWhat,
    originNote: `${current.originNote}\n[已还原旧文案|${now + 120_000}] 恢复原描述：「${refInfo!.prevWhat}」`,
  };
  assert.equal(parseTodoRefinement(current.originNote), null, "还原后不再显示已更新徽章");
  assert.equal(lastManualDecisionAt(current.originNote), now + 120_000);

  card.todoRefinedSigs = {};
  const r3 = await refineTodosFromCards({
    todos: [current],
    cards: [card],
    askKeysOf: () => [],
    judge,
    applyRefine,
    applyClose: () => {},
    now: now + 180_000,
  });
  assert.equal(r3.checked, 0, "还原后旧证据不得重改");
  assert.equal(judgeCalls, 1);

  const manualEdited = {
    ...current,
    what: "手动定稿：对接两家剪辑测试",
    originNote: `${current.originNote}\n[手动改定|${now + 240_000}]`,
  };
  assert.equal(lastManualDecisionAt(manualEdited.originNote), now + 240_000);
  assert.equal(parseTodoRefinement(manualEdited.originNote), null);
  assert.equal(evidenceSignature(manualEdited, []).startsWith("手动定稿："), true);
});

test("两跳跨渠道召回与抗噪声：陈旧占位图和游戏闲聊不挤掉核心私聊，新桥接实体跨通道捞出新联系人与环境旁听", () => {
  const td = mkTodo({
    what: "给朋友A做一分钟样片初稿（等主题）",
    createdAt: new Date(at("09T17:55")).toISOString(),
    originNote: "微信原话（微信·朋友A，2026/12/9 17:55）：确定主题后一天给初稿",
  });
  const card: CardForRefine = {
    id: "card:2hop",
    title: "复刻样片",
    at: at("01T10:00"),
    endAt: at("10T12:35"),
    sources: [
      { key: "ask:1", kind: "ask", title: td.what, quote: "确定主题后一天给初稿", where: "微信·朋友A", atMs: at("09T17:55"), said: "yes" },
      { key: "event:stale", kind: "event", title: "查看图片", quote: "朋友A 发了图片：[图片·还没看]", where: "微信·开黑小群", atMs: at("01T10:00"), said: "yes" },
    ],
    direct: [],
  };
  const segs = [
    { id: "g1", at: at("10T12:09"), channel: "chat", label: "朋友A、我、赵总", people: ["我"], gist: "我（主人自己）：收到，后续还请赵总您多多指教。" },
    { id: "dm1", at: at("10T12:21"), channel: "chat", label: "朋友A", people: ["朋友A"], gist: "朋友A：这是两个公司" },
    { id: "dm2", at: at("10T12:24"), channel: "chat", label: "朋友A", people: ["朋友A"], gist: "朋友A：这个是星辰的" },
    { id: "dm3", at: at("10T12:30"), channel: "chat", label: "星辰陈工", people: ["我"], gist: "我（主人自己）：可以先给您看关键帧和脚本" },
    { id: "dm4", at: at("10T12:31"), channel: "chat", label: "朋友A", people: ["我", "朋友A"], gist: "我（主人自己）：嗯400 / 朋友A：自己填500" },
    { id: "amb1", at: at("10T12:36"), channel: "ambient", label: "微信", people: [], gist: "星辰那边拍好视频发来剪辑 / 赵总那边也是拍好发来剪" },
    { id: "noise1", at: at("10T13:30"), channel: "chat", label: "开黑小群", people: ["朋友A"], gist: "朋友A：瓦？" },
    { id: "noise2", at: at("10T14:10"), channel: "chat", label: "开黑小群", people: ["朋友A"], gist: "朋友A：上号" },
    { id: "noise3", at: at("10T14:25"), channel: "chat", label: "开黑小群", people: ["朋友A"], gist: "朋友A：五排" },
    { id: "noise4", at: at("10T14:45"), channel: "chat", label: "开黑小群", people: ["朋友A"], gist: "朋友A：来不来" },
  ];

  const bridged = extractBridgedEntities(["朋友A：这个是星辰的", "收到，后续还请赵总多多指教"], ["朋友A"]);
  assert.ok(bridged.includes("星辰"), "应抽出「这个是XX的」里的实体");
  assert.ok(bridged.includes("赵总"), "应抽出新对接称谓");

  const picked = selectCrossChannelEvidence({
    card,
    todo: td,
    segments: segs,
    chatNameOf: (w) => w.replace(/^微信[·「]|」$/g, ""),
    matcher: relatedCrossChannelCard,
  });
  const keys = picked.map((p) => p.key);
  assert.ok(keys.includes("seg:g1"), "Hop 1 应命中新拉群");
  assert.ok(keys.includes("seg:dm2"), "Hop 1 应保留「这个是星辰的」");
  assert.ok(keys.includes("seg:dm4"), "Hop 1 应保留最新报价 400");
  assert.ok(keys.includes("seg:dm3"), "Hop 2 应靠桥接实体「星辰」捞出新联系人私聊");
  assert.ok(keys.includes("seg:amb1"), "Hop 2 应靠桥接实体「星辰/赵总」捞出环境旁听");
  assert.ok(!keys.some((k) => k.startsWith("seg:noise")), "开黑短闲聊不应挤占跨源证据");
  assert.match(CARD_REFINE_SYSTEM, /牵线|引荐/, "综合精炼规则应显式区分牵线人与真正甲方");
  assert.match(CARD_REFINE_SYSTEM, /严禁混拼不同计价口径|两百一/, "综合精炼规则应禁止混拼不同计价单位与四舍五入原数");
});

test("泛化日常牵线场景：朋友介绍朋友做 PPT（推微信/拉群/主题新群无牵线人名）均能二跳召回且不误召无关群", () => {
  const b1 = extractBridgedEntities(
    [
      "朋友B：我把小陈微信推你了，你加一下小陈",
      "朋友B：让老李回头直接找你对接",
      "朋友B：顺便帮阿伟改一下模板",
      "朋友B：今天小时工来了，记得小心点",
    ],
    ["朋友B"],
  );
  assert.ok(b1.includes("小陈"), "应从「把小陈微信推你了」抽出小陈");
  assert.ok(b1.includes("老李"), "应从「让老李直接找你」抽出老李");
  assert.ok(b1.includes("阿伟"), "应从「帮阿伟改」抽出阿伟");
  assert.ok(!b1.includes("小时") && !b1.includes("小心"), "普通日常词不得误抽为桥接人名");

  const kws = extractTopicKeywords(["帮朋友的朋友做PPT（朋友B牵线）", "PPT制作"]);
  assert.ok(kws.includes("ppt"), "应抽出英文具体主题词 ppt");

  const td = mkTodo({
    what: "帮朋友的朋友做PPT（朋友B牵线）",
    createdAt: new Date(at("10T10:00")).toISOString(),
    originNote: "微信原话（微信·朋友B，2026/12/10 10:00）：朋友B：我有个朋友要做个PPT，你方便帮忙吗",
  });
  const card: CardForRefine = {
    id: "card:ppt",
    title: "帮朋友的朋友做PPT",
    at: at("10T10:00"),
    endAt: at("10T11:30"),
    sources: [
      { key: "ask:ppt", kind: "ask", title: td.what, quote: "我有个朋友要做个PPT，你方便帮忙吗", where: "微信·朋友B", atMs: at("10T10:00"), said: "yes" },
    ],
    direct: [],
  };
  const segs = [
    { id: "dm-b", at: at("10T10:15"), channel: "chat", label: "朋友B", people: ["朋友B"], gist: "朋友B：我把小陈微信推你了，他要做产品汇报PPT" },
    { id: "dm-chen", at: at("10T10:35"), channel: "chat", label: "小陈", people: ["小陈"], gist: "小陈：你好，朋友B推的，周五前想要一版产品汇报PPT初稿" },
    { id: "grp-topic", at: at("10T10:50"), channel: "chat", label: "产品汇报PPT协作群", people: ["我", "小陈"], gist: "小陈：素材和大纲我刚发群里了" },
    { id: "grp-unrelated", at: at("10T11:00"), channel: "chat", label: "宿舍外卖拼单群", people: ["室友"], gist: "室友：中午点什么" },
  ];
  const picked = selectCrossChannelEvidence({
    card,
    todo: td,
    segments: segs,
    chatNameOf: (w) => w.replace(/^微信[·「]|」$/g, ""),
    matcher: relatedCrossChannelCard,
  });
  const keys = picked.map((p) => p.key);
  assert.ok(keys.includes("seg:dm-b"), "Hop 1 应保留原牵线人私聊");
  assert.ok(keys.includes("seg:dm-chen"), "Hop 2 应通过日常牵线词「把小陈微信推你了」捞出小陈私聊");
  assert.ok(keys.includes("seg:grp-topic"), "Hop 2 应通过主题词「PPT」捞出不含牵线人姓名的主题新群");
  assert.ok(!keys.includes("seg:grp-unrelated"), "无关日常群不得被主题召回误捞");
  assert.match(CARD_REFINE_SYSTEM, /文字原话优先于语音转写/, "应明确保护文字报价不被语音转写听岔覆盖");
});

test("阶段性交付完成后结项待办并输出 nextWatch 转入等派单独立盯守", async () => {
  const { parseCardRefine } = await import("./cardTodoRefine");
  const td = mkTodo({
    id: 501,
    what: "对接星火客户试剪宣传片：选素材、报价并交试剪作品",
    createdAt: new Date(at("10T10:00")).toISOString(),
  });
  const items = [
    { key: "seg:1", atMs: at("11T11:56"), where: "微信·星火客户", text: "我（主人自己）：这边是试剪的作品，用的素材9", kind: "segment" as const },
    { key: "seg:2", atMs: at("11T12:02"), where: "微信·星火客户", text: "星火客户：OK 差不多这样 / 我（主人自己）：200一条 / 星火客户：好 我知道了，明年年初开始给你单子", kind: "segment" as const },
  ];
  const dec = parseCardRefine(
    JSON.stringify({
      action: "close",
      closeState: "done",
      summary: "已完成试剪交付与报价确认，客户将在后续正式派单",
      evidenceIdx: [1, 2],
      quote: "OK 差不多这样",
      nextWatch: {
        what: "星火客户剪辑合作：等待下一次派单",
        lookFor: "对方发来新素材网盘或正式派单安排",
        keywords: ["星火客户", "派单", "素材"],
      },
    }),
    td,
    items,
    at("11T12:30"),
    () => false,
  );
  assert.equal(dec.action, "close");
  if (dec.action === "close") {
    assert.equal(dec.closeState, "done");
    assert.ok(dec.nextWatch);
    assert.equal(dec.nextWatch?.what, "星火客户剪辑合作：等待下一次派单");
    assert.deepEqual(dec.nextWatch?.keywords, ["星火客户", "派单", "素材"]);
  }
});

test("纯到场类待办（去上班/值班）在过点后有主人明确到场微信记录（「来了」「在门口」）可结项，交付类或未过点仍拦截", async () => {
  const { parseCardRefine } = await import("./cardTodoRefine");
  const dueAt = new Date(at("16T14:00")).toISOString();
  const td = mkTodo({
    id: 502,
    what: "下午去上班（同事提醒）",
    dueAt,
    createdAt: new Date(at("16T10:32")).toISOString(),
  });
  const items = [
    { key: "seg:1", atMs: at("16T15:11"), where: "微信·同事", text: "我（主人自己）：来了", kind: "segment" as const },
    { key: "seg:2", atMs: at("16T15:16"), where: "微信·同事", text: "同事：你人呢 / 我（主人自己）：办公楼门口 / 我（主人自己）：很快到了", kind: "segment" as const },
  ];
  const rawClose = JSON.stringify({
    action: "close",
    closeState: "done",
    summary: "主人已在聊天里确认到场上班",
    evidenceIdx: [1, 2],
    quote: "办公楼门口",
    nextWatch: null,
  });

  const okClose = parseCardRefine(rawClose, td, items, at("16T17:10"), () => false);
  assert.equal(okClose.action, "close");

  const tooEarly = parseCardRefine(rawClose, td, items, at("16T15:21"), () => false);
  assert.equal(tooEarly.action, "keep");

  const delivTd = { ...td, id: 503, what: "下午去办公室提交月度报告" };
  const blockedDeliv = parseCardRefine(rawClose, delivTd, items, at("16T17:10"), () => false);
  assert.equal(blockedDeliv.action, "keep");

  const otherItems = [
    { key: "seg:other", atMs: at("16T15:11"), where: "微信·同事", text: "同事：我在办公楼门口等你", kind: "segment" as const },
  ];
  assert.equal(parseCardRefine(rawClose, td, otherItems, at("16T17:10"), () => false).action, "keep");

  const laterNoShow = [
    ...items,
    { key: "seg:3", atMs: at("16T15:40"), where: "微信·同事", text: "同事：你怎么还没来", kind: "segment" as const },
  ];
  assert.equal(parseCardRefine(rawClose, td, laterNoShow, at("16T17:10"), () => false).action, "keep");

  const futureItems = [
    { key: "seg:fut", atMs: at("16T15:11"), where: "微信·同事", text: "我（主人自己）：明天办公楼门口见", kind: "segment" as const },
  ];
  const rawFuture = JSON.stringify({
    action: "close",
    closeState: "done",
    summary: "约了门口见",
    evidenceIdx: [1],
    quote: "明天办公楼门口见",
    nextWatch: null,
  });
  assert.equal(parseCardRefine(rawFuture, td, futureItems, at("16T17:10"), () => false).action, "keep");
});

test("🧩 严守小组分工边界：cardTodoRefine 禁止将 Part2 案例文案或他人格式整合环节无同意混入主人 Part3 待办", () => {
  const part3Todo = mkTodo({
    id: 601,
    what: "完成课程B小组作业 Part3（英文分析报告）",
    originNote: "手机截图：Part3 已抽中\n关键口径：[分工归属|本人:Part3|他人:格式整合=队友甲,摘要=队友甲,Part1,Part2]",
    createdAt: new Date(at("24T13:20")).toISOString(),
  });

  const part2Evidence = [
    { key: "seg:p2", atMs: at("25T00:20"), where: "微信·课程B小组", text: "队友乙：Part2 案例对比分析，准备四组对比句式", kind: "segment" as const },
  ];
  const badPart2Refine = JSON.stringify({
    action: "refine",
    what: "完成课程B Part3案例对比分析报告",
    dueWhen: "",
    summary: "结合群里讨论明确为案例对比分析",
    evidenceIdx: [1],
    quote: "Part2 案例对比分析",
  });
  assert.equal(
    parseCardRefine(badPart2Refine, part3Todo, part2Evidence, at("25T00:25"), () => false, ["林小橙"]).action,
    "keep",
  );

  const formatPeerEvidence = [
    { key: "seg:fmt", atMs: at("26T21:07"), where: "微信·课程B小组", text: "队友甲：收到收到 我明天下午前整合好发在群里哦", kind: "segment" as const },
  ];
  const badFormatRefine = JSON.stringify({
    action: "refine",
    what: "完成课程B Part3分析报告（待整合格式）",
    dueWhen: "明天下午前",
    summary: "补充待整合格式节点",
    evidenceIdx: [1],
    quote: "队友甲：收到收到 我明天下午前整合好发在群里哦",
  });
  assert.equal(
    parseCardRefine(badFormatRefine, part3Todo, formatPeerEvidence, at("26T21:10"), () => false, ["林小橙"]).action,
    "keep",
  );

  const part3Evidence = [
    { key: "seg:p3", atMs: at("25T10:00"), where: "微信·课程B小组", text: "队友丁：Part3 英文分析报告需要按三个句式维度展开", kind: "segment" as const },
  ];
  const goodPart3Refine = JSON.stringify({
    action: "refine",
    what: "完成课程B小组作业 Part3（按三个句式维度写英文分析报告）",
    dueWhen: "",
    summary: "明确 Part3 需按三个句式维度展开",
    evidenceIdx: [1],
    quote: "Part3 英文分析报告需要按三个句式维度展开",
  });
  const okRes = parseCardRefine(goodPart3Refine, part3Todo, part3Evidence, at("25T10:05"), () => false, ["林小橙"]);
  assert.equal(okRes.action, "refine");
});

test("🎲 跨渠道抽签改派精炼：cardRefineUser 注入编号认领与抽签覆盖提示，parseCardRefine 放行中签改派", () => {
  const staleTodo = mkTodo({
    id: 602,
    what: "课程A PPT 第 3 部分制作：基于已整理文献完成框架搭建",
    originNote: "微信原话（微信群「课程A小组」）：@所有人 大家记得领取一下分工\n关键口径：[分工归属|他人:Part2=队友甲]\n又提到：3 吧",
    createdAt: new Date(at("27T18:07")).toISOString(),
  });
  const items = [
    {
      key: "seg:list",
      atMs: at("27T15:24"),
      where: "微信·课程A小组",
      text: "队友甲：我们分工如下：1.负责1、2、3部分、封面、标明分工 2.负责4、5、6部分 3.负责7、8、9部分 4.负责10以及最后PPT的汇总",
      kind: "segment" as const,
    },
    {
      key: "seg:reply",
      atMs: at("27T18:24"),
      where: "微信·课程A小组",
      text: "我（主人自己）：3吧",
      kind: "segment" as const,
    },
    {
      key: "seg:lottery",
      atMs: at("27T18:30"),
      where: "手机截图·手机",
      text: "截图：手机屏幕上显示“抽签助手”小程序的PPT制作抽签结果页面，用户抽中了选项1。图上的字：「18:30 / 抽签助手 / PPT制作 / 进行中 已抽1/4 / 1 / ×1 我抽中该项 / 2 / ×1 / 3 / ×1 / 4 / ×1」",
      kind: "segment" as const,
    },
  ];

  const userPrompt = cardRefineUser(staleTodo, "下周四课程A小组汇报", items);
  assert.match(CARD_REFINE_SYSTEM, /选项序号 ≠ 第几部分/);
  assert.match(userPrompt, /代码对出来的编号认领与抽签结果/);
  assert.match(userPrompt, /最新抽签结果「抽签选项1」已覆盖先前认领「3吧」/);
  assert.match(userPrompt, /1\.负责1、2、3部分、封面、标明分工/);

  const rawLotteryRefine = JSON.stringify({
    action: "refine",
    what: "课程A PPT 第 1-3 部分制作、封面与标明分工（周二中午前发群）",
    dueWhen: "",
    summary: "18:30抽签助手抽中选项1，分工改为负责第1-3部分、封面与标明分工",
    evidenceIdx: [1, 3],
    quote: "×1 我抽中该项",
  });
  const res = parseCardRefine(rawLotteryRefine, staleTodo, items, at("27T18:32"), () => false, ["林小橙"]);
  assert.equal(res.action, "refine");
  if (res.action === "refine") {
    assert.match(res.what, /第 1-3 部分/);
  }
});

test("🛡️ 未来定点日程（如跨年考试）未到点禁止标 done，拦截假设性「默认那周就结束了」并隔离无关课程群", () => {
  const nowBefore = Date.parse("2026-12-28T05:48:00Z"); // 2026-12-28 13:48 +08
  const examDueIso = "2027-01-08T01:00:00.000Z"; // 2027-01-08 09:00 +08
  const examTodo = mkTodo({
    id: 701,
    what: "C201 外语考试（1 月 8 日）",
    dueAt: examDueIso,
    origin: "told",
    discharge: "at_time",
    createdAt: "2026-12-15T07:17:56.000Z",
    originNote: "主人在控制台上自己加的",
  });
  const items = [
    {
      key: "src:todo:701",
      atMs: Date.parse("2026-12-15T07:17:56Z"),
      where: "待办",
      text: "C201 外语考试（1 月 8 日）",
      kind: "source" as const,
    },
    {
      key: "mat:chat-old",
      atMs: Date.parse("2026-12-17T06:16:57Z"),
      where: "微信·备考闲聊群",
      text: "我（主人自己）：我看八号考外语就默认那周就结束了",
      kind: "material" as const,
    },
  ];

  // 1. Prompt 必须明确给出带年份的当前时间、到点时间和“尚未到点”提示，防止跨年把 1月8日 错认成 12月8日
  const prompt = cardRefineUser(examTodo, "C201外语考试", items, nowBefore);
  assert.match(prompt, /当前时间：2026-12-28/);
  assert.match(prompt, /2027-01-08 09:00（尚未到点/);
  assert.match(prompt, /\[2026-12-17/);

  // 2. 即使裁判模型幻觉输出 close: done 并引用“就默认那周就结束了”，必须硬拦截为 keep
  const hallucinatedDone = JSON.stringify({
    action: "close",
    closeState: "done",
    summary: "群内确认8日考试已结束",
    evidenceIdx: [2],
    quote: "我看八号考外语就默认那周就结束了",
  });
  assert.equal(parseCardRefine(hallucinatedDone, examTodo, items, nowBefore, () => false).action, "keep");

  // 3. 哪怕时间已经过了 2027-01-08 11:00，用 22 天前（12月17日）的历史聊天也不能证明 1月8日 考试已完成
  const nowAfterExam = Date.parse("2027-01-08T03:30:00Z");
  const staleDoneQuote = JSON.stringify({
    action: "close",
    closeState: "done",
    summary: "历史聊天称已结束",
    evidenceIdx: [2],
    quote: "我看八号考外语就默认那周就结束了",
  });
  assert.equal(parseCardRefine(staleDoneQuote, examTodo, items, nowAfterExam, () => false).action, "keep");

  // 4. 明确取消未来考试（cancelled）仍允许放行
  const itemsWithCancel = [
    ...items,
    {
      key: "seg:cancel",
      atMs: Date.parse("2026-12-28T04:00:00Z"),
      where: "微信·备考闲聊群",
      text: "教务通知：原定1月8日的外语考试取消了",
      kind: "segment" as const,
    },
  ];
  const validCancel = JSON.stringify({
    action: "close",
    closeState: "cancelled",
    summary: "教务通知1月8日外语考试取消",
    evidenceIdx: [3],
    quote: "原定1月8日的外语考试取消了",
  });
  const cancelRes = parseCardRefine(validCancel, examTodo, itemsWithCancel, nowBefore, () => false);
  assert.equal(cancelRes.action, "close");
  if (cancelRes.action === "close") assert.equal(cancelRes.closeState, "cancelled");

  // 5. 前置可交付任务（如“1月8日前提交报告”）在截止前提前交完，仍允许正常标 done
  const reportTodo = mkTodo({
    id: 702,
    what: "完成课程分析报告并在1月8日前提交",
    dueAt: examDueIso,
    origin: "extracted",
    discharge: "at_time",
    createdAt: "2026-12-15T07:17:56.000Z",
  });
  const reportItems = [
    {
      key: "seg:submit",
      atMs: Date.parse("2026-12-28T05:00:00Z"),
      where: "微信·课程小组",
      text: "我（主人自己）：报告已经提交了",
      kind: "segment" as const,
    },
  ];
  const validSubmit = JSON.stringify({
    action: "close",
    closeState: "done",
    summary: "主人已确认提交报告",
    evidenceIdx: [1],
    quote: "报告已经提交了",
  });
  assert.equal(parseCardRefine(validSubmit, reportTodo, reportItems, nowBefore, () => false).action, "close");

  // 6. 跨渠道线索检索：考试待办不得因 2 字学科词「外语」盲拉无关的课程报告群「学术外语」
  const cross = selectCrossChannelEvidence({
    card: {
      title: "C201外语考试",
      sources: [{ key: "todo:701", kind: "todo", title: examTodo.what, quote: "", where: "待办", atMs: Date.parse(examTodo.createdAt), said: "yes" }],
      direct: [{ segId: "s0", atMs: Date.parse("2026-12-17T06:16:57Z"), where: "微信·备考闲聊群", use: "确认8号考外语", quote: "八号考外语" }],
    },
    todo: examTodo,
    segments: [
      {
        id: "seg-unrelated-report",
        at: Date.parse("2026-12-27T04:00:00Z"),
        channel: "chat",
        label: "学术外语",
        people: ["队友甲"],
        gist: "队友甲：我把小组报告的格式改好提交上去了，大家核对一下文档",
      },
      {
        id: "seg-real-exam",
        at: Date.parse("2026-12-27T05:00:00Z"),
        channel: "chat",
        label: "外语通知群",
        people: ["班长"],
        gist: "班长：1月8日外语考试考场在C201，记得带准考证",
      },
    ],
    chatNameOf: (w) => w.replace(/^微信[·•]/, ""),
    matcher: () => false,
  });
  assert.equal(cross.some((e) => e.where.includes("学术外语")), false, "无关的报告小组群不得混入考试待办");
  assert.equal(cross.some((e) => e.where.includes("外语通知群")), true, "真正含考场/准考证信息的通知群应保留");
});

test("🛡 事件精炼防跨课串污染与核心义务抹除：绝不把课堂汇报降级成纯PPT筹备，也绝不混入别课线索或无关短信", () => {
  const mockTT = [
    { id: "c1", weekday: 3, start: "09:55", end: "11:45", course: "行业法规实务1班", source: "手打" as const, createdAt: 1 },
    { id: "c2", weekday: 4, start: "13:30", end: "15:10", course: "星图技术评估1班", source: "手打" as const, createdAt: 1 },
  ];
  const regPresTodo = mkTodo({
    id: 801,
    what: "行业法规实务21组汇报：到场纸质手签",
    dueAt: "2026-12-30T01:55:00.000Z",
    origin: "extracted",
    discharge: "at_time",
    createdAt: "2026-12-09T03:00:00.000Z",
    originNote: "微信原话（微信群「行业法规实务小组」，2026/12/9 11:00）：下周开始汇报，需来手签",
  });

  // 1) Cross-course evidence filter blocks foreign course chats even with shared classmate, and blocks unrelated SMS
  const filtered = collectRefineEvidence(
    {
      sources: [
        { key: "s1", kind: "ask", title: "行业法规实务21组汇报", quote: "记得带讲稿来手签", where: "微信群「行业法规实务小组」", atMs: Date.parse("2026-12-28T04:00:00Z"), said: "yes" },
        { key: "s2", kind: "ask", title: "星图技术评估1班文献组任务", quote: "1月1日前重进星图技术评估群领文献任务", where: "微信·队友甲", atMs: Date.parse("2026-12-28T05:00:00Z"), said: "open" },
        { key: "s3", kind: "event", title: "汽车报废更新补贴政策倒计时", quote: "2026年汽车报废更新补贴政策倒计时", where: "notify·信息", atMs: Date.parse("2026-12-29T11:00:00Z"), said: "open" },
      ],
    },
    [],
    undefined,
    { todoCourses: ["行业法规实务"], entries: mockTT },
  );
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].key, "src:s1");

  // 2) parseCardRefine must reject downgrading live presentation into PPT-only prep (erasing 汇报/手签)
  const items = [
    {
      key: "seg:ppt",
      atMs: Date.parse("2026-12-29T04:30:00Z"),
      where: "微信·队友甲",
      text: "队友甲：我改了一下行业法规实务的PPT，你帮我看下讲稿",
      kind: "segment" as const,
    },
  ];
  const downgradeRaw = JSON.stringify({
    action: "refine",
    what: "配合队友甲完成行业法规实务 PPT 及讲稿",
    summary: "结合队友消息改为完成PPT和讲稿",
    evidenceIdx: [1],
    quote: "我改了一下行业法规实务的PPT，你帮我看下讲稿",
  });
  assert.equal(
    parseCardRefine(downgradeRaw, regPresTodo, items, Date.parse("2026-12-29T05:00:00Z"), () => false, [], mockTT).action,
    "keep",
    "严禁把课堂汇报/到场手签待办精炼降级成纯PPT筹备（否则发完PPT会误销整场汇报）",
  );

  // 3) parseCardRefine must reject erasing written report obligation from paper-submission todo
  const paperTodo = mkTodo({
    id: 802,
    what: "完成行业法规实务文字版报告及纸质版，1月8日前提交",
    dueAt: "2027-01-08T15:59:00.000Z",
    origin: "extracted",
    discharge: "at_time",
    createdAt: "2026-12-23T09:00:00.000Z",
  });
  const erasePaperRaw = JSON.stringify({
    action: "refine",
    what: "12月30日前配合队友甲完成行业法规实务 PPT",
    dueWhen: "12月30日",
    summary: "改为准备PPT",
    evidenceIdx: [1],
    quote: "我改了一下行业法规实务的PPT，你帮我看下讲稿",
  });
  assert.equal(
    parseCardRefine(erasePaperRaw, paperTodo, items, Date.parse("2026-12-29T05:00:00Z"), () => false, [], mockTT).action,
    "keep",
    "严禁抹除文字版报告提交义务",
  );
});
