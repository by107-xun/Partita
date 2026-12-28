import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-face-"));
process.env.PARTITA_DATA_DIR = tmp;

const { clearPersonFace, dropFaces, faceFile, hasFace, setPersonFace } = await import("./personFace");

const onePixelJpeg = Buffer.from(
  "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAAP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AfwD/2Q==",
  "base64",
);

test("👤 设形象：缩成 JPEG 存下，hasFace 跟着变", async () => {
  assert.equal(hasFace(7), false);
  assert.equal(faceFile(7), null);
  assert.equal(await setPersonFace(7, onePixelJpeg), true);
  assert.equal(hasFace(7), true);
  assert.ok(faceFile(7)?.endsWith("7.jpg"));
  const data = fs.readFileSync(faceFile(7)!);
  assert.equal(data[0], 0xff);
  assert.equal(data[1], 0xd8);
});

test("👤 空 / 非法 id / 空图：不存", async () => {
  assert.equal(await setPersonFace(0, onePixelJpeg), false);
  assert.equal(await setPersonFace(-3, onePixelJpeg), false);
  assert.equal(await setPersonFace(8, Buffer.alloc(0)), false);
  assert.equal(await setPersonFace(8, Buffer.from("这不是图片")), false);
  assert.equal(hasFace(8), false);
});

test("👤 撤掉 / 删人带走形象", async () => {
  await setPersonFace(9, onePixelJpeg);
  await setPersonFace(10, onePixelJpeg);
  assert.equal(clearPersonFace(9), true);
  assert.equal(hasFace(9), false);
  assert.equal(clearPersonFace(9), false);
  dropFaces([10]);
  assert.equal(hasFace(10), false);
});

test("👤 全清：整个文件夹没了", async () => {
  await setPersonFace(11, onePixelJpeg);
  assert.equal(hasFace(11), true);
  dropFaces();
  assert.equal(hasFace(11), false);
});

test.after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {  } });
