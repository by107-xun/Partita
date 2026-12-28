import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { cloudDeviceKind } from "../edge/startEdge";
import { _setPhoneFile, pairNewPhone } from "../phone/pairing";
import { resolveCloudTimezone } from "./tz";

const T = Date.parse("2026-11-28T05:30:00.000Z");
const base = { pcTz: "", pcMode: "auto" as const, pcOnline: false, devices: [], defaultTz: "Asia/Shanghai", now: T };

test("🌍☁️ 云端时区：电脑在线按电脑同步的；电脑手动锁定离线也照锁", () => {
  const phones = [{ id: "p1", name: "手机", kind: "phone" as const, tz: "Asia/Tokyo" }];
  assert.equal(resolveCloudTimezone({ ...base, pcTz: "America/New_York", pcOnline: true, devices: phones }).tz, "America/New_York");
  assert.equal(resolveCloudTimezone({ ...base, pcTz: "Asia/Shanghai", pcMode: "manual", devices: phones }).tz, "Asia/Shanghai");
});

test("🌍☁️ 云端时区：电脑离线自动模式 → 在线手机说了算；手机+手表同区压过电脑上次的", () => {
  const phone = { id: "p1", name: "手机", kind: "phone" as const, tz: "Asia/Tokyo" };
  const watch = { id: "w1", name: "手表", kind: "watch" as const, tz: "Asia/Tokyo" };
  assert.equal(resolveCloudTimezone({ ...base, pcTz: "Asia/Shanghai", devices: [phone] }).tz, "Asia/Tokyo");
  assert.equal(resolveCloudTimezone({ ...base, pcTz: "Asia/Shanghai", devices: [phone, watch] }).tz, "Asia/Tokyo");
  assert.equal(resolveCloudTimezone({ ...base, pcTz: "Asia/Shanghai", devices: [{ ...phone, tz: "" }] }).tz, "Asia/Shanghai", "设备没报时区：沿用电脑上次的");
  assert.equal(resolveCloudTimezone({ ...base, devices: [] }).tz, "Asia/Shanghai", "什么都没有：默认");
  assert.equal(resolveCloudTimezone({ ...base, defaultTz: "Bad/Zone" }).tz, "Asia/Shanghai");
});

test("⌚ 经云端来的设备：云端说 watch 就是手表；没说 / 说 phone 时按本机配对表认手表", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "sl-cdk-"));
  _setPhoneFile(path.join(d, "phone.json"));
  try {
    const { phone: w } = pairNewPhone("手表", T, "watch");
    const { phone: p } = pairNewPhone("手机", T, "phone");
    assert.equal(cloudDeviceKind(w.id, undefined), "watch", "老版云端不带 deviceKind");
    assert.equal(cloudDeviceKind(w.id, "phone"), "watch", "老版云端缺省报成 phone");
    assert.equal(cloudDeviceKind(p.id, undefined), "phone");
    assert.equal(cloudDeviceKind("unknown", "watch"), "watch");
    assert.equal(cloudDeviceKind("unknown", undefined), "phone");
  } finally {
    _setPhoneFile(null);
    fs.rmSync(d, { recursive: true, force: true });
  }
});
