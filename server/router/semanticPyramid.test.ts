import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  alignCommandEntities,
  DEFAULT_FEATURE_ENTITIES,
  extractDynamicWindowEntities,
  resolveExplicitCharCorrection,
  type PhoneticEntity,
} from "./phoneticAlign";
import {
  learnRouteHabit,
  matchRouteHabit,
  rejectRouteHabit,
  setHabitCachePathForTest,
} from "./habitCache";
import {
  clearActionSessionForTest,
  formatActionSessionHint,
  noteActionSession,
  parseRelativeSessionFollowUp,
  recentHabitIdForFeedback,
  updateActionSessionStatus,
  wasRecentlyInterrupted,
} from "./actionSession";
import {
  classifySemanticRoute,
  NONE_PROTOTYPES,
  resetSemanticRouterForTest,
  resolveDomainPolarityAction,
  SEMANTIC_DOMAINS,
  warmSemanticRouter,
} from "./semanticRouter";
import { pruneCapabilitiesForToolRag, routeTurn, type RouteEnv } from "./live";
import { pickAvailable } from "./capabilities";
import { routeToWork } from "./act";
import { parseRoute } from "./route";
import { gateRoute } from "./gate";
import { normalizeSystemFeatureHotwords } from "../systemHotwords";
import { parseFastSelfControl } from "../selfControl/dispatcher";
import { createLiveSelfControlDeps } from "../selfControl/registry";

test("🔤 Layer 1 动态拼音实体对齐：同音形象/软件/功能/窗口词精准纠偏且防误伤", () => {
  const entities: PhoneticEntity[] = [
    ...DEFAULT_FEATURE_ENTITIES,
    { canonical: "云团子", kind: "avatar" },
    { canonical: "小狸猫", kind: "avatar" },
    ...extractDynamicWindowEntities(["雨课堂网页版 - Google Chrome"]),
  ];

  const r1 = alignCommandEntities("换成云团籽", entities);
  assert.equal(r1.changed, true);
  assert.equal(r1.text, "换成云团子");

  const r2 = alignCommandEntities("打开副平", entities);
  assert.equal(r2.changed, true);
  assert.equal(r2.text, "打开副屏");

  const r3 = alignCommandEntities("帮我打开微心", entities);
  assert.equal(r3.changed, true);
  assert.equal(r3.text, "帮我打开微信");

  const r4 = alignCommandEntities("点开与课堂", entities);
  assert.equal(r4.changed, true);
  assert.equal(r4.text, "点开雨课堂");

  const safe1 = alignCommandEntities("如果打开饮食模式减肥会怎样", entities);
  assert.equal(safe1.changed, false);

  const safe2 = alignCommandEntities("我昨天写完论文复评报告了", entities);
  assert.equal(safe2.changed, false);

  const preferExact = alignCommandEntities("换成小灵", [
    { canonical: "小林", kind: "avatar" },
    { canonical: "小玲", kind: "avatar" },
  ]);
  assert.equal(preferExact.changed, true);
  assert.equal(preferExact.text, "换成小玲");

  const tie = alignCommandEntities("换成小灵", [
    { canonical: "小玲", kind: "avatar" },
    { canonical: "小凌", kind: "avatar" },
  ]);
  assert.equal(tie.changed, false);
});

test("🔤 Layer 1 中断后口头纠字：0.5ms 精准定位同音错字并输出完整目标", () => {
  const fix1 = resolveExplicitCharCorrection("雨水的雨。", "搜索与课堂");
  assert.ok(fix1);
  assert.equal(fix1.fromChar, "与");
  assert.equal(fix1.toChar, "雨");
  assert.equal(fix1.correctedGoal, "搜索雨课堂");

  const fix2 = resolveExplicitCharCorrection("不是与，是雨水的雨", "在浏览器搜索与课堂");
  assert.ok(fix2);
  assert.equal(fix2.correctedGoal, "在浏览器搜索雨课堂");

  const fix3 = resolveExplicitCharCorrection("把与改成雨", "搜索与课堂");
  assert.ok(fix3);
  assert.equal(fix3.correctedGoal, "搜索雨课堂");

  assert.equal(resolveExplicitCharCorrection("今天的雨", "搜索与课堂"), null);
  assert.equal(resolveExplicitCharCorrection("外面下雨了", "搜索与课堂"), null);
});

test("🧠 Layer 0.5 个人口癖自学习缓存：学习、精确/向量命中、负反馈淘汰与白名单边界", () => {
  const tmpFile = path.join(os.tmpdir(), `partita-habit-test-${Date.now()}.json`);
  setHabitCachePathForTest(tmpFile);
  try {
    const v1 = new Float32Array(64);
    v1[0] = 1;
    const learned = learnRouteHabit({
      rawText: "先闪到边上别挡字啦",
      domainId: "avatar.dock",
      polarity: "on",
      vec: v1,
      now: 1000,
    });
    assert.ok(learned);

    const exact = matchRouteHabit("先闪到边上别挡字！", null);
    assert.ok(exact);
    assert.equal(exact.via, "exact");
    assert.equal(exact.entry.domainId, "avatar.dock");
    assert.equal(exact.entry.polarity, "on");

    const vNear = new Float32Array(64);
    vNear[0] = 0.98;
    vNear[1] = 0.19;
    const sem = matchRouteHabit("往边上闪一下挡我视线了", vNear);
    assert.ok(sem);
    assert.equal(sem.via, "semantic");
    assert.equal(sem.entry.id, learned.id);

    assert.equal(learnRouteHabit({ rawText: "音量调到37", domainId: "pc.volume", polarity: "none" }), null);
    assert.equal(learnRouteHabit({ rawText: "帮我删掉D盘文件", domainId: "cap.dsh", polarity: "none" }), null);

    assert.equal(rejectRouteHabit(learned.id), true);
    assert.equal(matchRouteHabit("先闪到边上别挡字", vNear), null);
  } finally {
    setHabitCachePathForTest(null);
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
  }
});

test("🔄 统一操作会话状态机：省略对象相对追调 + 打断标记 + 25s 负反馈窗口", () => {
  clearActionSessionForTest();
  noteActionSession({ domainId: "pc.volume", goal: "调低电脑音量", habitId: "hb_test_1", now: 10_000 });
  assert.equal(recentHabitIdForFeedback(20_000), "hb_test_1");
  assert.equal(recentHabitIdForFeedback(45_000), null);

  const relDown = parseRelativeSessionFollowUp("再小一点", 25_000);
  assert.deepEqual(relDown, { domainId: "pc.volume", direction: "down" });
  const relUp = parseRelativeSessionFollowUp("再大点", 25_000);
  assert.deepEqual(relUp, { domainId: "pc.volume", direction: "up" });
  assert.equal(parseRelativeSessionFollowUp("再亮一点", 25_000), null);

  noteActionSession({ domainId: "cap.skydive", cap: "skydive", goal: "搜索与课堂", status: "running", now: 50_000 });
  updateActionSessionStatus("interrupted", 52_000);
  assert.equal(wasRecentlyInterrupted(60_000), true);
  assert.equal(wasRecentlyInterrupted(80_000), false);
  assert.match(formatActionSessionHint(60_000), /刚刚被打断.*搜索与课堂/);
  clearActionSessionForTest();
});

test("🧭 Layer 2 域/极性解耦：同域正反表达精准区分，冲突或高危放权绝不绿灯", () => {
  const volDown = resolveDomainPolarityAction("pc.volume", "太吵了轻一点");
  assert.equal(volDown?.kind, "voice_cap");
  assert.equal(volDown?.intent.kind, "pc_volume");
  assert.equal(volDown?.polarity, "down");

  const volUp = resolveDomainPolarityAction("pc.volume", "听不清响一点");
  assert.equal(volUp?.kind, "voice_cap");
  assert.equal(volUp?.polarity, "up");

  const dockOn = resolveDomainPolarityAction("avatar.dock", "你挡住我写代码了靠边站");
  assert.equal(dockOn?.kind, "voice_ctrl");
  assert.equal(dockOn?.intent.kind, "docked");
  assert.equal(dockOn?.polarity, "on");

  const dockOff = resolveDomainPolarityAction("avatar.dock", "出来吧别躲着了");
  assert.equal(dockOff?.kind, "voice_ctrl");
  assert.equal(dockOff?.polarity, "off");

  const actDown = resolveDomainPolarityAction("pet.activity", "让我清静会儿别太闹腾");
  assert.equal(actDown?.kind, "self_ctrl");
  assert.equal(actDown?.actions[0]?.id, "activity.level");

  assert.equal(resolveDomainPolarityAction("pet.privacy", "关掉隐私模式"), null);
  assert.equal(resolveDomainPolarityAction("pet.privacy", "开启隐私模式")?.polarity, "on");
  assert.equal(resolveDomainPolarityAction("pc.volume", "声音大一点又小一点"), null);
});

test("🧭 Layer 2 语义路由三段闸门（绿灯直达 / 红灯闲聊 / 黄灯 Tool-RAG 剪枝）", async () => {
  resetSemanticRouterForTest();
  const dim = SEMANTIC_DOMAINS.length + 1;
  const protoToIdx = new Map<string, number>();
  SEMANTIC_DOMAINS.forEach((d, idx) => d.prototypes.forEach((p) => protoToIdx.set(p, idx)));
  NONE_PROTOTYPES.forEach((p) => protoToIdx.set(p, SEMANTIC_DOMAINS.length));

  const oneHot = (slot: number, score = 1): Float32Array => {
    const v = new Float32Array(dim);
    v[slot] = score;
    return v;
  };

  const ok = await warmSemanticRouter(
    async (texts) => texts.map((t) => oneHot(protoToIdx.get(t) ?? SEMANTIC_DOMAINS.length, 1)),
    { skipDiskCache: true },
  );
  assert.equal(ok, true);

  const dockIdx = SEMANTIC_DOMAINS.findIndex((d) => d.id === "avatar.dock");
  const volIdx = SEMANTIC_DOMAINS.findIndex((d) => d.id === "pc.volume");
  const skydiveIdx = SEMANTIC_DOMAINS.findIndex((d) => d.id === "cap.skydive");
  const noneIdx = SEMANTIC_DOMAINS.length;

  const green = classifySemanticRoute("你挡住我写代码了靠边站", oneHot(dockIdx, 0.92));
  assert.equal(green.zone, "green");
  assert.equal(green.directAction?.kind, "voice_ctrl");
  assert.equal(green.directAction?.domainId, "avatar.dock");

  const envTrap = classifySemanticRoute("外面装修太吵了轻点", oneHot(volIdx, 0.92));
  assert.equal(envTrap.zone, "yellow");
  assert.equal(envTrap.directAction, null);

  const compound = classifySemanticRoute("你挡住我了靠边站，顺便声音小一点", oneHot(dockIdx, 0.92));
  assert.equal(compound.zone, "yellow");

  const red = classifySemanticRoute("今天好累想早点睡", oneHot(noneIdx, 0.91));
  assert.equal(red.zone, "red");

  const noRedInSession = classifySemanticRoute("今天好累想早点睡", oneHot(noneIdx, 0.91), { activeSessionDomain: "cap.skydive" });
  assert.equal(noRedInSession.zone, "yellow");

  const yellow = classifySemanticRoute("帮我点击浏览器里的确定按钮", oneHot(skydiveIdx, 0.90));
  assert.equal(yellow.zone, "yellow");
  assert.ok(yellow.shortlistCaps?.includes("skydive"));

  resetSemanticRouterForTest();
});

test("🧭 Layer 3 Tool-RAG 剪枝与统一路由 self_control 兜底", async () => {
  const allCaps = pickAvailable({ subagent: false });
  const pruned = pruneCapabilitiesForToolRag(
    allCaps,
    ["search", "look", "files_read"],
    "帮我查一下上海天气",
    "",
    { activeGame: "", skills: [] },
  );
  assert.ok(pruned.length < allCaps.length, `剪枝后应小于全量（${pruned.length} < ${allCaps.length}）`);
  assert.ok(pruned.some((c) => c.cap === "search"));
  assert.ok(pruned.some((c) => c.cap === "dsh"), "保留核心兜底 dsh");
  assert.ok(pruned.some((c) => c.cap === "skydive"), "保留核心兜底 skydive");
  assert.ok(pruned.some((c) => c.cap === "self_control"), "保留核心兜底 self_control");

  const parsed = parseRoute('{"d":"use","r":[],"a":["self_control","让我清静会儿别老晃",1]}', allCaps);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.act?.cap, "self_control");
  const work = routeToWork(parsed, {
    userText: "让我清静会儿别老晃",
    skills: [],
    resolveOpen: () => null,
    isAgentHub: () => false,
  });
  assert.equal(work.decision.do, "self_control");

  let called = 0;
  const env: RouteEnv = { on: { subagent: false }, skills: [], pending: "", running: false };
  const r = await routeTurn(
    "今天天气真舒服啊",
    "",
    env,
    false,
    async () => { called++; return '{"d":"none"}'; },
    null,
    { semanticRedLight: true },
  );
  assert.equal(r?.decision, "none");
  assert.equal(r?.via, "gate");
  assert.equal(called, 0);
});

test("👻 隐藏角色 / 显示角色 / 同音「现实角色」与「任务单→任务栏」零误拦直达", () => {
  const deps = createLiveSelfControlDeps();
  assert.equal(gateRoute({ userText: "呃，隐藏角色。" }), null);
  assert.equal(gateRoute({ userText: "显示角色。" }), null);

  assert.deepEqual(parseFastSelfControl("呃，隐藏角色。", deps), [{ id: "avatar.visible", params: { visible: false } }]);
  assert.deepEqual(parseFastSelfControl("把角色隐藏一下", deps), [{ id: "avatar.visible", params: { visible: false } }]);
  assert.deepEqual(parseFastSelfControl("显示角色", deps), [{ id: "avatar.visible", params: { visible: true } }]);
  assert.deepEqual(parseFastSelfControl("现实角色。", deps), [{ id: "avatar.visible", params: { visible: true } }]);
  assert.equal(parseFastSelfControl("游戏里这个角色隐藏技能太强了", deps), null);

  const hw1 = normalizeSystemFeatureHotwords("现实角色。");
  assert.equal(hw1.changed, true);
  assert.equal(hw1.text, "显示角色。");
  const hw2 = normalizeSystemFeatureHotwords("打开任务单里边的那个B站客户端。");
  assert.equal(hw2.changed, true);
  assert.equal(hw2.text, "打开任务栏里边的那个B站客户端。");
});
