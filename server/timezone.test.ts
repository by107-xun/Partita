import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { TimezoneDeviceEntry } from "../shared/protocol";
import { TEST_TZ } from "./testTz";
import {
  DEVICE_OFFLINE_GRACE_MS,
  appAddDays,
  appCompactDayKey,
  appDayDiff,
  appDayKey,
  appDayKeyToMs,
  appHm,
  appHms,
  appMd,
  appMdHm,
  appParts,
  appStartOfDay,
  appTimeAt,
  applyExternalTimeZone,
  dismissTimezoneAlert,
  getAppTimeZone,
  getTimezoneState,
  initTimezone,
  markDeviceTimezoneOffline,
  reportDeviceTimezone,
  resolveAutoTimezone,
  setTimezoneConfig,
} from "./timezone";

const T0 = Date.parse("2026-11-27T14:30:00.000Z");

function tempCfg(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-tz-"));
  return path.join(dir, "timezone-config.json");
}

test("🌍 自动规则 1：只有电脑时，默认按电脑时区", () => {
  const devs: TimezoneDeviceEntry[] = [
    { id: "pc", kind: "pc", name: "本机电脑", tz: "America/New_York", offsetMin: -300, online: true, updatedAt: T0 },
  ];
  const r = resolveAutoTimezone(devs, T0);
  assert.equal(r.tz, "America/New_York");
  assert.equal(r.decidedBy, "pc_default");
});

test("🌍 自动规则 2：只有手机和电脑时，按手机时区算", () => {
  const devs: TimezoneDeviceEntry[] = [
    { id: "pc", kind: "pc", name: "本机电脑", tz: "America/New_York", offsetMin: -300, online: true, updatedAt: T0 },
    { id: "p1", kind: "phone", name: "我的手机", tz: "Asia/Shanghai", offsetMin: 480, online: true, updatedAt: T0 },
  ];
  const r = resolveAutoTimezone(devs, T0);
  assert.equal(r.tz, "Asia/Shanghai");
  assert.equal(r.decidedBy, "phone_pair");
});

test("🌍 自动规则 3：多台接入设备按多数算（电脑 EST + 手机北京 + 手表北京 → 北京 2/3）", () => {
  const devs: TimezoneDeviceEntry[] = [
    { id: "pc", kind: "pc", name: "本机电脑", tz: "America/New_York", offsetMin: -300, online: true, updatedAt: T0 },
    { id: "p1", kind: "phone", name: "我的手机", tz: "Asia/Shanghai", offsetMin: 480, online: true, updatedAt: T0 },
    { id: "w1", kind: "watch", name: "Demo Watch", tz: "Asia/Shanghai", offsetMin: 480, online: true, updatedAt: T0 },
  ];
  const r = resolveAutoTimezone(devs, T0);
  assert.equal(r.tz, "Asia/Shanghai");
  assert.equal(r.decidedBy, "majority");
  assert.match(r.reason, /2\/3/);
});

test("🌍 自动规则 4：多台接入设备多数胜过单台手机（电脑北京 + 手表北京 + 手机东京 → 北京 2/3）", () => {
  const devs: TimezoneDeviceEntry[] = [
    { id: "pc", kind: "pc", name: "本机电脑", tz: "Asia/Shanghai", offsetMin: 480, online: true, updatedAt: T0 },
    { id: "p1", kind: "phone", name: "我的手机", tz: "Asia/Tokyo", offsetMin: 540, online: true, updatedAt: T0 },
    { id: "w1", kind: "watch", name: "Demo Watch", tz: "Asia/Shanghai", offsetMin: 480, online: true, updatedAt: T0 },
  ];
  const r = resolveAutoTimezone(devs, T0);
  assert.equal(r.tz, "Asia/Shanghai");
  assert.equal(r.decidedBy, "majority");
});

test("🌍 自动规则 5：票数持平时优先手机 > 手表 > 电脑；超时离线设备不计入投票", () => {
  const tieWithPhone: TimezoneDeviceEntry[] = [
    { id: "pc", kind: "pc", name: "本机电脑", tz: "America/New_York", offsetMin: -300, online: true, updatedAt: T0 },
    { id: "w2", kind: "watch", name: "旧手表", tz: "America/New_York", offsetMin: -300, online: true, updatedAt: T0 },
    { id: "p1", kind: "phone", name: "我的手机", tz: "Asia/Tokyo", offsetMin: 540, online: true, updatedAt: T0 },
    { id: "w1", kind: "watch", name: "新手表", tz: "Asia/Tokyo", offsetMin: 540, online: true, updatedAt: T0 },
  ];
  assert.equal(resolveAutoTimezone(tieWithPhone, T0).tz, "Asia/Tokyo");
  assert.equal(resolveAutoTimezone(tieWithPhone, T0).decidedBy, "tie_break");

  const stalePhone: TimezoneDeviceEntry[] = [
    { id: "pc", kind: "pc", name: "本机电脑", tz: "America/New_York", offsetMin: -300, online: true, updatedAt: T0 },
    { id: "p1", kind: "phone", name: "我的手机", tz: "Asia/Shanghai", offsetMin: 480, online: false, updatedAt: T0 - DEVICE_OFFLINE_GRACE_MS - 10_000 },
  ];
  assert.equal(resolveAutoTimezone(stalePhone, T0).tz, "America/New_York");
});

test("🔒 用户手动锁定：不受设备投票左右；仅在设备时区真正变化时弹出提醒，可忽略或一键切换", () => {
  const cfg = tempCfg();
  const s0 = initTimezone({ configPath: cfg, hostTz: "America/New_York", hostOffsetMin: -300, now: T0 });
  assert.equal(s0.mode, "auto");
  assert.equal(s0.effectiveTz, "America/New_York");

  const r1 = reportDeviceTimezone({ id: "phone1", kind: "phone", name: "vivo", tz: "Asia/Shanghai", tzOffsetMin: 480 }, T0 + 1000);
  assert.equal(r1.changed, true);
  assert.equal(r1.view.effectiveTz, "Asia/Shanghai");
  assert.equal(r1.view.changeAlert, null);

  const sLocked = setTimezoneConfig({ mode: "manual", tz: "Asia/Shanghai" }, T0 + 2000);
  assert.equal(sLocked.mode, "manual");
  assert.equal(sLocked.effectiveTz, "Asia/Shanghai");
  assert.equal(sLocked.changeAlert, null);

  markDeviceTimezoneOffline("phone1", T0 + 3000, true);
  assert.equal(getAppTimeZone(), "Asia/Shanghai");

  const rTravel = reportDeviceTimezone({ id: "phone1", kind: "phone", name: "vivo", tz: "Asia/Tokyo", tzOffsetMin: 540 }, T0 + 4000);
  assert.equal(rTravel.changed, false);
  assert.equal(rTravel.alertCreated, true);
  assert.equal(rTravel.view.effectiveTz, "Asia/Shanghai");
  assert.ok(rTravel.view.changeAlert);
  assert.equal(rTravel.view.changeAlert!.fromTz, "Asia/Shanghai");
  assert.equal(rTravel.view.changeAlert!.toTz, "Asia/Tokyo");
  assert.match(rTravel.view.changeAlert!.message, /vivo/);

  const sDismissed = dismissTimezoneAlert(rTravel.view.changeAlert!.id, T0 + 5000);
  assert.equal(sDismissed.changeAlert, null);
  assert.equal(getTimezoneState().effectiveTz, "Asia/Shanghai");

  const sReboot = initTimezone({ configPath: cfg, hostTz: "Europe/London", hostOffsetMin: 0, now: T0 + 6000 });
  assert.equal(sReboot.mode, "manual");
  assert.equal(sReboot.effectiveTz, "Asia/Shanghai");
  assert.ok(sReboot.changeAlert);
  assert.equal(sReboot.changeAlert!.deviceKind, "pc");
  assert.equal(sReboot.changeAlert!.fromTz, "America/New_York");
  assert.equal(sReboot.changeAlert!.toTz, "Europe/London");

  const sAuto = setTimezoneConfig({ mode: "auto" }, T0 + 7000);
  assert.equal(sAuto.mode, "auto");
  assert.equal(sAuto.changeAlert, null);
  assert.equal(sAuto.effectiveTz, "Europe/London");
});

test("📱 手机 / 手表都没连着：沿用它们上次报的时区，不退回电脑的美东；电脑时区这次启动改过才按电脑", () => {
  const pcOnly: TimezoneDeviceEntry[] = [
    { id: "pc", kind: "pc", name: "本机电脑", tz: "America/New_York", offsetMin: -300, online: true, updatedAt: T0 },
  ];
  const r = resolveAutoTimezone(pcOnly, T0, { tz: "Asia/Shanghai", kind: "watch" });
  assert.equal(r.tz, "Asia/Shanghai");
  assert.equal(r.decidedBy, "last_mobile");
  assert.match(r.reason, /手表/);
  assert.equal(resolveAutoTimezone(pcOnly, T0, { tz: "Not/AZone", kind: "phone" }).decidedBy, "pc_default", "坏值不用");

  const cfg = tempCfg();
  initTimezone({ configPath: cfg, hostTz: "America/New_York", hostOffsetMin: -300, now: T0 });
  reportDeviceTimezone({ id: "phone1", kind: "phone", name: "vivo", tz: "Asia/Shanghai", tzOffsetMin: 480 }, T0 + 1000);
  const reboot = initTimezone({ configPath: cfg, hostTz: "America/New_York", hostOffsetMin: -300, now: T0 + 60_000 });
  assert.equal(reboot.effectiveTz, "Asia/Shanghai");
  assert.match(reboot.reason, /沿用上次手机/);

  const legacy = tempCfg();
  fs.writeFileSync(legacy, JSON.stringify({ mode: "auto", manualTz: "", knownDeviceTzs: { pc: "America/New_York", p1: "Asia/Shanghai", w1: "Asia/Shanghai" } }));
  assert.equal(initTimezone({ configPath: legacy, hostTz: "America/New_York", hostOffsetMin: -300, now: T0 }).effectiveTz, "Asia/Shanghai");

  const moved = initTimezone({ configPath: cfg, hostTz: "Europe/London", hostOffsetMin: 0, now: T0 + 120_000 });
  assert.equal(moved.effectiveTz, "Europe/London");
  assert.equal(JSON.parse(fs.readFileSync(cfg, "utf8")).lastMobile, undefined);
});

const SH = "Asia/Shanghai";
const NY = "America/New_York";

test("🕰 appParts / 各种格式：同一时刻在北京和美东各算各的（跨午夜）", () => {
  const t = Date.parse("2026-11-28T05:35:07.000Z");
  assert.deepEqual(appParts(t, SH), { year: 2026, month: 11, day: 28, hour: 13, minute: 35, second: 7, weekday: 6 });
  assert.deepEqual(appParts(t, NY), { year: 2026, month: 11, day: 28, hour: 0, minute: 35, second: 7, weekday: 6 });
  assert.equal(appDayKey(t, SH), "2026-11-28");
  assert.equal(appCompactDayKey(t, SH), "20261128");
  assert.equal(appHm(t, SH), "13:35");
  assert.equal(appHms(t, NY), "00:35:07");
  assert.equal(appMd(t, SH), "11月28日");
  assert.equal(appMdHm(t, NY), "11月28日 00:35");
  const t2 = Date.parse("2026-11-28T04:59:00.000Z");
  assert.equal(appDayKey(t2, NY), "2026-11-27");
  assert.equal(appDayKey(t2, SH), "2026-11-28");
});

test("🕰 appStartOfDay / appTimeAt / appDayKeyToMs：自然日零点不靠固定偏移", () => {
  const t = Date.parse("2026-11-28T05:35:00.000Z");
  assert.equal(new Date(appStartOfDay(t, SH)).toISOString(), "2026-11-27T16:00:00.000Z");
  assert.equal(new Date(appStartOfDay(t, NY)).toISOString(), "2026-11-28T05:00:00.000Z");
  assert.equal(new Date(appTimeAt(t, 0, 30, SH)).toISOString(), "2026-11-27T16:30:00.000Z");
  assert.equal(new Date(appTimeAt(t, 25, 0, SH)).toISOString(), "2026-11-28T17:00:00.000Z", "25 点顺延到明天 1 点");
  assert.equal(new Date(appTimeAt(t, -1, 0, SH)).toISOString(), "2026-11-27T15:00:00.000Z", "-1 点倒推到昨天 23 点");
  assert.equal(new Date(appDayKeyToMs("2026-11-28", SH)).toISOString(), "2026-11-27T16:00:00.000Z");
  assert.ok(Number.isNaN(appDayKeyToMs("11/28", SH)));
});

test("🕰 夏令时：美东 EDT(-4) / EST(-5)，春跳秋退那天零点和 23 小时 / 25 小时都对", () => {
  const summer = Date.parse("2026-07-15T18:00:00.000Z");
  assert.equal(appHm(summer, NY), "14:00");
  assert.equal(new Date(appStartOfDay(summer, NY)).toISOString(), "2026-07-15T04:00:00.000Z");
  const springDay = Date.parse("2026-03-08T17:00:00.000Z");
  const s0 = appStartOfDay(springDay, NY);
  assert.equal(new Date(s0).toISOString(), "2026-03-08T05:00:00.000Z");
  assert.equal(appAddDays(springDay, 1, NY) - s0, 23 * 3_600_000);
  assert.equal(new Date(appTimeAt(springDay, 12, 0, NY)).toISOString(), "2026-03-08T16:00:00.000Z");
  const fallDay = Date.parse("2026-11-01T17:00:00.000Z");
  const f0 = appStartOfDay(fallDay, NY);
  assert.equal(new Date(f0).toISOString(), "2026-11-01T04:00:00.000Z");
  assert.equal(appAddDays(fallDay, 1, NY) - f0, 25 * 3_600_000);
  assert.equal(new Date(appTimeAt(fallDay, 12, 0, NY)).toISOString(), "2026-11-01T17:00:00.000Z");
});

test("🕰 appDayDiff：按生效时区的自然日算，不按 24 小时算", () => {
  const a = Date.parse("2026-11-27T16:05:00.000Z");
  const b = Date.parse("2026-11-27T15:55:00.000Z");
  assert.equal(appDayDiff(a, b, SH), 1);
  assert.equal(appDayDiff(a, b, NY), 0);
  assert.equal(appDayDiff(b, a, SH), -1);
  assert.equal(appDayDiff(Date.parse("2026-11-01T23:00:00.000Z"), Date.parse("2026-10-31T23:00:00.000Z"), NY), 1, "跨秋退那天");
});

test("🕰 不传 tz 时跟着生效时区走；applyExternalTimeZone 切换后立刻生效", () => {
  const t = Date.parse("2026-11-28T05:35:00.000Z");
  applyExternalTimeZone(NY, "测试", t);
  assert.equal(getAppTimeZone(), NY);
  assert.equal(appHm(t), "00:35");
  assert.equal(process.env.TZ, NY);
  applyExternalTimeZone(SH, "测试", t);
  assert.equal(appHm(t), "13:35");
  assert.equal(applyExternalTimeZone("Not/AZone", "坏值", t), false);
  assert.equal(getAppTimeZone(), SH);
});

test("🧹 还原测试进程时区", () => {
  applyExternalTimeZone(TEST_TZ, "测试还原");
  assert.equal(process.env.TZ, TEST_TZ);
});

const TZ_GUARD_RULES: { name: string; re: RegExp }[] = [
  { name: "写死 Asia/Shanghai 时区", re: /timeZone:\s*["']Asia\/Shanghai["']/ },
  { name: "+8 小时推北京时间", re: /\+\s*8\s*\*\s*(?:3_?600_?000|HOUR(?:_MS)?)\b/ },
  { name: "写死 +08:00 偏移", re: /\+08:00/ },
  { name: "裸 setHours / setDate", re: /\.set(?:Hours|Date)\(/ },
  { name: "裸本地 getHours/getDate/…", re: /\.get(?:Hours|Minutes|Date|Month|FullYear|Day)\(\)/ },
  { name: "UTC 日期当自然日", re: /toISOString\(\)\.slice\(0,\s*10\)/ },
];
const TZ_GUARD_SKIP = [
  /\.test\.ts$/, /-test\.ts$/, /[\\/]evalset[\\/]/, /[\\/]review[\\/]/,
  /[\\/]timezone\.ts$/, /[\\/]env\.ts$/, /[\\/]testTz\.ts$/, /[\\/]cnHolidays\.ts$/,
];

function listServerTs(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === "models" || e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) listServerTs(p, out);
    else if (e.name.endsWith(".ts")) out.push(p);
  }
  return out;
}

test("🛡 静态守卫：server/ 非测试代码不许写死时区、+8 小时、+08:00、裸本地 Date 方法", () => {
  const root = path.dirname(fileURLToPath(import.meta.url));
  const bad: string[] = [];
  for (const file of listServerTs(root)) {
    if (TZ_GUARD_SKIP.some((r) => r.test(file))) continue;
    const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
    lines.forEach((line, i) => {
      const t = line.trim();
      if (t.startsWith("//") || t.startsWith("*") || t.startsWith("/*")) return;
      const near = lines.slice(Math.max(0, i - 2), i + 1).join("\n");
      if (/tz-ok:/.test(near)) return;
      for (const r of TZ_GUARD_RULES) {
        if (r.re.test(line)) bad.push(`${path.relative(root, file)}:${i + 1} [${r.name}] ${t.slice(0, 100)}`);
      }
    });
  }
  assert.deepEqual(bad, [], `用 server/timezone.ts 的 appParts / appDayKey / appHm / appStartOfDay / appTimeAt / appAtDayKey 等，别自己算：\n${bad.join("\n")}`);
});
