import assert from "node:assert/strict";
import { test } from "node:test";
import type { JudgeChat } from "./JudgeChat";
import { MAX_GUESSES, cleanPackageNames, guessMcpPackages } from "./mcpNameJudge";

const say = (reply: string): JudgeChat => async () => reply;

test("模型爱吐 markdown / 中文 / 引号，一律筛掉，只留像包名的", () => {
  assert.deepEqual(cleanPackageNames(`
1. \`@modelcontextprotocol/server-filesystem\`
- mcp-server-git
"playwright-mcp"
这个包可以读文件
@某某/中文包名
`), ["@modelcontextprotocol/server-filesystem", "mcp-server-git", "playwright-mcp"]);

  assert.deepEqual(cleanPackageNames("a, b、c"), ["a", "b", "c"], "逗号顿号都当分隔");
  assert.deepEqual(cleanPackageNames(""), []);
  assert.deepEqual(cleanPackageNames("我不知道"), [], "整句话不是包名");
  assert.deepEqual(cleanPackageNames("npx -y @foo/bar"), [], "带空格的是命令不是包名");
});

test("重复的去掉，猜太多也截住", () => {
  assert.deepEqual(cleanPackageNames("a\na\nb"), ["a", "b"]);
  const many = cleanPackageNames(Array.from({ length: 20 }, (_, i) => `pkg-${i}`).join("\n"));
  assert.equal(many.length, MAX_GUESSES, "再多也挑不过来，而且每个都要查一次");
});

test("猜不出来就空手回来，不编不硬凑", async () => {
  assert.deepEqual(await guessMcpPackages(say("NONE"), "装个能预测彩票的"), []);
  assert.deepEqual(await guessMcpPackages(say("  none  "), "x"), []);
  assert.deepEqual(await guessMcpPackages(say("我也不清楚诶"), "x"), []);
  assert.deepEqual(await guessMcpPackages(say("@a/b"), "   "), [], "主人没说要什么就别问模型");
});

test("模型抽风不该把整条路弄断", async () => {
  const boom: JudgeChat = async () => { throw new Error("超时"); };
  assert.deepEqual(await guessMcpPackages(boom, "装个能读文件的"), []);
});

test("🔒 猜出来的只是候选——真假由 npm 说了算，这里不做任何担保", async () => {
  const guesses = await guessMcpPackages(say("@完全不存在的/包名-xyz\n@modelcontextprotocol/server-filesystem"), "读文件");
  assert.deepEqual(guesses, ["@modelcontextprotocol/server-filesystem"], "中文包名被形状筛掉了，剩下的交给 npm 核");
});
