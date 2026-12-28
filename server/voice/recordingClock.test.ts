import assert from "node:assert/strict";
import { test } from "node:test";
import { atOffset, clockFromName } from "./recordingClock";

const at = (s: string) => clockFromName(s)?.at ?? 0;
const bj = (ms: number) => new Date(ms).toLocaleString("sv-SE", { timeZone: "Asia/Shanghai" });

test("★★★ 讯飞那种中文日期认得出", () => {
  assert.equal(bj(at("项目例会_2026年09月18日11时18分08秒.txt")), "2026-09-18 11:18:08");
});

test("常见的几种写法", () => {
  assert.equal(bj(at("rec 2026-09-18 11-18-08.m4a")), "2026-09-18 11:18:08");
  assert.equal(bj(at("20260918_111808.wav")), "2026-09-18 11:18:08");
  assert.equal(bj(at("会议 2026-09-18.wav")), "2026-09-18 00:00:00", "只有日子就从零点算");
});

test("★★ 认不出就是认不出 —— 猜错一个日期，整段录音的时间轴全偏", () => {
  assert.equal(clockFromName("新录音(2).wav"), null);
  assert.equal(clockFromName("零散办事相关对话记录.m4a"), null);
  assert.equal(clockFromName("录音1118.wav"), null, "★ 光有 1118 不认 —— 那可能是编号不是日期");
});

test("★ 年月日不像样的数字串不认", () => {
  assert.equal(clockFromName("id_99991338_x.wav"), null);
  assert.equal(clockFromName("track_12345678.wav"), null);
});

test("录音里第 N 秒 → 真实几点", () => {
  const clock = { startedAt: Date.parse("2026-09-18T03:18:08.000Z"), basis: "filename" as const, note: "" };
  assert.equal(bj(atOffset(clock, 0)), "2026-09-18 11:18:08");
  assert.equal(bj(atOffset(clock, 3600)), "2026-09-18 12:18:08");
});
