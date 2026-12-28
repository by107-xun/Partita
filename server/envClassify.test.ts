import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyActivity, isSystemShell, noteOpenWindows } from "./envAwareness";
import { envState } from "./state/envState";

test("资源管理器 = 整理文件；IE 不算", () => {
  assert.equal(classifyActivity("explorer.exe", "某个文件夹 - 文件资源管理器"), "整理文件");
  assert.equal(classifyActivity("iexplore.exe", "某网页"), "");
});

test("看图软件 = 看图片", () => {
  assert.equal(classifyActivity("Photos.exe", "某张图.png"), "看图片");
  assert.equal(classifyActivity("PhotoLaunch.exe", ""), "看图片");
});

test("办公 / 读文献 / 工作聊天补进关键词表", () => {
  assert.equal(classifyActivity("wps.exe", "试卷.pdf - WPS Office"), "看文档/办公");
  assert.equal(classifyActivity("wpp.exe", "汇报.pptx"), "看文档/办公");
  assert.equal(classifyActivity("notepad.exe", "无标题 - 记事本"), "看文档/办公");
  assert.equal(classifyActivity("知网研学.exe", ""), "看文档/办公");
  assert.equal(classifyActivity("WXWork.exe", "企业微信"), "聊天");
});

test("★ 系统界面明确不算在做事（别交给模型猜）", () => {
  for (const app of ["SearchHost.exe", "StartMenuExperienceHost.exe", "ShellHost.exe", "OpenWith.exe", "PickerHost.exe"]) {
    assert.ok(isSystemShell(app), app);
  }
  assert.ok(!isSystemShell("explorer.exe"));
  assert.ok(!isSystemShell("哔哩哔哩.exe"));
});

test("🪟 切窗口不算换了件事：去回一句微信再切回来，稳定类别不动；同一个新类别连续 20 秒才换（2026-10-02）", async () => {
  const { stepStableCategory, STABLE_SWITCH_MS } = await import("./envAwareness");
  let s = { stable: "", stableSince: 0, pending: "", pendingSince: 0 };
  s = stepStableCategory(s, "写代码", 1_000);
  assert.equal(s.stable, "写代码", "从不知道到知道：立刻算数");
  s = stepStableCategory(s, "聊天", 10_000);
  s = stepStableCategory(s, "聊天", 15_000);
  assert.equal(s.stable, "写代码", "才 5 秒，还悬着");
  s = stepStableCategory(s, "写代码", 18_000);
  assert.equal(s.stable, "写代码");
  assert.equal(s.pending, "", "切回来了，悬着的作废");
  s = stepStableCategory(s, "上网", 30_000);
  s = stepStableCategory(s, "上网", 30_000 + STABLE_SWITCH_MS);
  assert.equal(s.stable, "上网", "连续 20 秒：换");
  assert.equal(s.stableSince, 30_000, "起始时刻算它真开始的那一刻");
  s = stepStableCategory(s, "看视频", 60_000);
  s = stepStableCategory(s, "聊天", 70_000);
  s = stepStableCategory(s, "聊天", 85_000);
  assert.equal(s.stable, "上网", "中途换了一个新的，计时从新的重新算");
});

test("🏷 从窗口标题取「具体是哪个」：项目 / 文件 / 网页标题；终端和聊天故意不取（2026-10-02）", async () => {
  const { activityDetail } = await import("./envAwareness");
  assert.equal(activityDetail("写代码", "chat.ts - 某项目 - Visual Studio Code"), "某项目");
  assert.equal(activityDetail("看文档/办公", "某讲义.pdf - WPS Office"), "某讲义.pdf");
  assert.equal(activityDetail("上网", "某教程 - 个人 - Microsoft\u200b Edge"), "某教程", "Edge 标题里那个零宽字符");
  assert.equal(activityDetail("看视频", "某视频_哔哩哔哩_bilibili"), "某视频");
  assert.equal(activityDetail("敲命令行", "很久以前的对话名"), "", "终端标题不是在做的事");
  assert.equal(activityDetail("聊天", "某个联系人"), "", "别人的名字不往外带");
  assert.equal(activityDetail("上网", "新标签页 - Google Chrome"), "");
});

test("🏷 「他在做什么」带上细节：写代码：某项目", async () => {
  const { mergeOwnerState } = await import("./ownerState");
  const v = mergeOwnerState({ label: "", since: 0, updatedAt: 0 }, { label: "写代码", detail: "某项目", since: 1, updatedAt: 1000 }, 1000, null);
  assert.equal(v.label, "写代码：某项目");
  assert.equal(v.activity, "写代码", "分量照旧按类别算");
});

test("语音开黑软件（Oopz / KOOK）算聊天 —— 2026-10-02 真机切到 Oopz 认不出，注意力空了 4 分钟", () => {
  assert.equal(classifyActivity("oopz.exe", "Oopz"), "聊天");
  assert.equal(classifyActivity("KOOK.exe", "KOOK"), "聊天");
});

test("认不出不再是终身判决：老格式 _none 再问一次；带时间的 7 天后再问；判过类别的直接用", async () => {
  const { cachedClass, ENV_UNKNOWN_RETRY_MS } = await import("./envAwareness");
  const now = 1_800_000_000_000;
  assert.deepEqual(cachedClass(undefined, now), { cat: "", ask: true });
  assert.deepEqual(cachedClass("_none", now), { cat: "", ask: true }, "老缓存里的认不出（比如 Oopz）重新判一次");
  assert.deepEqual(cachedClass(`_none@${now - 1000}`, now), { cat: "", ask: false });
  assert.deepEqual(cachedClass(`_none@${now - ENV_UNKNOWN_RETRY_MS}`, now), { cat: "", ask: true });
  assert.deepEqual(cachedClass("聊天", now), { cat: "聊天", ask: false });
});

test("模型只答了带「/」类别的一半，也认（「看文档」→「看文档/办公」）", async () => {
  const { normalizeActivity } = await import("../shared/activity");
  assert.equal(normalizeActivity("看文档"), "看文档/办公");
  assert.equal(normalizeActivity("搞创作"), "搞创作/设计");
  assert.equal(normalizeActivity("看文档/办公"), "看文档/办公");
  assert.equal(normalizeActivity("不确定"), "");
});

test("桌宠自己的窗口不算主人在做的事，也不拿去问大脑", () => {
  assert.equal(isSystemShell("partita.exe"), true);
  assert.equal(isSystemShell("Code.exe"), false);
});

test("🌐 浏览器按标题细分：网课 → 看视频、论文 / 在线文档 → 看文档；网页会议不在这儿认；认不出照旧上网", () => {
  assert.equal(classifyActivity("msedge.exe", "腾讯会议 - 周例会"), "上网", "会议靠电脑声音那路判");
  assert.equal(classifyActivity("chrome.exe", "雨课堂 - 第三讲"), "看视频");
  assert.equal(classifyActivity("chrome.exe", "某篇论文.pdf - Google Chrome"), "看文档/办公");
  assert.equal(classifyActivity("msedge.exe", "腾讯文档 - 分工表"), "看文档/办公");
  assert.equal(classifyActivity("chrome.exe", "哔哩哔哩 (゜-゜)つロ 干杯"), "看视频", "视频站照旧先判");
  assert.equal(classifyActivity("chrome.exe", "百度一下，你就知道"), "上网");
});

test("🗂 开着的窗口：归个类存下来，系统界面不要", () => {
  noteOpenWindows([
    { app: "WINWORD.EXE", title: "某论文初稿.docx - Word", minimized: true },
    { app: "chrome.exe", title: "哔哩哔哩 (゜-゜)つロ", minimized: false },
    { app: "SearchHost.exe", title: "搜索", minimized: false },
  ], 1_800_000_000_000);
  assert.deepEqual(envState.envOpenWindows.map((w) => `${w.app}|${w.category}|${w.minimized}`), ["winword.exe|看文档/办公|true", "chrome.exe|看视频|false"]);
  assert.equal(envState.envOpenWindowsAt, 1_800_000_000_000);
});

test("🎮 游戏商店/启动器（Steam / Epic / Battle.net / WeGame）不算正在打游戏，真正游戏进程才算", () => {
  for (const app of ["steam.exe", "steamwebhelper.exe", "EpicGamesLauncher.exe", "Battle.net.exe", "WeGame.exe"]) {
    assert.notEqual(classifyActivity(app, "商店"), "打游戏", app);
  }
  assert.equal(classifyActivity("SplitFiction-Win64-Shipping.exe", "Split Fiction"), "打游戏");
  assert.equal(classifyActivity("Terraria.exe", "Terraria"), "打游戏");
  assert.equal(classifyActivity("eldenring.exe", "ELDEN RING"), "打游戏");
});
