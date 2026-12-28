import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { isRarArchive, safeExtractPath } from "./ArchiveExtract";

const DEST = path.join(path.sep, "avatars", "模型");

test("包里的 ../ 被剥掉，写不出目标目录", () => {
  const out = safeExtractPath(DEST, "../../evil.txt");
  assert.ok(out, "正常路径不该被判越界");
  assert.ok(out!.startsWith(path.normalize(DEST) + path.sep), `逃出去了：${out}`);
  assert.equal(path.basename(out!), "evil.txt");
});

test("正常的子目录路径原样保留", () => {
  const out = safeExtractPath(DEST, "tex/body.png");
  assert.equal(out, path.join(DEST, "tex", "body.png"));
  const bs = String.fromCharCode(92);
  assert.equal(safeExtractPath(DEST, `Tex${bs}Sub${bs}a.spa`), path.join(DEST, "Tex", "Sub", "a.spa"));
});

test("空路径和纯 ../ 直接丢掉", () => {
  assert.equal(safeExtractPath(DEST, ""), undefined);
  assert.equal(safeExtractPath(DEST, "../.."), undefined);
  assert.equal(safeExtractPath(DEST, "./"), undefined);
});

test("rar 要走 unrar，别送去 7za", () => {
  assert.equal(isRarArchive("模型.rar"), true);
  assert.equal(isRarArchive("模型.RAR"), true);
  assert.equal(isRarArchive("模型.zip"), false);
  assert.equal(isRarArchive("模型.7z"), false);
});
