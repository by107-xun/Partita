import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import Database from "better-sqlite3";
import type { ObservedItem } from "../observed/store";
import {
  sanitizePathSegment,
  stripWechatDupSuffix,
  syncWechatFileView,
} from "./syncView";

function makeObs(partial: Partial<ObservedItem> & { statement: string; sourceLabel: string; fromMs: number }): ObservedItem {
  return {
    id: `obs_${Math.random().toString(36).slice(2)}`,
    channel: "chat",
    doing: `微信聊天·${partial.sourceLabel}`,
    toMs: partial.fromMs,
    groupId: "wx:fake_chat:1",
    confidence: 0.9,
    localOnly: false,
    ...partial,
  } as ObservedItem;
}

test("📂 sanitizePathSegment / stripWechatDupSuffix 正确清洗非法目录名与重名后缀", () => {
  assert.equal(sanitizePathSegment("项目组:核心/讨论? "), "项目组_核心_讨论_");
  assert.equal(sanitizePathSegment("CON"), "未归类");
  assert.equal(sanitizePathSegment("..."), "未归类");
  assert.equal(stripWechatDupSuffix("周报模板(1).docx"), "周报模板.docx");
  assert.equal(stripWechatDupSuffix("预算表 (2).xlsx"), "预算表.xlsx");
});

test("📂 syncWechatFileView：按「对话 → 日期」NTFS 硬链接归类、30 天滚动裁剪、拦截 localOnly 与大视频、保护 .stfolder", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sl-wx-syncview-"));
  const srcDir = path.join(root, "wx-src");
  const outDir = path.join(root, "out");
  try {
    const now = Date.parse("2026-12-08T10:00:00+08:00");
    const dayRecent = Date.parse("2026-12-07T14:20:00+08:00");
    const dayOld = now - 45 * 86_400_000;

    const mRecent = path.join(srcDir, "2026-12");
    const mOld = path.join(srcDir, "2026-10");
    fs.mkdirSync(mRecent, { recursive: true });
    fs.mkdirSync(mOld, { recursive: true });

    const writeWithTime = (p: string, body: string, mtimeMs: number) => {
      fs.writeFileSync(p, body, "utf8");
      const d = new Date(mtimeMs);
      fs.utimesSync(p, d, d);
    };

    const fReport = path.join(mRecent, "活动方案.docx");
    const fDup = path.join(mRecent, "活动方案(1).docx");
    const fSecret = path.join(mRecent, "内部保密合同.pdf");
    const fUnknown = path.join(mRecent, "临时表格.xlsx");
    const fVideo = path.join(mRecent, "录像片段.mp4");
    const fOld = path.join(mOld, "过期旧资料.pdf");

    writeWithTime(fReport, "hello-report", dayRecent);
    writeWithTime(fDup, "hello-dup", dayRecent + 60_000);
    writeWithTime(fSecret, "top-secret", dayRecent);
    writeWithTime(fUnknown, "excel-bytes", dayRecent);
    writeWithTime(fVideo, "video-bytes", dayRecent);
    writeWithTime(fOld, "old-bytes", dayOld);

    fs.mkdirSync(path.join(outDir, ".stfolder"), { recursive: true });
    fs.writeFileSync(path.join(outDir, ".stignore"), "*.tmp\n", "utf8");
    const staleDir = path.join(outDir, "老群聊", "2026-10-01");
    fs.mkdirSync(staleDir, { recursive: true });
    fs.writeFileSync(path.join(staleDir, "很久以前.pdf"), "stale", "utf8");

    const obs: ObservedItem[] = [
      makeObs({
        sourceLabel: "春季活动群",
        statement: "小林发来文件：活动方案.docx，正文：「已读摘要」",
        fromMs: dayRecent,
      }),
      makeObs({
        sourceLabel: "办公保密群",
        statement: "王总发来文件：内部保密合同.pdf",
        fromMs: dayRecent,
        localOnly: true,
      }),
    ];

    const r1 = syncWechatFileView({ sourceDir: srcDir, outDir, keepDays: 30, now, observedItems: obs });
    assert.equal(r1.enabled, true);
    assert.equal(r1.classified, 2, "原文件与 (1) 重名副本均应归入「春季活动群」");
    assert.equal(r1.unclassified, 1, "未匹配到聊天记录的文件应兜底归入「未归类」");
    assert.equal(r1.skippedLocalOnly, 1, "localOnly 办公文件绝不可进跨机共享视图");
    assert.equal(r1.skippedExcluded, 1, "mp4 视频应被跳过");
    assert.equal(r1.removedFiles, 1, "过期的老镜像文件应被滚动清理");
    assert.ok(r1.removedDirs >= 1, "变空的旧目录应一并清理");

    const destReport = path.join(outDir, "春季活动群", "2026-12-07", "活动方案.docx");
    const destDup = path.join(outDir, "春季活动群", "2026-12-07", "活动方案(1).docx");
    const destUnknown = path.join(outDir, "未归类", "2026-12-07", "临时表格.xlsx");
    assert.ok(fs.existsSync(destReport));
    assert.ok(fs.existsSync(destDup));
    assert.ok(fs.existsSync(destUnknown));
    assert.ok(!fs.existsSync(path.join(outDir, "办公保密群")), "localOnly 对话目录不应出现");
    assert.ok(!fs.existsSync(path.join(outDir, "老群聊")), "清空后的过期目录应已删除");
    assert.ok(fs.existsSync(path.join(outDir, ".stfolder")), ".stfolder 必须保留");
    assert.ok(fs.existsSync(path.join(outDir, ".stignore")), ".stignore 必须保留");

    assert.equal(fs.statSync(destReport).ino, fs.statSync(fReport).ino);

    const r2 = syncWechatFileView({ sourceDir: srcDir, outDir, keepDays: 30, now, observedItems: obs });
    assert.equal(r2.linked, 0);
    assert.equal(r2.copied, 0);
    assert.equal(r2.kept, 3);
    assert.equal(r2.removedFiles, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("📂 syncWechatFileView：只读备份库补齐非白名单群文件归类，且绝不覆盖见闻库 localOnly 保护", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sl-wx-backup-"));
  const srcDir = path.join(root, "wx-src");
  const outDir = path.join(root, "out");
  const backupRoot = path.join(root, "backup");
  try {
    const now = Date.parse("2026-12-08T10:00:00+08:00");
    const dayAt = Date.parse("2026-12-06T16:30:00+08:00");
    fs.mkdirSync(path.join(srcDir, "2026-12"), { recursive: true });
    fs.mkdirSync(path.join(backupRoot, "contact"), { recursive: true });
    fs.mkdirSync(path.join(backupRoot, "message"), { recursive: true });

    const writeWithTime = (p: string, body: string, mtimeMs: number) => {
      fs.writeFileSync(p, body, "utf8");
      const d = new Date(mtimeMs);
      fs.utimesSync(p, d, d);
    };
    writeWithTime(path.join(srcDir, "2026-12", "实验报告&数据.pdf"), "pdf-1", dayAt);
    writeWithTime(path.join(srcDir, "2026-12", "保密纪要.docx"), "secret-1", dayAt);

    const cdb = new Database(path.join(backupRoot, "contact", "contact.db"));
    cdb.exec("CREATE TABLE contact (username TEXT, remark TEXT, nick_name TEXT)");
    cdb.prepare("INSERT INTO contact VALUES (?, ?, ?)").run("room_demo_1@chatroom", "", "课程实验讨论群");
    cdb.close();

    const mdb = new Database(path.join(backupRoot, "message", "message_0.db"));
    const hash = crypto.createHash("md5").update("room_demo_1@chatroom", "utf8").digest("hex");
    mdb.exec(`CREATE TABLE Name2Id (user_name TEXT); CREATE TABLE "Msg_${hash}" (create_time INTEGER, local_type INTEGER, message_content TEXT)`);
    mdb.prepare("INSERT INTO Name2Id VALUES (?)").run("room_demo_1@chatroom");
    const sec = Math.floor(dayAt / 1000);
    mdb.prepare(`INSERT INTO "Msg_${hash}" VALUES (?, ?, ?)`).run(sec, 25769803825, "<msg><appmsg><title>实验报告&amp;数据.pdf</title><type>6</type></appmsg></msg>");
    mdb.prepare(`INSERT INTO "Msg_${hash}" VALUES (?, ?, ?)`).run(sec, 25769803825, "<msg><appmsg><title>保密纪要.docx</title><type>6</type></appmsg></msg>");
    mdb.close();

    const obs: ObservedItem[] = [
      makeObs({
        sourceLabel: "办公保密群",
        statement: "王总发来文件：保密纪要.docx",
        fromMs: dayAt,
        localOnly: true,
      }),
    ];

    const r = syncWechatFileView({ sourceDir: srcDir, outDir, keepDays: 30, now, observedItems: obs, backupRoot });
    assert.equal(r.classified, 1);
    assert.equal(r.skippedLocalOnly, 1, "即使备份库里也有，见闻库标记 localOnly 的文件绝不可输出");
    assert.ok(fs.existsSync(path.join(outDir, "课程实验讨论群", "2026-12-06", "实验报告&数据.pdf")));
    assert.ok(!fs.existsSync(path.join(outDir, "课程实验讨论群", "2026-12-06", "保密纪要.docx")));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
