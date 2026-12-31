import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildDshBrief } from "../dshBrief";
import { decidePermit, gatePatchYaml, gateRules } from "../workPolicy";
import {
  _setMiniSkydiveConfigFileForTest,
  buildMiniSkydiveOutcomeReport,
  buildMiniSkydiveVoiceAck,
  detectMiniSkydiveInstall,
  dispatchMiniSkydiveFastGui,
  emergencyStopMiniSkydive,
  extractMiniSkydiveRunOutcome,
  isMiniSkydiveFastGuiRunning,
  miniSkydiveDshMcpSpec,
  parseMiniSkydiveFastGuiIntent,
  probeMiniSkydiveDaemon,
  recentMiniSkydiveJob,
  resetMiniSkydiveAckStateForTest,
  saveMiniSkydiveConfig,
  trimAtSentenceBoundary,
} from "./miniSkydiveBridge";

test("🖱️ MiniSkydive 深度联动配置探测、dsh MCP 注入与 AGENTS.md 规矩生成", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-skydive-test-"));
  const cfgFile = path.join(tmp, "miniskydive-link.json");
  const fakeInstall = path.join(tmp, "MiniSkydive");
  const isWin = process.platform === "win32";
  const binDir = path.join(fakeInstall, ".venv", isWin ? "Scripts" : "bin");
  const skillDir = path.join(fakeInstall, "plugin", "skydive-computer-use", "skills", "skydive-computer-use");
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(path.join(binDir, isWin ? "skydive-agent-mcp.exe" : "skydive-agent-mcp"), "stub");
  fs.writeFileSync(path.join(binDir, isWin ? "skydive-agent.exe" : "skydive-agent"), "stub");
  fs.writeFileSync(path.join(skillDir, "SKILL.md"), "---\nname: skydive-computer-use\n---\n");

  _setMiniSkydiveConfigFileForTest(cfgFile);
  try {
    const info = detectMiniSkydiveInstall(fakeInstall);
    assert.equal(info.installed, true);
    assert.ok(info.agentCommand.endsWith(isWin ? "skydive-agent.exe" : "skydive-agent"));
    assert.equal(info.skillDir, skillDir);

    saveMiniSkydiveConfig({ enabled: false, installDir: fakeInstall });
    assert.equal(miniSkydiveDshMcpSpec(), null);

    saveMiniSkydiveConfig({ enabled: true, installDir: fakeInstall, daemonPort: 8799, target: "phone" });
    const spec = miniSkydiveDshMcpSpec();
    assert.ok(spec);
    assert.equal(spec.serverName, "skydive");
    assert.equal(spec.env.SKYDIVE_DAEMON_URL, "http://127.0.0.1:8799");
    assert.equal(spec.env.SKYDIVE_TARGET, "phone");

    const yaml = gatePatchYaml("file:///gate.mjs", gateRules(), undefined, [spec]);
    assert.match(yaml, /id: partita-skydive/);
    assert.match(yaml, /"serverName":"skydive"/);

    const briefOn = buildDshBrief({ offLimits: [], backupDir: "D:\\bak", miniSkydiveEnabled: true });
    assert.match(briefOn, /mcp__skydive__computer_screenshot/);
    assert.match(briefOn, /mcp__skydive__computer_delegate/);
    const briefOff = buildDshBrief({ offLimits: [], backupDir: "D:\\bak", miniSkydiveEnabled: false });
    assert.ok(!briefOff.includes("mcp__skydive__computer_screenshot"));
  } finally {
    _setMiniSkydiveConfigFileForTest(null);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("🛡️ MiniSkydive 权限闸：隐私模式一律硬拦；只读截屏放行，真点真输需确认或信任档", () => {
  const base = { level: "ask_each" as const, workspace: "D:\\work", granted: [] as string[], askedThisRun: false };

  const privShot = decidePermit({ ...base, privacyOn: true, facts: { tool: "mcp__skydive__computer_screenshot", path: "", command: "" } });
  assert.equal(privShot.plan, "floor");

  const okShot = decidePermit({ ...base, privacyOn: false, facts: { tool: "mcp__skydive__computer_screenshot", path: "", command: "" } });
  assert.equal(okShot.plan, "auto");

  const askClick = decidePermit({ ...base, privacyOn: false, facts: { tool: "mcp__skydive__computer_action", path: "", command: "" } });
  assert.equal(askClick.plan, "ask");
  assert.equal(askClick.grantOnYes, "skydive:gui");

  const grantedClick = decidePermit({ ...base, granted: ["skydive:gui"], privacyOn: false, facts: { tool: "mcp__skydive__computer_action", path: "", command: "" } });
  assert.equal(grantedClick.plan, "auto");
});

test("🔌 MiniSkydive 探活与联合急停：正确解析配置与发 POST /v1/control/stop", async () => {
  const calls: string[] = [];
  const fakeFetch = (async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method || "GET"} ${url}`);
    if (url.endsWith("/v1/config")) {
      return new Response(JSON.stringify({ llm: { base_url: "https://api.example/v1", model: "demo-vl", has_api_key: true } }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as unknown as typeof fetch;

  const p = await probeMiniSkydiveDaemon(8790, fakeFetch);
  assert.deepEqual(p, { online: true, url: "https://api.example/v1", model: "demo-vl", hasToken: true });
  const stopped = await emergencyStopMiniSkydive(fakeFetch);
  assert.equal(stopped, true);
  assert.ok(calls.some((c) => c === "POST http://127.0.0.1:8790/v1/control/stop"));
});

test("⚡ L2 MiniSkydive 直连快车道：精准识别纯 GUI 短操作、严守 L3/高危边界、直发 /v1/input/text", async () => {
  assert.ok(parseMiniSkydiveFastGuiIntent("帮我点一下右上角的关闭"));
  assert.ok(parseMiniSkydiveFastGuiIntent("把屏幕上那个弹窗关掉"));
  assert.ok(parseMiniSkydiveFastGuiIntent("帮我往下滚一页"));
  assert.ok(parseMiniSkydiveFastGuiIntent("去B站搜一下吉他教学"));
  assert.ok(parseMiniSkydiveFastGuiIntent("用skydive帮我点一下确认"));
  assert.ok(parseMiniSkydiveFastGuiIntent("用SkyDrive帮我点一下确认"));
  assert.ok(parseMiniSkydiveFastGuiIntent("打开一个浏览器，然后搜女课堂。"));
  assert.ok(parseMiniSkydiveFastGuiIntent("现在打开这个浏览器页面上的语课堂网页版。"));
  assert.ok(parseMiniSkydiveFastGuiIntent("现在把屏幕上的这个语课堂网页版打开。"));
  assert.ok(parseMiniSkydiveFastGuiIntent("点击当前浏览器中的未超时。"), "隔一段时间后再让点击当前浏览器元素也必须 0ms 命中");
  assert.ok(parseMiniSkydiveFastGuiIntent("呃，搜索与课堂。", { recentGuiActive: true }), "刚打开浏览器后紧跟搜索指令应命中连续快操");

  assert.equal(parseMiniSkydiveFastGuiIntent("用playwright打开浏览器读这个网页"), null);
  assert.equal(parseMiniSkydiveFastGuiIntent("帮我写代码修一下这个bug"), null);
  assert.equal(parseMiniSkydiveFastGuiIntent("帮我把这份文档总结成PPT"), null);
  assert.equal(parseMiniSkydiveFastGuiIntent("帮我确认付款下单"), null);
  assert.equal(parseMiniSkydiveFastGuiIntent("帮我删除文件"), null);
  assert.equal(parseMiniSkydiveFastGuiIntent("昨天我点了那个按钮结果卡死了"), null);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-skydive-l2-"));
  const cfgFile = path.join(tmp, "miniskydive-link.json");
  _setMiniSkydiveConfigFileForTest(cfgFile);
  try {
    saveMiniSkydiveConfig({ enabled: true, daemonPort: 8790, autoStartDaemon: false });
    let postedBody: Record<string, unknown> | null = null;
    let doneSummary = "";
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      if (url.endsWith("/v1/config")) {
        return new Response(JSON.stringify({ llm: { base_url: "https://api.deepseek.com", model: "deepseek-flash", has_api_key: true } }), { status: 200 });
      }
      if (url.endsWith("/v1/input/text")) {
        postedBody = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;
        return new Response(JSON.stringify({ status: "done", final_text: "已关掉弹窗" }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const doneP = new Promise<void>((resolve) => {
      void dispatchMiniSkydiveFastGui({
        goal: "把屏幕上那个弹窗关掉",
        contextHint: "Chrome · 测试页",
        fetchImpl: fakeFetch,
        onDone: (r) => { doneSummary = r.summary; resolve(); },
      }).then((res) => {
        assert.equal(res.ok, true);
        assert.equal(res.started, true);
      });
    });
    await doneP;
    assert.ok(postedBody);
    assert.equal((postedBody as Record<string, unknown>).session_id, "partita-fast");
    assert.match(String((postedBody as Record<string, unknown>).text), /把屏幕上那个弹窗关掉/);
    assert.equal(doneSummary, "已关掉弹窗");
    assert.equal(isMiniSkydiveFastGuiRunning(), false);

    const calls: string[] = [];
    let secondText = "";
    const preemptFetch = (async (url: string, init?: RequestInit) => {
      if (url.endsWith("/v1/config")) {
        return new Response(JSON.stringify({ llm: { base_url: "https://api.deepseek.com", model: "deepseek-flash", has_api_key: true } }), { status: 200 });
      }
      if (url.endsWith("/v1/control/stop")) {
        calls.push("stop");
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url.endsWith("/v1/input/text")) {
        const body = JSON.parse(String(init?.body || "{}")) as { text?: string };
        if (calls.filter((x) => x === "text").length === 0) {
          calls.push("text");
          return await new Promise<Response>((_res, rej) => {
            init?.signal?.addEventListener("abort", () => rej(new Error("aborted")));
          });
        }
        calls.push("text2");
        secondText = String(body.text || "");
        return new Response(JSON.stringify({ status: "done", final_text: "已改搜雨课堂" }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    await dispatchMiniSkydiveFastGui({ goal: "在搜索栏搜索与课堂", fetchImpl: preemptFetch });
    const p2Done = new Promise<string>((resolve) => {
      void dispatchMiniSkydiveFastGui({
        goal: "改成搜索雨课堂",
        fetchImpl: preemptFetch,
        onDone: (r) => resolve(r.summary),
      });
    });
    const summary2 = await p2Done;
    assert.deepEqual(calls, ["text", "stop", "text2"], "中断后改口必须先发 stop 停掉旧视觉循环再发新指令");
    assert.match(secondText, /改成搜索雨课堂/);
    assert.match(secondText, /在搜索栏搜索与课堂/);
    assert.equal(summary2, "已改搜雨课堂");
  } finally {
    _setMiniSkydiveConfigFileForTest(null);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("📢 extractMiniSkydiveRunOutcome：准确提取多步 say 回复、清洗 +done 尾巴并区分 paused 与 completed", () => {
  const paused = extractMiniSkydiveRunOutcome({
    status: "paused",
    steps: [
      {
        step: 1,
        actions: [
          {
            verb: "say",
            args: { text: '这是有评分作业我不能代交，我可以讲解思路。" + done "已说明原因' },
          },
        ],
      },
    ],
    last_reflection: { task_completed: false, should_continue: false, next_action_plan: "等待用户决定" },
  });
  assert.equal(paused.ok, false);
  assert.equal(paused.paused, true);
  assert.equal(paused.stepsCount, 1);
  assert.equal(paused.sayText, "这是有评分作业我不能代交，我可以讲解思路。");
  assert.ok(!paused.summary.includes("+ done"));

  const done = extractMiniSkydiveRunOutcome({
    status: "completed",
    steps: [
      { step: 1, actions: [{ verb: "click", args: { x: 753, y: 782 } }] },
      { step: 2, actions: [{ verb: "say", args: { text: "已打开任务栏里的 B站客户端。" } }, { verb: "done", args: { text: "完成" } }] },
    ],
    last_reflection: { task_completed: true, should_continue: false, next_action_plan: "" },
  });
  assert.equal(done.ok, true);
  assert.equal(done.paused, false);
  assert.equal(done.stepsCount, 2);
  assert.equal(done.sayText, "已打开任务栏里的 B站客户端。");
});

test("🎙️ buildMiniSkydiveVoiceAck：连续操作切换 2 字极简轮换，绝不复读长口号；支持多步长指令", () => {
  resetMiniSkydiveAckStateForTest();
  const a1 = buildMiniSkydiveVoiceAck(100_000);
  const a2 = buildMiniSkydiveVoiceAck(105_000);
  const a3 = buildMiniSkydiveVoiceAck(112_000);
  assert.ok(a1.length <= 7 && !a1.includes("喊「停」"), `首句应简短不含复读口号：${a1}`);
  assert.ok(a2.length <= 3 && !a2.includes("喊「停」"), `连续操作应 2-3 字极简：${a2}`);
  assert.ok(a3.length <= 3 && a3 !== a2, `连续操作应自然轮换：${a2} / ${a3}`);

  const longChain = parseMiniSkydiveFastGuiIntent(
    "先打开谷歌浏览器，然后在搜索栏里输入课程平台名字搜索，接着点开第一个官网链接进入网页版，再往下翻页找到最新一条未完成的条目点进去",
  );
  assert.ok(longChain, "应支持 >88 字的多步连续视觉操控指令");

  const showIntent = parseMiniSkydiveFastGuiIntent("把右上角提交按钮圈出来给我看");
  assert.ok(showIntent && showIntent.mode === "show" && showIntent.target === "desktop");

  const phoneIntent = parseMiniSkydiveFastGuiIntent("帮我在手机上把那个弹窗关掉");
  assert.ok(phoneIntent && phoneIntent.target === "phone" && phoneIntent.mode === "do");

  const shortFollow = parseMiniSkydiveFastGuiIntent("第一个课后习题。", { recentGuiActive: true });
  assert.ok(shortFollow && /第一个课后习题/.test(shortFollow.goal), "连续视觉会话中的短序数词也应命中快操");

  const showPermit = decidePermit({
    level: "ask_each",
    workspace: "D:\\work",
    granted: [],
    askedThisRun: false,
    privacyOn: false,
    facts: { tool: "mcp__skydive__computer_action", path: "", command: 'circle 640 360 40 color=coral\nlabel 640 300 "这里"' },
  });
  assert.equal(showPermit.plan, "auto");
});

test("🔒 电脑锁屏时自动拦截桌面盲点，但仍允许手机 ADB 目标继续直连执行", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-skydive-lock-"));
  const cfgFile = path.join(tmp, "miniskydive-link.json");
  _setMiniSkydiveConfigFileForTest(cfgFile);
  try {
    saveMiniSkydiveConfig({ enabled: true, daemonPort: 8790, autoStartDaemon: false });
    const hits: string[] = [];
    const fakeFetch = (async (url: string) => {
      hits.push(url);
      if (url.endsWith("/v1/config")) {
        return new Response(JSON.stringify({ llm: { base_url: "https://api.deepseek.com", model: "deepseek-flash", has_api_key: true } }), { status: 200 });
      }
      if (url.endsWith("/v1/input/text")) {
        return new Response(JSON.stringify({ status: "completed", final_text: "手机已点开" }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const deskRes = await dispatchMiniSkydiveFastGui({
      goal: "点一下微信窗口右上角",
      targetOverride: "desktop",
      desktopLockedOverride: true,
      fetchImpl: fakeFetch,
    });
    assert.equal(deskRes.ok, false);
    assert.equal(deskRes.started, false);
    assert.equal(deskRes.locked, true);
    assert.equal(hits.length, 0, "锁屏时绝不向 MiniSkydive 下发桌面盲点请求");

    let phoneDone = "";
    await new Promise<void>((resolve) => {
      void dispatchMiniSkydiveFastGui({
        goal: "在手机上把弹窗关掉",
        targetOverride: "phone",
        desktopLockedOverride: true,
        fetchImpl: fakeFetch,
        onDone: (d) => { phoneDone = d.summary; resolve(); },
      }).then((r) => {
        assert.equal(r.ok, true);
        assert.equal(r.started, true);
      });
    });
    assert.equal(phoneDone, "手机已点开");
    assert.ok(hits.some((u) => u.endsWith("/v1/device")), "应动态切换手机 ADB 目标");
    const last = recentMiniSkydiveJob();
    assert.ok(last && last.ok === true && last.paused === false, "recentMiniSkydiveJob 应记录成功状态");
  } finally {
    _setMiniSkydiveConfigFileForTest(null);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("📣 buildMiniSkydiveOutcomeReport & extractMiniSkydiveRunOutcome：暂停/拒绝必走电脑端播报与失败事实，短成功不啰嗦", () => {
  const stealthPaused = extractMiniSkydiveRunOutcome({
    status: "completed",
    steps: [{ step: 1, actions: [{ verb: "say", args: { text: "需要扫码登录后才能继续。" } }] }],
    last_reflection: { task_completed: false, should_continue: false, next_action_plan: "等待用户扫码" },
  });
  assert.equal(stealthPaused.paused, true);
  assert.equal(stealthPaused.ok, false);

  const pausedRep = buildMiniSkydiveOutcomeReport("打开工作台并导出报表", {
    ok: false,
    status: "paused",
    paused: true,
    sayText: "页面要求扫码登录，我现在点不了。你可以扫完码再喊我继续。",
    stepsCount: 1,
    summary: "页面要求扫码登录",
    elapsedMs: 4200,
    block: { blocked: true, kind: "login_or_captcha", userHint: "页面需要扫码登录" },
  });
  assert.ok(pausedRep);
  assert.equal(pausedRep.ok, false);
  assert.equal(pausedRep.paused, true);
  assert.equal(pausedRep.factKind, "work_failed");
  assert.equal(pausedRep.shouldSpeak, true);
  assert.equal(pausedRep.emotion, "neutral");
  assert.match(pausedRep.spokenLine, /扫码登录/);
  assert.match(pausedRep.factWhat, /已暂停\/未完成/);

  const bareFailRep = buildMiniSkydiveOutcomeReport("点击提交按钮", {
    ok: false,
    status: "error",
    summary: "目标窗口没有响应",
    elapsedMs: 2100,
  });
  assert.ok(bareFailRep);
  assert.equal(bareFailRep.shouldSpeak, true);
  assert.match(bareFailRep.spokenLine, /^刚才的操作停下了：/);

  const quickOkRep = buildMiniSkydiveOutcomeReport("打开浏览器", {
    ok: true,
    status: "completed",
    stepsCount: 2,
    summary: "桌面操作已完成",
    elapsedMs: 3200,
  });
  assert.ok(quickOkRep);
  assert.equal(quickOkRep.ok, true);
  assert.equal(quickOkRep.factKind, "work_done");
  assert.equal(quickOkRep.shouldSpeak, false);

  const abortedRep = buildMiniSkydiveOutcomeReport("取消测试", {
    ok: false,
    aborted: true,
    summary: "已中止桌面操作",
    elapsedMs: 500,
  });
  assert.equal(abortedRep, null);

  const longText = "第一句已经讲清原因。第二句补充一个操作建议。第三句非常非常长用来验证按句号截断而不是在词中间生硬截断。";
  const cut = trimAtSentenceBoundary(longText, 30);
  assert.equal(cut, "第一句已经讲清原因。第二句补充一个操作建议。");
});

test("🎯 2026-12-31 回归：直播/直播间短口令直达视觉快操，绝不误吞智能灯，且底层 JSON 异常人话兜底", () => {
  assert.ok(parseMiniSkydiveFastGuiIntent("开一下那个第一个直播间。"));
  assert.ok(parseMiniSkydiveFastGuiIntent("点一下第一个直播间。"));
  assert.ok(parseMiniSkydiveFastGuiIntent("呃，点那个直播。"));
  assert.ok(parseMiniSkydiveFastGuiIntent("点一下现在屏目。"));
  assert.ok(parseMiniSkydiveFastGuiIntent("呃，左上角那个直播。", { recentGuiActive: true }));
  assert.ok(parseMiniSkydiveFastGuiIntent("呃，第一个直播间了。", { recentGuiActive: true }));

  assert.equal(parseMiniSkydiveFastGuiIntent("把床头灯打开"), null);
  assert.equal(parseMiniSkydiveFastGuiIntent("开一下床头灯"), null);
  assert.equal(parseMiniSkydiveFastGuiIntent("把台灯关掉"), null);

  const badJsonOut = extractMiniSkydiveRunOutcome({
    status: "paused",
    steps: [],
    last_reflection: {
      task_completed: false,
      should_continue: false,
      next_action_plan: "invalid reflection JSON: Expecting property name enclosed in double quotes: line 1 column 2 (char 1)",
    },
  });
  assert.equal(badJsonOut.ok, false);
  assert.equal(badJsonOut.paused, true);
  assert.doesNotMatch(badJsonOut.summary, /invalid reflection JSON|Expecting property name/i);
  const rep = buildMiniSkydiveOutcomeReport("打开B站客户端", {
    ok: badJsonOut.ok,
    status: badJsonOut.status,
    paused: badJsonOut.paused,
    summary: badJsonOut.summary,
    elapsedMs: 5200,
  });
  assert.ok(rep);
  assert.doesNotMatch(rep.spokenLine, /invalid reflection JSON|Expecting property name/i);
});
