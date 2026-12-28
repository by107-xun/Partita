import assert from "node:assert/strict";
import { test } from "node:test";
import { describeStep, describeToolCall, pickPermissionOption, resultSpeaker, spokenAsk, spokenCommand, spokenPermit } from "./dshAcpDecide";

const DSH_OPTIONS = [
  { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
  { optionId: "reject-once", name: "Reject", kind: "reject_once" },
];

test("★★ 收场只许一个口：办完的一律由收尾汇报说，没起来的由回复说，叫停的谁都不说", () => {
  assert.equal(resultSpeaker("finished", false), "report");
  assert.equal(resultSpeaker("finished", true), "report");
  assert.equal(resultSpeaker("crashed", true), "reply", "没起来：回复里那句「这会儿动不了手」就是结果");
  assert.equal(resultSpeaker("crashed", false), "report", "跑到一半崩了：回复早说过「在办了」，得有人补这一句");
  assert.equal(resultSpeaker("cancelled", true), "nobody", "是他让停的");
  assert.equal(resultSpeaker("cancelled", false), "nobody");
});

test("★ 主人点头 / 摇头，各挑对应那一项", () => {
  assert.equal(pickPermissionOption(DSH_OPTIONS, "allow"), "allow-once");
  assert.equal(pickPermissionOption(DSH_OPTIONS, "reject"), "reject-once");
});

test("★★★ 绝不许挑 always —— 一次点头变永久授权，那不叫授权", () => {
  const withAlways = [
    { optionId: "allow-always", kind: "allow_always" },
    { optionId: "reject-always", kind: "reject_always" },
  ];
  assert.equal(pickPermissionOption(withAlways, "allow"), null, "只剩永久那档，宁可不选");
  assert.equal(pickPermissionOption(withAlways, "reject"), null);
  assert.equal(pickPermissionOption([...withAlways, ...DSH_OPTIONS], "allow"), "allow-once");
});

test("★★ 认的是 kind，不是 optionId 的字面值", () => {
  const odd = [
    { optionId: "yes-please-42", kind: "allow_once" },
    { optionId: "nope-7", kind: "reject_once" },
  ];
  assert.equal(pickPermissionOption(odd, "allow"), "yes-please-42");
  assert.equal(pickPermissionOption(odd, "reject"), "nope-7");
});

test("★ kind 缺了才退回看 id，而且仍然只认 once 那一档", () => {
  assert.equal(pickPermissionOption([{ optionId: "allow_once" }], "allow"), "allow_once");
  assert.equal(pickPermissionOption([{ optionId: "allow-once" }], "allow"), "allow-once");
  assert.equal(pickPermissionOption([{ optionId: "allowAlways" }], "allow"), null, "id 里带 always 的也不许挑");
});

test("★ 一个选项都给不出 → null，调用方按拒绝处理（fail closed）", () => {
  assert.equal(pickPermissionOption([], "allow"), null);
  assert.equal(pickPermissionOption([{ optionId: "maybe", kind: "something_else" }], "allow"), null);
});

const REAL_WRITE = {
  sessionUpdate: "tool_call",
  toolCallId: "call_00_4ZDTrTefAB1eaHXhhPym0483",
  title: "write",
  kind: "other",
  status: "in_progress",
  rawInput: { file_path: "E:\\agent_test\\dump_probe.txt", content: "x" },
};

test("★★★ title 就是工具名 —— 说人话得靠 rawInput", () => {
  assert.equal(describeToolCall(REAL_WRITE), "写 E:\\agent_test\\dump_probe.txt");
  assert.equal(describeStep(REAL_WRITE), "在写 E:\\agent_test\\dump_probe.txt");
});

test("★★ 各种工具都得说出【动的是什么】", () => {
  assert.equal(describeToolCall({ title: "str_replace_editor", rawInput: { path: "E:\\a.md" } }), "改 E:\\a.md");
  assert.equal(describeToolCall({ title: "read", rawInput: { file_path: "E:\\a.md" } }), "读 E:\\a.md");
  assert.equal(describeToolCall({ title: "pwsh", rawInput: { command: "curl -o a.exe https://x" } }), "跑 curl -o a.exe https://x");
  assert.equal(describeToolCall({ title: "web_search", rawInput: { query: "workbuddy 下载" } }), "查 workbuddy 下载");
  assert.equal(describeToolCall({ title: "jobs" }), "用 jobs");
  assert.equal(describeToolCall({}), "");
});

test("★★ 只有真跑完那一下才报完成 —— pending/in_progress 都还没发生", () => {
  const done = { ...REAL_WRITE, sessionUpdate: "tool_call_update", status: "completed" };
  assert.equal(describeStep(done), "写 E:\\agent_test\\dump_probe.txt——好了");
  assert.equal(describeStep({ ...done, status: "failed" }), "写 E:\\agent_test\\dump_probe.txt——没成");
  assert.equal(describeStep({ ...done, status: "in_progress" }), "");
  assert.equal(describeStep({ ...done, status: "pending" }), "");
});

test("★ 说不出话就返回空串，别硬凑一句", () => {
  assert.equal(describeStep({}), "");
  assert.equal(describeStep({ sessionUpdate: "agent_message_chunk", content: "..." }), "");
});

test("★★★ 路径只留末两段 —— 整条路径念不出来", () => {
  assert.equal(spokenPermit("写 E:\\agent_test\\acp_probe.txt"), "写 agent_test 里的 acp_probe.txt");
  assert.equal(spokenPermit("改 C:\\Users\\a\\Desktop\\note.md"), "改 Desktop 里的 note.md");
  assert.equal(spokenPermit("读 a.txt"), "读 a.txt");
});

test("★★ 命令只说【在干什么】，参数一律不念", () => {
  assert.equal(spokenPermit("跑 curl -o a.exe https://x.cn/very/long/url"), "跑一条 curl 命令");
  assert.equal(spokenPermit("跑 curl.exe -sL https://x"), "跑一条 curl 命令", ".exe 后缀也别念");
});

test("★★★ 多行脚本别只念头一个词 —— 挑最有分量的那条", () => {
  assert.equal(
    spokenCommand("Write-Output '--- Remove-Item -Recurse ---'\nRemove-Item -Path 'E:\\a\\sub' -Recurse -Force"),
    "跑一段命令（里面有 Remove-Item）",
  );
  assert.equal(
    spokenCommand("$dst='C:\\Users\\me\\Documents\\partita-备份\\20260911'; if (-not (Test-Path $dst)) { New-Item -ItemType Directory -Path $dst | Out-Null }; Copy-Item -LiteralPath $p -Destination $dst"),
    "跑一段命令（里面有 Copy-Item）",
    "变量赋值、if、Test-Path 都不值得念",
  );
});

test("★ 一条命令照旧：只说命令名，参数不念", () => {
  assert.equal(spokenCommand("curl.exe -sL https://x"), "跑一条 curl 命令");
  assert.equal(spokenCommand("Get-Date"), "跑一条 Get-Date 命令");
  assert.equal(spokenCommand("Get-ChildItem E:\\a | Select-Object Name"), "跑一条 Get-ChildItem 命令", "管道还是一条");
  assert.equal(spokenCommand(""), "跑条命令");
});

test("★ 有命令就从完整命令里挑 —— 标题是截过 60 个字的", () => {
  const long = `Write-Output '${"x".repeat(80)}'; Remove-Item -Path 'E:\\a\\sub' -Recurse`;
  assert.equal(spokenAsk(`跑 ${long.slice(0, 60)}`, { tool: "pwsh", path: "", command: long }), "跑一段命令（里面有 Remove-Item）");
  assert.equal(spokenAsk("写 E:\\agent_test\\hi.bat", { tool: "write", path: "E:\\agent_test\\hi.bat", command: "" }), "写 agent_test 里的 hi.bat");
});

test("★ 短就原样，长就截 —— 那句话得能一口气说完", () => {
  assert.equal(spokenPermit("查 workbuddy 下载"), "查 workbuddy 下载");
  assert.ok(spokenPermit("查 " + "长".repeat(40)).length <= 20);
  assert.equal(spokenPermit(""), "动个东西", "什么都没有也别念空");
});

