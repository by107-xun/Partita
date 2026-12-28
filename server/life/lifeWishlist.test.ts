import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  _setLifeWishlistFileForTest,
  addLifeWish,
  detectLifeNoteCandidate,
  listLifeRecurring,
  listLifeWishes,
  maybeCaptureLifeNoteFromChat,
  recommendWishlistItems,
  updateLifeWishStatus,
} from "./lifeWishlist";

const NOW = Date.parse("2026-12-22T12:00:00Z");

test("detectLifeNoteCandidate recognizes food wishes, media wishes, restock, return window, and renewal", () => {
  const food = detectLifeNoteCandidate("改天好想去吃老北京铜锅涮肉呀", NOW);
  assert.deepEqual(food, { bucket: "wish", kind: "food", title: "老北京铜锅涮肉" });

  const media = detectLifeNoteCandidate("周末想看《星际穿越》", NOW);
  assert.deepEqual(media, { bucket: "wish", kind: "media", title: "星际穿越" });

  const restock = detectLifeNoteCandidate("隐形眼镜快没了，这两天得补货", NOW);
  assert.equal(restock?.bucket, "recurring");
  assert.equal(restock?.kind, "restock");
  assert.match(restock?.title ?? "", /隐形眼镜/);

  const ret = detectLifeNoteCandidate("刚买的外套尺码不合适想退货", NOW);
  assert.equal(ret?.bucket, "recurring");
  assert.equal(ret?.kind, "return_window");
  assert.ok(ret && ret.bucket === "recurring" && typeof ret.dueAtMs === "number" && ret.dueAtMs > NOW);

  const renew = detectLifeNoteCandidate("视频会员下周要自动续费记得取消", NOW);
  assert.equal(renew?.bucket, "recurring");
  assert.equal(renew?.kind, "renewal");
});

test("wishlist store persists, deduplicates, completes, and recommends by weather", () => {
  const tmp = path.join(os.tmpdir(), `partita-wishlist-${Date.now()}.json`);
  _setLifeWishlistFileForTest(tmp);
  try {
    addLifeWish({ kind: "food", title: "番茄肥牛火锅", now: NOW });
    addLifeWish({ kind: "food", title: "冰镇水果沙拉", now: NOW + 1000 });
    addLifeWish({ kind: "food", title: "番茄肥牛火锅", now: NOW + 2000 });
    assert.equal(listLifeWishes().length, 2);

    const picks = recommendWishlistItems(listLifeWishes(), { weatherCode: "rain", tempC: 6, intent: "meal" });
    assert.equal(picks[0]?.title, "番茄肥牛火锅", "cold rainy day boosts warm soup/hotpot");

    maybeCaptureLifeNoteFromChat("牙膏快用完了", NOW + 3000);
    assert.equal(listLifeRecurring().length, 1);

    assert.equal(updateLifeWishStatus(picks[0].id, "done", NOW + 4000), true);
    assert.equal(listLifeWishes().length, 1);
  } finally {
    _setLifeWishlistFileForTest(null);
    try { fs.unlinkSync(tmp); } catch {  }
  }
});
