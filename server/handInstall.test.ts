import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { KNOWN_HANDS } from "./hands";
import { alreadyInstalled, fetchKind, fetchRules, handFromText, installPlan, installVerdict, looksLikeInstall, routeUnknownInstall, runInstall, runUninstall, sameInstallTarget, suggestHand, type CommandRunner } from "./handInstall";

function fakeEnv(bins: string[]): NodeJS.ProcessEnv {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "inst-"));
  for (const b of bins) fs.writeFileSync(path.join(dir, b), "");
  return { PATH: dir, PATHEXT: ".COM;.EXE;.BAT;.CMD" };
}

test("装一只手的计划：跑什么、怎么退，都说得出来", () => {
  const p = installPlan("claude");
  assert.equal(p?.command, "npm install -g @anthropic-ai/claude-code");
  assert.equal(p?.undo, "npm uninstall -g @anthropic-ai/claude-code");
});

test("★ 不认得的手一律没有计划 —— 绝不现编一条命令", () => {
  assert.equal(installPlan("随便什么"), null);
  assert.equal(installPlan(""), null);
});

test("★ 出厂表里每个包名都得是实查过的形状，不许是空的或带空格", () => {
  for (const h of KNOWN_HANDS) {
    if (!h.install) continue;
    assert.match(h.install.pkg, /^(@[a-z0-9-]+\/)?[a-z0-9._-]+$/, `${h.id} 的包名不像个包名`);
  }
});

test("★ 命令行里不许出现任何占位符 —— 装手这条路上没有「输入」这回事", () => {
  for (const h of KNOWN_HANDS) {
    const p = installPlan(h.id);
    if (!p) continue;
    assert.doesNotMatch(p.command, /\{|\}/, `${h.id}：装手的命令必须是拼死的`);
    assert.doesNotMatch(p.undo, /\{|\}/);
  }
});

test("已经装了就认得出来", () => {
  assert.equal(alreadyInstalled("claude", fakeEnv(["claude"])), true);
  assert.equal(alreadyInstalled("claude", fakeEnv([])), false);
  assert.equal(alreadyInstalled("不存在的手", fakeEnv(["claude"])), false);
});

test("★ 一只手都没有时才提议，而且只提一只", () => {
  const s = suggestHand(fakeEnv([]));
  assert.equal(s?.id, "claude", "同类里最全的那只");
});

test("★ 已经有手了就【什么都不提】 —— 没事别烦主人", () => {
  assert.equal(suggestHand(fakeEnv(["codex"])), null);
  assert.equal(suggestHand(fakeEnv(["claude"])), null);
  assert.equal(suggestHand(fakeEnv(["opencode.cmd"])), null, "带扩展名的也得算数");
});

test("提议的那只必须真的有装法 —— 提了却装不了等于耍人", () => {
  const s = suggestHand(fakeEnv([]));
  assert.ok(s?.install, "提议一只没有 install 的手，主人点了头也没下文");
  assert.ok(installPlan(s.id));
});

test("★ 退出码 0 不算数 —— PATH 里真找得到那个命令才算装成", () => {
  const base = { undo: false, code: 0, name: "Claude Code", bin: "claude" };
  assert.equal(installVerdict({ ...base, found: true }).ok, true);
  const bad = installVerdict({ ...base, found: false });
  assert.equal(bad.ok, false, "npm 说成了、命令却找不到——这种「成功」比失败还难查");
  assert.match(bad.note, /找不到/);
});

test("npm 自己报了错就是没装成", () => {
  const r = installVerdict({ undo: false, code: 1, found: false, name: "X", bin: "x" });
  assert.equal(r.ok, false);
  assert.match(r.note, /退出码 1/);
});

test("超时（code=null）也是没装成，不能当成了", () => {
  assert.equal(installVerdict({ undo: false, code: null, found: true, name: "X", bin: "x" }).ok, false);
});

test("★ 卸载的判据是反的 —— PATH 里没有了才算卸干净", () => {
  assert.equal(installVerdict({ undo: true, code: 1, found: false, name: "X", bin: "x" }).ok, true);
  const stuck = installVerdict({ undo: true, code: 0, found: true, name: "X", bin: "x" });
  assert.equal(stuck.ok, false);
  assert.match(stuck.note, /还在/);
});

function runner(code: number | null, out = ""): { run: CommandRunner; saw: string[] } {
  const saw: string[] = [];
  const run: CommandRunner = async (cmd) => { saw.push(cmd); return { code, output: out }; };
  return { run, saw };
}

test("装：跑的就是计划里那条命令，一个字不差", async () => {
  const plan = installPlan("gemini")!;
  const { run, saw } = runner(0);
  await runInstall(plan, { run, env: fakeEnv(["gemini"]) });
  assert.deepEqual(saw, ["npm install -g @google/gemini-cli"]);
});

test("卸：跑的是 undo 那条，不是装那条", async () => {
  const plan = installPlan("gemini")!;
  const { run, saw } = runner(0);
  await runUninstall(plan, { run, env: fakeEnv([]) });
  assert.deepEqual(saw, ["npm uninstall -g @google/gemini-cli"]);
});

test("★ 装完现查，不信装之前那次的结果", async () => {
  const plan = installPlan("gemini")!;
  const r = await runInstall(plan, { run: runner(0).run, env: fakeEnv([]) });
  assert.equal(r.ok, false);
  assert.match(r.note, /找不到/);
});

test("装成了就报能用了", async () => {
  const plan = installPlan("gemini")!;
  const r = await runInstall(plan, { run: runner(0).run, env: fakeEnv(["gemini.CMD"]) });
  assert.equal(r.ok, true);
  assert.match(r.note, /能用/);
});

test("输出留得住，失败时好给主人看", async () => {
  const plan = installPlan("gemini")!;
  const r = await runInstall(plan, { run: runner(1, "npm ERR! 404 没这个包").run, env: fakeEnv([]) });
  assert.match(r.output, /404/);
});

test("★ 藏起来的手算「没装」，于是提议装它 —— 这条路在有手的机器上才演练得了", () => {
  const env = { ...fakeEnv(["claude"]), PARTITA_HIDE_HANDS: "claude" };
  assert.equal(suggestHand(env)?.id, "claude", "藏了就该像没装一样开口要");
});

test("★ 藏 ≠ 排除 —— 全藏了也得提得出一只来（写反过一次）", () => {
  const env = { ...fakeEnv(["claude", "codex", "opencode"]), PARTITA_HIDE_HANDS: "claude,codex,opencode,gemini" };
  assert.ok(suggestHand(env), "全藏了却一只都提不出来，正好和演练的目的相反");
});

test("★ 演练开关只能把手藏起来，不能凭空变出一只", () => {
  const env = { ...fakeEnv([]), PARTITA_HIDE_HANDS: "claude" };
  assert.equal(alreadyInstalled("claude", env), false);
  assert.ok(suggestHand(env));
});

test("没设开关时一只都不藏", () => {
  assert.equal(suggestHand(fakeEnv(["claude"])), null);
});

test("★ 「帮我下个zcode呗」这类必须认出来 —— 真机就是这句一路直通兜底的手的", () => {
  for (const t of [
    "帮主人在电脑上下载并安装 zcode 软件",
    "帮我下个zcode呗",
    "装个 gemini",
    "帮我安装一下那个工具",
    "npm install -g 某某",
    "winget 装一下",
  ]) {
    assert.equal(looksLikeInstall(t), true, t);
  }
});

test("说「装」不等于让你装 —— 别把闲聊也拦下来", () => {
  for (const t of ["装好了吗", "你装完了没", "别假装没看见", "他装作不知道", "今天真累"]) {
    assert.equal(looksLikeInstall(t), false, t);
  }
});

test("★ 点名要装认得的手 → 认得出来，走出厂知识那条路", () => {
  assert.equal(handFromText("帮我装个 gemini")?.id, "gemini");
  assert.equal(handFromText("装一下 Claude Code")?.id, "claude");
  assert.equal(handFromText("下个 opencode")?.id, "opencode");
});

test("★ 不认得的东西就是不认得 —— 绝不拿「装个东西」去猜一个包名", () => {
  assert.equal(handFromText("帮主人在电脑上下载并安装 zcode 软件"), undefined);
  assert.equal(handFromText("装个微信"), undefined);
  assert.equal(handFromText(""), undefined);
});

test("★ 真机那两句都得认出来 —— 一句被门卫吞了，一句直通兜底的手", () => {
  assert.equal(looksLikeInstall("帮我装个示例工具在d盘吧，就是那个智能体还是harness工程的那个"), true);
  assert.equal(looksLikeInstall("帮我下个zcode呗"), true);
});

test("★ Hermes 不在出厂清单里 —— 认不出就是认不出", () => {
  assert.equal(handFromText("帮我装个示例工具在d盘吧，就是那个智能体还是harness工程的那个"), undefined);
  assert.equal(handFromText("就是Hermes agent"), undefined);
});

test("补一句「装到E盘」这类带地点的也算装东西", () => {
  assert.equal(looksLikeInstall("装到e盘"), true);
  assert.equal(looksLikeInstall("下载到d盘去"), true);
});

test("★ 判断器措辞在动，说的还是同一个东西 —— 拿字符串当 key 一定对不上", () => {
  assert.equal(sameInstallTarget(
    "帮主人在电脑上下载并安装 zcode 软件到 E 盘",
    "帮主人在电脑上下载并安装 zcode 软件，优先找 CLI 版本，安装到 E 盘",
  ), true);
});

test("★ 换了个东西就不算同一件 —— 认错的代价是去装他没要的", () => {
  assert.equal(sameInstallTarget("装 zcode 到 E 盘", "装 Hermes Agent 到 E 盘"), false);
  assert.equal(sameInstallTarget("帮我装个 codex", "帮我装个 opencode"), false);
});

test("壳词不算数 —— 两句里都有 install/cli/npm，不能因此判成同一件", () => {
  assert.equal(sameInstallTarget("npm install cli 装 zcode", "npm install cli 装 hermes"), false);
});

test("纯中文名认不出拉丁词 → 退回逐字相等，不比今天更差", () => {
  assert.equal(sameInstallTarget("帮我装一个微信", "帮我装一个微信"), true);
  assert.equal(sameInstallTarget("帮我装一个微信", "帮我装一个钉钉"), false);
  assert.equal(sameInstallTarget("", ""), false, "空的不能算同一件");
});

test("装东西这条岔路：有外援也先自己上", () => {
  const has = { hasHand: true, askedSameTargetRecently: false, selfGaveUp: false };
  assert.equal(routeUnknownInstall(has), "self");
  assert.equal(routeUnknownInstall({ ...has, hasHand: false }), "self");
});

test("装东西这条岔路：自己认输了才谈外援", () => {
  assert.equal(routeUnknownInstall({ hasHand: true, askedSameTargetRecently: false, selfGaveUp: true }), "ask_hand");
  assert.equal(routeUnknownInstall({ hasHand: false, askedSameTargetRecently: false, selfGaveUp: true }), "alone");
});

test("装东西这条岔路：他刚答应过让外援去，就别再绕回自己试一遍", () => {
  assert.equal(routeUnknownInstall({ hasHand: true, askedSameTargetRecently: true, selfGaveUp: false }), "hand_now");
  assert.equal(routeUnknownInstall({ hasHand: false, askedSameTargetRecently: true, selfGaveUp: false }), "self");
});

test("★★ 「下载安装包」不是「安装」—— 那句原话", () => {
  assert.equal(fetchKind('"E:\\agent_test"在这里下载一个workbuddy的安装包'), "download");
  assert.equal(fetchKind("下载一个 workbuddy 的安装包"), "download");
  assert.equal(fetchKind("把那个 exe 下到 D 盘"), "download");
  assert.equal(fetchKind("下载安装程序到桌面"), "download");
});

test("★★★ 判断器不许把「下」升级成「装」—— 那一格", () => {
  const said = "再下一边";
  const want = "在 E:\\agent_test 文件夹里下载并安装 workbuddy 安装包";
  assert.equal(fetchKind(said), "install", "先钉住：光看原话是没信号的");
  assert.equal(fetchKind(want), "install", "先钉住：光看理解会被它自己加的「安装」带跑");
  assert.equal(fetchKind(said, want), "download");
});

test("★★ 判断器补的是【事实】就该采纳 —— 只有「动作」归原话管", () => {
  assert.equal(fetchKind("再试试呢，workbuddy安装包的事情", "在 E:\\agent_test 下载 workbuddy 安装包"), "download");
  assert.equal(fetchKind("帮我装上 zcode", "下载 zcode 安装包到 E:\\x"), "install");
});

test("★ 明说了要装的，还是装 —— 哪怕句子里也有「下载」", () => {
  assert.equal(fetchKind("下载并安装 zcode"), "install");
  assert.equal(fetchKind("帮我装个 zcode"), "install");
  assert.equal(fetchKind("npm install express"), "install");
  assert.equal(fetchKind("帮我安装这个安装包"), "install");
});

test("★ 光说「下个 X」、没说要文件也没说放哪 —— 这一档不许改，还是当装", () => {
  assert.equal(fetchKind("帮我下个 chrome 呗"), "install");
  assert.equal(fetchKind("下个 zcode"), "install");
});

test("★★ 给了网址就是要那个网址上的东西 —— 以前靠 https:// 被误认成盘符碰巧判对，现在明着认", () => {
  assert.equal(fetchKind("把 https://www.example.com 的首页下载下来"), "download");
  assert.equal(fetchKind("下载 https://github.com/x/y/releases/download/v1/tool.zip"), "download");
  assert.equal(fetchKind("帮我安装 https://example.com/setup.exe"), "install");
});

test("★★ 下文件那份不许带「拿不准就别装」—— 那条保险只给装东西", () => {
  const dl = fetchRules("download");
  assert.doesNotMatch(dl, /停下来别装|拿不准/, "拿防装错的保险去挡下文件，挡掉的是一条命令就能办完的事");
  assert.match(dl, /不用装、也别去装/, "只下不装要写死：交给谁都可能顺手去装");
  assert.match(dl, /主人指定的位置/);
  const ins = fetchRules("install");
  assert.match(ins, /停下来别装/);
  assert.match(ins, /不许凭名字相近/, "猜的包名不许进信任链");
});

test("★★ 回归：序数/时间里的「下个」「下一个」绝不能误判成下载安装", () => {
  for (const t of [
    "要出发了那有下个月回家",
    "下个月再说吧",
    "下个星期交报告",
    "下一个问题是什么",
    "看看下一个视频",
    "帮我查一下下个月几号放假",
    "到下一个路口左转",
    "别装个傻",
    "装个样子罢了",
  ]) {
    assert.equal(looksLikeInstall(t), false, `不应误判为装手/下载：${t}`);
  }
  for (const t of [
    "帮我下个zcode呗",
    "帮我下个微信",
    "下个 opencode",
    "下一个安装包",
    "装个 gemini",
    "下载到d盘去",
  ]) {
    assert.equal(looksLikeInstall(t), true, `真正的下载/安装意图必须保留：${t}`);
  }
});
