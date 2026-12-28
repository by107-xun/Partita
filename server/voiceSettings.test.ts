import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { DesktopCommandPayload } from "../shared/protocol";
import { _setMetaFileForTest, setMetaSettings } from "./goals/metaAutonomy";
import { executeVoiceControlIntent, parseVoiceControlIntent, type VoiceControlDeps } from "./voiceSettings";

function makeDeps(overrides: Partial<VoiceControlDeps> = {}) {
  const calls: string[] = [];
  const cmds: DesktopCommandPayload[] = [];
  const deps: VoiceControlDeps = {
    isOwnerConfirmed: true,
    privacyOn: false,
    othersPresent: false,
    inMeetingOrClass: false,
    setPrivacy: (on) => calls.push(`privacy:${on}`),
    setBanterMode: (m) => calls.push(`banter:${m}`),
    setCameraAuto: (on) => calls.push(`camera:${on}`),
    setAmbientCamera: (on) => calls.push(`ambient_camera:${on}`),
    setAirGesture: (on, mode) => {
      calls.push(`air_gesture:${on}:${mode ?? ""}`);
      return { ok: true, detail: on ? `已开启隔空手势(${mode ?? "full"})` : "已关闭隔空手势" };
    },
    setMetaEnabled: (on) => { setMetaSettings({ enabled: on }); calls.push(`meta:${on}`); },
    calmMetaAndRestore: async (o) => { calls.push(`restore:${o.restoreLight}:${o.restorePosition}`); return "已收敛并恢复灯光和原位"; },
    clearMetaPosFlag: () => calls.push("clear_meta_pos"),
    sendDesktopCommand: (c) => cmds.push(c),
    ...overrides,
  };
  return { deps, calls, cmds };
}

test("🎛 语音控制设置解析：覆盖隐私模式、打开控制台指定页、窗口移动缩放、Meta 开关与止损，且不误伤聊别人", () => {
  assert.deepEqual(parseVoiceControlIntent("开启隐私模式"), { kind: "privacy", on: true, safety: true, label: "开启隐私模式" });
  assert.deepEqual(parseVoiceControlIntent("关闭隐私模式"), { kind: "privacy", on: false, safety: true, label: "关闭隐私模式" });
  assert.deepEqual(parseVoiceControlIntent("打开控制台智能家居页"), { kind: "open_admin", tab: "smarthome", safety: true, label: "打开控制台·智能家居页" });
  assert.deepEqual(parseVoiceControlIntent("打开控制台"), { kind: "open_admin", tab: undefined, safety: true, label: "打开控制台" });
  assert.deepEqual(parseVoiceControlIntent("移到屏幕右下角"), { kind: "move_anchor", anchor: "bottom_right", safety: false, label: "移到屏幕右下角" });
  assert.equal(parseVoiceControlIntent("往左挪一点")?.kind, "move_delta");
  assert.equal(parseVoiceControlIntent("窗口调大一点")?.kind, "resize");
  assert.equal(parseVoiceControlIntent("回到原位")?.kind, "restore_position");
  assert.equal(parseVoiceControlIntent("别闹了")?.kind, "meta_calm_restore");
  assert.equal(parseVoiceControlIntent("恢复刚才的灯光")?.kind, "meta_calm_restore");
  assert.equal(parseVoiceControlIntent("开启meta模式")?.kind, "meta_toggle");
  assert.deepEqual(parseVoiceControlIntent("开启常驻视觉"), { kind: "ambient_camera", on: true, safety: false, label: "开启常驻桌前视觉" });
  assert.deepEqual(parseVoiceControlIntent("关闭桌前视觉"), { kind: "ambient_camera", on: false, safety: true, label: "关闭常驻桌前视觉" });
  assert.deepEqual(parseVoiceControlIntent("开启隔空手势"), { kind: "air_gesture", on: true, mode: "full", safety: false, label: "开启隔空手势操控电脑" });
  assert.deepEqual(parseVoiceControlIntent("打开隔空鼠标模式"), { kind: "air_gesture", on: true, mode: "full", safety: false, label: "开启隔空手势操控电脑" });
  assert.deepEqual(parseVoiceControlIntent("只开手势预览"), { kind: "air_gesture", on: true, mode: "hud", safety: false, label: "开启隔空手势预览（不动鼠标）" });
  assert.deepEqual(parseVoiceControlIntent("关闭隔空手势"), { kind: "air_gesture", on: false, safety: true, label: "关闭隔空手势操控" });
  assert.deepEqual(parseVoiceControlIntent("别用手势了"), { kind: "air_gesture", on: false, safety: true, label: "关闭隔空手势操控" });
  assert.equal(parseVoiceControlIntent("开启桌面标注")?.kind, "desktop_guide");
  assert.equal((parseVoiceControlIntent("继续让桌宠标注") as any)?.action, "resume");
  assert.equal((parseVoiceControlIntent("暂停桌面标注") as any)?.action, "pause");
  assert.equal((parseVoiceControlIntent("退出桌面标注") as any)?.action, "stop");
  assert.equal(parseVoiceControlIntent("退出桌面标注")?.safety, true, "退出桌面标注属安全止损，0 拒绝");
  assert.equal(parseVoiceControlIntent("今天微信隐私模式怎么开"), null, "聊别的软件设置不误触");
  assert.equal(
    parseVoiceControlIntent("副屏的全部页面的话在我没有打开控制台的时候显示，如果我离开了桌面或者打开了控制台就进入熄屏模式"),
    null,
    "含打开控制台的条件场景句绝不误抢答弹浏览器",
  );
});

test("🛡 语音控制安全闸：非主人本人一律拦截；Meta 开启时轻命令最多拒绝 2 次，第 3 次强制不情愿照办；隐私/止损永远 0 拒绝", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-vset-"));
  _setMetaFileForTest(path.join(dir, "meta.json"));
  try {
    const unauth = makeDeps({ isOwnerConfirmed: false });
    const rUnauth = await executeVoiceControlIntent(parseVoiceControlIntent("关闭隐私模式")!, unauth.deps);
    assert.equal(rUnauth.refused, true);
    assert.equal(unauth.calls.length, 0);

    setMetaSettings({ enabled: true, allowBoundedRefusal: true, intensity: "standard" });
    const { deps, cmds, calls } = makeDeps({ rng: () => 0.01 });

    const rPriv = await executeVoiceControlIntent(parseVoiceControlIntent("开启隐私模式")!, deps);
    assert.equal(rPriv.refused, undefined);
    assert.deepEqual(calls, ["privacy:true"]);

    const rStopGesture = await executeVoiceControlIntent(parseVoiceControlIntent("关闭隔空手势")!, deps);
    assert.equal(rStopGesture.refused, undefined);
    assert.equal(calls.at(-1), "air_gesture:false:");

    const moveIntent = parseVoiceControlIntent("移到左上角")!;
    const r1 = await executeVoiceControlIntent(moveIntent, deps);
    assert.equal(r1.refused, true);
    assert.equal(cmds.length, 0);
    assert.match(r1.systemNote, /第 1 次拒绝/);

    const r2 = await executeVoiceControlIntent(moveIntent, deps);
    assert.equal(r2.refused, true);
    assert.equal(cmds.length, 0);
    assert.match(r2.systemNote, /第 2 次拒绝/);

    const r3 = await executeVoiceControlIntent(moveIntent, deps);
    assert.equal(r3.refused, undefined, "第 3 次必须强制放行执行");
    assert.equal(cmds.length, 1);
    assert.deepEqual(cmds[0], { action: "move_anchor", anchor: "top_left" });
    assert.match(r3.systemNote, /不情愿/);
  } finally {
    _setMetaFileForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
