import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  AMBIENT_GRID_H,
  AMBIENT_GRID_W,
  AMBIENT_SCENE_TUNING,
  AmbientVisualTrigger,
  DeskBackgroundTracker,
  ambientTextSimilarity,
  computeCenterGrayDelta,
  computeContrastGrayDelta,
  computeGrayDelta,
  computeMeanLuma,
} from "../shared/cameraAmbientLogic";
import {
  _resetCameraAmbientForTest,
  ambientCameraContextLine,
  handleAmbientCameraFrame,
  labelAmbientNotePerson,
  listCameraAmbientNotes,
  onAmbientSpeechHeard,
  pcScreenSuppressNow,
  setCameraAmbientOutputs,
  setPcAmbientPreview,
  setPhoneAmbientPreview,
  triggerRemoteSnapFromWatch,
} from "./cameraAmbient";
import { _resetCameraDecisionsForTest, listCameraDecisions } from "./cameraDecision";
import { setPrivacy } from "./privacy";
import { attentionNow } from "./state/attentionNow";

const T0 = Date.UTC(2026, 10, 23, 9, 0, 0);

test("👓 AmbientVisualTrigger：晃动不糊拍、口袋遮挡省电停、翻页/凝视停稳抓拍、IMU 传感器协同", () => {
  const trig = new AmbientVisualTrigger();

  const pocket = trig.step({
    now: T0,
    deltaFromPrev: 0.01,
    deltaFromRef: 1,
    meanLuma: 120,
    scene: "outing",
    sensor: { proximityCovered: true, sensorSource: "phone_imu" },
  });
  assert.equal(pocket.snap, false);
  assert.equal(pocket.code, "dark_or_covered");

  assert.equal(trig.step({ now: T0 + 1000, deltaFromPrev: 0.01, deltaFromRef: 1, meanLuma: 120, scene: "classroom" }).snap, false);
  const first = trig.step({ now: T0 + 2600, deltaFromPrev: 0.01, deltaFromRef: 1, meanLuma: 120, scene: "classroom" });
  assert.equal(first.snap, true);
  assert.equal(first.trigger, "slide_flip");

  const cool = trig.step({ now: T0 + 10_000, deltaFromPrev: 0.01, deltaFromRef: 0.45, meanLuma: 120, scene: "classroom" });
  assert.equal(cool.snap, false);
  assert.equal(cool.code, "cooldown");

  const same = trig.step({ now: T0 + 25_000, deltaFromPrev: 0.01, deltaFromRef: 0.05, meanLuma: 120, scene: "classroom" });
  assert.equal(same.snap, false);
  assert.equal(same.code, "same_scene");

  const moving = trig.step({ now: T0 + 26_000, deltaFromPrev: 0.25, deltaFromRef: 0.32, meanLuma: 120, scene: "classroom" });
  assert.equal(moving.snap, false);
  assert.equal(moving.code, "moving");

  const settling = trig.step({ now: T0 + 27_000, deltaFromPrev: 0.01, deltaFromRef: 0.32, meanLuma: 120, scene: "classroom" });
  assert.equal(settling.snap, false);
  assert.equal(settling.code, "settling");

  const flipped = trig.step({ now: T0 + 29_000, deltaFromPrev: 0.01, deltaFromRef: 0.32, meanLuma: 120, scene: "classroom" });
  assert.equal(flipped.snap, true);
  assert.equal(flipped.trigger, "slide_flip");

  const glassesMoving = trig.step({
    now: T0 + 55_000,
    deltaFromPrev: 0.02,
    deltaFromRef: 0.12,
    meanLuma: 110,
    scene: "outing",
    sensor: { motionScore: 0.72, sensorSource: "glasses_head_imu" },
  });
  assert.equal(glassesMoving.snap, false);
  assert.equal(glassesMoving.code, "moving");

  assert.equal(
    trig.step({
      now: T0 + 56_000,
      deltaFromPrev: 0.02,
      deltaFromRef: 0.12,
      meanLuma: 110,
      scene: "outing",
      sensor: { motionScore: 0.05, sensorSource: "glasses_head_imu" },
    }).snap,
    false,
  );
  const glassesDwell = trig.step({
    now: T0 + 58_200,
    deltaFromPrev: 0.02,
    deltaFromRef: 0.12,
    meanLuma: 110,
    scene: "outing",
    sensor: { motionScore: 0.04, sensorSource: "glasses_head_imu" },
  });
  assert.equal(glassesDwell.snap, true);
  assert.equal(glassesDwell.trigger, "gaze_dwell");
  assert.equal(glassesDwell.bySensor, true);
});

test("🧮 灰度指纹与相似文本去重工具", () => {
  const n = AMBIENT_GRID_W * AMBIENT_GRID_H;
  const a = new Uint8Array(n).fill(100);
  const b = new Uint8Array(n).fill(100);
  assert.equal(computeGrayDelta(a, b), 0);
  assert.equal(computeMeanLuma(a), 100);
  for (let i = 0; i < n / 2; i++) b[i] = 180;
  assert.equal(computeGrayDelta(a, b), 0.5);

  assert.ok(ambientTextSimilarity("二次函数求极值 答案是 x=2", "二次函数求极值 答案是 x=2。") > 0.85);
  assert.ok(ambientTextSimilarity("二次函数求极值 答案是 x=2", "一盆绿萝叶片翠绿适合室内养护") < 0.1);
});

test("👓 handleAmbientCameraFrame：价值闸静默丢糊图、相似 PPT 去重、强制命令绕过去重与价值过滤、隐私硬拦", async () => {
  setPrivacy(false);
  _resetCameraAmbientForTest();
  _resetCameraDecisionsForTest();
  const bubbles: string[] = [];
  const pushed: unknown[] = [];
  setCameraAmbientOutputs({
    bubble: (t) => bubbles.push(t),
    broadcast: (m) => pushed.push(m),
  });

  const low = await handleAmbientCameraFrame(
    { imageDataUrl: "data:image/jpeg;base64,AA==", via: "pc", trigger: "slide_flip", scene: "classroom", now: T0 },
    {
      analyze: async () => ({
        worth: false,
        title: "模糊画面",
        summary: "",
        text: "",
        uncertainties: ["过糊"],
        sensitive: false,
        providerLabel: "test",
      }),
    },
  );
  assert.equal(low.ok, true);
  assert.equal(low.surfaced, false);
  assert.equal(low.reason, "low_value");
  assert.equal(bubbles.length, 0);

  const good = await handleAmbientCameraFrame(
    { imageDataUrl: "data:image/jpeg;base64,AA==", via: "pc", trigger: "slide_flip", scene: "classroom", now: T0 + 1000 },
    {
      analyze: async () => ({
        worth: true,
        title: "课堂例题解答",
        summary: "选 B，由均值不等式可得最小值为 4。",
        text: "已知 x>0，求 x + 4/x 的最小值",
        uncertainties: [],
        sensitive: false,
        providerLabel: "test",
      }),
    },
  );
  assert.equal(good.surfaced, true);
  assert.equal(bubbles.length, 0);
  assert.equal(listCameraAmbientNotes(5).length, 1);

  const dup = await handleAmbientCameraFrame(
    { imageDataUrl: "data:image/jpeg;base64,AA==", via: "pc", trigger: "slide_flip", scene: "classroom", now: T0 + 25_000 },
    {
      analyze: async () => ({
        worth: true,
        title: "课堂例题解答",
        summary: "选 B，由均值不等式可得最小值为 4",
        text: "已知 x>0，求 x + 4/x 的最小值",
        uncertainties: [],
        sensitive: false,
        providerLabel: "test",
      }),
    },
  );
  assert.equal(dup.surfaced, false);
  assert.equal(dup.reason, "dedup");
  assert.equal(bubbles.length, 0);

  const cmd = await handleAmbientCameraFrame(
    { imageDataUrl: "data:image/jpeg;base64,AA==", via: "pc", trigger: "command", scene: "classroom", mandatory: true, now: T0 + 26_000 },
    {
      analyze: async () => ({
        worth: true,
        title: "课堂例题解答",
        summary: "选 B，由均值不等式可得最小值为 4",
        text: "已知 x>0，求 x + 4/x 的最小值",
        uncertainties: [],
        sensitive: false,
        providerLabel: "test",
      }),
    },
  );
  assert.equal(cmd.surfaced, true);
  assert.equal(bubbles.length, 1);

  setPrivacy(true);
  const priv = await handleAmbientCameraFrame({
    imageDataUrl: "data:image/jpeg;base64,AA==",
    via: "pc",
    trigger: "command",
    scene: "classroom",
    mandatory: true,
    now: T0 + 27_000,
  });
  assert.equal(priv.ok, false);
  assert.equal(priv.reason, "privacy");
  assert.equal(listCameraDecisions(10)[0].action, "blocked_privacy");

  setPrivacy(false);
  _resetCameraAmbientForTest();
  _resetCameraDecisionsForTest();
});

test("👂 onAmbientSpeechHeard：只有显式开启眼镜预演时才静默拉帧，未开预演绝不偷拍", () => {
  setPrivacy(false);
  _resetCameraAmbientForTest();

  const noPreview = onAmbientSpeechHeard("大家看黑板这道题怎么做", { source: "live_phone", sceneHint: "上课", now: T0 });
  assert.equal(noPreview.pulled, false);
  assert.equal(noPreview.why, "no_active_preview");

  const sentMsgs: string[] = [];
  const fakeSock = { readyState: 1, send: (s: string) => sentMsgs.push(s) } as never;
  setPcAmbientPreview(fakeSock, true, "auto", T0);

  const pulled = onAmbientSpeechHeard("大家看PPT上这道题怎么解", { source: "room_voice", sceneHint: "上课", now: T0 + 1000 });
  assert.equal(pulled.pulled, true);
  assert.equal(pulled.target, "pc");
  assert.equal(pulled.scene, "classroom");
  assert.equal(sentMsgs.length, 1);
  assert.match(sentMsgs[0], /camera_ambient_pull/);

  const cool = onAmbientSpeechHeard("再看下一张图", { source: "room_voice", sceneHint: "上课", now: T0 + 5000 });
  assert.equal(cool.pulled, false);
  assert.equal(cool.why, "cooldown");

  setPhoneAmbientPreview("p1", false, "auto", T0);
  _resetCameraAmbientForTest();
});

test("⌚→📷 手表一键遥控看一眼：优先拉正在预演的电脑/手机静默抓拍，隐私模式硬拦", () => {
  setPrivacy(false);
  _resetCameraAmbientForTest();
  const sentMsgs: string[] = [];
  const fakeSock = { readyState: 1, send: (s: string) => sentMsgs.push(s) } as never;
  setPcAmbientPreview(fakeSock, true, "classroom", T0);

  const ok = triggerRemoteSnapFromWatch("classroom", T0 + 1000);
  assert.equal(ok.ok, true);
  assert.equal(ok.via, "pc_ambient");
  assert.equal(sentMsgs.length, 1);
  assert.match(sentMsgs[0], /"trigger":"command"/);

  setPrivacy(true);
  const blocked = triggerRemoteSnapFromWatch("classroom", T0 + 2000);
  assert.equal(blocked.ok, false);
  assert.match(blocked.message, /隐私模式/);

  setPrivacy(false);
  _resetCameraAmbientForTest();
});

test("📝 考试场合硬禁区：考试期间自动硬拦截一切镜头抓拍、旁听拉帧与手表遥控，且非强制报错写入决策账本", async () => {
  setPrivacy(false);
  _resetCameraAmbientForTest();
  _resetCameraDecisionsForTest();
  const prevScene = attentionNow.scene;
  try {
    attentionNow.scene = { scene: "考试", basis: ["麦克风·手机"], since: T0 - 60_000, at: T0 };
    const sentMsgs: string[] = [];
    const fakeSock = { readyState: 1, send: (s: string) => sentMsgs.push(s) } as never;
    setPcAmbientPreview(fakeSock, true, "classroom", T0);

    let called = 0;
    const examFrame = await handleAmbientCameraFrame(
      {
        imageDataUrl: "data:image/jpeg;base64,/9j/4AAQ",
        via: "phone",
        trigger: "command",
        scene: "classroom",
        mandatory: true,
        now: T0 + 1000,
      },
      {
        analyze: async () => {
          called++;
          return { worth: true, title: "x", summary: "x", text: "", uncertainties: [], sensitive: false, providerLabel: "test" };
        },
      },
    );
    assert.equal(examFrame.ok, false);
    assert.equal(examFrame.reason, "exam");
    assert.equal(called, 0, "考试期间绝不调用视觉模型");

    const pull = onAmbientSpeechHeard("大家看黑板上这道题", { source: "room_voice", sceneHint: "考试", now: T0 + 2000 });
    assert.equal(pull.pulled, false);
    assert.equal(pull.why, "exam");

    const watchSnap = triggerRemoteSnapFromWatch("classroom", T0 + 3000);
    assert.equal(watchSnap.ok, false);
    assert.match(watchSnap.message, /考试/);

    attentionNow.scene = null;
    const errRes = await handleAmbientCameraFrame(
      {
        imageDataUrl: "data:image/jpeg;base64,/9j/4AAQ",
        via: "phone",
        trigger: "slide_flip",
        scene: "classroom",
        mandatory: false,
        now: T0 + 4000,
      },
      { analyze: async () => { throw new Error("模拟视觉服务异常"); } },
    );
    assert.equal(errRes.ok, false);
    const decs = listCameraDecisions(5);
    assert.ok(decs.some((d) => d.action === "ambient_ignored" && d.reason.includes("模拟视觉服务异常")));
  } finally {
    attentionNow.scene = prevScene;
    _resetCameraAmbientForTest();
    _resetCameraDecisionsForTest();
  }
});

test("💾 眼镜预演摘要持久化：重启自动恢复 ambient-notes.json，并与图片时间轴同步写入 notes.jsonl", async () => {
  setPrivacy(false);
  const prevDir = process.env.PARTITA_DATA_DIR;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-ambient-persist-"));
  process.env.PARTITA_DATA_DIR = tmpDir;
  _resetCameraAmbientForTest({ reloadFromDisk: true });
  try {
    const res = await handleAmbientCameraFrame(
      {
        imageDataUrl: "data:image/jpeg;base64,/9j/4AAQSkZJRg==",
        via: "phone",
        trigger: "command",
        scene: "classroom",
        mandatory: true,
        sensorSource: "phone_imu",
        now: T0 + 12_000,
      },
      {
        persist: true,
        analyze: async () => ({
          worth: true,
          title: "课堂PPT核心结论",
          summary: "本页对比了两种模型的成本与延迟，强调优先走高准确度通道。",
          text: "成本与延迟对比表",
          uncertainties: [],
          sensitive: false,
          providerLabel: "对话·deepseek-chat",
        }),
      },
    );
    assert.equal(res.surfaced, true);
    assert.equal(fs.existsSync(path.join(tmpDir, "ambient-notes.json")), true);

    _resetCameraAmbientForTest({ reloadFromDisk: true });
    const reloaded = listCameraAmbientNotes(10);
    assert.equal(reloaded.length, 1);
    assert.equal(reloaded[0].title, "课堂PPT核心结论");
    assert.equal(reloaded[0].text, "成本与延迟对比表");

    const dayDir = path.join(tmpDir, "ambient-frames", "2026-11-23");
    const notesJsonl = path.join(dayDir, "notes.jsonl");
    assert.equal(fs.existsSync(notesJsonl), true);
    const parsed = JSON.parse(fs.readFileSync(notesJsonl, "utf8").trim()) as { file?: string; provider?: string; title?: string };
    assert.match(parsed.file || "", /_command_classroom\.jpg$/);
    assert.equal(parsed.provider, "对话·deepseek-chat");
    assert.equal(parsed.title, "课堂PPT核心结论");
  } finally {
    if (prevDir === undefined) delete process.env.PARTITA_DATA_DIR;
    else process.env.PARTITA_DATA_DIR = prevDir;
    _resetCameraAmbientForTest();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("⚡ 连续翻页并发背压：允许 3 帧并行分析防 4-5 秒翻页撞上云端延迟漏页，第 4 帧同时到来自动 ambient_busy 护显卡", async () => {
  setPrivacy(false);
  _resetCameraAmbientForTest();
  _resetCameraDecisionsForTest();
  const resolvers: Array<() => void> = [];
  const slowAnalyze = (title: string) => () =>
    new Promise<{
      worth: boolean;
      title: string;
      summary: string;
      text: string;
      uncertainties: string[];
      sensitive: boolean;
      providerLabel: string;
    }>((resolve) => {
      resolvers.push(() =>
        resolve({
          worth: true,
          title,
          summary: `${title} 独特内容摘要`,
          text: `${title} 正文`,
          uncertainties: [],
          sensitive: false,
          providerLabel: "test",
        }),
      );
    });

  const p1 = handleAmbientCameraFrame(
    { imageDataUrl: "data:image/jpeg;base64,AA==", via: "phone", trigger: "slide_flip", scene: "classroom", now: T0 + 1000 },
    { analyze: slowAnalyze("第1页架构") },
  );
  const p2 = handleAmbientCameraFrame(
    { imageDataUrl: "data:image/jpeg;base64,AA==", via: "phone", trigger: "slide_flip", scene: "classroom", now: T0 + 5000 },
    { analyze: slowAnalyze("第2页实验") },
  );
  const p3 = handleAmbientCameraFrame(
    { imageDataUrl: "data:image/jpeg;base64,AA==", via: "phone", trigger: "slide_flip", scene: "classroom", now: T0 + 9000 },
    { analyze: slowAnalyze("第3页结论") },
  );
  const p4 = await handleAmbientCameraFrame(
    { imageDataUrl: "data:image/jpeg;base64,AA==", via: "phone", trigger: "slide_flip", scene: "classroom", now: T0 + 10000 },
    { analyze: slowAnalyze("第4页过载") },
  );
  assert.equal(p4.ok, false);
  assert.equal(p4.reason, "busy");
  assert.equal(resolvers.length, 3);

  for (const r of resolvers) r();
  const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
  assert.equal(r1.surfaced, true);
  assert.equal(r2.surfaced, true);
  assert.equal(r3.surfaced, true);
  _resetCameraAmbientForTest();
  _resetCameraDecisionsForTest();
});

test("💻 pcScreenSuppressNow：打字/看视频/直播自动抑制眼镜重复拍屏，放 PPT 或上课/开会正常放行", () => {
  assert.equal(
    pcScreenSuppressNow(T0, { scene: null, envUpdatedAt: T0 - 2000, envIdleSec: 4, envRawCategory: "写代码", envLastApp: "code.exe", envTitle: "index.ts" }),
    "typing",
  );
  assert.equal(
    pcScreenSuppressNow(T0, { scene: null, envUpdatedAt: T0 - 2000, envIdleSec: 120, envRawCategory: "上网", envLastApp: "chrome.exe", envTitle: "某直播间 - 哔哩哔哩" }),
    "video",
  );
  assert.equal(
    pcScreenSuppressNow(T0, { scene: null, envUpdatedAt: T0 - 2000, envIdleSec: 1, envRawCategory: "看文档/办公", envLastApp: "powerpnt.exe", envTitle: "汇报.pptx" }),
    "",
  );
  assert.equal(
    pcScreenSuppressNow(T0, { scene: null, envUpdatedAt: T0 - 2000, envIdleSec: 2, envRawCategory: "上网", envLastApp: "chrome.exe", envTitle: "课程课件.pdf - Chrome" }),
    "",
  );
  assert.equal(
    pcScreenSuppressNow(T0, { scene: "上课", envUpdatedAt: T0 - 2000, envIdleSec: 1, envRawCategory: "写代码", envLastApp: "code.exe", envTitle: "notes.md" }),
    "",
  );
  assert.equal(
    pcScreenSuppressNow(T0, { scene: null, envUpdatedAt: T0 - 2000, envIdleSec: 60, envRawCategory: "写代码", envLastApp: "code.exe", envTitle: "index.ts" }),
    "",
  );
});

test("🎮 desk 桌前/游戏陪伴模式：自适应背景防误拍脸、连续举物 1.6s 即拍、放下不拍脸、无变化硬滤与在座折叠", async () => {
  const seated = new Uint8Array(AMBIENT_GRID_W * AMBIENT_GRID_H).fill(100);
  const itemA = new Uint8Array(seated);
  for (let y = 10; y < 26; y++) {
    for (let x = 20; x < 44; x++) itemA[y * AMBIENT_GRID_W + x] = 210;
  }
  const itemB = new Uint8Array(seated);
  for (let y = 10; y < 26; y++) {
    for (let x = 20; x < 44; x++) itemB[y * AMBIENT_GRID_W + x] = 35;
  }
  const emptyChair = new Uint8Array(AMBIENT_GRID_W * AMBIENT_GRID_H).fill(175);

  const fullDeltaA = computeGrayDelta(seated, itemA);
  const centerDeltaA = computeCenterGrayDelta(seated, itemA, AMBIENT_GRID_W, AMBIENT_GRID_H);
  assert.ok(fullDeltaA < 0.20, `expected small full-frame delta for itemA, got ${fullDeltaA}`);
  assert.ok(centerDeltaA >= 0.45, `expected strong center-ROI delta for itemA, got ${centerDeltaA}`);

  const tracker = new DeskBackgroundTracker(AMBIENT_GRID_W, AMBIENT_GRID_H);
  const trig = new AmbientVisualTrigger();
  let prev = seated;
  const stepFrame = (gray: Uint8Array, now: number) => {
    const deltaFromPrev = computeGrayDelta(prev, gray);
    prev = gray;
    const m = tracker.update(gray, now, deltaFromPrev, AMBIENT_SCENE_TUNING.desk.stillThreshold);
    const v = trig.step({
      now,
      deltaFromPrev,
      deltaFromRef: m.deltaFromBg,
      centerDeltaFromRef: m.centerDeltaFromBg,
      deltaFromLastSnap: m.deltaFromLastSnap,
      centerDeltaFromLastSnap: m.centerDeltaFromLastSnap,
      meanLuma: computeMeanLuma(gray),
      scene: "desk",
    });
    if (v.snap) tracker.noteCaptured(gray);
    return v;
  };

  assert.equal(stepFrame(seated, T0).snap, false);
  const first = stepFrame(seated, T0 + 1600);
  assert.equal(first.snap, true);
  assert.equal(first.trigger, "gaze_dwell");

  const liftA = stepFrame(itemA, T0 + 15_000);
  assert.equal(liftA.snap, false);
  assert.equal(liftA.code, "moving");
  const settleA = stepFrame(itemA, T0 + 16_000);
  assert.equal(settleA.snap, false);
  assert.equal(settleA.code, "settling");
  const snapA = stepFrame(itemA, T0 + 17_700);
  assert.equal(snapA.snap, true);
  assert.equal(snapA.trigger, "gaze_dwell");

  stepFrame(seated, T0 + 21_000);
  const backSeated1 = stepFrame(seated, T0 + 31_000);
  assert.equal(backSeated1.snap, false);
  assert.equal(backSeated1.code, "same_scene");
  const backSeated2 = stepFrame(seated, T0 + 34_500);
  assert.equal(backSeated2.snap, false);
  assert.equal(backSeated2.code, "same_scene");

  const liftB = stepFrame(itemB, T0 + 36_000);
  assert.equal(liftB.snap, false);
  assert.equal(liftB.code, "moving");
  const settleB = stepFrame(itemB, T0 + 37_000);
  assert.equal(settleB.snap, false);
  assert.equal(settleB.code, "settling");
  const snapB = stepFrame(itemB, T0 + 38_700);
  assert.equal(snapB.snap, true);
  assert.equal(snapB.trigger, "gaze_dwell");

  stepFrame(seated, T0 + 42_000);
  stepFrame(seated, T0 + 46_000);
  const awayMove = stepFrame(emptyChair, T0 + 55_000);
  assert.equal(awayMove.snap, false);
  assert.equal(awayMove.code, "moving");
  const awaySettle = stepFrame(emptyChair, T0 + 56_000);
  assert.equal(awaySettle.snap, false);
  assert.equal(awaySettle.code, "settling");
  const snapAway = stepFrame(emptyChair, T0 + 57_700);
  assert.equal(snapAway.snap, true);
  assert.equal(stepFrame(emptyChair, T0 + 62_000).snap, false);
  assert.equal(stepFrame(emptyChair, T0 + 72_000).snap, false);
  assert.equal(stepFrame(emptyChair, T0 + 76_000).snap, false);
  const retMove = stepFrame(seated, T0 + 90_000);
  assert.equal(retMove.snap, false);
  assert.equal(retMove.code, "moving");
  const retSettle = stepFrame(seated, T0 + 91_000);
  assert.equal(retSettle.snap, false);
  assert.equal(retSettle.code, "settling");
  const snapReturn = stepFrame(seated, T0 + 92_700);
  assert.equal(snapReturn.snap, true);

  const midStay = stepFrame(seated, T0 + 92_700 + 5 * 60_000);
  assert.equal(midStay.snap, false);
  assert.equal(midStay.code, "same_scene");
  const periodic = stepFrame(seated, T0 + 92_700 + 10 * 60_000 + 2000);
  assert.equal(periodic.snap, true);
  assert.equal(periodic.trigger, "periodic_check");

  setPrivacy(false);
  _resetCameraAmbientForTest();
  _resetCameraDecisionsForTest();
  const bubbles: string[] = [];
  const broadcasts: string[] = [];
  const seenPrevSummaries: Array<string | undefined> = [];
  setCameraAmbientOutputs({
    bubble: (t) => bubbles.push(t),
    broadcast: (m) => broadcasts.push(m.type),
  });

  const openSeated = await handleAmbientCameraFrame(
    { imageDataUrl: "data:image/jpeg;base64,AA==", via: "pc", trigger: "gaze_dwell", scene: "desk", now: T0 + 1000 },
    {
      analyze: async (_img, opts) => {
        seenPrevSummaries.push(opts.prevSummary);
        return {
          worth: true,
          title: "主人正脸近景",
          summary: "主人戴黑框眼镜坐在桌前使用电脑。",
          text: "",
          uncertainties: [],
          sensitive: false,
          providerLabel: "test",
        };
      },
    },
  );
  assert.equal(openSeated.surfaced, true);
  assert.equal(bubbles.length, 0, "ordinary seated frame should not pop desktop bubble");

  const noChange = await handleAmbientCameraFrame(
    { imageDataUrl: "data:image/jpeg;base64,AA==", via: "pc", trigger: "gaze_dwell", scene: "desk", now: T0 + 40_000 },
    {
      analyze: async (_img, opts) => {
        seenPrevSummaries.push(opts.prevSummary);
        return {
          worth: true,
          title: "主人在座",
          summary: "主人低头坐在桌前，背景床沿有数字01，未见明显物品或环境变化。",
          text: "01",
          uncertainties: [],
          sensitive: false,
          providerLabel: "test",
        };
      },
    },
  );
  assert.equal(noChange.surfaced, false);
  assert.equal(noChange.reason, "low_value");
  assert.match(seenPrevSummaries[1] || "", /主人正脸近景/);

  const rewordedSeated = await handleAmbientCameraFrame(
    { imageDataUrl: "data:image/jpeg;base64,AA==", via: "pc", trigger: "gaze_dwell", scene: "desk", now: T0 + 80_000 },
    {
      analyze: async () => ({
        worth: true,
        title: "宿舍床前近照",
        summary: "主人戴黑框眼镜穿深色短袖正脸坐在镜头前。",
        text: "",
        uncertainties: [],
        sensitive: false,
        providerLabel: "test",
      }),
    },
  );
  assert.equal(rewordedSeated.surfaced, false);
  assert.equal(rewordedSeated.reason, "dedup");

  const heldRes = await handleAmbientCameraFrame(
    { imageDataUrl: "data:image/jpeg;base64,AA==", via: "pc", trigger: "gaze_dwell", scene: "desk", now: T0 + 100_000 },
    {
      analyze: async () => ({
        worth: true,
        title: "镜头前物品",
        summary: "手里举着一副黑色无线耳机和一个白色充电宝。",
        text: "10000mAh",
        uncertainties: [],
        sensitive: false,
        providerLabel: "test",
      }),
    },
  );
  assert.equal(heldRes.surfaced, true);
  assert.equal(bubbles.length, 0, "passive desk object detection must NOT pop desktop bubble");
  assert.ok(broadcasts.includes("camera_ambient_note"));

  const patrolRes = await handleAmbientCameraFrame(
    { imageDataUrl: "data:image/jpeg;base64,AA==", via: "pc", trigger: "periodic_check", scene: "desk", now: T0 + 700_000 },
    {
      analyze: async () => ({
        worth: true,
        title: "桌前环境变化",
        summary: "室内灯光变暗，主人仍在桌前使用电脑。",
        text: "",
        uncertainties: [],
        sensitive: false,
        providerLabel: "test",
      }),
    },
  );
  assert.equal(patrolRes.surfaced, true);
  assert.equal(bubbles.length, 0, "periodic_check must stay silent (no extra bubble)");

  const nonOwnerRes = await handleAmbientCameraFrame(
    { imageDataUrl: "data:image/jpeg;base64,AA==", via: "pc", trigger: "gaze_dwell", scene: "desk", now: T0 + 730_000 },
    {
      verifyOwnerFace: async () => ({ verdict: "other", score: 0.12, faceCount: 1, reason: "not_owner" }),
      analyze: async () => ({
        worth: true,
        title: "座位前有人",
        summary: "座位前有人拿着水杯坐在电脑前。",
        text: "",
        uncertainties: [],
        sensitive: false,
        providerLabel: "test",
      }),
    },
  );
  assert.equal(nonOwnerRes.surfaced, true);
  assert.equal(nonOwnerRes.note?.ownerMatch, "other");
  assert.match(nonOwnerRes.note?.title || "", /非本人/);
  assert.equal(bubbles.length, 0, "non-owner at desk must hard-suppress desktop bubble for anti-peek privacy");

  const knownFriendRes = await handleAmbientCameraFrame(
    { imageDataUrl: "data:image/jpeg;base64,AA==", via: "pc", trigger: "gaze_dwell", scene: "desk", now: T0 + 760_000 },
    {
      verifyOwnerFace: async () => ({
        verdict: "known",
        score: 0.61,
        faceCount: 1,
        matchedPersonId: 7,
        matchedPersonName: "室友小陈",
        reason: "matched_known:室友小陈",
      }),
      analyze: async () => ({
        worth: true,
        title: "座位前有人",
        summary: "座位前有人坐在电脑前看屏幕。",
        text: "",
        uncertainties: [],
        sensitive: false,
        providerLabel: "test",
      }),
    },
  );
  assert.equal(knownFriendRes.surfaced, true);
  assert.equal(knownFriendRes.note?.ownerMatch, "known");
  assert.equal(knownFriendRes.note?.matchedPersonName, "室友小陈");
  assert.match(knownFriendRes.note?.title || "", /熟人（室友小陈）/);
  assert.equal(bubbles.length, 0, "known non-owner friend at desk must still suppress private desktop bubble");

  const explicitCmdRes = await handleAmbientCameraFrame(
    { imageDataUrl: "data:image/jpeg;base64,AA==", via: "pc", trigger: "command", scene: "desk", mandatory: true, now: T0 + 790_000 },
    {
      verifyOwnerFace: async () => ({ verdict: "owner", score: 0.88, faceCount: 1, reason: "matched_owner" }),
      analyze: async () => ({
        worth: true,
        title: "桌前小物",
        summary: "桌上放着一只蓝色保温杯。",
        text: "",
        uncertainties: [],
        sensitive: false,
        providerLabel: "test",
      }),
    },
  );
  assert.equal(explicitCmdRes.surfaced, true);
  assert.equal(bubbles.length, 1, "explicit command look should show silent bubble");

  _resetCameraAmbientForTest();
  _resetCameraDecisionsForTest();
});

test("🏷 未识别人脸手动标记：标为陌生人不存特征、绑定已有/新建熟人写入头像、更正为本人追加样本，且防路径穿越", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-label-face-"));
  const prevDir = process.env.PARTITA_DATA_DIR;
  process.env.PARTITA_DATA_DIR = tmpDir;
  setPrivacy(false);
  _resetCameraAmbientForTest();
  _resetCameraDecisionsForTest();

  try {
    const fakeJpg = `data:image/jpeg;base64,${Buffer.from("fake-desk-frame-bytes").toString("base64")}`;
    const res1 = await handleAmbientCameraFrame(
      { imageDataUrl: fakeJpg, via: "pc", trigger: "gaze_dwell", scene: "desk", now: T0 + 10_000 },
      {
        persist: true,
        verifyOwnerFace: async () => ({ verdict: "other", score: 0.11, faceCount: 1, reason: "not_owner" }),
        analyze: async () => ({
          worth: true,
          title: "座位前有人",
          summary: "座位前有人坐在电脑前。",
          text: "",
          uncertainties: [],
          sensitive: false,
          providerLabel: "test",
        }),
      },
    );
    assert.equal(res1.surfaced, true);
    assert.ok(res1.note?.frameRef, "archived desk frame should expose safe frameRef");
    assert.equal(res1.note?.faceCount, 1);

    let savedFaceCalls = 0;
    const strangerOut = await labelAmbientNotePerson(
      { noteId: res1.note!.id, action: "stranger" },
      {
        persist: false,
        saveFace: async () => { savedFaceCalls++; return true; },
      },
    );
    assert.equal(strangerOut.ok, true);
    assert.equal(strangerOut.note?.labeledAs, "stranger");
    assert.match(strangerOut.note?.title || "", /陌生人/);
    assert.equal(savedFaceCalls, 0, "marking stranger must NEVER store biometric face data");

    const createdNames: string[] = [];
    const savedForIds: number[] = [];
    const knownOut = await labelAmbientNotePerson(
      { noteId: res1.note!.id, action: "known", newName: "同班小周" },
      {
        persist: false,
        createPerson: (name) => { createdNames.push(name); return 88; },
        saveFace: async (pid, buf) => {
          savedForIds.push(pid);
          assert.ok(buf.length > 0);
          return true;
        },
      },
    );
    assert.equal(knownOut.ok, true);
    assert.deepEqual(createdNames, ["同班小周"]);
    assert.deepEqual(savedForIds, [88]);
    assert.equal(knownOut.note?.ownerMatch, "known");
    assert.equal(knownOut.note?.labeledAs, "known");
    assert.equal(knownOut.note?.matchedPersonName, "同班小周");

    let enrolledOwnerCalls = 0;
    const ownerOut = await labelAmbientNotePerson(
      { noteId: res1.note!.id, action: "owner" },
      {
        persist: false,
        enrollOwner: async (dataUrl) => {
          enrolledOwnerCalls++;
          assert.match(dataUrl, /^data:image\/jpeg;base64,/);
          return {
            ok: true,
            status: { enrolled: true, sampleCount: 2, updatedAt: T0, knownFaceCount: 1, peopleOptions: [], modelReady: true },
            message: "ok",
          };
        },
      },
    );
    assert.equal(ownerOut.ok, true);
    assert.equal(enrolledOwnerCalls, 1);
    assert.equal(ownerOut.note?.ownerMatch, "owner");
    assert.equal(ownerOut.note?.labeledAs, "owner");

    res1.note!.frameRef = "../../etc/passwd";
    const evilOut = await labelAmbientNotePerson(
      { noteId: res1.note!.id, action: "owner" },
      { persist: false },
    );
    assert.equal(evilOut.ok, false);
  } finally {
    if (prevDir === undefined) delete process.env.PARTITA_DATA_DIR;
    else process.env.PARTITA_DATA_DIR = prevDir;
    _resetCameraAmbientForTest();
    _resetCameraDecisionsForTest();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("💡 暗光抗屏幕反光：有纹理的桌前坐姿被显示器照亮/变暗(+40亮度漂移)绝不误拍，真正举物仍正常触发", () => {
  const seatedDark = new Uint8Array(AMBIENT_GRID_W * AMBIENT_GRID_H);
  for (let y = 0; y < AMBIENT_GRID_H; y++) {
    for (let x = 0; x < AMBIENT_GRID_W; x++) {
      const inPerson = x >= 18 && x < 46 && y >= 6 && y < 34;
      seatedDark[y * AMBIENT_GRID_W + x] = inPerson ? 65 : 25;
    }
  }
  const screenGlare = new Uint8Array(seatedDark.length);
  for (let i = 0; i < seatedDark.length; i++) screenGlare[i] = Math.min(255, seatedDark[i] + 40);

  const holdingObj = new Uint8Array(seatedDark);
  for (let y = 10; y < 27; y++) {
    for (let x = 20; x < 44; x++) holdingObj[y * AMBIENT_GRID_W + x] = 215;
  }

  const tracker = new DeskBackgroundTracker(AMBIENT_GRID_W, AMBIENT_GRID_H);
  const trig = new AmbientVisualTrigger();
  let prev = seatedDark;
  const run = (gray: Uint8Array, now: number) => {
    const deltaFromPrev = computeContrastGrayDelta(prev, gray, { x0: 0, x1: AMBIENT_GRID_W, y0: 0, y1: AMBIENT_GRID_H, w: AMBIENT_GRID_W });
    prev = gray;
    const m = tracker.update(gray, now, deltaFromPrev, AMBIENT_SCENE_TUNING.desk.stillThreshold);
    const v = trig.step({
      now,
      deltaFromPrev,
      deltaFromRef: m.deltaFromBg,
      centerDeltaFromRef: m.centerDeltaFromBg,
      deltaFromLastSnap: m.deltaFromLastSnap,
      centerDeltaFromLastSnap: m.centerDeltaFromLastSnap,
      meanLuma: computeMeanLuma(gray),
      scene: "desk",
    });
    if (v.snap) tracker.noteCaptured(gray);
    return v;
  };

  assert.equal(run(seatedDark, T0).snap, false);
  assert.equal(run(seatedDark, T0 + 1600).snap, true, "开场首拍");
  assert.equal(run(screenGlare, T0 + 16_000).snap, false);
  assert.equal(run(screenGlare, T0 + 20_000).snap, false);
  assert.equal(run(screenGlare, T0 + 35_000).snap, false);
  assert.equal(run(holdingObj, T0 + 40_000).snap, false);
  assert.equal(run(holdingObj, T0 + 41_000).snap, false);
  assert.equal(run(holdingObj, T0 + 42_700).snap, true, "举起独立物品仍正常抓拍");
});

test("🛡 视觉防窥与全链路整合：镜头见非本人→同步全局 roomPresence、屏蔽管理台自看成看视频、近3分钟举物自动进对话背景", async () => {
  const { readRoomPresence } = await import("./perception/roomPresence");
  const { _resetEnvStateForTest, noteSeatPresence } = await import("./devices/envState");
  const { shouldLook } = await import("./observed/screenSeen");
  _resetEnvStateForTest();
  _resetCameraAmbientForTest();
  setPrivacy(false);
  try {
    noteSeatPresence("other", T0, "camera_face", "室友");
    assert.equal(readRoomPresence(T0 + 5_000).othersPresent, true, "镜头前非本人必须拉起全局防窥");
    noteSeatPresence("owner", T0 + 10_000, "camera_face");
    assert.equal(readRoomPresence(T0 + 11_000).othersPresent, false, "切回本人后解除摄像头防窥");

    assert.equal(
      shouldLook(
        { file: "x.jpg", atMs: T0, app: "chrome.exe", title: "Partita 管理台 - Google Chrome", category: "上网", categorySince: T0 - 120_000 },
        new Map(),
        [],
        T0,
      ),
      false,
      "禁止反看自己控制台网页",
    );

    await handleAmbientCameraFrame(
      { imageDataUrl: "data:image/jpeg;base64,AA==", via: "pc", trigger: "gaze_dwell", scene: "desk", now: T0 + 20_000 },
      {
        persist: false,
        verifyOwnerFace: async () => ({ verdict: "owner", faceCount: 1, score: 0.85, reason: "matched_owner" }),
        analyze: async () => ({
          worth: true,
          title: "镜头前物品",
          summary: "手里举着一只白色无线耳机盒",
          text: "",
          uncertainties: [],
          sensitive: false,
          providerLabel: "test",
        }),
      },
    );
    const ctx = ambientCameraContextLine(T0 + 60_000);
    assert.match(ctx, /白色无线耳机盒/, "近 3 分钟有效举物应进入对话短期视觉背景");
    assert.equal(ambientCameraContextLine(T0 + 5 * 60_000), "", "超过 3 分钟自动过期");
  } finally {
    _resetEnvStateForTest();
    _resetCameraAmbientForTest();
  }
});

test("🎥 桌宠常驻摄像头与控制台预览零冲突让权/回收 + 后台强制抓拍路由（2026-12-10）", async () => {
  const { clearPcAmbientPreview, getPcAmbientStatus, requestPcAmbientForceSnap, setCameraAmbientOutputs, setPcAmbientPreview } = await import("./cameraAmbient");
  _resetCameraAmbientForTest();
  setPrivacy(false);
  const broadcasts: Array<{ type: string; payload?: unknown }> = [];
  const petSent: Array<{ type: string; payload?: unknown }> = [];
  const petSock = { readyState: 1, send: (raw: string) => petSent.push(JSON.parse(raw)) } as unknown as import("ws").WebSocket;
  const consoleSock = { readyState: 1, send: () => {} } as unknown as import("ws").WebSocket;

  setCameraAmbientOutputs({
    broadcast: (msg) => broadcasts.push(msg as { type: string; payload?: unknown }),
  });

  try {
    setPcAmbientPreview(petSock, true, "desk", T0, { host: "pet" });
    const st1 = getPcAmbientStatus(T0 + 1000);
    assert.equal(st1.active, true);
    assert.equal(st1.host, "pet");
    assert.equal(st1.consolePreview, false);

    assert.equal(requestPcAmbientForceSnap({ prompt: "桌上是啥", scene: "desk" }), true);
    assert.equal(petSent.length, 1);
    assert.equal(petSent[0].type, "camera_ambient_pull");
    assert.equal((petSent[0].payload as { trigger?: string; cueText?: string }).trigger, "command");
    assert.equal((petSent[0].payload as { cueText?: string }).cueText, "桌上是啥");

    setPcAmbientPreview(consoleSock, false, "desk", T0 + 2000, { host: "console", consolePreview: true });
    assert.ok(
      broadcasts.some((m) => m.type === "desktop_command" && (m.payload as { action?: string; yield?: boolean })?.action === "yield_camera" && (m.payload as { yield?: boolean })?.yield === true),
      "控制台开预览必须先发 yield_camera=true",
    );

    broadcasts.length = 0;
    clearPcAmbientPreview(consoleSock);
    assert.ok(
      broadcasts.some((m) => m.type === "desktop_command" && (m.payload as { action?: string; yield?: boolean })?.action === "yield_camera" && (m.payload as { yield?: boolean })?.yield === false),
      "控制台断连后必须发 yield_camera=false 自动还给桌宠",
    );
  } finally {
    _resetCameraAmbientForTest();
  }
});

test("普通桌前画面即使描述为有人在座也不能唤醒设备，只有确认本人后才能回座", async () => {
  const { _resetEnvStateForTest, getEnvironmentState, noteSeatPresence } = await import("./devices/envState");
  const { evaluateSceneCondition } = await import("./devices/smartScenes");
  setPrivacy(false);
  _resetCameraAmbientForTest();
  _resetEnvStateForTest();
  try {
    noteSeatPresence("empty", T0 - 360_000, "camera_face");
    const frame = (now: number, identified: boolean) => handleAmbientCameraFrame(
      { imageDataUrl: "data:image/jpeg;base64,AA==", via: "pc", trigger: "periodic_check", scene: "desk", now },
      {
        verifyOwnerFace: async () => identified
          ? { verdict: "owner", faceCount: 1, score: 0.9, reason: "owner" }
          : { verdict: "unknown", faceCount: 0, reason: "no_clear_face" },
        analyze: async () => ({
          worth: false, title: "工作台", summary: "座位前有人低头看电脑。", text: "",
          uncertainties: [], sensitive: false, providerLabel: "test",
        }),
      },
    );
    const wake = (at: number) => evaluateSceneCondition(
      { type: "seat_presence", value: "owner_seated" }, getEnvironmentState(at), new Map(),
    );
    await frame(T0, false);
    assert.equal(getEnvironmentState(T0).seat.state, "occupied");
    assert.equal(wake(T0), false);
    await frame(T0 + 600_000, false);
    assert.equal(wake(T0 + 600_000), false);
    await frame(T0 + 610_000, true);
    assert.equal(wake(T0 + 610_000), true);
  } finally {
    _resetEnvStateForTest();
    _resetCameraAmbientForTest();
  }
});

test("⚡ 1Hz 光感突变加速器：平稳光照 0 额外请求，单帧闪变过滤，真实开关灯 ~4 秒翻转后端中位数与偏暗确认", async () => {
  const { AmbientLightShiftDetector } = await import("../shared/cameraAmbientLogic");
  const { _resetEnvStateForTest, getEnvironmentState, noteCameraAmbientLuma } = await import("./devices/envState");
  _resetEnvStateForTest();
  try {
    const det = new AmbientLightShiftDetector();
    noteCameraAmbientLuma(128, T0);
    noteCameraAmbientLuma(128, T0 + 1000);
    noteCameraAmbientLuma(128, T0 + 2000);
    det.noteExternalReport(128, T0 + 2000);
    assert.equal(getEnvironmentState(T0 + 2000).ambientLight.band, "bright");

    for (let s = 3; s <= 8; s++) {
      assert.equal(det.step(126 + (s % 3), T0 + s * 1000).action, "none");
    }

    assert.equal(det.step(42, T0 + 9000).action, "none");
    assert.equal(det.step(127, T0 + 10_000).action, "none");

    assert.equal(det.step(42, T0 + 11_000).action, "none");
    const drop1 = det.step(42, T0 + 12_000);
    assert.equal(drop1.action, "presence_probe", "变暗必须走带人脸核验的 presence_probe 防离座误开灯");
    noteCameraAmbientLuma(42, T0 + 12_000);
    assert.equal(det.step(42, T0 + 13_000).action, "none");
    const drop2 = det.step(42, T0 + 14_000);
    assert.equal(drop2.action, "presence_probe");
    noteCameraAmbientLuma(42, T0 + 14_000);
    const envDim = getEnvironmentState(T0 + 14_000);
    assert.equal(envDim.ambientLight.band, "dim");
    assert.equal(envDim.ambientLight.dimConfirmed, true, "约 4 秒完成 2 帧连拍并翻转偏暗确认");

    assert.equal(det.step(132, T0 + 22_000).action, "none");
    const rise1 = det.step(132, T0 + 23_000);
    assert.equal(rise1.action, "luma_only", "变亮走轻量 luma_only 零人脸开销");
    noteCameraAmbientLuma(132, T0 + 23_000);
    const rise2 = det.step(132, T0 + 25_000);
    assert.equal(rise2.action, "luma_only");
    noteCameraAmbientLuma(132, T0 + 25_000);
    const envBright = getEnvironmentState(T0 + 25_000);
    assert.equal(envBright.ambientLight.band, "bright");
    assert.equal(envBright.ambientLight.dimConfirmed, false);
  } finally {
    _resetEnvStateForTest();
  }
});

test("🖐️ 外部模块（隔空手势）借用摄像头与控制台预览互斥计数：任一占用发 yield=true，全部释放才发 yield=false", async () => {
  const { clearPcAmbientPreview, setCameraAmbientOutputs, setExternalCameraYield, setPcAmbientPreview } = await import("./cameraAmbient");
  setPrivacy(false);
  _resetCameraAmbientForTest();
  const broadcasts: Array<{ type: string; payload: unknown }> = [];
  setCameraAmbientOutputs({ broadcast: (m) => broadcasts.push(m as { type: string; payload: unknown }) });
  const consoleSock = { readyState: 1, send: () => {} } as unknown as import("ws").WebSocket;
  try {
    setExternalCameraYield("air_gesture", true);
    assert.equal(broadcasts.filter((m) => m.type === "desktop_command").length, 1);
    assert.equal((broadcasts[0].payload as { yield?: boolean }).yield, true);

    setPcAmbientPreview(consoleSock, true, "desk", T0, { host: "console", consolePreview: true });
    assert.equal(broadcasts.filter((m) => m.type === "desktop_command").length, 1);

    setExternalCameraYield("air_gesture", false);
    assert.equal(broadcasts.filter((m) => m.type === "desktop_command").length, 1);

    clearPcAmbientPreview(consoleSock);
    const yieldCmds = broadcasts.filter((m) => m.type === "desktop_command");
    assert.equal(yieldCmds.length, 2);
    assert.equal((yieldCmds[1].payload as { yield?: boolean }).yield, false);
  } finally {
    _resetCameraAmbientForTest();
  }
});
