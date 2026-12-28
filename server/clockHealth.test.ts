import assert from "node:assert/strict";
import { test } from "node:test";
import { buildClockHealth, formatUtcOffset, probeUtcDriftSec } from "./clockHealth";
import {
  appDate,
  appDateTime,
  appDayDiff,
  appDayKey,
  appHm,
  appHms,
  appHour,
  appLocalInputToIso,
  appMd,
  appMdHm,
  appMdHmCn,
  appMmDd,
  appMmDdHm,
  appYmdCn,
  appYmCn,
  getAppTimeZone,
  setAppTimeZone,
} from "../src/utils/time";

test("🕰️ formatUtcOffset 格式化东西区偏移", () => {
  assert.equal(formatUtcOffset(480), "UTC+08:00");
  assert.equal(formatUtcOffset(-300), "UTC-05:00");
  assert.equal(formatUtcOffset(0), "UTC+00:00");
  assert.equal(formatUtcOffset(330), "UTC+05:30");
});

test("🕰️ buildClockHealth：正常时区与微小误差报 ok", () => {
  const h = buildClockHealth({
    appTz: "Asia/Shanghai",
    appOffsetMin: 480,
    hostTz: "Asia/Shanghai",
    hostOffsetMin: 480,
    utcDriftSec: 2,
    netSource: "baidu.com",
    checkedAt: "2026-11-27T14:30:00.000Z",
  });
  assert.equal(h.status, "ok");
  assert.equal(h.tzMismatch, false);
  assert.equal(h.utcDriftSec, 2);
  assert.match(h.note, /正常/);
});

test("🕰️ buildClockHealth：宿主机在美东 EST（UTC-5）而当前生效时区为北京时，报 tz_mismatch 并指明差 13 小时", () => {
  const h = buildClockHealth({
    appTz: "Asia/Shanghai",
    appOffsetMin: 480,
    hostTz: "America/New_York",
    hostOffsetMin: -300,
    utcDriftSec: 3,
    netSource: "baidu.com",
  });
  assert.equal(h.status, "tz_mismatch");
  assert.equal(h.tzMismatch, true);
  assert.match(h.note, /UTC-05:00/);
  assert.match(h.note, /13 小时/);
  assert.match(h.note, /Asia\/Shanghai/);
});

test("🕰️ buildClockHealth：本机 UTC 漂移超 30 秒优先报 clock_drift", () => {
  const h = buildClockHealth({
    appTz: "Asia/Shanghai",
    appOffsetMin: 480,
    hostTz: "America/New_York",
    hostOffsetMin: -300,
    utcDriftSec: -185,
  });
  assert.equal(h.status, "clock_drift");
  assert.match(h.note, /慢约 3 分钟/);
});

test("🕰️ probeUtcDriftSec：通过 HTTP Date 头准确测算本机 UTC 偏差并支持失败回退", async () => {
  let calls = 0;
  const fakeFetch = async (url: string) => {
    calls++;
    if (url.includes("baidu")) throw new Error("timeout");
    return {
      headers: {
        get(name: string) {
          return name.toLowerCase() === "date" ? "Fri, 27 Nov 2026 14:30:00 GMT" : null;
        },
      },
    };
  };
  const baseMs = Date.parse("2026-11-27T14:30:00.000Z") + 500;
  const res = await probeUtcDriftSec(
    fakeFetch,
    [
      { label: "baidu.com", url: "https://www.baidu.com/" },
      { label: "cloudflare.com", url: "https://www.cloudflare.com/" },
    ],
    () => baseMs - 120_000,
  );
  assert.equal(calls, 2);
  assert.deepEqual(res, { driftSec: -120, source: "cloudflare.com" });
});

test("🌏 前端 src/utils/time.ts 支持动态切换生效时区（含夏令时 datetime-local 解析）", () => {
  const iso = "2026-11-27T16:30:45.000Z";

  setAppTimeZone("Asia/Shanghai");
  assert.equal(getAppTimeZone(), "Asia/Shanghai");
  assert.equal(appDayKey(iso), "2026-11-28");
  assert.equal(appHour(iso), 0);
  assert.equal(appHm(iso), "00:30");
  assert.equal(appHms(iso), "00:30:45");
  assert.equal(appDate(iso), "2026/11/28");
  assert.equal(appMd(iso), "11/28");
  assert.equal(appMmDd(iso), "11-28");
  assert.equal(appMdHm(iso), "11/28 00:30");
  assert.equal(appMmDdHm(iso), "11-28 00:30");
  assert.equal(appMdHmCn(iso), "11月28日 00:30");
  assert.equal(appDateTime(iso), "2026-11-28 00:30:45");
  assert.equal(appYmdCn(iso), "2026年11月28日");
  assert.equal(appYmCn(iso), "2026 年 11 月");

  const beforeMid = "2026-11-27T15:55:00.000Z";
  const afterMid = "2026-11-27T16:05:00.000Z";
  assert.equal(appDayDiff(beforeMid, afterMid), 1);
  assert.equal(appDayDiff(afterMid, afterMid), 0);
  assert.equal(appLocalInputToIso("2026-11-28T14:00"), "2026-11-28T06:00:00.000Z");

  setAppTimeZone("America/New_York");
  assert.equal(getAppTimeZone(), "America/New_York");
  assert.equal(appDayKey(iso), "2026-11-27");
  assert.equal(appHour(iso), 11);
  assert.equal(appHm(iso), "11:30");
  assert.equal(appDayDiff(beforeMid, afterMid), 0);
  assert.equal(appLocalInputToIso("2026-11-28T14:00"), "2026-11-28T19:00:00.000Z");
  assert.equal(appLocalInputToIso("2026-07-15T14:00"), "2026-07-15T18:00:00.000Z");
});
