import assert from "node:assert/strict";
import { test } from "node:test";
import type { TodoRow } from "../todos";
import { parseVoiceControlIntent } from "../voiceSettings";
import {
  matchOpenTodoByQuery,
  parseClockHm,
  parseVoiceCapabilityIntent,
  resolveSpokenDateTimeMs,
} from "./voiceCapabilities";

function mkTodo(id: number, what: string): TodoRow {
  return {
    id,
    what,
    dueAt: "",
    origin: "told",
    originNote: "",
    confidence: null,
    discharge: "on_say_done",
    state: "open",
    createdAt: new Date().toISOString(),
    closedAt: "",
    closedWhy: "",
    askedAt: "",
    leadMin: 20,
    remindedAt: "",
  };
}

test("🕒 parseClockHm & resolveSpokenDateTimeMs：准确解析中文钟点与相对日期", () => {
  assert.deepEqual(parseClockHm("下午三点半"), { hour: 15, minute: 30 });
  assert.deepEqual(parseClockHm("晚上8点十五"), { hour: 20, minute: 15 });
  assert.deepEqual(parseClockHm("早上9:05"), { hour: 9, minute: 5 });
  assert.deepEqual(parseClockHm("中午1点"), { hour: 13, minute: 0 });

  const baseNow = Date.parse("2026-12-18T02:00:00.000Z");
  const tmr = resolveSpokenDateTimeMs("明天下午三点半", baseNow, "Asia/Shanghai");
  assert.ok(tmr);
  assert.equal(tmr.display, "2026-12-19 15:30");

  const nextWed = resolveSpokenDateTimeMs("下周三上午十点", baseNow, "Asia/Shanghai");
  assert.ok(nextWed);
  assert.equal(nextWed.display, "2026-12-23 10:00");
});

test("🎯 matchOpenTodoByQuery：精准/模糊匹配单条待办，相近多条时拒绝盲关返回 ambiguous", () => {
  const todos = [
    mkTodo(1, "周五前交实验周报"),
    mkTodo(2, "买牛奶和面包"),
    mkTodo(3, "提交课程作业A"),
    mkTodo(4, "提交课程作业B"),
  ];

  const m1 = matchOpenTodoByQuery(todos, "买牛奶那条待办");
  assert.equal(m1.status, "matched");
  if (m1.status === "matched") assert.equal(m1.todo.id, 2);

  const m2 = matchOpenTodoByQuery(todos, "实验周报");
  assert.equal(m2.status, "matched");
  if (m2.status === "matched") assert.equal(m2.todo.id, 1);

  const amb = matchOpenTodoByQuery(todos, "课程作业");
  assert.equal(amb.status, "ambiguous");
  if (amb.status === "ambiguous") assert.equal(amb.candidates.length, 2);

  assert.equal(matchOpenTodoByQuery(todos, "完全无关的事情").status, "none");
});

test("🎙⚡ parseVoiceCapabilityIntent：覆盖全部 7 项核心语音直达能力，且绝不误伤家居控灯与日常闲聊", () => {
  const done = parseVoiceCapabilityIntent("把交周报那条待办标成做完了");
  assert.equal(done?.kind, "todo_done");
  if (done?.kind === "todo_done") assert.equal(done.query, "交周报");

  const drop = parseVoiceCapabilityIntent("把买牛奶那条待办取消了");
  assert.equal(drop?.kind, "todo_drop");
  if (drop?.kind === "todo_drop") assert.equal(drop.query, "买牛奶");

  const resched = parseVoiceCapabilityIntent("把交周报改到明天下午三点半");
  assert.equal(resched?.kind, "todo_reschedule");
  if (resched?.kind === "todo_reschedule") {
    assert.equal(resched.query, "交周报");
    assert.equal(resched.timeExpr, "明天下午三点半");
  }

  const rec = parseVoiceCapabilityIntent("每周三、五下午三点提醒我交周报");
  assert.equal(rec?.kind, "todo_recurring");
  if (rec?.kind === "todo_recurring") {
    assert.deepEqual(rec.weekdays, [3, 5]);
    assert.equal(rec.time, "15:00");
    assert.equal(rec.title, "交周报");
  }

  assert.equal(parseVoiceCapabilityIntent("帮我总结一下今天")?.kind, "periodic_report");
  const weekly = parseVoiceCapabilityIntent("念一下本周周报");
  assert.equal(weekly?.kind, "periodic_report");
  if (weekly?.kind === "periodic_report") assert.equal(weekly.granularity, "weekly");

  assert.equal(parseVoiceCapabilityIntent("最近有什么新邮件")?.kind, "mail_check");
  assert.equal(parseVoiceCapabilityIntent("查一下收件箱")?.kind, "mail_check");

  const cal = parseVoiceCapabilityIntent("帮我往手机日历加一个明天下午三点半项目评审");
  assert.equal(cal?.kind, "phone_calendar_add");
  if (cal?.kind === "phone_calendar_add") {
    assert.equal(cal.title, "项目评审");
    assert.equal(cal.timeExpr, "明天下午三点半");
  }

  const sleep = parseVoiceCapabilityIntent("我昨晚睡了多久");
  assert.equal(sleep?.kind, "health_status");
  if (sleep?.kind === "health_status") assert.equal(sleep.focus, "sleep");

  const steps = parseVoiceCapabilityIntent("我今天走了多少步");
  assert.equal(steps?.kind, "health_status");
  if (steps?.kind === "health_status") assert.equal(steps.focus, "steps");

  const hr = parseVoiceCapabilityIntent("我现在心率多少");
  assert.equal(hr?.kind, "health_status");
  if (hr?.kind === "health_status") assert.equal(hr.focus, "heart");

  const note = parseVoiceCapabilityIntent("帮我记一条便签：记得带身份证和校园卡");
  assert.equal(note?.kind, "quick_note");
  if (note?.kind === "quick_note") assert.equal(note.body, "记得带身份证和校园卡");

  assert.equal(parseVoiceCapabilityIntent("让手机拍一张看看")?.kind, "phone_snap");

  assert.deepEqual(parseVoiceControlIntent("打开回忆星空"), { kind: "open_admin", tab: "memory", safety: true, label: "打开回忆星空" });
  assert.deepEqual(parseVoiceControlIntent("打开人物关系图"), { kind: "open_admin", tab: "people", safety: true, label: "打开人物关系图" });

  assert.equal(parseVoiceCapabilityIntent("课表打开在网页里了你导入一下")?.kind, "timetable_browser_import");
  assert.equal(parseVoiceCapabilityIntent("把浏览器里的课表导入一下")?.kind, "timetable_browser_import");
  assert.equal(parseVoiceCapabilityIntent("我已经打开课表页了，导进来吧")?.kind, "timetable_browser_import");
  assert.equal(parseVoiceCapabilityIntent("帮我按学校校历查一下现在第几周")?.kind, "school_calendar_lookup");
  assert.equal(parseVoiceCapabilityIntent("帮我从手机截图导入课表"), null);

  assert.equal(parseVoiceCapabilityIntent("我下一节课要准备什么")?.kind, "prep_cards_query");
  assert.equal(parseVoiceCapabilityIntent("看看行动准备卡")?.kind, "prep_cards_query");

  const deskOff = parseVoiceCapabilityIntent("把副屏熄屏");
  assert.equal(deskOff?.kind, "desk_screen_control");
  if (deskOff?.kind === "desk_screen_control") assert.equal(deskOff.parsed.mode, "blackout");

  const stAll = parseVoiceCapabilityIntent("我今天看了多久屏幕");
  assert.equal(stAll?.kind, "screen_time_query");
  if (stAll?.kind === "screen_time_query") assert.equal(stAll.target, "all");
  const stPhone = parseVoiceCapabilityIntent("手机今天用了多久");
  assert.equal(stPhone?.kind, "screen_time_query");
  if (stPhone?.kind === "screen_time_query") assert.equal(stPhone.target, "phone");

  assert.equal(parseVoiceCapabilityIntent("今天花了多少钱")?.kind, "budget_query");
  const bSet = parseVoiceCapabilityIntent("把今天自动任务预算调成10块");
  assert.equal(bSet?.kind, "budget_set");
  if (bSet?.kind === "budget_set") assert.equal(bSet.yuan, 10);

  const liveOn = parseVoiceCapabilityIntent("打开实时答题");
  assert.equal(liveOn?.kind, "live_answer_toggle");
  if (liveOn?.kind === "live_answer_toggle") assert.equal(liveOn.on, true);
  assert.equal(parseVoiceCapabilityIntent("把刚才那节课重新总结一下")?.kind, "session_redo");
  const ren = parseVoiceCapabilityIntent("把刚才那节课改名叫统计基础");
  assert.equal(ren?.kind, "session_rename");
  if (ren?.kind === "session_rename") assert.equal(ren.course, "统计基础");

  const pDef = parseVoiceCapabilityIntent("切回默认人格");
  assert.equal(pDef?.kind, "persona_switch");
  if (pDef?.kind === "persona_switch") assert.equal(pDef.query, "default");
  const ttsLocal = parseVoiceCapabilityIntent("语音引擎切到本地克隆");
  assert.equal(ttsLocal?.kind, "tts_engine_switch");
  if (ttsLocal?.kind === "tts_engine_switch") assert.equal(ttsLocal.engine, "gptsovits");

  assert.equal(parseVoiceCapabilityIntent("立刻同步一下微信最新消息")?.kind, "wechat_read_now");
  assert.equal(parseVoiceCapabilityIntent("念一下我的手机便签")?.kind, "quick_notes_read");
  assert.equal(parseVoiceCapabilityIntent("那个快递我已经取了")?.kind, "parcel_mark_picked");
  assert.equal(parseVoiceCapabilityIntent("我还有几个快递没取"), null);

  assert.equal(parseVoiceCapabilityIntent("看看你记了哪些规则")?.kind, "rule_list");
  const rShort = parseVoiceCapabilityIntent("加一条短期规则：今天别提工作");
  assert.equal(rShort?.kind, "rule_add");
  if (rShort?.kind === "rule_add") {
    assert.equal(rShort.scope, "short");
    assert.equal(rShort.content, "今天别提工作");
  }
  const rDel = parseVoiceCapabilityIntent("删掉关于工作的那条规则");
  assert.equal(rDel?.kind, "rule_delete");
  if (rDel?.kind === "rule_delete") assert.equal(rDel.query, "工作");

  assert.deepEqual(parseVoiceControlIntent("打开复盘报告页"), { kind: "open_admin", tab: "reports", safety: true, label: "打开复盘报告页" });
  assert.deepEqual(parseVoiceControlIntent("打开课表页"), { kind: "open_admin", tab: "sessions", safety: true, label: "打开课表与课和会页" });
  assert.deepEqual(parseVoiceControlIntent("打开我的资料卡"), { kind: "open_admin", tab: "people", safety: true, label: "打开人物与个人资料卡" });

  const vDown = parseVoiceCapabilityIntent("帮我调低一下电脑音量，调低2%吧。");
  assert.equal(vDown?.kind, "pc_volume");
  if (vDown?.kind === "pc_volume") {
    assert.equal(vDown.op, "delta");
    assert.equal(vDown.value, -2);
  }
  const vSet = parseVoiceCapabilityIntent("把电脑音量调到35%");
  assert.equal(vSet?.kind, "pc_volume");
  if (vSet?.kind === "pc_volume") {
    assert.equal(vSet.op, "set");
    assert.equal(vSet.value, 35);
  }
  assert.equal(parseVoiceCapabilityIntent("把电脑静音")?.kind, "pc_volume");
  assert.equal(parseVoiceCapabilityIntent("取消电脑静音")?.kind, "pc_volume");
  assert.equal(parseVoiceCapabilityIntent("现在电脑音量多少")?.kind, "pc_volume");
  assert.equal(parseVoiceCapabilityIntent("下一首歌")?.kind, "pc_media");
  assert.equal(parseVoiceCapabilityIntent("暂停播放")?.kind, "pc_media");
  assert.equal(parseVoiceCapabilityIntent("你静音吧"), null);

  const briSet = parseVoiceCapabilityIntent("把电脑屏幕亮度调到65%");
  assert.equal(briSet?.kind, "pc_brightness");
  if (briSet?.kind === "pc_brightness") {
    assert.equal(briSet.op, "set");
    assert.equal(briSet.value, 65);
  }
  const briDown = parseVoiceCapabilityIntent("屏幕调暗一点");
  assert.equal(briDown?.kind, "pc_brightness");
  if (briDown?.kind === "pc_brightness") {
    assert.equal(briDown.op, "delta");
    assert.equal(briDown.value, -15);
  }
  const briDown10 = parseVoiceCapabilityIntent("把屏幕调暗10%");
  assert.equal(briDown10?.kind, "pc_brightness");
  if (briDown10?.kind === "pc_brightness") {
    assert.equal(briDown10.op, "delta");
    assert.equal(briDown10.value, -10);
  }
  assert.equal(parseVoiceCapabilityIntent("现在屏幕亮度多少")?.kind, "pc_brightness");
  assert.equal(parseVoiceCapabilityIntent("把台灯亮度调到60%"), null);

  const wMin = parseVoiceCapabilityIntent("最小化当前窗口");
  assert.equal(wMin?.kind, "pc_window");
  if (wMin?.kind === "pc_window") assert.equal(wMin.action, "minimize");
  const wLeft = parseVoiceCapabilityIntent("把当前窗口靠左分屏");
  assert.equal(wLeft?.kind, "pc_window");
  if (wLeft?.kind === "pc_window") assert.equal(wLeft.action, "snap_left");
  const wPrev = parseVoiceCapabilityIntent("切回上一个窗口");
  assert.equal(wPrev?.kind, "pc_window");
  if (wPrev?.kind === "pc_window") assert.equal(wPrev.action, "switch_prev");
  const wFocus = parseVoiceCapabilityIntent("切到微信");
  assert.equal(wFocus?.kind, "pc_window");
  if (wFocus?.kind === "pc_window") {
    assert.equal(wFocus.action, "focus");
    assert.equal(wFocus.target, "微信");
  }
  assert.equal(parseVoiceCapabilityIntent("切到by107"), null);
  assert.equal(parseVoiceCapabilityIntent("把桌宠窗口最小化"), null);

  const openBiliSite = parseVoiceCapabilityIntent("帮我打开B站", {
    resolveOpen: (q) => (q === "B站" ? { kind: "site", name: "哔哩哔哩", target: "https://www.bilibili.com" } : null),
  });
  assert.equal(openBiliSite?.kind, "pc_open");
  if (openBiliSite?.kind === "pc_open") {
    assert.equal(openBiliSite.target.kind, "site");
    assert.equal(openBiliSite.target.name, "哔哩哔哩");
  }
  const openTaskbarBili = parseVoiceCapabilityIntent("帮我打开任务栏里面那个B站的客户端。", {
    miniSkydiveEnabled: true,
    resolveOpen: (q) => (/B站.*客户端/i.test(q) ? { kind: "app", name: "哔哩哔哩", target: "C:\\Menu\\哔哩哔哩.lnk" } : null),
  });
  assert.equal(openTaskbarBili?.kind, "pc_open", "打开任务栏里的已装客户端应直达 pc_open，不再交给视觉乱点任务栏");
  if (openTaskbarBili?.kind === "pc_open") {
    assert.equal(openTaskbarBili.target.kind, "app");
    assert.equal(openTaskbarBili.target.name, "哔哩哔哩");
  }
  assert.equal(parseVoiceCapabilityIntent("帮我打开控制面板"), null);
  assert.equal(parseVoiceCapabilityIntent("帮我打开控制台"), null);

  const closeNetease = parseVoiceCapabilityIntent("把把网易云的那个界面关掉。", { miniSkydiveEnabled: true });
  assert.equal(closeNetease?.kind, "pc_window");
  if (closeNetease?.kind === "pc_window") {
    assert.equal(closeNetease.action, "close");
    assert.equal(closeNetease.target, "网易云");
  }
  const closeFrontPost = parseVoiceCapabilityIntent("现在这个最前面的什么店面把它关了，我不要这个投稿。", { miniSkydiveEnabled: true });
  assert.equal(closeFrontPost?.kind, "pc_window");
  if (closeFrontPost?.kind === "pc_window") {
    assert.equal(closeFrontPost.action, "close");
    assert.equal(closeFrontPost.target, "投稿");
    assert.equal(closeFrontPost.fallbackForeground, true);
  }
  const closeCurWin = parseVoiceCapabilityIntent("把当前窗口关掉", { miniSkydiveEnabled: true });
  assert.equal(closeCurWin?.kind, "pc_window");
  if (closeCurWin?.kind === "pc_window") {
    assert.equal(closeCurWin.action, "close");
    assert.equal(closeCurWin.target, undefined);
  }
  assert.equal(parseVoiceCapabilityIntent("把床头灯关掉", { miniSkydiveEnabled: true }), null, "智能灯绝不能被窗口关闭截胡");

  const fastClick = parseVoiceCapabilityIntent("帮我把屏幕上那个弹窗关掉", { miniSkydiveEnabled: true });
  assert.equal(fastClick?.kind, "skydive_fast_gui");
  const fastMusic = parseVoiceCapabilityIntent("去网易云搜一首晴天播放", { miniSkydiveEnabled: true });
  assert.equal(fastMusic?.kind, "skydive_fast_gui");
  assert.equal(parseVoiceCapabilityIntent("开一下那个第一个直播间。", { miniSkydiveEnabled: true })?.kind, "skydive_fast_gui");
  assert.equal(parseVoiceCapabilityIntent("点一下第一个直播间。", { miniSkydiveEnabled: true })?.kind, "skydive_fast_gui");
  assert.equal(parseVoiceCapabilityIntent("呃，点那个直播。", { miniSkydiveEnabled: true })?.kind, "skydive_fast_gui");
  assert.equal(parseVoiceCapabilityIntent("帮我把屏幕上那个弹窗关掉", { miniSkydiveEnabled: false }), null);
  assert.equal(parseVoiceCapabilityIntent("帮我写个Python脚本整理这份表格", { miniSkydiveEnabled: true }), null);
  assert.equal(parseVoiceCapabilityIntent("帮我点一下确认付款下单", { miniSkydiveEnabled: true }), null);

  assert.equal(parseVoiceCapabilityIntent("把台灯亮度调到晚上8点那种暖光"), null);
  assert.equal(parseVoiceCapabilityIntent("帮我恢复刚才划掉的待办"), null);
  assert.equal(parseVoiceCapabilityIntent("昨天晚上我好像睡得挺晚的"), null);
  assert.equal(parseVoiceCapabilityIntent("今天天气真舒服呀"), null);
});
