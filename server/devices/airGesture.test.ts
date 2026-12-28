import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_AIR_RADIAL_SLOTS,
  consumeAirDictationText,
  getBootGesturePrefs,
  isAirDictationMode,
  sanitizeRadialSlots,
  saveBootGesturePrefs,
  setAirDictationMode,
} from "./airGesture";

test("🎙 隔空一键听写状态机：开启后注入文本、口令退出自动关闭、关闭时绝不误注入", () => {
  const injected: string[] = [];
  const fakeInject = (input: { typeText?: string; key?: string }) => {
    if (input.typeText) injected.push(input.typeText);
    return true;
  };

  setAirDictationMode(false);
  assert.equal(isAirDictationMode(), false);
  assert.equal(consumeAirDictationText("这段不应被注入", fakeInject), false);
  assert.deepEqual(injected, []);

  setAirDictationMode(true);
  assert.equal(isAirDictationMode(), true);
  assert.equal(consumeAirDictationText("帮我写一段项目总结", fakeInject), true);
  assert.deepEqual(injected, ["帮我写一段项目总结"]);

  assert.equal(consumeAirDictationText("退出听写", fakeInject), true);
  assert.equal(isAirDictationMode(), false);
  assert.deepEqual(injected, ["帮我写一段项目总结"]);
});

test("🎡 8 槽轮盘自定义校验与持久化：非法输入回退默认，合法 8 槽稳定落盘读取", () => {
  assert.equal(sanitizeRadialSlots(null).length, 8);
  assert.equal(sanitizeRadialSlots([{ key: "copy" }]).length, 8);

  const custom = DEFAULT_AIR_RADIAL_SLOTS.map((s) => ({ ...s }));
  custom[0] = { key: "vol_mute", label: "一键静音", badge: "🔇" };
  custom[7] = { key: "undo", label: "撤销", badge: "↩" };
  const saved = saveBootGesturePrefs({ radialSlots: custom });
  assert.equal(saved.radialSlots[0].key, "vol_mute");
  assert.equal(saved.radialSlots[0].label, "一键静音");
  assert.equal(saved.radialSlots[7].key, "undo");

  const reloaded = getBootGesturePrefs();
  assert.equal(reloaded.radialSlots[0].key, "vol_mute");
  assert.equal(reloaded.radialSlots[7].key, "undo");
});
