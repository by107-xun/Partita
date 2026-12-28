import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { hasSkippedPathSegment, openIndexDb, pruneSkippedFoldersFromIndex } from "./fileIndexCore";

test("hasSkippedPathSegment recognizes cache/chat/internal junk dirs without false positives on user docs", () => {
  assert.equal(hasSkippedPathSegment("E:\\workspace\\project\\server\\recordings"), true);
  assert.equal(hasSkippedPathSegment("D:\\chat\\nt_qq\\nt_data\\Pic\\Thumb"), true);
  assert.equal(hasSkippedPathSegment("E:\\xwechat_files\\abc\\msg\\Img"), true);
  assert.equal(hasSkippedPathSegment("E:\\project\\src\\docs\\reports"), false);
  assert.equal(hasSkippedPathSegment("C:\\Users\\demo\\Desktop\\课程资料"), false);
});

test("pruneSkippedFoldersFromIndex removes junk folders/files/contents and preserves user files", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-prune-test-"));
  const dbPath = path.join(dir, "files.db");
  const db = openIndexDb(dbPath);
  try {
    const now = Date.now();
    const insFolder = db.prepare("INSERT INTO folders (path, root, batch_exts, first_seen, last_seen) VALUES (?, ?, '', ?, ?)");
    const insFile = db.prepare("INSERT INTO files (folder_id, name, ext, size, mtime, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)");
    const insContent = db.prepare("INSERT INTO contents (file_id, kind, read_mtime, read_at, body, note, via) VALUES (?, 'doc', ?, ?, ?, '', '')");

    const fKeep = Number(insFolder.run("E:\\docs\\notes", "E:\\", now, now).lastInsertRowid);
    const fJunk1 = Number(insFolder.run("E:\\app\\server\\recordings", "E:\\", now, now).lastInsertRowid);
    const fJunk2 = Number(insFolder.run("D:\\chat\\nt_qq\\nt_data\\Pic", "D:\\", now, now).lastInsertRowid);

    const fileKeep = Number(insFile.run(fKeep, "实验报告.docx", "docx", 4096, now, now, now).lastInsertRowid);
    const fileJunk1 = Number(insFile.run(fJunk1, "1700000000.wav", "wav", 12345, now, now, now).lastInsertRowid);
    const fileJunk2 = Number(insFile.run(fJunk2, "thumb.jpg", "jpg", 2048, now, now, now).lastInsertRowid);

    insContent.run(fileKeep, now, now, "高效液相色谱方法验证报告");
    insContent.run(fileJunk1, now, now, "临时录音碎片");
    insContent.run(fileJunk2, now, now, "缓存缩略图");

    const res = pruneSkippedFoldersFromIndex(db, { vacuum: true });
    assert.equal(res.foldersDeleted, 2);
    assert.equal(res.filesDeleted, 2);
    assert.equal(res.contentsDeleted, 2);
    assert.equal(res.vacuumed, true);

    const remainingFiles = db.prepare("SELECT name FROM files").all() as { name: string }[];
    assert.deepEqual(remainingFiles.map((r) => r.name), ["实验报告.docx"]);
    const remainingContents = db.prepare("SELECT body FROM contents").all() as { body: string }[];
    assert.equal(remainingContents.length, 1);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
