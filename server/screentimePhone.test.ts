import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanPhoneDay } from "./screentime";

test("📱 手机各 App 用时：日期要像样、秒数不离谱、没名字的用包名", () => {
  const d = cleanPhoneDay({ day: "2026-10-25", apps: [
    { pkg: "com.example.video", name: "某视频", sec: 3600 },
    { pkg: "com.example.chat", sec: 120.6 },
    { pkg: "com.example.bad", name: "坏数", sec: 90_000 },
    { pkg: "", name: "没包名", sec: 10 },
    { pkg: "com.example.zero", name: "零", sec: 0 },
  ] });
  assert.deepEqual(d?.apps, [
    { pkg: "com.example.video", name: "某视频", sec: 3600 },
    { pkg: "com.example.chat", name: "com.example.chat", sec: 121 },
  ]);
  assert.equal(cleanPhoneDay({ day: "10-25", apps: [] }), null);
  assert.equal(cleanPhoneDay({ day: "2026-10-25" }), null);
  assert.equal(cleanPhoneDay(null), null);
});
