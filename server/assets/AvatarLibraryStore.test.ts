import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { avatarDirOf, deleteImportedAvatar } from "./AvatarLibraryStore";

function avatarRoot(dirs: string[]): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "partita-avatars-"));
  for (const dir of dirs) {
    fs.mkdirSync(path.join(root, dir, "model"), { recursive: true });
    fs.writeFileSync(path.join(root, dir, "model", "a.pmx"), "x".repeat(10));
  }
  return root;
}

test("the neighbours in the avatar folder can never be deleted", () => {
  for (const bad of ["_asset-library/x.pmx", "_takeover-test/a.vrm", "runtime/x", "../逃逸/a.pmx", "/绝对/a.pmx", "", "./a.pmx"]) {
    assert.equal(avatarDirOf(bad), undefined, `${bad} 不该被当成可删的形象目录`);
  }
  assert.equal(avatarDirOf("维斯卡包/model/a.pmx"), "维斯卡包");
  assert.equal(avatarDirOf("包\\model\\a.pmx"), "包", "Windows 反斜杠也要认");
});

test("an illegal path is refused instead of quietly doing nothing", () => {
  const root = avatarRoot(["猫"]);
  assert.throws(() => deleteImportedAvatar(root, "../外面", []), /不合法|越界/);
  assert.throws(() => deleteImportedAvatar(root, "_asset-library/a.pmx", []), /不合法|越界/);
  assert.equal(fs.existsSync(path.join(root, "猫")), true);
});

test("deleting reports how much actually went away", () => {
  const root = avatarRoot(["猫"]);
  const result = deleteImportedAvatar(root, "猫/model/a.pmx", []);
  assert.equal(result.removedDir, "猫");
  assert.equal(result.files, 1);
  assert.equal(result.bytes, 10);
  assert.equal(fs.existsSync(path.join(root, "猫")), false);
});

test("a folder still used by another avatar keeps its files", () => {
  const root = avatarRoot(["合集"]);
  const result = deleteImportedAvatar(root, "合集/a/a.pmx", ["合集/b/b.pmx"]);
  assert.equal(result.keptForOthers, true);
  assert.equal(result.removedDir, undefined);
  assert.equal(fs.existsSync(path.join(root, "合集")), true, "另一只还指着它");
});

test("an entry whose folder is already gone is not an error", () => {
  const root = avatarRoot([]);
  const result = deleteImportedAvatar(root, "早没了/a.pmx", []);
  assert.deepEqual(result, { files: 0, bytes: 0, keptForOthers: false });
});
