import assert from "node:assert/strict";
import { test } from "node:test";
import {
  evaluateSpatialContinuity,
  INITIAL_SPATIAL_HANDOFF_STATE,
  type SpatialSignals,
} from "./spatialContinuity";

const BASE_NOW = Date.parse("2026-12-21T14:00:00Z");

function makeSignals(overrides: Partial<SpatialSignals> = {}): SpatialSignals {
  return {
    now: BASE_NOW,
    pcFullscreen: false,
    pcActivity: "focus",
    pcActiveApp: "code",
    pcIdleSec: 12,
    seatState: "owner",
    seatVerified: true,
    awaySec: 0,
    homeState: "at_home",
    homeLabel: "在家",
    sleeping: false,
    watchOnWrist: true,
    openTodosCount: 2,
    topTodoTitle: "整理周报",
    safetyNetPendingCount: 1,
    privacyOn: false,
    ...overrides,
  };
}

test("desk_active is default when owner is at desk in normal windowed mode", () => {
  const res = evaluateSpatialContinuity(makeSignals(), INITIAL_SPATIAL_HANDOFF_STATE);
  assert.equal(res.snapshot.mode, "desk_active");
  assert.equal(res.snapshot.primaryDevice, "pc");
  assert.equal(res.snapshot.pcPetQuiet, false);
  assert.equal(res.snapshot.mobileLead, false);
});

test("desk_copilot activates on fullscreen app and hands silent co-pilot lead to desk_screen", () => {
  const res = evaluateSpatialContinuity(
    makeSignals({ pcFullscreen: true, pcActivity: "game", pcActiveApp: "战术竞技游戏" }),
    INITIAL_SPATIAL_HANDOFF_STATE,
  );
  assert.equal(res.snapshot.mode, "desk_copilot");
  assert.equal(res.snapshot.primaryDevice, "desk_screen");
  assert.equal(res.snapshot.pcPetQuiet, true);
  assert.equal(res.snapshot.deskScreenRole, "copilot");
  assert.match(res.snapshot.subline, /战术竞技游戏/);
  assert.match(res.snapshot.subline, /静音托管 2 项待办/);
});

test("mobile_away hands lead to watch/phone when away from home, then triggers returning_home welcome brief", () => {
  const away1 = evaluateSpatialContinuity(
    makeSignals({ homeState: "away", homeLabel: "外出中", seatState: "empty", awaySec: 120 }),
    INITIAL_SPATIAL_HANDOFF_STATE,
  );
  assert.equal(away1.snapshot.mode, "mobile_away");
  assert.equal(away1.snapshot.primaryDevice, "watch");
  assert.equal(away1.snapshot.pcPetQuiet, true);
  assert.equal(away1.snapshot.mobileLead, true);

  const back = evaluateSpatialContinuity(
    makeSignals({ now: BASE_NOW + 25 * 60_000, homeState: "at_home", seatState: "owner" }),
    away1.nextState,
  );
  assert.equal(back.snapshot.mode, "returning_home");
  assert.equal(back.snapshot.primaryDevice, "pc");
  assert.equal(back.snapshot.deskScreenRole, "welcome");
  assert.match(back.snapshot.subline, /待办 2 项/);
  assert.match(back.snapshot.subline, /夜间兜底 1 条待核对/);

  const settled = evaluateSpatialContinuity(
    makeSignals({ now: BASE_NOW + 37 * 60_000, homeState: "at_home", seatState: "owner" }),
    back.nextState,
  );
  assert.equal(settled.snapshot.mode, "desk_active");
});

test("privacy mode masks todo titles in copilot and returning_home briefs", () => {
  const away = evaluateSpatialContinuity(
    makeSignals({ homeState: "away", privacyOn: true }),
    INITIAL_SPATIAL_HANDOFF_STATE,
  );
  const back = evaluateSpatialContinuity(
    makeSignals({ now: BASE_NOW + 20 * 60_000, homeState: "at_home", privacyOn: true }),
    away.nextState,
  );
  assert.equal(back.snapshot.mode, "returning_home");
  assert.ok(!back.snapshot.subline.includes("整理周报"));
  assert.match(back.snapshot.subline, /隐私模式/);
});
