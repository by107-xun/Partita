import assert from "node:assert/strict";
import { test } from "node:test";
import { NEAR_MISS_FROM, OFFLINE_OWNER_THRESHOLD, noiseCeiling } from "./transcribe";
import { OWNER_THRESHOLD } from "../conn/voiceIn";

test("★★★ 离线那条路的门槛，必须高过【确认负例】的天花板", () => {
  assert.ok(OFFLINE_OWNER_THRESHOLD > 0.347,
    `实测噪声顶到 0.347，门槛 ${OFFLINE_OWNER_THRESHOLD} 必须在它上面`);
});

test("★★★ 召回只有 13% —— 这条要写在测试里，免得有人以为它能用", () => {
  assert.equal(OFFLINE_OWNER_THRESHOLD, 0.35);
});

test("★★ 离线的门槛和线上近场那个【不是同一个数】，也不许共用", () => {
  assert.notEqual(OFFLINE_OWNER_THRESHOLD, OWNER_THRESHOLD);
  assert.ok(OFFLINE_OWNER_THRESHOLD > OWNER_THRESHOLD, "远场更难，门槛只会更高");
});

test("★ 0.30 压在噪声里 —— 这就是那 5 个假阳性的来源", () => {
  assert.ok(OWNER_THRESHOLD < 0.347, "线上那个数放到远场材料上就是会冒假阳性");
  assert.ok(NEAR_MISS_FROM < OWNER_THRESHOLD, "「差一点」那一档要罩得住门槛下面");
});

test("量噪声天花板：建议值要高过实测最高，而且不给假装精确的小数", () => {
  const nc = noiseCeiling([0.1, 0.2, 0.294, 0.323, 0.347])!;
  assert.equal(nc.max, 0.347);
  assert.ok(nc.suggest > nc.max);
  assert.equal(Math.round(nc.suggest * 100) % 5, 0, "取整到 0.05");
});

test("一个数都没有 → 说量不了，别编一个门槛出来", () => {
  assert.equal(noiseCeiling([]), null);
});
