import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setPrivacy } from "../privacy";
import {
  _setItemLocationFilesForTest,
  deleteItemLocation,
  extractVisualItemSightings,
  listItemLocations,
  queryItemLocationContext,
  recordItemsFromUserPlacement,
  recordItemsFromVisualObservation,
} from "./itemLocationMemory";

test("🔎📦 视觉物品定位记忆：镜头自动提取、随手拍/口述记档、别名召回、历史位置留痕与隐私保护", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-item-loc-"));
  const jsonPath = path.join(tmp, "item-locations.json");
  const thumbDir = path.join(tmp, "thumbs");
  _setItemLocationFilesForTest(jsonPath, thumbDir);
  setPrivacy(false);
  try {
    assert.deepEqual(extractVisualItemSightings("画面里有一个人在看电脑，背景比较整洁"), []);
    assert.deepEqual(
      extractVisualItemSightings("座位前有人低头双手拿着一部黄色手机查看，戴眼镜和有线耳机，背景为宿舍上下铺书桌"),
      [],
      "正戴在身上的眼镜/耳机不得以「背景为…」误记成摆放位置",
    );
    assert.deepEqual(
      extractVisualItemSightings("可见木质床架、白色柜门、书架杂物和灰色背包"),
      [],
      "笼统罗列背景物体不得把整句误记成物品位置",
    );
    const sightings = extractVisualItemSightings("书桌右侧显示器旁边放着一副蓝牙耳机，键盘左上角还有一把宿舍钥匙。");
    assert.equal(sightings.length, 2);
    assert.ok(sightings.some((s) => s.item === "耳机"));
    assert.ok(sightings.some((s) => s.item === "钥匙"));

    const t1 = Date.parse("2026-12-26T10:00:00+08:00");
    const fakeImg = `data:image/jpeg;base64,${Buffer.from("fake-thumb-jpg").toString("base64")}`;
    const rec1 = recordItemsFromVisualObservation({
      title: "桌前抓拍",
      summary: "书桌显示器左侧放着黑色耳机盒，桌角还有校园卡。",
      via: "pc",
      imageDataUrl: fakeImg,
      nowMs: t1,
    });
    assert.equal(rec1.length, 2);
    const earbud = rec1.find((x) => x.item === "耳机");
    assert.ok(earbud?.thumbFile && fs.existsSync(path.join(thumbDir, earbud.thumbFile)));

    const t2 = t1 + 3_600_000;
    const moved = recordItemsFromUserPlacement({
      said: "我把AirPods放床头柜第二个抽屉里了",
      nowMs: t2,
    });
    assert.equal(moved.length, 1);
    assert.equal(moved[0].item, "耳机");
    assert.match(moved[0].location, /床头柜/);
    assert.equal(moved[0].history.length, 1, "应保留此前在书桌的位置历史");

    const q1 = queryItemLocationContext("我那个耳塞放哪了", t2 + 60_000);
    assert.equal(q1.matches.length, 1);
    assert.match(q1.text, /床头柜/);
    assert.match(q1.text, /此前在/);
    assert.match(q1.thumbUrl || "", /^\/api\/item-memory\/thumb\/it_/);

    assert.equal(queryItemLocationContext("今天天气真不错", t2).matches.length, 0);

    const custom = recordItemsFromUserPlacement({
      said: "帮我记住实验门禁卡放在玄关白色托盘里了",
      imageDataUrl: fakeImg,
      nowMs: t2 + 120_000,
    });
    assert.equal(custom.length, 1);
    assert.equal(custom[0].item, "门禁卡");
    const q2 = queryItemLocationContext("见过我的门卡吗", t2 + 180_000);
    assert.match(q2.text, /玄关白色托盘/);

    assert.equal(deleteItemLocation(custom[0].id), true);
    assert.equal(listItemLocations().some((x) => x.id === custom[0].id), false);

    setPrivacy(true);
    assert.equal(listItemLocations().length, 0);
    assert.equal(queryItemLocationContext("我的耳机放哪了", t2).text, "");
    assert.equal(recordItemsFromUserPlacement({ said: "我把钥匙放桌上了" }).length, 0);
  } finally {
    setPrivacy(false);
    _setItemLocationFilesForTest(null, null);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
