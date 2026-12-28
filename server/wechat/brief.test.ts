import assert from "node:assert/strict";
import { test } from "node:test";
import { decryptedDir, mentionsWechat, wechatDataBlock } from "./brief";

test("💬→🛠 跟微信有关的活：任务书里告诉 dsh 解好的库、他收到的文件（含当月目录）、本机接口在哪；规矩写清只读、别整库复制、别全盘扫", () => {
  const b = wechatDataBlock({
    decrypted: "D:\\wxtool\\backup\\2026-01-02",
    accountRoots: ["D:\\xwechat_files\\wxid_fake_ab12"],
    dashboardUrl: "http://127.0.0.1:5000/",
    now: new Date("2026-12-10T10:00:00Z"),
  });
  assert.match(b, /D:\\wxtool\\backup\\2026-01-02\\message\\message_\*\.db/);
  assert.match(b, /D:\\xwechat_files\\wxid_fake_ab12\\msg\\file\\/);
  assert.match(b, /D:\\xwechat_files\\wxid_fake_ab12\\msg\\file\\2026-12\\/);
  assert.match(b, /http:\/\/127\.0\.0\.1:5000\/api\/contacts\?q=/);
  assert.match(b, /只读/);
  assert.match(b, /别把整个库复制出去/);
  assert.match(b, /别扫整块盘/);
  assert.equal(wechatDataBlock({ decrypted: "", accountRoots: [], dashboardUrl: "" }), "", "什么都不知道就不带");
});

test("💬→🛠 只在像跟微信有关时才带", () => {
  assert.equal(mentionsWechat("把阿强在微信里发的附件找出来"), true);
  assert.equal(mentionsWechat("群里说的那个表"), true);
  assert.equal(mentionsWechat("帮我建个 txt"), false);
});

test("💬→🛠 解好的库在哪：读工具自己的配置；读不到用微信页填的输出目录", () => {
  const read = () => JSON.stringify({ last_backup_data_dir: "D:\\wxtool\\backup\\2026-01-02" });
  assert.equal(decryptedDir("D:\\wxtool", "E:\\out", read), "D:\\wxtool\\backup\\2026-01-02");
  assert.equal(decryptedDir("D:\\wxtool", "E:\\out", () => { throw new Error("没有"); }), "E:\\out");
  assert.equal(decryptedDir("", "E:\\out"), "E:\\out");
});
