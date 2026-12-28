import assert from "node:assert/strict";
import { test } from "node:test";
import { bestWhere, declinesWhereAsk, privateWhereBlock, nearNamedPlace, placeFromAnswer, needWhereAsk, parsePcProbe, placeSaidIn, wgs84ToGcj02, whereaboutsBlock, whereLine, type WhereFix } from "./whereNow";

const NOW = 1_800_000_000_000;
const min = (n: number) => n * 60_000;

test("📍 挑位置：手机 > 他说的 > 电脑；过期的不要；电脑定位误差超过 100 米不当位置", () => {
  const phone: WhereFix = { source: "phone", lat: 30.1, lon: 120.1, accuracyM: 15, atMs: NOW - min(5) };
  const said: WhereFix = { source: "said", place: "梧桐校区", atMs: NOW - min(30) };
  const pcFuzzy: WhereFix = { source: "pc", lat: 30.2, lon: 120.2, accuracyM: 500, atMs: NOW - min(1) };
  const pcSharp: WhereFix = { ...pcFuzzy, accuracyM: 40 };
  assert.equal(bestWhere({ phone, said, pc: pcSharp }, NOW)?.source, "phone");
  assert.equal(bestWhere({ said, pc: pcSharp }, NOW)?.source, "said");
  assert.equal(bestWhere({ pc: pcSharp }, NOW)?.source, "pc");
  assert.equal(bestWhere({ pc: pcFuzzy }, NOW), null, "500 米的电脑定位等于落回 IP 那块，不用");
  assert.equal(bestWhere({ phone: { ...phone, atMs: NOW - min(31) } }, NOW), null, "手机定位只管 30 分钟");
  assert.equal(bestWhere({ said: { ...said, atMs: NOW - min(5 * 60) } }, NOW), null, "他说的只管 4 小时");
  assert.equal(bestWhere({}, NOW), null);
});

test("📍 他说「我在某某校区」才记；「我在想」「我在写代码」不算", () => {
  assert.equal(placeSaidIn("我现在在梧桐校区这边"), "梧桐校区");
  assert.equal(placeSaidIn("我到青石路站了"), "青石路站");
  assert.equal(placeSaidIn("我在想晚上吃什么"), "");
  assert.equal(placeSaidIn("我在写代码"), "");
  assert.equal(placeSaidIn("我在家"), "", "没点名的「家」不知道在哪");
  assert.equal(placeFromAnswer("梧桐校区那边"), "梧桐校区");
  assert.equal(placeFromAnswer("按青石路站附近找吧"), "青石路站");
  assert.equal(placeFromAnswer("我在梧桐校区"), "梧桐校区");
  assert.equal(placeFromAnswer("东门"), "东门");
  assert.equal(declinesWhereAsk("算了不用了"), true);
  assert.equal(declinesWhereAsk("先不找了"), true);
  assert.equal(declinesWhereAsk("梧桐校区那边"), false);
});

test("📍 话里自己点了地方就不用问；「附近」没点地方、手上又没位置才问", () => {
  assert.equal(nearNamedPlace("帮我找找青石路站附近的面馆"), true);
  assert.equal(nearNamedPlace("我们学校附近有什么好吃的"), false);
  assert.equal(nearNamedPlace("整理一下周围的烤肉店"), false);
  assert.equal(needWhereAsk("整理一下周围的烤肉店", null), true);
  assert.equal(needWhereAsk("整理一下周围的烤肉店", { source: "said", place: "梧桐校区", atMs: NOW }), false);
  assert.equal(needWhereAsk("帮我找找青石路站附近的面馆", null), false);
  assert.equal(needWhereAsk("帮我建个 txt", null), false);
  assert.equal(needWhereAsk("整理一下周围的面馆 整理梧桐校区附近的面馆", null, "整理一下周围的面馆"), true, "地方是判断器补的、他原话里没有 → 照样问");
});

test("📍 GPS 坐标换成国内地图用的 GCJ-02：国内偏几百米，国外不动", () => {
  const g = wgs84ToGcj02(31.0, 121.0);
  const dLatM = (g.lat - 31.0) * 111_000, dLonM = (g.lon - 121.0) * 111_000 * Math.cos((31 * Math.PI) / 180);
  const off = Math.hypot(dLatM, dLonM);
  assert.ok(off > 100 && off < 1000, `偏移 ${off.toFixed(0)} 米`);
  assert.deepEqual(wgs84ToGcj02(48.85, 2.35), { lat: 48.85, lon: 2.35 });
});

test("📍 任务书那一段：写明从哪来、多准、坐标系；没说附近就不带", () => {
  const phone: WhereFix = { source: "phone", lat: 31.0, lon: 121.0, accuracyM: 12, atMs: NOW - min(3) };
  const line = whereLine(phone, NOW);
  assert.match(line, /手机定位（3 分钟前，误差约 12 米）/);
  assert.match(line, /GCJ-02/);
  assert.doesNotMatch(line, /31\.0000/, "坐标只给三位小数");
  const b = whereaboutsBlock("帮我找找附近的面馆", { source: "said", place: "梧桐校区", atMs: NOW }, NOW);
  assert.match(b, /他自己说的（刚刚）：他在「梧桐校区」/);
  assert.match(b, /别拿 IP 定位当他的位置/);
  assert.match(whereaboutsBlock("青石路站附近有啥", null, NOW), /按他说的那个地方找/);
  assert.match(whereaboutsBlock("周围有啥 青石路站附近有啥", null, NOW, "周围有啥"), /那是猜的/);
  assert.match(whereaboutsBlock("周围有什么好吃的", null, NOW), /结果开头写明按哪里找的/);
  assert.equal(whereaboutsBlock("帮我建个 txt", phone, NOW), "");
});

test("📍 电脑定位探针的输出：认 FIX 行，乱的不要", () => {
  const f = parsePcProbe("FIX|31.05|121.2|500\r\n", NOW);
  assert.equal(f?.source, "pc");
  assert.equal(f?.accuracyM, 500);
  assert.equal(f?.datum, "wgs84");
  assert.equal(parsePcProbe("NONE", NOW), null);
  assert.equal(parsePcProbe("FIX|abc|1|2", NOW), null);
  assert.equal(parsePcProbe("FIX|91|1|2", NOW), null);
});

test("🔒 隐私模式：任务书里一个字的位置都不给，还叮嘱别自己定位", () => {
  const b = privateWhereBlock("帮我找找附近的面馆");
  assert.match(b, /不给他的位置/);
  assert.match(b, /别自己去定位/);
  assert.doesNotMatch(b, /坐标|GCJ/);
  assert.equal(privateWhereBlock("帮我建个 txt"), "");
});

import {
  extractCityFromPlace,
  isLongitudeConsistentWithTz,
  latestPhoneFixFrom,
  resolveLocationConsensus,
} from "./whereNow";

test("📍 室内久坐停推定位时，显式标定语义地点可回溯 6 小时内高精度手机坐标（不影响 bestWhere 30 分钟口径）", () => {
  const fix98mAgo = { source: "phone" as const, lat: 31.23, lon: 121.47, accuracyM: 30, atMs: NOW - 98 * 60_000 };
  assert.equal(bestWhere({ phone: fix98mAgo }, NOW), null, "超过 30 分钟不再当实时附近搜索坐标");
  const fb = latestPhoneFixFrom({ phone: fix98mAgo }, NOW);
  assert.equal(fb?.lat, 31.23);
  const tooOld = { source: "phone" as const, lat: 31.23, lon: 121.47, accuracyM: 30, atMs: NOW - 7 * 3600_000 };
  assert.equal(latestPhoneFixFrom({ phone: tooOld }, NOW), null, "超过 6 小时不再回溯");
  const tooCoarse = { source: "phone" as const, lat: 31.23, lon: 121.47, accuracyM: 500, atMs: NOW - 10 * 60_000 };
  assert.equal(latestPhoneFixFrom({ phone: tooCoarse }, NOW), null, "精度太差不拿来标定地点");
});

test("🗳️ 多位置投票 + 手机定型：手机+电脑直接按手机、多设备多数表决、平票手机优先、离线沿用 lastMobile", () => {
  const pair = resolveLocationConsensus(
    [
      { id: "pc", kind: "pc", name: "本机电脑", lat: 1.35, lon: 103.82, accuracyM: 200, updatedAt: NOW - min(2) },
      { id: "phone", kind: "phone", name: "手机", lat: 30.54, lon: 120.16, accuracyM: 12, place: "海湾市清河区梧桐路", updatedAt: NOW - min(5) },
    ],
    { now: NOW, appOffsetMin: 480 },
  );
  assert.equal(pair?.decidedBy, "phone_pair");
  assert.equal(pair?.coarseKey, "30.5,120.2");
  assert.equal(pair?.city, "海湾市");

  const maj = resolveLocationConsensus(
    [
      { id: "pc", kind: "pc", name: "本机电脑", lat: 39.9, lon: 116.4, accuracyM: 120, updatedAt: NOW - min(2) },
      { id: "phone", kind: "phone", name: "手机", lat: 30.54, lon: 120.16, accuracyM: 10, place: "海湾市高新区", updatedAt: NOW - min(3) },
      { id: "watch", kind: "watch", name: "手表", lat: 30.58, lon: 120.21, accuracyM: 25, updatedAt: NOW - min(4) },
    ],
    { now: NOW, appOffsetMin: 480 },
  );
  assert.equal(maj?.decidedBy, "majority");
  assert.equal(maj?.coarseKey, "30.5,120.2");
  assert.equal(maj?.city, "海湾市");

  const tie = resolveLocationConsensus(
    [
      { id: "watch", kind: "watch", name: "手表", lat: 39.9, lon: 116.4, accuracyM: 20, updatedAt: NOW - min(1) },
      { id: "phone", kind: "phone", name: "手机", lat: 30.54, lon: 120.16, accuracyM: 15, place: "海湾市星河路", updatedAt: NOW - min(4) },
    ],
    { now: NOW, appOffsetMin: 480 },
  );
  assert.equal(tie?.decidedBy, "tie_break");
  assert.equal(tie?.coarseKey, "30.5,120.2");

  const offline = resolveLocationConsensus(
    [{ id: "pc", kind: "pc", name: "本机电脑", lat: 39.9, lon: 116.4, accuracyM: 120, updatedAt: NOW - min(1) }],
    {
      now: NOW,
      appOffsetMin: 480,
      lastMobile: { lat: 30.54, lon: 120.16, kind: "phone", place: "海湾市清河区", updatedAt: NOW - min(240) },
    },
  );
  assert.equal(offline?.decidedBy, "last_mobile");
  assert.equal(offline?.coarseKey, "30.5,120.2");
  assert.equal(offline?.city, "海湾市");

  const vpnPc = resolveLocationConsensus(
    [{ id: "pc", kind: "pc", name: "本机电脑", lat: 40.71, lon: -74.0, accuracyM: 80, updatedAt: NOW - min(1) }],
    { now: NOW, appOffsetMin: 480 },
  );
  assert.equal(vpnPc, null, "与生效时区矛盾的电脑定位必须拦截");
  assert.equal(isLongitudeConsistentWithTz(120.1, 480), true);
  assert.equal(isLongitudeConsistentWithTz(-74.0, 480), false);
  assert.equal(extractCityFromPlace("青藤省海湾市清河区梧桐路18号"), "海湾市");
  assert.equal(extractCityFromPlace("梧桐小区3栋"), "", "不含城市级名称时返回空，绝不泄露具体街道/小区");
});
