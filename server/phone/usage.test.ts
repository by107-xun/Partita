import assert from "node:assert/strict";
import { test } from "node:test";
import { readPhonePresence, SCREEN_FRESH_MS } from "./usage";

test("📱👀 在用手机：屏幕亮着、刚报过 → 人在（person 级），带上 App 名字", () => {
  const now = Date.now();
  const r = readPhonePresence({ screenOn: true, app: "某阅读", at: now - 60_000, appSince: now - 60_000 }, now);
  assert.equal(r?.presence, "active");
  assert.ok(r?.note?.includes("某阅读"));
});

test("📱👀 在用手机：★★ 屏幕灭了 / 好久没报 → 说不知道（null），绝不说他不在", () => {
  const now = Date.now();
  assert.equal(readPhonePresence({ screenOn: false, app: "", at: now - 1000, appSince: 0 }, now), null);
  assert.equal(readPhonePresence({ screenOn: true, app: "x", at: now - SCREEN_FRESH_MS - 1, appSince: 0 }, now), null);
});
