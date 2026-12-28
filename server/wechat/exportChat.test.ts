import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { exportChatToFile, exportFolderOf, exportLine, exportSinceSec, guessWho, isExportAsk, resolveExportTarget } from "./exportChat";
import type { PullClient, WxMessage, WxSession } from "./pullClient";
import { WX_TYPE } from "./pullClient";

const DESK = "C:\\Users\\someone\\Desktop";

test("📤 认得出「导出聊天记录」；只是问里面说了啥不算", () => {
  assert.equal(isExportAsk("帮我把读书会的所有聊天记录导出一下放到这个文件夹里"), true);
  assert.equal(isExportAsk("把和小林的消息存到桌面"), true);
  assert.equal(isExportAsk("读书会群里今天说了啥"), false);
  assert.equal(isExportAsk("把这个表格导出成 pdf"), false, "没提聊天");
  assert.equal(isExportAsk("从微信聊天记录和电脑里找出与报告相关的消息和文件，汇总成一份新文档放到工作目录"), false, "找材料不是导出");
  assert.equal(isExportAsk("把读书会群里跟报告相关的聊天记录导出来"), true, "明说导出的照旧");
});

test("📤 放哪：写了完整路径用路径；说桌面「X」/ 桌面上的 X 文件夹 → 桌面下的 X；没说 → 桌面", () => {
  assert.equal(exportFolderOf("C:\\Users\\someone\\Desktop\\资料，帮我把读书会的聊天记录导出放这里", DESK), "C:\\Users\\someone\\Desktop\\资料");
  assert.equal(exportFolderOf("导出到桌面「资料」文件夹", DESK), path.join(DESK, "资料"));
  assert.equal(exportFolderOf("导出到桌面上的资料文件夹", DESK), path.join(DESK, "资料"));
  assert.equal(exportFolderOf("把读书会聊天记录导出来", DESK), DESK);
});

test("📤 多早的：所有/没说 → 全部；最近 N 天", () => {
  const now = Date.parse("2026-10-16T12:00:00+08:00");
  assert.equal(exportSinceSec("所有聊天记录", now), 0);
  assert.equal(exportSinceSec("聊天记录", now), 0);
  assert.equal(exportSinceSec("最近三天的聊天记录", now), Math.floor(now / 1000) - 3 * 86400);
});

test("📤 哪个会话：写全了直接认；简称模糊找只有一个才算，好几个就给候选；话里抠对象", () => {
  const ss: WxSession[] = [
    { id: "g1", name: "周末读书会2组", isGroup: true },
    { id: "g2", name: "周末读书会1组", isGroup: true },
    { id: "p1", name: "小林", isGroup: false },
  ];
  assert.equal(resolveExportTarget(ss, "把小林的聊天记录导出", "").hit?.id, "p1");
  assert.equal(resolveExportTarget(ss, "把读书会2组的聊天记录导出", "读书会2组").hit?.id, "g1");
  assert.equal(guessWho("帮我把读书会2组的所有的聊天记录导出一下"), "读书会2组");
  assert.equal(resolveExportTarget(ss, "帮我把读书会2组的所有的聊天记录导出一下", "").hit?.id, "g1", "没有判断器补的对象也认得出");
  const amb = resolveExportTarget(ss, "把读书会的聊天记录导出", "读书会");
  assert.equal(amb.hit, null);
  assert.equal(amb.candidates.length, 2);
  assert.equal(resolveExportTarget(ss, "把读书会的聊天记录导出", "读书会", ["g2"]).hit?.id, "g2", "勾选读取的群优先");
});

const msg = (ts: number, over: Partial<WxMessage>): WxMessage => ({ id: String(ts), sender: "x", name: "阿木", ts, type: WX_TYPE.TEXT, content: "你好", self: false, ...over });

test("📤 写成新文件：带范围和条数、「我」标出来、绝不覆盖；系统目录不写", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-export-"));
  const ts = Math.floor(Date.parse("2026-10-12T19:00:00+08:00") / 1000);
  const client: PullClient = {
    health: async () => true, sessions: async () => [],
    messages: async () => ({ messages: [msg(ts, {}), msg(ts + 60, { self: true, name: "我", content: "周三交" }), msg(ts + 120, { type: WX_TYPE.FILE, content: "[文件] 提纲.docx" })], nextSince: ts + 120, hasMore: false }),
  };
  const s: WxSession = { id: "g1", name: "周末读书会2组", isGroup: true };
  const now = Date.parse("2026-10-16T12:00:00+08:00");
  const a = await exportChatToFile(client, s, path.join(dir, "新建的"), 0, now);
  assert.ok(a.ok && a.file);
  const text = fs.readFileSync(a.file!, "utf8");
  assert.match(text, /共 3 条/);
  assert.match(text, /19:01 我：周三交/);
  assert.match(text, /\[文件\] 提纲\.docx/);
  const b = await exportChatToFile(client, s, path.join(dir, "新建的"), 0, now);
  assert.notEqual(b.file, a.file, "重名不覆盖");
  assert.match(b.file!, /\(2\)\.txt$/);
  const c = await exportChatToFile(client, s, "C:\\Windows\\Temp", 0, now);
  assert.equal(c.ok, false);
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(exportLine(msg(ts, { content: "" })).endsWith("[非文字消息]"), true);
});

test("📤 没说放哪 → 控制台里定的那个文件夹；说了桌面还是桌面", () => {
  assert.equal(exportFolderOf("把读书会聊天记录导出来", DESK, "D:\产出"), "D:\产出");
  assert.equal(exportFolderOf("把读书会聊天记录导出到桌面", DESK, "D:\产出"), DESK);
});
