import assert from "node:assert/strict";
import { test } from "node:test";
import { compileGateRules, gateFloorOf, gateOutboundOf } from "./dshGate.mjs";
import { outboundHost, outboundIntent, outboundWhy } from "./outboundRules";
import { askLine, decidePermit, gateRules } from "./workPolicy";

const WS = "E:\\work\\job1";
const rules = compileGateRules(JSON.parse(JSON.stringify(gateRules())));
const decide = (command: string, outboundAsk: boolean, granted: string[] = []) =>
  decidePermit({ facts: { tool: "shell", command } as never, level: "hands_off", workspace: WS, granted, askedThisRun: false, outboundAsk });

test("📤 算往外发的：上传、POST、推代码、发邮件", () => {
  for (const c of [
    'curl -X POST https://a.example.com/x -d "hi"',
    "curl.exe -F file=@a.txt https://a.example.com/up",
    "curl -T a.zip ftp://a.example.com/",
    "curl --data-binary @a.json https://a.example.com",
    "wget --post-file=a.txt https://a.example.com",
    "Invoke-RestMethod -Uri https://a.example.com -Method Post -Body $b",
    "iwr https://a.example.com -InFile a.txt",
    "scp a.txt me@a.example.com:/tmp",
    "git push origin main",
    "gh pr create --title x",
    "npm publish",
    "Send-MailMessage -To a@b.c",
    "python -c \"import requests; requests.post('https://a.example.com')\"",
  ]) assert.notEqual(outboundWhy(c), "", c);
});

test("📤 不算的：只读下载、本地命令、读代码", () => {
  for (const c of ["curl https://a.example.com/data.json -o d.json", "curl -L https://a.example.com", "wget https://a.example.com/a.zip", "Invoke-WebRequest https://a.example.com -OutFile a.html", "git pull", "git status", "git log --oneline", "python make_table.py", "Get-ChildItem", "npm run build", "echo scpfile", ""]) {
    assert.equal(outboundWhy(c), "", c);
  }
});

test("📤 发到哪儿：看得出来就说，看不出来空着", () => {
  assert.equal(outboundHost("curl -X POST https://Api.Example.com/x -d 1"), "api.example.com");
  assert.equal(outboundHost("scp a.txt me@host.example.com:/tmp"), "host.example.com");
  assert.equal(outboundHost("git push origin main"), "");
});

test("📤 开关关着：不打扰（闸门问上来也放行），但越界的照旧问", () => {
  const v = decide('curl -X POST https://a.example.com -d "hi"', false);
  assert.equal(v.plan, "auto");
  assert.equal(decide("git push origin main", false).plan, "auto");
  assert.equal(decide("curl -T D:\\私人\\a.zip https://a.example.com", false).plan, "ask");
  assert.equal(decide(`curl -T ${WS}\\a.zip https://a.example.com`, false).plan, "auto");
});

test("📤 开关开着：要问，点过头的地方这趟不再问，别的地方再问一次", () => {
  const v = decide('curl -X POST https://a.example.com -d "hi"', true);
  assert.equal(v.plan, "ask");
  assert.ok(v.grantOnYes);
  assert.equal(decide('curl -X POST https://a.example.com/other -d "x"', true, [v.grantOnYes as string]).plan, "auto");
  assert.equal(decide('curl -X POST https://b.example.com -d "x"', true, [v.grantOnYes as string]).plan, "ask");
  assert.match(askLine("跑一条 curl 命令", v), /发到外面.*a\.example\.com.*行吗/);
  assert.equal(decide(`python ${WS}\\a.py`, true).plan, "auto");
  assert.equal(decide("sudo curl -X POST https://a.example.com -d 1", true).plan, "floor");
});

test("📤 dsh 里那道闸：外发单独认，不算硬地板，读和写文件不误伤", () => {
  assert.notEqual(gateOutboundOf(rules, "shell", { command: "git push origin main" }), "");
  assert.equal(gateFloorOf(rules, "shell", { command: "git push origin main" }, WS), "");
  assert.equal(gateOutboundOf(rules, "shell", { command: "git status" }), "");
  assert.equal(gateOutboundOf(rules, "write", { file_path: `${WS}\\a.txt`, content: "curl -X POST https://a.example.com -d 1" }), "");
  assert.equal(gateOutboundOf(rules, "str_replace_editor", { command: "view", path: `${WS}\\a.txt` }), "");
});

test("📤 嘴上开关", () => {
  for (const s of ["以后发到外面先问我", "外发要问我", "打开外发询问", "往外发东西先问一下我"]) assert.equal(outboundIntent(s), true, s);
  for (const s of ["外发不用问了", "发到外面别问了", "关掉外发询问"]) assert.equal(outboundIntent(s), false, s);
  for (const s of ["帮我发个文件", "今晚吃什么", "问我一下明天的事"]) assert.equal(outboundIntent(s), null, s);
});

test("🖥 算动别的机器的：ssh / scp / sftp / 远程 rsync / PowerShell 远程 / 远程桌面", async () => {
  const { remoteWhy } = await import("./outboundRules");
  for (const c of [
    "ssh -i ~/.ssh/id_x -p 2222 me@host.example.com 'ls'",
    "ssh host.example.com uptime",
    "plink -P 2222 me@10.0.0.9 ls",
    "scp -P 2222 a.tar.gz me@host.example.com:/home/me/",
    "sftp me@host.example.com",
    "rsync -av ./out/ me@host.example.com:/srv/site",
    "Invoke-Command -ComputerName box1 -ScriptBlock { dir }",
    "Enter-PSSession box1",
    "mstsc /v:box1",
    "C:\\Windows\\System32\\OpenSSH\\ssh.exe -p 2222 me@host.example.com ls",
    "& \"C:\\Program Files\\Git\\usr\\bin\\scp.exe\" a me@host.example.com:/tmp",
  ]) assert.notEqual(remoteWhy(c), "", c);
});

test("🖥 不算的：生成钥匙、查版本、本地 rsync、命令里只是提到 ssh 这个词", async () => {
  const { remoteWhy } = await import("./outboundRules");
  for (const c of ["ssh-keygen -t ed25519", "ssh -V", "rsync -av ./a ./b", "echo sshfile", "Get-Content notes-ssh.txt", "git status"]) assert.equal(remoteWhy(c), "", c);
});

test("🖥 动的是哪台机器", async () => {
  const { remoteHost } = await import("./outboundRules");
  assert.equal(remoteHost("ssh -i ~/.ssh/id_x -p 2222 me@Host.Example.com 'ls'"), "host.example.com");
  assert.equal(remoteHost("ssh -p 2222 host.example.com uptime"), "host.example.com");
  assert.equal(remoteHost("scp a.tar.gz me@host.example.com:/tmp"), "host.example.com");
  assert.equal(remoteHost("Invoke-Command -ComputerName box1 -ScriptBlock { dir }"), "box1");
});

test("🖥 外发开关关着、放手档也要问；同一台机器一趟只问一次，换一台再问", () => {
  const v = decide("ssh -p 2222 me@host.example.com 'nohup python3 -m http.server 9000 &'", false);
  assert.equal(v.plan, "ask");
  assert.ok(v.grantOnYes?.includes("host.example.com"));
  assert.match(askLine("跑一条 ssh 命令", v), /动别的机器.*host\.example\.com.*行吗/);
  assert.equal(decide("scp a.tar.gz me@host.example.com:/tmp", false, [v.grantOnYes as string]).plan, "auto", "同一台点过头了");
  assert.equal(decide("ssh me@other.example.com ls", false, [v.grantOnYes as string]).plan, "ask", "换一台再问");
});

test("🖥 闸门那一侧也认得：工作目录里跑 ssh 会问上来（以前根本看不见）", () => {
  assert.notEqual(gateOutboundOf(rules, "shell", { command: "ssh me@host.example.com ls" }), "");
  assert.notEqual(gateOutboundOf(rules, "shell", { command: "scp a me@host.example.com:/tmp" }), "");
  assert.equal(gateOutboundOf(rules, "shell", { command: "ssh-keygen -t ed25519" }), "");
});
