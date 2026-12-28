import assert from "node:assert/strict";
import { test } from "node:test";
import { getLunarDate, resolveCulturalFestivals } from "./culturalHolidays";

const TZ = "Asia/Shanghai";
const atNoon = (ymd: string) => Date.parse(`${ymd}T12:00:00+08:00`);

test("lunar festivals match accurately across 2026 (Laba, Chuxi, Spring Festival, Dragon Boat, Mid-Autumn)", () => {
  const laba = resolveCulturalFestivals(atNoon("2026-01-26"), { tz: TZ });
  assert.equal(laba.today?.id, "laba");
  assert.match(laba.today?.headline ?? "", /腊八粥/);

  const chuxi = resolveCulturalFestivals(atNoon("2026-02-16"), { tz: TZ });
  assert.equal(chuxi.today?.id, "chuxi");

  const spring = resolveCulturalFestivals(atNoon("2026-02-17"), { tz: TZ });
  assert.equal(spring.today?.id, "spring_festival");

  const dragonBoat = resolveCulturalFestivals(atNoon("2026-06-19"), { tz: TZ });
  assert.equal(dragonBoat.today?.id, "dragon_boat");
  assert.match(dragonBoat.today?.foodSuggestions.join(" "), /粽/);

  const midAutumn = resolveCulturalFestivals(atNoon("2026-09-25"), { tz: TZ });
  assert.equal(midAutumn.today?.id, "mid_autumn");

  const beforeMidAutumn = resolveCulturalFestivals(atNoon("2026-09-22"), { tz: TZ });
  assert.equal(beforeMidAutumn.today, null);
  assert.equal(beforeMidAutumn.upcoming?.id, "mid_autumn");
  assert.equal(beforeMidAutumn.upcoming?.daysUntil, 3);
});

test("solar terms & cultural holidays detect Winter Solstice, Christmas Eve, Mother's Day", () => {
  const ws = resolveCulturalFestivals(atNoon("2026-12-22"), { tz: TZ, tempC: 5 });
  assert.equal(ws.today?.id, "winter_solstice");
  assert.match(ws.today?.headline ?? "", /水饺|饺子/);
  assert.match(ws.today?.headline ?? "", /暖暖身子/);
  const dec23 = resolveCulturalFestivals(atNoon("2026-12-23"), { tz: TZ });
  assert.equal(dec23.upcoming?.id, "christmas_eve");

  const mothers = resolveCulturalFestivals(atNoon("2026-05-10"), { tz: TZ });
  assert.equal(mothers.today?.id, "mothers_day");
  const beforeMothers = resolveCulturalFestivals(atNoon("2026-05-08"), { tz: TZ });
  assert.equal(beforeMothers.upcoming?.id, "mothers_day");
  assert.equal(beforeMothers.upcoming?.daysUntil, 2);

  const lunar = getLunarDate(atNoon("2026-09-25"), TZ);
  assert.equal(lunar?.month, 8);
  assert.equal(lunar?.day, 15);
});
