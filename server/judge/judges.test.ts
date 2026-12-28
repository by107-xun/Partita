import assert from "node:assert/strict";
import { test } from "node:test";
import type { WorkSkill } from "../../shared/protocol";
import type { JudgeChat, JudgeRequest } from "./JudgeChat";
import { appRunLooksWrong, looksLikeYes } from "../router/decision";
import { obviouslyNoSearch } from "./smallTalk";
import { closeWorklog, initWorklog, logToolRun, setToolFeedback } from "../worklog";
import { AGENT_HUB_CAPABILITY_ID } from "../agenthub/AgentHubWorkProvider";

function fakeChat(reply: string) {
  const seen: JudgeRequest[] = [];
  const chat: JudgeChat = async (req) => { seen.push(req); return reply; };
  return { chat, seen };
}
const NEVER: JudgeChat = async () => { throw new Error("这种情况不该去问模型"); };

const SKILL: WorkSkill = {
  id: "sk_disk", name: "检查磁盘剩余空间", desc: "看看还剩多少", kind: "command",
  target: "Get-PSDrive C", cwd: "", confirm: false, timeoutSec: 0, updatedAt: "",
};
const HUB_SKILL: WorkSkill = {
  id: AGENT_HUB_CAPABILITY_ID, name: "AgentHub 长任务",
  desc: "明确要把多步、耗时、可跨重启的复杂任务交给 AgentHub 时用；简单查看和已有专用能力不用。",
  kind: "agent", target: "{输入}", cwd: "", confirm: false, timeoutSec: 0, updatedAt: "",
};

function capabilityLinesWithRecord(system: string): string[] {
  return system.split("\n").filter((l) => l.startsWith("- id:") && l.includes("【战绩】"));
}

const CAPS = [
  { id: "mcp:天气:get", serverId: "天气", toolName: "get", name: "查天气", description: "查某个城市的天气", risk: "read" as const, destructive: false, trusted: false },
  { id: "mcp:文件:rm", serverId: "文件", toolName: "rm", name: "删文件", description: "删掉一个文件", risk: "act" as const, destructive: true, trusted: false },
];

test("寒暄过滤宁可不跳也别误杀", () => {
  for (const s of ["你好", "嗯嗯", "好的", "晚安", "哈哈哈", "ok"]) {
    assert.equal(obviouslyNoSearch(s), true, `「${s}」是纯寒暄`);
  }
  for (const s of ["今天天气", "帮我打开b站", "prx赢了吗", "好的那你查一下今晚的比赛"]) {
    assert.equal(obviouslyNoSearch(s), false, `「${s}」有内容，得老实走判断器`);
  }
});

test("真要打开的时候别误伤", () => {
  const bili = { kind: "app" as const, name: "打开b站客户端" };
  assert.equal(appRunLooksWrong("打开b站", bili), false);
  assert.equal(appRunLooksWrong("帮我开一下b站", bili), false);
  assert.equal(appRunLooksWrong("b站有新番了看看", bili), false, "提到了技能名里的实词也算沾边");
  assert.equal(appRunLooksWrong("在桌面建个 8.29.md", bili), true);
});

test("★ 这条只管「打开某某」那一类 —— 跑命令和智能体能干的事没有边界，套上去会误伤", () => {
  for (const kind of ["command", "agent"] as const) {
    assert.equal(appRunLooksWrong("在桌面建个 8.29.md", { kind, name: "干活的手" }), false);
  }
});

test("★★ 说出口的答应认得住 —— 不用去点那张卡片", () => {
  for (const t of [
    "好", "好的", "好啊", "好嘞", "行", "行啊", "行吧", "可以", "可以的", "嗯", "嗯嗯", "对",
    "去吧", "来吧", "动手吧", "开始吧", "写吧", "你写吧", "那你写吧", "你去吧", "你弄吧",
    "没问题", "没事", "嗯没问题", "当然", "OK", "yes", "好，动手吧", "那就开始吧",
  ]) assert.equal(looksLikeYes(t), true, t);
});

test("★★ 带一点犹豫/否定/条件的一律不认 —— 认岔了就是替主人点了头", () => {
  for (const t of [
    "先别", "等一下", "不用", "不要", "算了", "再说吧", "停", "取消",
    "不写", "别写了", "先不用", "等会再说",
    "好，但是先备份一下再动手行吗",
    "可以是可以不过你先跟我说清楚要写到哪儿",
  ]) assert.equal(looksLikeYes(t), false, t);
});

test("★ 长句一律交回模型 —— 规则只吃干干净净的那一句", () => {
  assert.equal(looksLikeYes("好的你去写吧不过记得写完告诉我一声"), false);
});

import { isReminderForTodo } from "../router/decision";

test("★ 不是提醒的活照旧：没带「提醒/记一下」的不受这道挡板影响", () => {
  for (const s of ["帮我新建个txt", "帮我打开b站", "明天要开会"]) assert.equal(isReminderForTodo(s), false, s);
});
