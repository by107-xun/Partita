import assert from "node:assert/strict";
import { test } from "node:test";
import { askLine, decidePermit, floorHit, grantScopeOf, seedGrants, spokenFloor, targetOf, targetsOf, under, workspaceOf, type AutoLevel, type PolicyInput } from "./workPolicy";

const WS = "C:\\Users\\me\\Desktop";

function ask(over: Partial<PolicyInput> & { path?: string; command?: string } = {}) {
  const { path: p = "", command: c = "", ...rest } = over;
  const input: PolicyInput = {
    facts: { tool: "pwsh", path: p, command: c },
    level: "hands_off",
    workspace: WS,
    granted: [],
    askedThisRun: false,
    ...rest,
  };
  return decidePermit(input);
}

test("★★★ 真机原样复现：hands_off 档下，越界写 E:\\ 曾经【一次都没问过】", () => {
  const v = ask({ command: "Set-Content -Path 'E:\\agent_test\\pack_probe.txt' -Value 'x'" });
  assert.equal(v.plan, "ask");
  assert.match(v.why, /越界/);
});

test("★★★ 点头授权的是【那个文件夹】，不是那一个文件", () => {
  const first = ask({ command: "New-Item -Path 'E:\\agent_test\\a.txt'" });
  assert.equal(first.plan, "ask");
  assert.equal(first.grantOnYes, "E:\\agent_test", "授权范围该是目录");

  const granted = [first.grantOnYes!];
  assert.equal(ask({ command: "Set-Content -Path 'E:\\agent_test\\a.txt' -Value 'y'", granted }).plan, "auto");
  const second = ask({ command: "Set-Content -Path 'E:\\agent_test\\b.txt' -Value 'z'", granted });
  assert.equal(second.plan, "auto");
  assert.match(second.why, /点过头/);
  assert.equal(ask({ command: "Set-Content -Path 'D:\\别处\\c.txt'", granted }).plan, "ask");
});

test("★ 授权范围：判错也要错在【偏窄】那一侧", () => {
  assert.equal(grantScopeOf("E:\\a\\b\\c.txt"), "E:\\a\\b");
  assert.equal(grantScopeOf("E:\\a\\b"), "E:\\a\\b");
  assert.equal(grantScopeOf("E:\\x.txt"), "E:\\x.txt");
  assert.equal(grantScopeOf("E:\\a\\.gitignore"), "E:\\a\\.gitignore");
  assert.equal(grantScopeOf(""), "");
});

test("★★ 主人自己点名的地方 = 他已经授权的地方，一次都不问", () => {
  const granted = seedGrants("E:\\agent_test");
  const v = ask({ command: "Set-Content -Path 'E:\\agent_test\\deep\\x.txt' -Value 'z'", granted });
  assert.equal(v.plan, "auto");
});

const FLOORS: [string, { path?: string; command?: string }][] = [
  ["写可执行文件", { path: "E:\\x\\run.bat" }],
  ["装东西", { command: "winget install Foo" }],
  ["装东西·安装器", { command: "E:\\dl\\workbuddy-setup.exe /S" }],
  ["提权", { command: "Start-Process pwsh -Verb RunAs" }],
  ["提权·sudo", { command: "sudo rm /etc/hosts" }],
  ["改机器·注册表", { command: 'reg add "HKLM\\Software\\X" /v Y /d 1' }],
  ["改机器·服务", { command: "sc create evil binPath= C:\\x.exe" }],
  ["改机器·防火墙", { command: "netsh advfirewall set allprofiles state off" }],
  ["整片删除", { command: "Remove-Item 'E:\\agent_test' -Recurse -Force" }],
  ["系统目录", { path: "C:\\Windows\\System32\\drivers\\etc\\hosts" }],
  ["不许动的地方", { path: "E:\\subagent\\agent-hub\\src\\main.ts" }],
];

for (const [name, f] of FLOORS) {
  test(`硬地板「${name}」：三档都得问`, () => {
    for (const level of ["ask_each", "per_job", "hands_off"] as AutoLevel[]) {
      const v = ask({ ...f, level, askedThisRun: true });
      assert.equal(v.plan, "floor", `${name} 在 ${level} 档漏了`);
    }
  });
}

test("★★ 硬地板【不吃已授权】—— 点过头也不许攒成通行证", () => {
  const granted = seedGrants("E:\\agent_test");
  const v = ask({ path: "E:\\agent_test\\go.bat", granted });
  assert.equal(v.plan, "floor");
  assert.equal(v.grantOnYes, null, "硬地板过了也绝不能记进 granted");
});

test("★★ 硬地板在【工作目录里面】也算 —— 沙箱管不了这一层", () => {
  const v = ask({ path: `${WS}\\go.bat` });
  assert.equal(v.plan, "floor");
});

test("★ 看不出要动哪儿 → 问。绝不因为「解析不出来」就放行", () => {
  const v = ask({ command: "some-opaque-tool --do-it" });
  assert.equal(v.plan, "ask");
  assert.match(v.why, /看不出/);
  assert.equal(v.grantOnYes, null, "都不知道是哪儿，别记进授权");
});

test("ask_each：每一次越界都问，攒不下授权", () => {
  const v = ask({ command: "Set-Content -Path 'E:\\a\\1.txt'", level: "ask_each", askedThisRun: true });
  assert.equal(v.plan, "ask");
});

test("per_job：一趟里问过一次，后面的越界就不再问", () => {
  const v = ask({ command: "Set-Content -Path 'E:\\b\\1.txt'", level: "per_job", askedThisRun: true });
  assert.equal(v.plan, "auto");
  assert.match(v.why, /per_job/);
});

test("工作目录里面的普通读写 → 放行（正常根本走不到这儿，dsh 不问）", () => {
  const v = ask({ path: `${WS}\\note.txt` });
  assert.equal(v.plan, "auto");
});

test("under：认得出父子、认得出同一个，不被大小写和尾斜杠骗", () => {
  assert.ok(under("E:\\a\\b\\c.txt", "E:\\a"));
  assert.ok(under("E:\\A\\B", "e:\\a"));
  assert.ok(under("E:\\a\\", "E:\\a"));
  assert.ok(!under("E:\\ab", "E:\\a"), "E:\\ab 不在 E:\\a 底下——别拿前缀当父子");
  assert.ok(!under("", "E:\\a"));
});

test("targetOf：有 path 用 path，没有就从命令里捞绝对路径", () => {
  assert.equal(targetOf({ tool: "write", path: "E:\\x\\1.txt", command: "" }), "E:\\x\\1.txt");
  assert.equal(targetOf({ tool: "pwsh", path: "", command: "Set-Content -Path 'D:\\y\\2.txt' -Value z" }), "D:\\y\\2.txt");
  assert.equal(targetOf({ tool: "pwsh", path: "", command: "Get-Date" }), "");
});

test("floorHit：没命中就返回空串（别让「有理由」和「没理由」都是真值）", () => {
  assert.equal(floorHit({ tool: "write", path: "E:\\a\\1.txt", command: "" }), "");
});

test("seedGrants：去重、去空、不被大小写骗", () => {
  assert.deepEqual(seedGrants("E:\\a", "", null, "e:\\A", "D:\\b"), ["E:\\a", "D:\\b"]);
});

test("★★★ 多行脚本第一行是 Write-Output —— 问的时候得说出【会整片删除】", () => {
  const v = ask({ command: "Write-Output '--- Remove-Item -Recurse ---'\nRemove-Item -Path 'E:\\agent_test\\gateA\\sub' -Recurse -Force" });
  assert.equal(v.plan, "floor");
  assert.equal(spokenFloor(v.why), "会整片删除");
});

test("★ 每一类硬地板都说得出为什么，而且说的是人话", () => {
  for (const [, f] of FLOORS) {
    const said = spokenFloor(ask(f).why);
    assert.ok(said.length > 0 && said.length <= 20, `${said}（太长或是空的）`);
    assert.doesNotMatch(said, /硬地板：/, "内部前缀不许念出去");
  }
  assert.equal(spokenFloor("表外的新理由"), "表外的新理由", "表外的原样念，别吞掉");
});

test("★★★ 命令里好几个地方：只要有一个在外面就得问 —— 别被第一个骗", () => {
  const v = ask({ command: `Copy-Item '${WS}\\a.txt' 'D:\\别处\\a.txt'` });
  assert.equal(v.plan, "ask");
  assert.match(v.why, /D:\\别处/);
  assert.deepEqual(targetsOf({ tool: "pwsh", path: "", command: `Copy-Item '${WS}\\a.txt' 'D:\\别处\\a.txt'` }), [`${WS}\\a.txt`, "D:\\别处\\a.txt"]);
});

test("★★ 命令里的网址不是地方 —— https:// 那段 s:/ 不许被认成 s 盘（）", () => {
  const cmd = `curl.exe -sS -o '${WS}\\example.html' https://www.example.com/`;
  assert.deepEqual(targetsOf({ tool: "pwsh", path: "", command: cmd }), [`${WS}\\example.html`]);
  assert.equal(ask({ command: cmd }).plan, "auto", "写的就在工作目录里，网址不该让它变成越界");
  const out = ask({ command: "curl.exe -sS -o 'D:\\下载\\x.html' https://www.example.com/" });
  assert.equal(out.plan, "ask");
  assert.equal(out.grantOnYes, "D:\\下载");
});

test("★★★ 点名的是个文件 —— 工作目录是它所在的文件夹（退回了桌面）", () => {
  const kind = (m: Record<string, "dir" | "file">) => (p: string) => m[p] ?? "none";
  const f = "E:\\agent_test\\dlB\\example.html";
  assert.equal(workspaceOf(f, kind({ [f]: "file" })), "E:\\agent_test\\dlB");
  assert.equal(workspaceOf(f, kind({})), "E:\\agent_test\\dlB");
  assert.equal(workspaceOf("E:\\agent_test\\dlB", kind({ "E:\\agent_test\\dlB": "dir" })), "E:\\agent_test\\dlB");
  assert.equal(workspaceOf("E:\\agent_test\\新目录", kind({})), "E:\\agent_test\\新目录", "看不出扩展名的新地方照旧建目录");
  assert.equal(workspaceOf("E:\\proj\\v1.2", kind({ "E:\\proj\\v1.2": "dir" })), "E:\\proj\\v1.2");
  assert.equal(workspaceOf("E:\\a.txt", kind({})), "");
});

test("★★ 硬地板也看每一个地方：第二个路径进了系统目录一样拦", () => {
  assert.match(floorHit({ tool: "pwsh", path: "", command: `Copy-Item '${WS}\\x.dll' 'C:\\Windows\\System32\\x.dll'` }), /系统目录/);
});

test("★★ 备份目录是我们自己让它备的 —— 往那儿写不许再问主人", () => {
  const backup = "C:\\Users\\me\\Documents\\partita-备份";
  const v = ask({
    command: `$dst='${backup}\\20260911'; Copy-Item -LiteralPath '${WS}\\sub\\a.txt' -Destination $dst`,
    granted: seedGrants(WS, backup),
  });
  assert.equal(v.plan, "auto");
});

test("★★ 问出口那句：硬地板说理由，越界说地方 —— 不许只念一个命令名", () => {
  assert.equal(askLine("跑一条 Remove-Item 命令", ask({ command: "Remove-Item .\\sub -Recurse" })), "我得跑一条 Remove-Item 命令——会整片删除，行吗？");
  assert.equal(askLine("写 别处 里的 a.txt", ask({ path: "D:\\别处\\a.txt" })), "我得写 别处 里的 a.txt——要动工作目录外面的「D 盘的 别处」，行吗？");
  assert.equal(askLine("写 x 里的 b.txt", ask({ path: "E:\\a\\x\\b.txt" })), "我得写 x 里的 b.txt——要动工作目录外面的「a 里的 x」，行吗？");
  assert.equal(askLine("跑一条 some-opaque-tool 命令", ask({ command: "some-opaque-tool --do-it" })), "我得跑一条 some-opaque-tool 命令，行吗？", "看不出动哪儿就别编一个地方");
});

test("🛡 引号里的路径带空格要整段算：系统目录躲不过硬地板；调用符后面的 .exe 是拿来跑的程序，不算要动的地方（2026-11-02）", () => {
  assert.deepEqual(targetsOf({ tool: "pwsh", path: "", command: 'Remove-Item "C:\\Program Files\\某软件\\x.txt"' }), ["C:\\Program Files\\某软件\\x.txt"]);
  assert.match(floorHit({ tool: "pwsh", path: "", command: "Move-Item 'C:\\Windows\\System32\\a.dll' 'E:\\b.dll'" }), /系统目录/);
  assert.deepEqual(targetsOf({ tool: "pwsh", path: "", command: '& "C:\\Program Files\\nodejs\\node.exe" "E:\\my work\\a.mjs"' }), ["E:\\my work\\a.mjs"]);
  assert.deepEqual(targetsOf({ tool: "pwsh", path: "", command: 'Copy-Item "C:\\Program Files\\a.exe" "E:\\b c\\a.exe"' }), ["C:\\Program Files\\a.exe", "E:\\b c\\a.exe"], "不是拿来跑的 .exe 照算");
  assert.deepEqual(targetsOf({ tool: "pwsh", path: "", command: "python -c \"open(r'E:\\a b\\c.txt')\"" }), ["E:\\a b\\c.txt"]);
  assert.deepEqual(targetsOf({ tool: "pwsh", path: "", command: "curl https://x.com/a -o E:\\b\\c.txt" }), ["E:\\b\\c.txt"], "不带引号的照旧到空格为止，网址不算盘符");
});

test("🧰 桌宠自己给的工具不问主人；别的 mcp 工具照旧问（2026-11-02）", () => {
  const base = { level: "hands_off" as AutoLevel, workspace: "E:\\w", granted: [], askedThisRun: false };
  assert.equal(decidePermit({ ...base, facts: { tool: "mcp__partita__excel_recalc", path: "", command: "" } }).plan, "auto");
  assert.equal(decidePermit({ ...base, facts: { tool: "mcp__别的__删库", path: "", command: "" } }).plan, "ask");
});

test("🧹 dsh 在任务文件夹内清理单个临时子目录不撞整片删除硬地板；素材/产出/根目录/越界/普通目录仍严守（2026-11-20）", () => {
  const taskWs = "E:\\产出\\桌宠任务\\1120-星图汇总";
  const inTask = (command: string) => decidePermit({
    facts: { tool: "pwsh", path: "", command },
    level: "hands_off",
    workspace: taskWs,
    granted: [],
    askedThisRun: false,
  });
  assert.equal(inTask("Remove-Item .\\_tmp_pptx -Recurse -Force").plan, "auto");
  assert.equal(inTask(`Remove-Item -LiteralPath "${taskWs}\\.partita-tmp" -Recurse -Force -ErrorAction SilentlyContinue`).plan, "auto");
  assert.equal(inTask("rm -rf ./_unpack").plan, "auto");
  assert.equal(inTask("rmdir /s /q work_tmp").plan, "auto");
  assert.equal(inTask("Remove-Item .\\素材 -Recurse -Force").plan, "floor");
  assert.equal(inTask("Remove-Item .\\产出\\草稿 -Recurse -Force").plan, "floor");
  assert.equal(inTask("Remove-Item . -Recurse -Force").plan, "floor");
  assert.equal(inTask(`Remove-Item "${taskWs}" -Recurse -Force`).plan, "floor");
  assert.equal(inTask("Remove-Item .\\_tmp\\* -Recurse -Force").plan, "floor");
  assert.equal(inTask("Remove-Item ..\\其他任务 -Recurse -Force").plan, "floor");
  assert.equal(inTask("Remove-Item .\\_tmp -Recurse; echo hi").plan, "floor");
  assert.equal(inTask("Remove-Item 'E:\\别处\\tmp' -Recurse -Force").plan, "floor");
  assert.equal(ask({ command: "Remove-Item .\\_tmp -Recurse -Force" }).plan, "floor");
  assert.equal(decidePermit({
    facts: { tool: "pwsh", path: "", command: "Remove-Item .\\1120-星图汇总 -Recurse -Force" },
    level: "hands_off", workspace: "E:\\产出\\桌宠任务", granted: [], askedThisRun: false,
  }).plan, "floor");
});

test("🔒 隐私模式开启时：SSH 远控与外发命令即使已授权或关了外发询问，也一律落硬地板", () => {
  const ssh = decidePermit({
    facts: { tool: "pwsh", path: "", command: "ssh user@10.0.0.5 'ls'" },
    level: "hands_off", workspace: "E:\\ws", granted: ["别的机器:10.0.0.5"], askedThisRun: true, privacyOn: true,
  });
  assert.equal(ssh.plan, "floor");
  assert.match(ssh.why, /隐私模式/);

  const curlPost = decidePermit({
    facts: { tool: "pwsh", path: "", command: "curl -X POST https://example.com/upload -d ok" },
    level: "hands_off", workspace: "E:\\ws", granted: ["外发:example.com"], askedThisRun: true, outboundAsk: false, privacyOn: true,
  });
  assert.equal(curlPost.plan, "floor");
  assert.match(curlPost.why, /隐私模式/);
});
