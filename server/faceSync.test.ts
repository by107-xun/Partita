import assert from "node:assert/strict";
import { test } from "node:test";
import { describeSync, faceManifest, parseSyncResult, scheduleFaceSync } from "./faceSync";

const files: Record<number, string> = { 1: "/f/1.jpg", 2: "/f/2.jpg", 3: "/f/3.jpg", 5: "/f/5.jpg" };
const fileOf = (id: number) => files[id] ?? null;

test("👤→🚪 清单：只交有形象的人，同名的带 #编号", () => {
  const m = faceManifest([
    { id: 1, label: "小周" }, { id: 2, label: "小周" }, { id: 3, label: "阿明 " }, { id: 4, label: "没形象的" }, { id: 5, label: "" },
  ], fileOf);
  assert.deepEqual(m, [
    { id: 1, name: "小周#1", image: "/f/1.jpg" },
    { id: 2, name: "小周#2", image: "/f/2.jpg" },
    { id: 3, name: "阿明", image: "/f/3.jpg" },
    { id: 5, name: "#5", image: "/f/5.jpg" },
  ]);
});

test("👤→🚪 同名但只有一个有形象：不带编号", () => {
  assert.deepEqual(faceManifest([{ id: 1, label: "小周" }, { id: 4, label: "小周" }], fileOf), [{ id: 1, name: "小周", image: "/f/1.jpg" }]);
});

test("👤→🚪 读那边的结果：取最后一行 JSON，读不出来给 null", () => {
  const r = parseSyncResult('加载模型…\n{"added":[{"id":1,"name":"小周"}],"renamed":[],"removed":[],"failed":[{"id":3,"name":"阿明","reason":"照片里没找到脸"}],"warnings":[],"kept":2}\n');
  assert.ok(r);
  assert.equal(describeSync(r), "新录 1 人 · 没录上 1 人（#3 阿明：照片里没找到脸）");
  assert.equal(parseSyncResult(""), null);
  assert.equal(parseSyncResult("Traceback ..."), null);
  assert.equal(parseSyncResult('{"ok":true}'), null);
  assert.equal(describeSync({ added: [], renamed: [], removed: [], failed: [], warnings: [], kept: 4 }), "没有变化（4 人）");
});

test("👤→🚪 没设开关：什么都不做（不起定时器、不报错）", () => {
  const saved = process.env.PARTITA_FACE_SYNC_DIR;
  delete process.env.PARTITA_FACE_SYNC_DIR;
  try { assert.doesNotThrow(() => scheduleFaceSync()); } finally { if (saved !== undefined) process.env.PARTITA_FACE_SYNC_DIR = saved; }
});
