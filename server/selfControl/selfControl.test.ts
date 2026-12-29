import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";
import type { AvatarSettings, DesktopCommandPayload, MetaSettingsView, PersonaCard, TtsConfig } from "../../shared/protocol";
import { J4_AVATAR } from "../../shared/j4Avatar";
import { VOICES } from "../../shared/protocol";
import {
  clearSelfControlUndoStackForTest,
  executeSelfControlTurn,
  looksLikeCompoundSelfControl,
  looksLikeSelfControlCandidate,
  selfControlUndoDepth,
} from "./dispatcher";
import { BUILTIN_AVATARS, listAllAvatars, resolveAvatarByQuery, type SelfControlDeps } from "./registry";

function makeMockDeps() {
  let avatar: AvatarSettings = {
    tuning: {},
    overrides: {},
    motionExclude: {},
    emotionMap: {},
    assetMap: {},
    emotionTags: {},
    customEmotions: {},
    imported: [
      { label: "测试星核团子", rel: "custom/tuanzi/model3.json" },
      { label: "测试机甲少女", rel: "custom/mecha/model3.json" },
    ],
    current: BUILTIN_AVATARS[0].url,
    actionPolicy: { mode: "normal", cooldownSec: 30 },
    proactiveSpeech: { enabled: true, intervalMin: 20, maxMisses: 2 },
    innerThought: { enabled: true, intervalMin: 90, maxPerIdle: 3 },
    nudges: { enabled: true, breakMin: 60 },
  };
  let appliedAvatarUrl = avatar.current;
  const desktopCmds: DesktopCommandPayload[] = [];
  const personas: PersonaCard[] = [
    { id: "p-default", name: "温柔默认", personality: "", background: "", speakingStyle: "", examples: "", greeting: "", avatarUrl: "", updatedAt: "" },
    { id: "p-sharp", name: "毒舌损友", personality: "", background: "", speakingStyle: "", examples: "", greeting: "", avatarUrl: "", updatedAt: "" },
  ];
  let activePersonaId = "p-default";
  let tts: TtsConfig = {
    engine: "msedge",
    voice: VOICES[0].id,
    sovits: { baseUrl: "http://127.0.0.1:9880", textLang: "zh", speed: 1.0, refs: {}, streamingMode: 1 },
    cloud: { provider: "mimo", timeoutSec: 5 },
  };
  let asrMode: "local" | "cloud" = "local";
  let meta: MetaSettingsView = {
    enabled: false,
    allowAmbientLight: true,
    allowEdgeMove: true,
    allowBoundedRefusal: true,
    intensity: "standard",
    cooldownMin: 45,
    dailyCap: 6,
  };
  let banterMode: "off" | "quiet" | "normal" | "chatty" = "normal";
  let vision = { cameraAutoMode: "off", ambientCameraEnabled: false };
  let privacy = false;
  let ambientMode: "auto" | "solo" | "quiet_office" | "social" = "auto";
  let interruptStyle: "minimal" | "gentle" | "lively" = "gentle";
  let screenTimeDetail = true;
  let screenrecOn = false;
  let wechat = { imageCloud: false, autoGroups: false };
  let phoneCloud = false;
  let work = { backupOn: true, auto: "hands_off" as "ask_each" | "per_job" | "hands_off", outboundAsk: true };
  let fileImg: "off" | "local" | "cloud" = "off";
  let rescanCount = 0;
  let budgetYuan = 5;

  const deps: SelfControlDeps = {
    getAvatarSettings: () => avatar,
    patchAvatarSettings: (p) => {
      avatar = {
        ...avatar,
        ...(typeof p.current === "string" ? { current: p.current } : {}),
        ...(p.actionPolicy ? { actionPolicy: { ...avatar.actionPolicy, ...p.actionPolicy } } : {}),
        ...(p.proactiveSpeech ? { proactiveSpeech: { ...avatar.proactiveSpeech, ...p.proactiveSpeech } } : {}),
        ...(p.innerThought ? { innerThought: { ...avatar.innerThought, ...p.innerThought } } : {}),
        ...(p.nudges ? { nudges: { ...avatar.nudges, ...p.nudges } } : {}),
      };
      return avatar;
    },
    broadcastAvatarSettings: () => {},
    applyAvatarUrl: (u) => { appliedAvatarUrl = u; },
    sendDesktopCommand: (cmd) => { desktopCmds.push(cmd); },
    listPersonaCards: () => ({ cards: personas, activeId: activePersonaId }),
    setActivePersonaCard: (id) => {
      activePersonaId = id;
      return { cards: personas, activeId: activePersonaId, appliedAvatarUrl: null };
    },
    broadcastPersonaCards: () => {},
    getTtsConfig: () => tts,
    setTtsEngine: (e) => { tts = { ...tts, engine: e }; },
    ttsSetVoice: async (v) => { tts = { ...tts, voice: v }; return true; },
    ttsCurrentVoice: () => tts.voice,
    patchSovitsSpeed: (sp) => { tts = { ...tts, sovits: { ...tts.sovits, speed: sp } }; },
    broadcastTtsConfig: () => {},
    ensureSovitsRunning: () => {},
    getAsrMode: () => asrMode,
    setAsrMode: (m) => { asrMode = m; return { mode: m, effective: m, why: "" }; },
    getMetaSettings: () => meta,
    setMetaSettings: (p) => { meta = { ...meta, ...p }; return meta; },
    getBanterMode: () => banterMode,
    setBanterMode: (m) => { banterMode = m; return banterMode; },
    getVisionConfig: () => vision,
    patchVisionConfig: (p) => { vision = { ...vision, ...p }; },
    setAirGesture: (m) => ({ ok: true, detail: `air:${m}` }),
    getPrivacy: () => privacy,
    setPrivacy: (on) => { privacy = on; },
    getAmbientMode: () => ambientMode,
    setAmbientMode: (m) => { ambientMode = m; return ambientMode; },
    getInterruptStyle: () => interruptStyle,
    setInterruptStyle: (s) => { interruptStyle = s; return interruptStyle; },
    getScreenTimeDetail: () => screenTimeDetail,
    setScreenTimeDetail: (on) => { screenTimeDetail = on; },
    getScreenrecEnabled: () => screenrecOn,
    setScreenrecEnabled: (on) => { screenrecOn = on; return null; },
    getWechatFlags: () => wechat,
    setWechatFlags: (p) => { wechat = { ...wechat, ...p }; },
    getPhoneImageCloud: () => phoneCloud,
    setPhoneImageCloud: (on) => { phoneCloud = on; },
    getWorkPolicy: () => work,
    setWorkPolicy: (p) => {
      work = {
        backupOn: typeof p.on === "boolean" ? p.on : work.backupOn,
        auto: p.auto ?? work.auto,
        outboundAsk: typeof p.outboundAsk === "boolean" ? p.outboundAsk : work.outboundAsk,
      };
    },
    getFileIndexImages: () => fileImg,
    setFileIndexImages: (m) => { fileImg = m; },
    triggerFileIndexRescan: () => { rescanCount++; },
    setLiveAnswer: (on) => (on ? "实时答题已开" : "实时答题已关"),
    getBudgetYuan: () => budgetYuan,
    setBudgetYuan: (y) => { budgetYuan = y; },
  };

  return {
    deps,
    state: () => ({
      avatar,
      appliedAvatarUrl,
      desktopCmds,
      activePersonaId,
      tts,
      asrMode,
      meta,
      banterMode,
      vision,
      privacy,
      screenTimeDetail,
      screenrecOn,
      wechat,
      phoneCloud,
      work,
      fileImg,
      rescanCount,
      budgetYuan,
    }),
  };
}

describe("🎛 SelfControlRegistry & Dispatcher", () => {
  beforeEach(() => {
    clearSelfControlUndoStackForTest();
  });

  test("切换内置形象与用户导入形象（支持模糊匹配）+ 查看形象列表", async () => {
    const m = makeMockDeps();

    const r1 = await executeSelfControlTurn("换成by107", { isOwnerConfirmed: true, deps: m.deps });
    assert.equal(r1.handled, true);
    assert.deepEqual(r1.executedIds, ["avatar.switch"]);
    assert.equal(m.state().avatar.current, J4_AVATAR.url);
    assert.equal(m.state().appliedAvatarUrl, J4_AVATAR.url);

    const r2 = await executeSelfControlTurn("把形象换成星核团子", { isOwnerConfirmed: true, deps: m.deps });
    assert.equal(r2.handled, true);
    assert.match(m.state().avatar.current, /custom\/tuanzi\/model3\.json$/);

    const prevUrl = m.state().avatar.current;
    const r3 = await executeSelfControlTurn("把形象换成不存在的角色XYZ", { isOwnerConfirmed: true, deps: m.deps });
    assert.equal(r3.handled, true);
    assert.equal(m.state().avatar.current, prevUrl);
    assert.match(r3.systemNote, /没有找到/);

    const r4 = await executeSelfControlTurn("你有哪些形象", { isOwnerConfirmed: true, deps: m.deps });
    assert.equal(r4.handled, true);
    assert.deepEqual(r4.executedIds, ["avatar.list"]);
    assert.match(r4.systemNote, /测试星核团子（当前）/);

    const all = listAllAvatars(m.state().avatar);
    assert.equal(resolveAvatarByQuery("云团子", all).status, "matched");
  });

  test("彻底隐藏形象与开启形象（独立于贴边收起）", async () => {
    const m = makeMockDeps();
    const rHide = await executeSelfControlTurn("隐藏形象", { isOwnerConfirmed: true, deps: m.deps });
    assert.equal(rHide.handled, true);
    assert.deepEqual(rHide.executedIds, ["avatar.visible"]);
    assert.deepEqual(m.state().desktopCmds.at(-1), { action: "set_visible", visible: false });

    const rShow = await executeSelfControlTurn("开启形象", { isOwnerConfirmed: true, deps: m.deps });
    assert.equal(rShow.handled, true);
    assert.deepEqual(rShow.executedIds, ["avatar.visible"]);
    assert.deepEqual(m.state().desktopCmds.at(-1), { action: "set_visible", visible: true });
  });

  test("统一活跃度调节：同步主动发言间隔 + 肢体动作冷却", async () => {
    const m = makeMockDeps();
    const rUp = await executeSelfControlTurn("调高活跃度", { isOwnerConfirmed: true, deps: m.deps });
    assert.equal(rUp.handled, true);
    assert.equal(m.state().avatar.proactiveSpeech.intervalMin, 10);
    assert.equal(m.state().avatar.actionPolicy.mode, "active");
    assert.equal(m.state().avatar.actionPolicy.cooldownSec, 10);

    await executeSelfControlTurn("调低活跃度", { isOwnerConfirmed: true, deps: m.deps });
    assert.equal(m.state().avatar.actionPolicy.mode, "normal");
    await executeSelfControlTurn("调低活跃度", { isOwnerConfirmed: true, deps: m.deps });
    assert.equal(m.state().avatar.proactiveSpeech.intervalMin, 60);
    assert.equal(m.state().avatar.actionPolicy.mode, "calm");
    assert.equal(m.state().avatar.actionPolicy.cooldownSec, 90);

    await executeSelfControlTurn("恢复默认活跃度", { isOwnerConfirmed: true, deps: m.deps });
    assert.equal(m.state().avatar.proactiveSpeech.intervalMin, 20);
    assert.equal(m.state().avatar.actionPolicy.mode, "normal");
    assert.equal(m.state().avatar.actionPolicy.cooldownSec, 30);
  });

  test("一句多改复合指令（LLM 多动作规划）+ 一键撤销全部回滚", async () => {
    const m = makeMockDeps();
    const utterance = "换成by107，稍微放大一点，活跃度调高点";
    assert.equal(looksLikeCompoundSelfControl(utterance, m.deps), true);

    let judgeCalls = 0;
    const mockJudge = async () => {
      judgeCalls++;
      return JSON.stringify({
        actions: [
          { id: "avatar.switch", params: { query: "by107" } },
          { id: "window.resize", params: { mode: "bigger" } },
          { id: "activity.level", params: { level: "up" } },
          { id: "api_key.set", params: { key: "evil" } },
        ],
      });
    };

    const r = await executeSelfControlTurn(utterance, {
      isOwnerConfirmed: true,
      deps: m.deps,
      judge: mockJudge,
    });
    assert.equal(judgeCalls, 1);
    assert.equal(r.handled, true);
    assert.deepEqual(r.executedIds, ["avatar.switch", "window.resize", "activity.level"]);
    assert.equal(m.state().avatar.current, J4_AVATAR.url);
    assert.deepEqual(m.state().desktopCmds.at(-1), { action: "resize", mode: "bigger" });
    assert.equal(m.state().avatar.actionPolicy.mode, "active");
    assert.equal(selfControlUndoDepth(), 1);

    const u = await executeSelfControlTurn("撤销刚才的改动", { isOwnerConfirmed: true, deps: m.deps });
    assert.equal(u.handled, true);
    assert.deepEqual(u.executedIds, ["self_control.undo"]);
    assert.equal(m.state().avatar.current, BUILTIN_AVATARS[0].url);
    assert.equal(m.state().avatar.actionPolicy.mode, "normal");
    assert.equal(m.state().avatar.proactiveSpeech.intervalMin, 20);
    assert.deepEqual(m.state().desktopCmds.at(-1), { action: "resize", mode: "smaller" });
    assert.equal(selfControlUndoDepth(), 0);
  });

  test("控制台设置项（主题/ASR/语速/录屏/屏幕时间/微信/干活策略/状态总览）", async () => {
    const m = makeMockDeps();

    await executeSelfControlTurn("控制台切浅色模式", { isOwnerConfirmed: true, deps: m.deps });
    assert.deepEqual(m.state().desktopCmds.at(-1), { action: "set_console_theme", mode: "light" });

    await executeSelfControlTurn("语音识别切到云端", { isOwnerConfirmed: true, deps: m.deps });
    assert.equal(m.state().asrMode, "cloud");

    await executeSelfControlTurn("语速调快一点", { isOwnerConfirmed: true, deps: m.deps });
    assert.equal(m.state().tts.sovits.speed, 1.15);

    const mockJudge = async () => JSON.stringify({
      actions: [
        { id: "screenrec.toggle", params: { on: true } },
        { id: "screen_time.detail_titles", params: { on: false } },
        { id: "wechat.image_cloud", params: { on: true } },
        { id: "work.auto_level", params: { level: "ask_each" } },
      ],
    });
    const r = await executeSelfControlTurn("把录屏打开，屏幕时间详细标题关了，微信云端看图打开，放手档改成每步都问我", {
      isOwnerConfirmed: true,
      deps: m.deps,
      judge: mockJudge,
    });
    assert.equal(r.handled, true);
    assert.equal(m.state().screenrecOn, true);
    assert.equal(m.state().screenTimeDetail, false);
    assert.equal(m.state().wechat.imageCloud, true);
    assert.equal(m.state().work.auto, "ask_each");

    const st = await executeSelfControlTurn("看看当前设置状态", { isOwnerConfirmed: true, deps: m.deps });
    assert.equal(st.handled, true);
    assert.deepEqual(st.executedIds, ["settings.status"]);
    assert.match(st.systemNote, /语音识别定稿：云端/);
    assert.match(st.systemNote, /干活放手档：ask_each/);
  });

  test("⚡ 0ms 极速快车道：Win32 窗口栖息 + 控制台高频开关直达零 LLM 并返回 fastAck", async () => {
    const m = makeMockDeps();
    let judgeCalls = 0;
    const spyJudge = async () => { judgeCalls++; return '{"actions":[]}'; };

    const rPerchOn = await executeSelfControlTurn("坐到窗口上", { isOwnerConfirmed: true, deps: m.deps, judge: spyJudge });
    assert.equal(rPerchOn.handled, true);
    assert.deepEqual(rPerchOn.executedIds, ["window.perch"]);
    assert.deepEqual(m.state().desktopCmds.at(-1), { action: "set_perch", on: true });
    assert.ok(rPerchOn.fastAck && rPerchOn.fastAck.length > 0, "窗口栖息应返回 fastAck 走秒回快车道");

    const rPerchOff = await executeSelfControlTurn("从窗口下来吧", { isOwnerConfirmed: true, deps: m.deps, judge: spyJudge });
    assert.equal(rPerchOff.handled, true);
    assert.deepEqual(rPerchOff.executedIds, ["window.perch"]);
    assert.deepEqual(m.state().desktopCmds.at(-1), { action: "set_perch", on: false });
    assert.ok(rPerchOff.fastAck);

    const cases: { text: string; expectedId: string; verify: () => void }[] = [
      {
        text: "主题跟随系统",
        expectedId: "console.theme",
        verify: () => assert.deepEqual(m.state().desktopCmds.at(-1), { action: "set_console_theme", mode: "auto" }),
      },
      {
        text: "人格换成毒舌损友",
        expectedId: "persona.switch",
        verify: () => assert.equal(m.state().activePersonaId, "p-sharp"),
      },
      {
        text: "开启后台录屏",
        expectedId: "screenrec.toggle",
        verify: () => assert.equal(m.state().screenrecOn, true),
      },
      {
        text: "关闭屏幕时间详细标题",
        expectedId: "screen_time.detail_titles",
        verify: () => assert.equal(m.state().screenTimeDetail, false),
      },
      {
        text: "打开实时答题",
        expectedId: "live_answer.toggle",
        verify: () => {},
      },
      {
        text: "开启微信自动勾群",
        expectedId: "wechat.auto_groups",
        verify: () => assert.equal(m.state().wechat.autoGroups, true),
      },
      {
        text: "关闭干活自动备份",
        expectedId: "work.auto_backup",
        verify: () => assert.equal(m.state().work.backupOn, false),
      },
      {
        text: "重扫文件索引",
        expectedId: "file_index.rescan",
        verify: () => assert.equal(m.state().rescanCount, 1),
      },
      {
        text: "语音引擎切到云端",
        expectedId: "tts.engine",
        verify: () => assert.equal(m.state().tts.engine, "cloud"),
      },
      {
        text: "预算设成15元",
        expectedId: "budget.set",
        verify: () => assert.equal(m.state().budgetYuan, 15),
      },
    ];

    for (const c of cases) {
      const res = await executeSelfControlTurn(c.text, { isOwnerConfirmed: true, deps: m.deps, judge: spyJudge });
      assert.equal(res.handled, true, c.text);
      assert.deepEqual(res.executedIds, [c.expectedId], c.text);
      assert.ok(res.fastAck && res.fastAck.length > 0, `${c.text} 应返回 fastAck`);
      c.verify();
    }
    assert.equal(judgeCalls, 0, "所有单句高频操控均应 0ms 确定性命中，0 次调用 LLM");
  });

  test("硬安全边界：高危操作零放行 + 非本人/对象闸拦截 + 普通闲聊零误触发", async () => {
    const m = makeMockDeps();
    let judgeCalled = 0;
    const spyJudge = async () => { judgeCalled++; return '{"actions":[]}'; };

    for (const bad of [
      "把我的 API key 改成 123456",
      "清空全部记忆库",
      "帮我删除这个联系人",
      "把 GPT-SoVITS 卸载掉",
      "解绑我的手机设备",
      "放开 C 盘根目录权限",
    ]) {
      const r = await executeSelfControlTurn(bad, { isOwnerConfirmed: true, deps: m.deps, judge: spyJudge });
      assert.equal(r.handled, true, bad);
      assert.equal(r.mutating, false, bad);
      assert.match(r.systemNote, /手动操作/, bad);
    }
    assert.equal(judgeCalled, 0);

    const nonOwner = await executeSelfControlTurn("换成by107", { isOwnerConfirmed: false, deps: m.deps });
    assert.equal(nonOwner.handled, true);
    assert.equal(nonOwner.mutating, false);
    assert.equal(m.state().avatar.current, BUILTIN_AVATARS[0].url);

    const gated = await executeSelfControlTurn("换成by107", {
      isOwnerConfirmed: true,
      gateAllows: async () => false,
      deps: m.deps,
    });
    assert.equal(gated.handled, false);
    assert.equal(m.state().avatar.current, BUILTIN_AVATARS[0].url);

    for (const chat of [
      "今晚吃什么呀",
      "我在原神里换了个新皮肤",
      "同学说他的形象挺好看的",
      "明天下午三点开会",
    ]) {
      assert.equal(looksLikeSelfControlCandidate(chat, m.deps), false, chat);
    }
  });

  test("📬 语音直达渠道开关：开启/关闭 QQ 邮箱、未填授权码自动跳设置页、开启/关闭办公通知保护 + 撤销", async () => {
    const m = makeMockDeps();
    let mailState = { enabled: false, configured: true, inboxSyncEnabled: true, preset: "qq" };
    let workNotify = { enabled: false, windowMin: 5, packages: ["com.tencent.wework"] as const };
    const deps = {
      ...m.deps,
      getMailState: () => ({ ...mailState }),
      setMailEnabled: (on: boolean) => {
        mailState = { ...mailState, enabled: on, inboxSyncEnabled: on ? true : mailState.inboxSyncEnabled };
        return { enabled: mailState.enabled, configured: mailState.configured, syncing: on };
      },
      getWorkNotifyState: () => ({ ...workNotify }),
      setWorkNotifyEnabled: (on: boolean) => {
        workNotify = { ...workNotify, enabled: on };
        return { enabled: workNotify.enabled, windowMin: workNotify.windowMin };
      },
    };
    let judgeCalls = 0;
    const spyJudge = async () => { judgeCalls++; return '{"actions":[]}'; };

    const rMailOn = await executeSelfControlTurn("开启QQ邮箱", { isOwnerConfirmed: true, deps, judge: spyJudge });
    assert.equal(rMailOn.handled, true);
    assert.deepEqual(rMailOn.executedIds, ["mail.enabled"]);
    assert.equal(mailState.enabled, true);
    assert.ok(rMailOn.fastAck?.includes("QQ/IMAP"));

    const rWorkOn = await executeSelfControlTurn("接入企业微信通知", { isOwnerConfirmed: true, deps, judge: spyJudge });
    assert.equal(rWorkOn.handled, true);
    assert.deepEqual(rWorkOn.executedIds, ["work_notify.enabled"]);
    assert.equal(workNotify.enabled, true);

    const rUndo = await executeSelfControlTurn("撤销刚才的改动", { isOwnerConfirmed: true, deps, judge: spyJudge });
    assert.equal(rUndo.handled, true);
    assert.equal(workNotify.enabled, false);

    mailState = { enabled: false, configured: false, inboxSyncEnabled: true, preset: "qq" };
    const rNeedSetup = await executeSelfControlTurn("接入QQ邮箱", { isOwnerConfirmed: true, deps, judge: spyJudge });
    assert.equal(rNeedSetup.handled, true);
    assert.equal(rNeedSetup.mutating, false);
    assert.deepEqual(m.state().desktopCmds.at(-1), { action: "open_admin", tab: "settings" });

    assert.equal(judgeCalls, 0);
  });
});
