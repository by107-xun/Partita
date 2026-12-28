import assert from "node:assert/strict";
import { test } from "node:test";
import {
  _resetRoomPresenceForTest,
  detectCameraOthersInScene,
  noteCameraOthersPresent,
  readRoomPresence,
} from "./roomPresence";

test("👥 视觉→听觉多人在场联动：检测到背景有人经过/多张人脸/非本人时 90s 内联动对象闸，单人静坐不误触", () => {
  _resetRoomPresenceForTest();
  const t0 = 1_700_000_000_000;

  assert.equal(
    detectCameraOthersInScene({
      title: "桌前入座",
      summary: "镜头前座位区域已有人入座，戴眼镜穿深色上衣，正看着屏幕。",
      faceCount: 1,
      ownerMatch: "owner",
    }).detected,
    false,
  );

  const behind = detectCameraOthersInScene({
    title: "宿舍有人经过",
    summary: "镜头前有人坐在桌前；其身后右侧有一名穿外套的人正从床边走过。",
    faceCount: 1,
    ownerMatch: "owner",
  });
  assert.equal(behind.detected, true);

  assert.equal(
    detectCameraOthersInScene({
      title: "座位前有人入座",
      summary: "镜头前有人低头看屏幕；左后方另有一人站立看手机。",
    }).detected,
    true,
  );
  assert.equal(detectCameraOthersInScene({ faceCount: 2 }).detected, true);
  assert.equal(detectCameraOthersInScene({ ownerMatch: "other" }).detected, true);

  noteCameraOthersPresent(t0 + 90_000, behind.reason, t0);
  const live = readRoomPresence(t0 + 5_000);
  assert.equal(live.cameraOthersPresent, true);
  assert.equal(live.othersPresent, true);
  assert.ok(live.cameraOthersReason);

  const expired = readRoomPresence(t0 + 95_000);
  assert.equal(expired.cameraOthersPresent, false);
  assert.equal(expired.othersPresent, false);
  _resetRoomPresenceForTest();
});
