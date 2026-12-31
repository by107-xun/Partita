import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeWorkOutcome, prepareOutcomeOutput } from "./outcomeJudge";
import type { JudgeChat } from "./JudgeChat";

function fake(reply: string): { chat: JudgeChat; seen: { user: string }[] } {
  const seen: { user: string }[] = [];
  const chat = (async (req: { user: string }) => { seen.push({ user: req.user }); return reply; }) as unknown as JudgeChat;
  return { chat, seen };
}

test("🧾 结果判定也看「它这一趟实际写下的文件」（代码查过盘的）—— 别只听它最后一句话", async () => {
  const { chat, seen } = fake('{"kind":"done","why":"它写好了 指南.md"}');
  const o = await judgeWorkOutcome(chat, { task: "查资料整理成文档", output: "I'll research it and compile a doc.", written: ["D:\\work\\指南.md（19767 字节）"] });
  assert.equal(o.kind, "done");
  assert.match(seen[0].user, /它这一趟实际写下的文件（代码查过磁盘）：\n· D:\\work\\指南\.md（19767 字节）/);
});

test("🧾 没写文件就不加那一段；一个字没说、也没写东西 → 不问模型，直接 unclear", async () => {
  const { chat, seen } = fake('{"kind":"asked_back","why":"它在问要放哪"}');
  await judgeWorkOutcome(chat, { task: "建个文件", output: "要放在哪个目录？" });
  assert.doesNotMatch(seen[0].user, /实际写下的文件/);
  const empty = fake('{"kind":"done","why":"x"}');
  const o = await judgeWorkOutcome(empty.chat, { task: "建个文件", output: "" });
  assert.equal(o.kind, "unclear");
  assert.equal(empty.seen.length, 0);
});

test("🧾 嘴上没说话、但真写了文件 → 照样拿去判（不再一刀切成「一个字都没输出」）", async () => {
  const { chat, seen } = fake('{"kind":"done","why":"它写好了 a.txt"}');
  const o = await judgeWorkOutcome(chat, { task: "写个 a.txt", output: "", written: ["D:\\a.txt（5 字节）"] });
  assert.equal(o.kind, "done");
  assert.match(seen[0].user, /（没说话）/);
});

test("🧾 超长输出（含长表格/网页正文）首尾保留，不切掉开头完成声明也不误判成截断失败", async () => {
  const longTable = "这次确实是用浏览器直读拿到全部内容了。\n\n" + "| 章节 | 状态 |\n|---|---|\n" + "| 第一章 概论 | 已读 |\n".repeat(260) + "\n以上共 260 行已全部提取完毕。";
  const prepared = prepareOutcomeOutput(longTable);
  assert.ok(prepared.includes("这次确实是用浏览器直读拿到全部内容了"), "必须保留开头结论");
  assert.ok(prepared.includes("以上共 260 行已全部提取完毕"), "必须保留末尾收尾");
  assert.ok(prepared.includes("中间长内容省略"), "必须显式标出省略避免裁判误认输出中断");
  const { chat, seen } = fake('{"kind":"done","why":"已直读并提取全部内容"}');
  const o = await judgeWorkOutcome(chat, { task: "读取网页表格", output: longTable });
  assert.equal(o.kind, "done");
  assert.ok(seen[0].user.includes("这次确实是用浏览器直读拿到全部内容了"));
  assert.ok(seen[0].user.includes("以上共 260 行已全部提取完毕"));
});

test("🛡 即时让桌宠操控浏览器/工具的指令绝不误抽成主人的个人待办", async () => {
  const { isImmediatePetToolCommand } = await import("../conn/memoryExtract");
  assert.equal(isImmediatePetToolCommand("你帮我用playwright开一个浏览器然后打开某网页"), true);
  assert.equal(isImmediatePetToolCommand("看一下现在playwright的界面，帮我读一下内容"), true);
  assert.equal(isImmediatePetToolCommand("帮我打开浏览器查一下资料"), true);
  assert.equal(isImmediatePetToolCommand("帮我打开那个任务栏里边那个地产客户的。"), true);
  assert.equal(isImmediatePetToolCommand("把把网易云的那个界面关掉。"), true);
  assert.equal(isImmediatePetToolCommand("点一下第一个直播间。"), true);
  assert.equal(isImmediatePetToolCommand("帮我记一下明天上午九点开会"), false);
  assert.equal(isImmediatePetToolCommand("提醒我今晚八点打开网页交材料"), false);
  assert.equal(isImmediatePetToolCommand("明天下午三点帮我查一下成绩"), false);
});
