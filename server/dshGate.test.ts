import assert from "node:assert/strict";
import { test } from "node:test";
import { apply, compileGateRules, gateFloorOf, name } from "./dshGate.mjs";
import { floorHit, gatePatchYaml, gateRules } from "./workPolicy";

const rules = compileGateRules(JSON.parse(JSON.stringify(gateRules())));
const WS = "E:\\agent_test\\gateA";

test("★★★ 工作目录里面写 .bat —— 以前 dsh 一声不吭，现在要回来问", () => {
  assert.match(gateFloorOf(rules, "write", { file_path: `${WS}\\go.bat`, content: "echo hi" }, WS), /能被执行/);
  assert.match(gateFloorOf(rules, "write", { file_path: "go.bat", content: "x" }, WS), /能被执行/, "相对路径也认");
  assert.match(
    gateFloorOf(rules, "str_replace_editor", { command: "create", path: `${WS}\\x.ps1`, file_text: "..." }, WS),
    /能被执行/, "编辑器新建一个 .ps1 也算",
  );
});

test("★★ 工作目录里面的普通读写和普通命令 —— 一律放行，不许把主人问烦", () => {
  assert.equal(gateFloorOf(rules, "write", { file_path: `${WS}\\note.txt`, content: "ok" }, WS), "");
  assert.equal(gateFloorOf(rules, "read", { file_path: `${WS}\\app.js` }, WS), "", "读 .js 是在读代码，不许拦");
  assert.equal(gateFloorOf(rules, "str_replace_editor", { command: "view", path: `${WS}\\run.bat` }, WS), "", "编辑器的 view 是读");
  assert.equal(gateFloorOf(rules, "pwsh", { command: "Get-ChildItem" }, WS), "");
  assert.equal(gateFloorOf(rules, "pwsh", { command: "python gen.py" }, WS), "");
  assert.equal(gateFloorOf(rules, "pwsh", { command: `Set-Content -Path '${WS}\\a.txt' -Value x` }, WS), "");
});

test("★★ 命令里的提权 / 改机器 / 整片删除 / 装东西 —— 在工作目录里也要问", () => {
  const cases: [string, RegExp][] = [
    ["Start-Process pwsh -Verb RunAs", /提权/],
    ['reg add "HKCU\\Software\\X" /v Y /d 1', /改这台机器/],
    ["Remove-Item .\\sub -Recurse -Force", /整片删除/],
    ["winget install Foo", /装东西/],
    ["pip install python-pptx", /装东西/],
  ];
  for (const [cmd, why] of cases) assert.match(gateFloorOf(rules, "pwsh", { command: cmd }, WS), why, cmd);
});

test("★★★ AgentHub 那几个目录：读都不许读", () => {
  assert.match(gateFloorOf(rules, "read", { file_path: "E:\\subagent\\agent-hub\\src\\main.ts" }, WS), /不许动/);
  assert.match(gateFloorOf(rules, "pwsh", { command: "Get-Content D:\\agent-hub\\x.txt" }, WS), /不许动/);
});

test("★★★ 两边判得一样 —— 规则只有一份（workPolicy），dsh 那道闸照着判", () => {
  const cases = [
    { tool: "write", path: `${WS}\\go.bat`, command: "" },
    { tool: "write", path: "E:\\x\\run.bat", command: "" },
    { tool: "write", path: "E:\\subagent\\agent-hub\\src\\main.ts", command: "" },
    { tool: "write", path: `${WS}\\note.txt`, command: "" },
    { tool: "pwsh", path: "", command: "winget install Foo" },
    { tool: "pwsh", path: "", command: "E:\\dl\\workbuddy-setup.exe /S" },
    { tool: "pwsh", path: "", command: "Start-Process pwsh -Verb RunAs" },
    { tool: "pwsh", path: "", command: "sudo rm /etc/hosts" },
    { tool: "pwsh", path: "", command: 'reg add "HKLM\\Software\\X" /v Y /d 1' },
    { tool: "pwsh", path: "", command: "sc create evil binPath= C:\\x.exe" },
    { tool: "pwsh", path: "", command: "netsh advfirewall set allprofiles state off" },
    { tool: "pwsh", path: "", command: "Remove-Item 'E:\\agent_test' -Recurse -Force" },
    { tool: "pwsh", path: "", command: "Get-Date" },
    { tool: "pwsh", path: "", command: "Set-Content -Path 'E:\\agent_test\\a.txt' -Value x" },
    { tool: "pwsh", path: "", command: 'curl.exe -sS -o "E:\\agent_test\\dlA\\x.html" https://www.example.com/' },
    { tool: "pwsh", path: "", command: "Invoke-WebRequest https://x.com/tool.exe -OutFile E:\\agent_test\\dlA\\tool.exe" },
  ];
  for (const f of cases) {
    const args = f.path ? { file_path: f.path, content: "x" } : { command: f.command };
    assert.equal(gateFloorOf(rules, f.tool, args, WS), floorHit(f), JSON.stringify(f));
  }
});

test("★ 插件长得像 dsh 认的样子：命中就回 ask，没命中就交给下一个", async () => {
  assert.equal(name, "partita-gate");
  const handlers: Record<string, (exec: unknown, next: () => Promise<unknown>) => Promise<{ kind: string; reason?: string }>> = {};
  apply({ on: (ev: string, fn: (typeof handlers)[string]) => { handlers[ev] = fn; } }, gateRules());
  const gate = handlers["tools/pre-execute"];
  assert.ok(gate, "得挂在 tools/pre-execute 上");
  const agent = { session: { header: { cwd: WS } } };
  const allow = async () => ({ kind: "allow" });
  const hit = await gate({ name: "write", arguments: { file_path: "go.bat", content: "x" }, agent }, allow);
  assert.equal(hit.kind, "ask");
  assert.match(String(hit.reason), /Partita 硬地板/);
  assert.equal((await gate({ name: "write", arguments: { file_path: "a.txt", content: "x" }, agent }, allow)).kind, "allow");
});

test("★★ 闸门自己出错 → 按要问处理，绝不按放行", async () => {
  const handlers: Record<string, (exec: unknown, next: () => Promise<unknown>) => Promise<{ kind: string }>> = {};
  apply({ on: (ev: string, fn: (typeof handlers)[string]) => { handlers[ev] = fn; } }, gateRules());
  const boom = { get name(): string { throw new Error("坏掉的参数"); } };
  assert.equal((await handlers["tools/pre-execute"](boom, async () => ({ kind: "allow" }))).kind, "ask");
});

test("★ 坏掉的规则跳过，不许把整道闸带崩；带 g 的正则不许判第二次就错", () => {
  const r = compileGateRules({ commandRules: [{ why: "坏的", re: "(", flags: "" }, { why: "好的", re: "danger", flags: "gi" }] });
  assert.equal(r.commandRules.length, 1);
  assert.equal(gateFloorOf(r, "pwsh", { command: "DANGER now" }, WS), "好的");
  assert.equal(gateFloorOf(r, "pwsh", { command: "DANGER now" }, WS), "好的", "第二次也得判对");
});

test("★★ 那一层配置：config 是 JSON，路径和正则里的反斜杠不许被吃掉", () => {
  const y = gatePatchYaml("file:///D:/demo-workspace/demo%20plan/.dsh/partita-gate.mjs", gateRules());
  assert.match(y, /^- insert:$/m);
  assert.match(y, /id: partita-gate/);
  const line = y.split("\n").find((l) => l.trimStart().startsWith("config: "))!;
  const cfg = JSON.parse(line.trim().slice("config: ".length));
  assert.deepEqual(cfg, gateRules());
  assert.ok(cfg.offLimits.includes("E:\\subagent\\agent-hub"), "Windows 路径原样回来");
  const re = new RegExp(cfg.commandRules[0].re, cfg.commandRules[0].flags);
  assert.ok(re.test("Start-Process pwsh -Verb RunAs"), "正则原样回来");
});

test("🧰 工具挂进 dsh 的配置：有才写；环境和命令是 JSON（Windows 路径不被 YAML 吃掉）", () => {
  const url = "file:///E:/x/partita-gate.mjs";
  assert.doesNotMatch(gatePatchYaml(url, gateRules()), /partita-tools/);
  const y = gatePatchYaml(url, gateRules(), { command: "C:\\Program Files\\nodejs\\node.exe", args: ["E:\\x y\\partita-tools.mjs"], env: { SystemRoot: "C:\\Windows" } });
  assert.match(y, /- id: partita-tools/);
  assert.match(y, /dsh-mcp-client/);
  const line = y.split("\n").find((l) => l.includes('"serverName"'))!;
  const cfg = JSON.parse(line.slice(line.indexOf("{")));
  assert.equal(cfg.serverName, "partita");
  assert.equal(cfg.command, "C:\\Program Files\\nodejs\\node.exe");
  assert.deepEqual(cfg.args, ["E:\\x y\\partita-tools.mjs"]);
});

test("🧹 闸门与 workPolicy 一致：任务文件夹内清临时子目录放行，素材/产出/越界/普通目录仍拦（2026-11-20）", () => {
  const taskWs = "E:\\产出\\桌宠任务\\1120-星图汇总";
  const cmds = [
    "Remove-Item .\\_tmp_pptx -Recurse -Force",
    `Remove-Item -LiteralPath "${taskWs}\\.partita-tmp" -Recurse -Force`,
    "rm -rf ./_unpack",
    "Remove-Item .\\素材 -Recurse -Force",
    "Remove-Item .\\产出 -Recurse -Force",
    "Remove-Item . -Recurse -Force",
    "Remove-Item ..\\其他任务 -Recurse",
    "Remove-Item .\\_tmp -Recurse; echo hi",
  ];
  for (const cmd of cmds) {
    assert.equal(
      gateFloorOf(rules, "pwsh", { command: cmd }, taskWs),
      floorHit({ tool: "pwsh", path: "", command: cmd }, taskWs),
      cmd,
    );
  }
  assert.equal(gateFloorOf(rules, "pwsh", { command: "Remove-Item .\\_tmp_pptx -Recurse -Force" }, taskWs), "");
  assert.match(gateFloorOf(rules, "pwsh", { command: "Remove-Item .\\素材 -Recurse -Force" }, taskWs), /整片删除/);
  assert.match(gateFloorOf(rules, "pwsh", { command: "Remove-Item .\\_tmp_pptx -Recurse -Force" }, WS), /整片删除/);
});

test("📝 任务文件夹里写 .js / .sh 源码不问；.bat / .ps1 照旧问；文件夹外面写 .js 照旧问（主人 11-30：一趟活问了 3 次改 app.js）", () => {
  const ws = "C:\\Users\\me\\Desktop\\tasks\\job1";
  const write = (p: string) => gateFloorOf(rules, "write_file", { path: p, content: "x" }, ws);
  assert.equal(write(`${ws}\\out\\app\\assets\\app.js`), "");
  assert.equal(write("out\\build.sh"), "", "相对路径也按任务文件夹算");
  assert.equal(write(`${ws}\\out\\run.bat`), "写一个能被执行的文件");
  assert.equal(write(`${ws}\\out\\setup.ps1`), "写一个能被执行的文件");
  assert.equal(write("C:\\Users\\me\\Desktop\\other\\app.js"), "写一个能被执行的文件", "任务文件夹外面");
  assert.equal(gateFloorOf(rules, "write_file", { path: `${ws}\\out\\app.js`, content: "x" }, ""), "写一个能被执行的文件", "不知道任务文件夹在哪：照旧问");
});
