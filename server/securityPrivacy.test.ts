import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isPathInsideDir, safeAvatarLabel } from "./assets/avatarServer";
import { _resetCameraAmbientForTest, handleAmbientCameraFrame, listCameraAmbientNotes, setCameraAmbientOutputs } from "./cameraAmbient";
import { localLinesFromObserved } from "./goals/watchRun";
import { backfillSegments, listSegments } from "./observed/segments";
import { chatEvidence, closeObservedForTest, initObserved, recentChatLines, recordObserved } from "./observed/store";
import { phoneHeardLine } from "./phone/mic";
import { onPrivacyChange, setPrivacy } from "./privacy";
import { proactiveLookAllowed } from "./proactiveLook";
import { webSearch } from "./search";
import { ttsSynthesize, VoiceLockBroken } from "./tts";
import { _setLocalOnnxTtsDisabledForTest, localOnnxTtsAvailable } from "./ttsLocal";

test("🛡 avatarServer 路径安全：拦截 .. / . / 保留目录名 / 兄弟前缀越界", () => {
  assert.equal(safeAvatarLabel(".."), "");
  assert.equal(safeAvatarLabel("."), "");
  assert.equal(safeAvatarLabel("_asset-library"), "");
  assert.equal(safeAvatarLabel("_importing-abc"), "");
  assert.equal(safeAvatarLabel("runtime"), "");
  assert.equal(safeAvatarLabel("foo..bar"), "");
  assert.equal(safeAvatarLabel("   ... "), "");
  assert.equal(safeAvatarLabel("小狐狸-3D"), "小狐狸-3D");
  assert.equal(safeAvatarLabel("my model", { underscores: true }), "my_model");

  const base = path.resolve(os.tmpdir(), "sl-avatars-test");
  assert.equal(isPathInsideDir(base, base), false, "目录本身不算内部文件");
  assert.equal(isPathInsideDir(base, `${base}-backup${path.sep}secret.txt`), false, "兄弟前缀目录必须拦截");
  assert.equal(isPathInsideDir(base, path.join(base, "..", "memory.db")), false, "上级目录必须拦截");
  assert.equal(isPathInsideDir(base, path.join(base, "demo", "model.vrm")), true);
});

test("🔒 local_only 硬隔离：backfillSegments / chatEvidence / recentChatLines / watchRun 绝不透传 localOnly 记录", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-sec-obs-"));
  const dbPath = path.join(dir, "observed.db");
  initObserved(dbPath);
  const now = Date.parse("2026-10-22T15:00:00+08:00");
  try {
    recordObserved({
      channel: "chat",
      points: ["小林：明天记得带项目资料"],
      sourceLabel: "小林",
      doing: "微信私聊",
      fromMs: now - 60_000,
      toMs: now - 50_000,
      groupId: "wx:lin:1",
    });
    recordObserved({
      channel: "chat",
      points: ["小林：测试密钥 TOKEN-ONLY-LOCAL-9999"],
      sourceLabel: "小林",
      doing: "微信私聊",
      fromMs: now - 40_000,
      toMs: now - 30_000,
      groupId: "wx:lin:2",
      localOnly: true,
      skipSecretFilter: true,
    });
    recordObserved({
      channel: "note",
      points: ["私密便签：测试口令 SECRET-NOTE-8888"],
      sourceLabel: "手机便签",
      doing: "手机便签",
      fromMs: now - 20_000,
      toMs: now - 10_000,
      groupId: "note:local:1",
      localOnly: true,
      skipSecretFilter: true,
    });

    assert.equal(backfillSegments(now - 120_000, now + 10_000), 0, "实时已写入时增量补齐不重复写，也不碰 local_only");
    const filled = backfillSegments(now - 120_000, now + 10_000, { forceReplace: true });
    assert.equal(filled, 1, "backfillSegments 只能补入非 local_only 组");
    const segs = listSegments(now - 120_000, now + 10_000);
    assert.equal(segs.length, 1);
    assert.ok(!segs[0].gist.includes("SECRET-NOTE-8888"));
    assert.ok(!segs[0].gist.includes("TOKEN-ONLY-LOCAL-9999"));

    const evs = chatEvidence("小林", now - 120_000, now + 10_000, 20);
    assert.equal(evs.length, 1);
    assert.ok(!evs.some((x) => x.text.includes("TOKEN-ONLY-LOCAL-9999")));

    const recent = recentChatLines("小林", now + 10_000, 20);
    assert.equal(recent.length, 1);
    assert.ok(!recent.some((x) => x.includes("TOKEN-ONLY-LOCAL-9999")));

    const watchHits = localLinesFromObserved(now - 120_000, ["测试", "资料"], 10);
    assert.equal(watchHits.length, 1);
    assert.ok(watchHits[0].text.includes("项目资料"));
    assert.ok(!watchHits.some((x) => x.text.includes("SECRET-NOTE-8888") || x.text.includes("TOKEN-ONLY-LOCAL-9999")));
  } finally {
    closeObservedForTest();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🔒 隐私模式硬闸：禁微软在线 TTS（4b）、禁联网搜索、禁随身听提示词注入、onPrivacyChange 统一广播", async () => {
  const seen: boolean[] = [];
  const off = onPrivacyChange((on) => seen.push(on));
  setPrivacy(false);
  seen.length = 0;
  try {
    setPrivacy(true);
    setPrivacy(true);
    assert.deepEqual(seen, [true]);

    const hadLocalOnnx = localOnnxTtsAvailable();
    _setLocalOnnxTtsDisabledForTest(true);
    try {
      await assert.rejects(
        () => ttsSynthesize("隐私模式下绝不能发往在线语音", "neutral"),
        (e: unknown) => e instanceof VoiceLockBroken,
      );
    } finally {
      _setLocalOnnxTtsDisabledForTest(false);
    }
    if (hadLocalOnnx) {
      const offline = await ttsSynthesize("隐私模式仅允许本机离线语音", "neutral");
      assert.equal(offline.format, "audio/wav", "有本机离线 ONNX 时只能走本机 WAV，绝不跌落在线 msedge-tts");
      assert.ok(offline.dataB64.length > 100);
    }

    assert.deepEqual(await webSearch("测试搜索词", 3), []);

    assert.equal(
      phoneHeardLine("刚才随身听听到了啥", Date.now(), [{ fromMs: Date.now() - 10_000, toMs: Date.now(), doing: "讨论", points: ["旁人：机密内容"] }], []),
      "",
    );
  } finally {
    setPrivacy(false);
    off();
  }
  assert.deepEqual(seen, [true, false]);
});

test("🔒 主动瞥屏策略（决策 4a）：非隐私允许云端瞥屏，隐私模式必须硬拦", () => {
  const base = { privacyAllowsAuto: true, visionEnabled: true, provider: "cloud" as const, localUp: false, watchOn: false, allowCloudAuto: true };
  assert.equal(proactiveLookAllowed(base).ok, true);
  assert.equal(proactiveLookAllowed({ ...base, privacyAllowsAuto: false }).ok, false);
});

test("🔒 环境相机 sensitive=true 帧必须丢弃，不入 recentNotes、不弹气泡、不外推手机、不泄漏敏感标题", async () => {
  setPrivacy(false);
  _resetCameraAmbientForTest();
  let surfacedCount = 0;
  const broadcastPayloads: string[] = [];
  setCameraAmbientOutputs({
    bubble: () => { surfacedCount += 1; },
    broadcast: (msg) => {
      const m = msg as { type?: string };
      broadcastPayloads.push(JSON.stringify(msg));
      if (m?.type !== "camera_decisions") surfacedCount += 1;
    },
  });
  const res = await handleAmbientCameraFrame(
    {
      via: "pc",
      trigger: "slide_flip",
      scene: "classroom",
      imageDataUrl: "data:image/jpeg;base64,/9j/4AAQSkZJRg==",
    },
    {
      analyze: async () => ({
        worth: true,
        title: "银行卡密码界面",
        summary: "屏幕显示银行卡号与密码输入",
        text: "卡号 6222...",
        uncertainties: [],
        sensitive: true,
        providerLabel: "local",
      }),
    },
  );
  assert.equal(res.reason, "sensitive");
  assert.equal(res.surfaced, false);
  assert.equal(listCameraAmbientNotes().length, 0);
  assert.equal(surfacedCount, 0);
  assert.ok(!broadcastPayloads.some((s) => s.includes("银行卡") || s.includes("6222")), "决策审计广播也不能携带敏感标题/卡号");
});
