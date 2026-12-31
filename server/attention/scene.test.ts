import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { allowNow, attentionNow, sceneNow } from "../state/attentionNow";
import { _sceneDebounceForTest, debounceScene, SCENE_ENTER_MS, SCENE_EXIT_MS, type SceneDebounce } from "./scene";
import { _resetSceneForTest, _setSceneEntryRefereeForTest, buildSceneRefereePrompt, calendarMeetingAt, classScheduledAt, examEndOf, examLike, examScheduledAt, isAtOvernightHome, isClassEntry, isOneOnOnePersonalTalk, isPcEntertainmentBleed, lectureLike, meetingLike, meetingScheduledAt, monologueLike, noteHeardLines, onSceneChange, othersTalking, parseSceneRefereeReply, readSceneObservation, refreshScene, sceneFrom, setManualMeeting } from "./scene";

const T = Date.parse("2026-10-27T10:00:00+08:00");
_sceneDebounceForTest(false);

test("🪫 场合进出要稳一会儿：半分钟一跳的那种不算（2026-11-30 真机下课后来回切了十几次）", () => {
  const lec = { scene: "上课" as const, basis: ["课表或待办", "麦克风·手机"] };
  const none = { scene: null, basis: [] as string[] };
  let d: SceneDebounce = { candidate: null, candidateSince: 0 };
  let cur: { scene: "上课" | null; basis: string[] } | null = null;
  const step = (got: typeof lec | typeof none, t: number) => { const r = debounceScene(cur, got, d, t); d = r.d; cur = { scene: r.scene as "上课" | null, basis: r.basis }; return r.scene; };
  assert.equal(step(lec, T), null);
  assert.equal(step(lec, T + 30_000), null);
  assert.equal(step(none, T + 40_000), null, "只跳了半分钟，没进");
  assert.equal(step(lec, T + 100_000), null);
  assert.equal(step(lec, T + 100_000 + SCENE_ENTER_MS), "上课");
  assert.equal(step(none, T + 200_000), "上课");
  assert.equal(step(none, T + 230_000), "上课");
  assert.equal(step(lec, T + 240_000), "上课", "停了半分钟又讲：还是这节课");
  assert.equal(step(none, T + 300_000), "上课");
  assert.equal(step(none, T + 300_000 + SCENE_EXIT_MS), null);
});

test("🪫 硬证据立刻算：手表标记 / 电脑会议声 / 考试", () => {
  const d: SceneDebounce = { candidate: null, candidateSince: 0 };
  assert.equal(debounceScene(null, { scene: "开会", basis: ["手表标记"] }, d, T).scene, "开会");
  assert.equal(debounceScene(null, { scene: "开会", basis: ["电脑声音（某会议软件）"] }, d, T).scene, "开会");
  assert.equal(debounceScene(null, { scene: "考试", basis: ["麦克风·手机"] }, d, T).scene, "考试");
  assert.equal(debounceScene(null, { scene: "开会", basis: ["会议日程", "麦克风·手机"] }, d, T).scene, null, "只靠听到的：要稳一会儿");
});
const lecture = Array.from({ length: 12 }, (_, i) => ({ atMs: T - i * 30_000, text: i % 4 === 0 ? "同学们我们来看这一页的重点" : "这个过程分成三步先称量再粉碎然后混合均匀" }));

test("🏫 像不像在上课：别人说了够多、讲课的词出现几次；他自己说得多的（他在讲话 / 聊天）不算", () => {
  assert.equal(lectureLike(lecture, T), true);
  assert.equal(lectureLike(lecture.map((l) => ({ ...l, self: true })), T), false, "全是他自己在说");
  assert.equal(lectureLike(lecture.map((l) => ({ ...l, atMs: l.atMs - 3600_000 })), T), false, "一小时前的不算");
  assert.equal(lectureLike(lecture.map((l) => ({ ...l, text: "这个过程分成三步先称量再粉碎然后混合均匀" })), T), false, "没有讲课的词");
});

test("🏫 场合带出处：开会凭电脑声音；上课凭哪一路听到的；光有课表不算，课表 + 身边有人在说才算", () => {
  assert.deepEqual(sceneFrom({ meeting: true, lines: [], classScheduled: false }, T), { scene: "开会", basis: ["电脑声音"] });
  assert.deepEqual(sceneFrom({ meeting: true, meetingSource: "腾讯会议", lines: [], classScheduled: false }, T).basis, ["电脑声音（腾讯会议）"], "日志要写明是哪个程序");
  assert.deepEqual(sceneFrom({ meeting: false, lines: [{ source: "麦克风·手机", lines: lecture }], classScheduled: false }, T), { scene: "上课", basis: ["麦克风·手机"] });
  assert.deepEqual(sceneFrom({ meeting: false, lines: [], classScheduled: true }, T), { scene: null, basis: [] }, "计划不代表真去了");
  const chat = [1, 2, 3].map((k) => ({ atMs: T - k * 60_000, text: "这个过程分成三步先称量再粉碎然后混合均匀然后再看下一步怎么做" }));
  assert.equal(othersTalking(chat, T), true);
  assert.deepEqual(sceneFrom({ meeting: false, lines: [{ source: "麦克风·手机", lines: chat }], classScheduled: true }, T), { scene: null, basis: [] });
  const oneCue = [1, 2, 3, 4, 5, 6].map((k) => ({ atMs: T - k * 60_000, text: k === 1 ? "同学们这个过程分成三步先称量再粉碎然后混合均匀" : "这个过程分成三步先称量再粉碎然后混合均匀再看看" }));
  assert.deepEqual(sceneFrom({ meeting: false, lines: [{ source: "麦克风·手机", lines: oneCue }], classScheduled: true }, T), { scene: "上课", basis: ["课表或待办", "麦克风·手机"] }, "有课表时讲课的词出现一次就算");
  assert.equal(sceneFrom({ meeting: false, lines: [{ source: "麦克风·手机", lines: oneCue }], classScheduled: false }, T).scene, null, "没课表时一次不够");
});

test("🏫 ★ 闲聊里的「老师」「大家」不算上课（2026-11-13 真机：值班时身边人闲聊被当成上课、开了实时答题）", () => {
  const say = (k: number, text: string) => ({ atMs: T - k * 20_000, text });
  const office = [
    say(20, "周末那场球赛你看了没"), say(19, "嗯"), say(18, "看了最后那个点球太可惜了差一点就进"), say(17, "对对对"),
    say(16, "报销单是不是得让老师先签个字"), say(15, "嗯"), say(14, "好的好的"), say(13, "大家都交了就差我们这组了"),
    say(12, "打印机又卡纸了谁会修一下"), say(11, "嗯嗯"), say(10, "是的"), say(9, "楼下新开的奶茶店排了好长的队"),
    say(8, "哈哈"), say(7, "老师明天上午在不在我想问问实习的事"), say(6, "在的"), say(5, "那我明天一早过去顺便把表格带上"),
    say(4, "嗯"), say(3, "行"), say(2, "下班一起去打羽毛球吗"), say(1, "可以啊"),
  ];
  assert.equal(lectureLike(office, T), false, "没课表：常见词只能作陪");
  assert.equal(sceneFrom({ meeting: false, lines: [{ source: "麦克风·手机", lines: office }], classScheduled: false }, T).scene, null);
  assert.equal(sceneFrom({ meeting: false, lines: [{ source: "麦克风·手机", lines: office }], classScheduled: true }, T).scene, null, "有课表也不算：一堆短句来回不像在讲课");
  const teaching = Array.from({ length: 10 }, (_, i) => say(10 - i, i % 3 === 0 ? "那么这个系数我们刚才讲过它反映的是两组变量之间的关系对吧" : "接下来我们把第二组变量也放进去看看结果会怎么变化"));
  assert.equal(sceneFrom({ meeting: false, lines: [{ source: "麦克风·手机", lines: teaching }], classScheduled: true }, T).scene, "上课");
  assert.equal(sceneFrom({ meeting: false, lines: [{ source: "麦克风·手机", lines: teaching }], classScheduled: false }, T).scene, null, "没课表时光有口头禅不够");
  assert.equal(monologueLike(teaching, T), true);
  assert.equal(monologueLike(office, T), false);
});

test("🏫 课表待办正在点上：开始前 10 分钟到开始后 2 小时；不是课的不算", () => {
  const at = (h: number) => new Date(T + h * 3600_000).toISOString();
  assert.equal(classScheduledAt([{ what: "上某门专业课", dueAt: at(0.1) }], T), true);
  assert.equal(classScheduledAt([{ what: "上某门专业课", dueAt: at(-1.5) }], T), true, "开始后一个半小时还在上");
  assert.equal(classScheduledAt([{ what: "上某门专业课", dueAt: at(-3) }], T), false);
  assert.equal(classScheduledAt([{ what: "取快递", dueAt: at(0) }], T), false);
  assert.equal(classScheduledAt([{ what: "上某门专业课" }], T), false, "没时间点的不算");
});

test("🏫 场合进了注意力那层：变了就通知（EVENT）；上课时出声那道闸只许更安静", async () => {
  const { refreshScene } = await import("./scene");
  _resetSceneForTest();
  const seen: (string | null)[] = [];
  onSceneChange((s) => seen.push(s.scene));
  noteHeardLines("麦克风·手机", lecture, T);
  const s = refreshScene(T);
  assert.equal(s.scene, "上课");
  assert.deepEqual(seen, ["上课"]);
  refreshScene(T + 5000);
  assert.deepEqual(seen, ["上课"], "没变就不再通知");
  assert.equal(sceneNow(T + 5000)?.since, T, "since 是这个场合开始的时刻");
  const wasMode = attentionNow.mode, wasAt = attentionNow.at;
  attentionNow.mode = "light"; attentionNow.at = T;
  try { assert.equal(allowNow(T + 5000)?.speak, "no", "随便忙忙本来能出声，上课就不能"); }
  finally { attentionNow.mode = wasMode; attentionNow.at = wasAt; _resetSceneForTest(); }
});

test("🏫 大脑重启：场合接着算、开始时刻不归零；声音还没到先不算结束；过了等待期才算结束", async () => {
  const { SCENE_RESTART_HOLD_MS, _setSceneFile, refreshScene, restoreScene } = await import("./scene");
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "scene-")), "scene-state.json");
  const restart = (now: number) => { _resetSceneForTest(); _setSceneFile(file); restoreScene(now); };
  try {
    restart(T);
    noteHeardLines("麦克风·手机", lecture, T);
    assert.equal(refreshScene(T).scene, "上课");
    assert.equal(fs.existsSync(file), true, "上课时存下来了");
    assert.equal(fs.readFileSync(file, "utf8").includes("同学们"), false, "只存场合，不存听到的话");

    restart(T + 60_000);
    const seen: (string | null)[] = [];
    onSceneChange((s) => seen.push(s.scene));
    assert.equal(attentionNow.scene?.since, T, "一启动就接上，开始时刻还是原来的");
    assert.equal(sceneNow(T + 60_000)?.scene, "上课", "重启后立刻算在上课：不会趁这空当出声");
    assert.equal(refreshScene(T + 70_000).scene, "上课", "声音还在路上：不算结束");
    assert.deepEqual(seen, []);

    noteHeardLines("麦克风·手机", lecture, T + 80_000);
    assert.equal(refreshScene(T + 80_000).since, T, "声音到了，还是同一场");
    assert.deepEqual(seen, []);

    assert.equal(refreshScene(T + 3600_000).scene, null, "真没人讲了：结束");
    assert.deepEqual(seen, [null]);
    assert.equal(fs.existsSync(file), false, "结束了就不留着");

    fs.writeFileSync(file, JSON.stringify({ scene: "上课", basis: [], since: T, lastAt: T }), "utf8");
    restart(T + 60_000);
    assert.equal(refreshScene(T + 60_000 + SCENE_RESTART_HOLD_MS - 1).scene, "上课");
    assert.equal(refreshScene(T + 60_000 + SCENE_RESTART_HOLD_MS).scene, null);

    fs.writeFileSync(file, JSON.stringify({ scene: "上课", basis: [], since: T, lastAt: T }), "utf8");
    restart(T + 60_000);
    const chatty = Array.from({ length: 12 }, (_, i) => ({ atMs: T + 60_000 - i * 20_000, text: i % 2 ? "嗯" : "下班去不去打球啊" }));
    noteHeardLines("麦克风·手机", chatty, T + 60_000);
    assert.equal(refreshScene(T + 61_000).scene, null, "有话、不像讲课：当场结束");
    fs.writeFileSync(file, JSON.stringify({ scene: "开会", basis: [], since: T, lastAt: T }), "utf8");
    restart(T + 60_000);
    noteHeardLines("麦克风·手机", chatty, T + 60_000);
    assert.equal(refreshScene(T + 61_000).scene, "开会", "开会照旧等声音");
  } finally { _resetSceneForTest(); }
});

test("🏫 大脑停太久：不接着算，那一场算结束了，取一次就没了；坏文件当没有", async () => {
  const { SCENE_RESUME_MS, _setSceneFile, resumeOf, restoreScene, takeSceneEndedWhileDown } = await import("./scene");
  const saved = { scene: "上课" as const, basis: [], since: T, lastAt: T + 40 * 60_000 };
  assert.equal(resumeOf(null, T), "none");
  assert.equal(resumeOf(saved, saved.lastAt + SCENE_RESUME_MS), "resume");
  assert.equal(resumeOf(saved, saved.lastAt + SCENE_RESUME_MS + 1), "ended");
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "scene-")), "scene-state.json");
  try {
    _resetSceneForTest(); _setSceneFile(file);
    fs.writeFileSync(file, JSON.stringify(saved), "utf8");
    restoreScene(saved.lastAt + SCENE_RESUME_MS + 1);
    assert.equal(attentionNow.scene, null);
    assert.equal(takeSceneEndedWhileDown()?.since, T);
    assert.equal(takeSceneEndedWhileDown(), null);
    assert.equal(fs.existsSync(file), false);
    _resetSceneForTest(); _setSceneFile(file);
    fs.writeFileSync(file, "{坏的", "utf8");
    restoreScene(T);
    assert.equal(attentionNow.scene, null);
    assert.equal(takeSceneEndedWhileDown(), null);
  } finally { _resetSceneForTest(); }
});

test("📝 考试：攒够两条证据才算；「卷子」最多算一条，光有待办不算", () => {
  const NOW = Date.parse("2026-09-21T10:00:00+08:00");
  const said = (text: string, ago = 60_000) => ({ atMs: NOW - ago, text, self: false });
  const teacher = Array.from({ length: 6 }, (_, i) => said(`同学们注意这个公式我们今天讲第三节内容大家把笔记记一下这一页很重要${i}`));
  assert.equal(examLike([said("请把卷子翻过来"), said("卷子上写好名字")], NOW), true);
  assert.equal(examLike([said("还有十分钟交卷")], NOW), false, "只有一条");
  assert.equal(examLike([said("还有十分钟交卷")], NOW, true), true, "加上考试待办就两条");
  assert.equal(examLike([said("晚到的去前排坐"), said("卷子背面还有两道")], NOW), true, "发卷时的话 + 卷子");
  assert.equal(examLike([said("卷子"), said("试卷"), said("卷子")], NOW), false, "卷子说几次都只算一条");
  assert.equal(examLike([], NOW, true), false, "光有待办不算");
  assert.equal(examLike([said("把上次的卷子拿出来讲一下")], NOW), false, "讲卷子提一次不算");
  assert.equal(examLike([said("还有十分钟交卷", 30 * 60_000)], NOW), false, "太久以前的不算");
  const both = sceneFrom({ meeting: false, lines: [{ source: "麦克风·手机", lines: [...teacher, said("请把卷子翻过来"), said("卷子上写好名字")] }], classScheduled: true }, NOW);
  assert.equal(both.scene, "考试", "考试排在上课前面");
  const plain = sceneFrom({ meeting: false, lines: [{ source: "麦克风·手机", lines: teacher }], classScheduled: true }, NOW);
  assert.equal(plain.scene, "上课");
  const todo = sceneFrom({ meeting: false, lines: [{ source: "麦克风·手机", lines: teacher }], classScheduled: false, examScheduled: true }, NOW);
  assert.equal(todo.scene, "上课", "考试待办只当参考：没听到考试的说法，听着像讲课就是上课");
  const todoSaid = sceneFrom({ meeting: false, lines: [{ source: "麦克风·手机", lines: [...teacher, said("把卷子传下去")] }], classScheduled: false, examScheduled: true }, NOW);
  assert.equal(todoSaid.scene, "考试", "有考试待办时听到一次就算");
  assert.equal(examScheduledAt([{ what: "周五英语小测", dueAt: new Date(NOW - 30 * 60_000).toISOString() }], NOW), true);
  assert.equal(examScheduledAt([{ what: "周五交英语作业", dueAt: new Date(NOW - 30 * 60_000).toISOString() }], NOW), false);
  assert.equal(examScheduledAt([{ what: "测试通知功能", dueAt: new Date(NOW - 30 * 60_000).toISOString() }], NOW), false);
  assert.equal(examScheduledAt([{ what: "随堂测", dueAt: new Date(NOW - 30 * 60_000).toISOString() }], NOW), true);
});

test("📝 课表里的助理、值班不是课", () => {
  assert.equal(isClassEntry({ course: "高等数学", id: "1-08:00-高等数学" }), true);
  assert.equal(isClassEntry({ course: "办公室学生助理", id: "5-13:30-办公室学生助理" }), false);
  assert.equal(isClassEntry({ course: "图书馆值班", id: "x" }), false);
  assert.equal(isClassEntry(null), false);
});

test("📝 考试算到这一节课表结束；没有课表就两小时", () => {
  const NOW = Date.parse("2026-09-21T10:00:00+08:00");
  assert.equal(examEndOf({ end: "11:35" }, NOW), Date.parse("2026-09-21T11:35:00+08:00"));
  assert.equal(examEndOf(null, NOW), NOW + 2 * 3_600_000);
  assert.equal(examEndOf({ end: "09:30" }, NOW), NOW + 2 * 3_600_000, "已经过了的不算");
});

test("⌚📌 线下开会：日程+对话 / 无日程多特征词 / 手表一键标记，且绝不误把闲聊或上课认成开会", () => {
  const NOW = Date.parse("2026-11-24T17:30:00+08:00");
  const say = (agoSec: number, text: string, self = false) => ({ atMs: NOW - agoSec * 1000, text, self });
  const offlineMeeting = [
    say(240, "今天我们同步一下这周的项目进度，大家看看手头的分工安排是否合理"),
    say(210, "接口方案这边我来整理一版文档，周五截止前发群里让大家评审", true),
    say(180, "好的，那测试排期和上线节奏也跟进一下，下周例会再复盘"),
    say(150, "前端联调的需求列表昨天已经对齐了一半，剩下两块下午落地"),
    say(120, "那这两块我来负责跟进，明天中午给大伙同步结果", true),
    say(90, "行，还有什么阻塞问题今天会里一并过一遍吧"),
  ];
  assert.equal(meetingLike(offlineMeeting, NOW, false), true, "多人讨论 + 多种会议强特征词 → 线下开会");
  assert.deepEqual(
    sceneFrom({ meeting: false, lines: [{ source: "麦克风·手机", lines: offlineMeeting }], classScheduled: false }, NOW),
    { scene: "开会", basis: ["麦克风·手机"] },
  );

  const plainChat = [
    say(200, "咱们今天先把前面整理好的资料过一遍看看还有哪块缺"),
    say(170, "我这边已经把大致框架列出来了待会儿一起核对一下", true),
    say(140, "好那先从第一部分开始讲讲你现在的想法"),
    say(110, "第二部分我觉得可以精简一点重点突出核心结论"),
  ];
  assert.equal(meetingLike(plainChat, NOW, false), false, "无日程无特征词不算开会");
  assert.equal(meetingLike(plainChat, NOW, true), true, "有会议日程 + 多人对话 → 开会");
  assert.deepEqual(
    sceneFrom({ meeting: false, meetingScheduled: true, lines: [{ source: "麦克风·手机", lines: plainChat }], classScheduled: false }, NOW),
    { scene: "开会", basis: ["会议日程", "麦克风·手机"] },
  );

  assert.equal(meetingScheduledAt([{ what: "下午组会讨论", dueAt: new Date(NOW - 20 * 60_000).toISOString() }], NOW), true);
  assert.equal(meetingScheduledAt([{ what: "去超市买水果", dueAt: new Date(NOW).toISOString() }], NOW), false);
  assert.equal(calendarMeetingAt([{ title: "产品评审会", start: NOW - 10 * 60_000, end: NOW + 30 * 60_000, allDay: false }], NOW), true);

  _resetSceneForTest();
  try {
    const sOn = setManualMeeting(true, "手表标记", NOW);
    assert.equal(sOn.scene, "开会");
    assert.deepEqual(sOn.basis, ["手表标记"]);
    const obs = readSceneObservation(sOn, NOW + 1000);
    assert.equal(obs.length, 1);
    assert.equal(obs[0].value, "开会");
    assert.equal(readSceneObservation({ scene: "开会", basis: ["电脑声音（腾讯会议）"], since: NOW, at: NOW }, NOW + 1000).length, 0, "电脑声音开会不重复上报");
    const sOff = setManualMeeting(false, "手表标记", NOW + 60_000);
    assert.equal(sOff.scene, null);
  } finally {
    _resetSceneForTest();
  }

  const researchMeeting = [
    say(240, "这份项目文献综述的数据提取我们先按表格模板来汇总"),
    say(210, "好，甲方给的原始资料里有哪些关键参数需要单独列出来", true),
    say(180, "先把核心指标整理成 Excel 方便后面搭模型的时候直接引用"),
    say(150, "每一行写清出处年份和样本量，别把对照组的数据混在一起"),
    say(120, "那我先把前面这部分提取完发到群里大家核对", true),
    say(90, "行，剩下那几份综述下周汇总完再做一次复盘"),
  ];
  assert.equal(meetingLike(researchMeeting, NOW, false, false), true, "科研/项目会议特征词可触发线下开会");
  const midTechnical = [
    say(200, "这里面的转换系数其实要看不同年份的统计口径有没有变化，不然跨年度对照容易失真"),
    say(160, "如果口径不一致的话就得先做一轮换算再拿来做对比，不能直接套去年的基线数值"),
    say(120, "明白，那我待会把这一块的换算公式和约束条件记下来", true),
    say(90, "另外异常值处理的时候记得把原始分布保留一份备份，别把边界样本误删了"),
    say(60, "尤其是边界区间那几组数值，直接删掉会影响后面的拟合效果和敏感性分析"),
  ];
  assert.equal(meetingLike(midTechnical, NOW, false, false), false, "纯技术细节无强特征词时冷启动不乱判");
  assert.equal(meetingLike(midTechnical, NOW, false, true), true, "已在开会中时，持续讨论专业细节保持开会不断档");
  assert.equal(
    sceneFrom({ meeting: false, continuingMeeting: true, lines: [{ source: "麦克风·手机", lines: midTechnical }], classScheduled: false }, NOW).scene,
    "开会",
  );
  assert.equal(
    sceneFrom({ meeting: false, continuingMeeting: true, lines: [{ source: "麦克风·手机", lines: [say(30, "散会吧")] }], classScheduled: false }, NOW).scene,
    null,
    "散会安静下来后正常退出开会",
  );

  const classPaperReport = [
    say(260, "那么首先我们来看一下这篇文献的研究设计和样本纳入排除标准，大家看这里"),
    say(220, "作者在这里构建了一个风险分层模型，也就是说把患者按基线指标分成低中高三组"),
    say(180, "接下来汇报一下第二部分的表格结果，首先单因素方差分析显示四项核心指标同步递增"),
    say(140, "其次我们可以看到这一部分的综述对比和前面几项临床研究基本一致，对吧"),
    say(100, "这里呢还要注意它的模型假设和敏感性分析结果，大家看最后一张汇总图表"),
    say(60, "也就是说这个方法在外部验证集上的表现还是比较稳定的"),
  ];
  assert.deepEqual(
    sceneFrom({ meeting: false, lines: [{ source: "麦克风·手表", lines: classPaperReport }], classScheduled: true }, NOW),
    { scene: "上课", basis: ["课表或待办", "麦克风·手表"] },
    "课表有课时的课堂文献汇报保留为「上课」，不误抢为「开会」",
  );
  assert.deepEqual(
    sceneFrom({ meeting: false, meetingScheduled: true, lines: [{ source: "麦克风·手表", lines: classPaperReport }], classScheduled: true }, NOW),
    { scene: "开会", basis: ["会议日程", "麦克风·手表"] },
    "明确排了会议日程时仍优先判为「开会」",
  );

  const casualProjectChat = [
    say(300, "哈哈我最近自己鼓捣了个小工具，平时整理表格和项目文件省事多了"),
    say(260, "牛逼啊，等以后有空我也买一个同款设备试试", true),
    say(220, "平时要是缺资料就找负责人问一句，回来直接丢文件夹里就行"),
    say(180, "昨天开会说找的数据后来也差不多找齐了，晚上一起吃饭聊聊天吧", true),
    say(140, "行啊，吃完饭回去还能打游戏开黑两把，哈哈笑死我了"),
    say(100, "对对对，平时也就图个省心，等有钱再升级装备"),
  ];
  assert.equal(meetingLike(casualProjectChat, NOW, false, false), false, "日常闲聊带零星工作词和口语不触发无日程开会");
  assert.equal(meetingLike(casualProjectChat, NOW, false, true, true), false, "转入高频闲聊口语后及时退出续期");
  assert.equal(meetingLike(midTechnical, NOW, false, true, false), false, "超过续期无词宽限期后不再靠纯聊天无限续期");

  const cancelledMeetingCasual = [
    say(200, "哈哈晚上去吃啥呀，楼下新开那家奶茶店要不要顺路买一杯"),
    say(170, "笑死我了今天根本不想动，吃完饭早点回宿舍聊聊天算了", true),
    say(140, "行啊那待会一起点个外卖，顺便看看周末去哪逛街或者打游戏"),
    say(110, "可以可以，反正今天也没别的事，轻松一点好爽"),
  ];
  const cancelledMeetingGame = [
    say(200, "快快快对面残血了别让他们跑了，你先封烟我拉枪补掉"),
    say(170, "我大招马上好，等我开团打大龙直接推塔结束这把", true),
    say(140, "注意中路打野下来抓人了，快撤别送人头被团灭了"),
    say(110, "没事没事我没闪现先回城补波装备，下一把再冲分"),
  ];
  assert.equal(meetingLike(cancelledMeetingCasual, NOW, true), false, "日程在点上但实际在闲聊：不算开会");
  assert.equal(meetingLike(cancelledMeetingGame, NOW, true), false, "日程在点上但实际在打游戏开黑：不算开会");
  assert.equal(
    sceneFrom({ meeting: false, meetingScheduled: true, lines: [{ source: "麦克风·手机", lines: cancelledMeetingCasual }], classScheduled: false }, NOW).scene,
    null,
  );
});

test("🏫🎬 2026-12-10 多信号防误判：娱乐视频外放 / 夜间宿舍定位+手表离腕充电压住假上课，带电脑去教室写代码或看网课仍照常识别", () => {
  const now = Date.parse("2026-12-10T11:26:00+08:00");
  const say = (secAgo: number, text: string) => ({ atMs: now - secAgo * 1000, text });
  const narrator = Array.from({ length: 8 }, (_, i) => say(400 - i * 40, i % 2 === 0
    ? "那么我们来看第三章的剧情推进，这里呢人物动机其实埋了两条暗线对吧"
    : "接下来画面切回地下室，首先主角发现了那本旧日记，其次门口传来了脚步声"));

  assert.equal(isPcEntertainmentBleed({ rawCategory: "看视频", title: "一口气看完剧情解说第三章", updatedAt: now - 5_000, idleSec: 2 }, now), true);
  assert.equal(isPcEntertainmentBleed({ rawCategory: "打游戏", title: "某射击游戏", updatedAt: now - 5_000, idleSec: 0 }, now), true);
  assert.equal(isPcEntertainmentBleed({ rawCategory: "看视频", title: "线性代数公开课第5讲", updatedAt: now - 5_000, idleSec: 10 }, now), false, "网课视频不拦");
  assert.equal(isPcEntertainmentBleed({ rawCategory: "写代码", title: "编辑器", updatedAt: now - 1_000, idleSec: 0 }, now), false, "带电脑上课写代码绝不拦");

  assert.equal(sceneFrom({ meeting: false, lines: [{ source: "实时识别·随身", lines: narrator }], classScheduled: true, pcEntertainmentBleed: true }, now).scene, null);
  assert.equal(sceneFrom({ meeting: false, manualMeeting: true, lines: [{ source: "实时识别·随身", lines: narrator }], classScheduled: true, pcEntertainmentBleed: true }, now).scene, "开会");

  const nightFrom = Date.parse("2026-12-10T01:00:00+08:00");
  const stays = [{ lat: 31.9051, lon: 118.9185, from: nightFrom, last: now - 30 * 60_000 }];
  assert.equal(isAtOvernightHome(stays, { lat: 31.9052, lon: 118.9186, accuracyM: 30 }, now), true);
  assert.equal(isAtOvernightHome(stays, { lat: 31.9110, lon: 118.9220, accuracyM: 30 }, now), false, "走到教学楼不算在宿舍");

  assert.equal(sceneFrom({ meeting: false, lines: [{ source: "实时识别·随身", lines: narrator }], classScheduled: true, dormNotInClassroom: true }, now).scene, null);
  assert.equal(sceneFrom({ meeting: false, lines: [{ source: "实时识别·随身", lines: narrator }], classScheduled: true, dormNotInClassroom: false }, now).scene, "上课");
});

test("🏫🍜 2026-12-11 防误进上课：买早饭收款点单声 / 工位远场两人辩论对话（带那么/对吧/你的意思）即便课表在点上也绝不判上课", () => {
  const now = Date.parse("2026-12-11T10:25:00+08:00");
  const say = (secAgo: number, text: string) => ({ atMs: now - secAgo * 1000, text });

  const breakfastShop = [
    say(240, "一个鸡蛋汤一个小米粥加两个蒸饺一共二十九块打包带走是吧"),
    say(210, "微信收款二十九元，前面那位小笼包汤包好了自己拿一下吧"),
    say(180, "你有新的外卖订单请及时处理，那么下一单先坐着马上给你拿"),
    say(150, "支付宝收款二十元，大家往里面排一下队后面还有人在点单呢"),
    say(120, "一共多少钱，两个肉包一杯豆浆扫码支付到账八块钱打包带走"),
  ];
  assert.equal(
    sceneFrom({ meeting: false, lines: [{ source: "麦克风·手机", lines: breakfastShop }], classScheduled: true }, now).scene,
    null,
    "早餐店收款点单声绝不误判为上课",
  );

  const farFieldDebate = [
    say(300, "但是呢我觉得你现在逻辑的这个中间连接太薄弱了，对吧，并不必然导出这个结果"),
    say(260, "你的意思是说中间链条太长所以觉得不能直接推导，对吧，但我没写那一条"),
    say(220, "那么我问你，如果这部分评估放到后面，你觉得会不会客观影响到资源分配比例呢"),
    say(180, "我是觉得你只写一个结论太单薄了，首先你先要说服评审这一点才行，是吧"),
    say(140, "我说的问题就在这里，因为中间存在太多其他变量，所以你现在这个假设并不必然成立"),
  ];
  assert.equal(
    sceneFrom({ meeting: false, lines: [{ source: "实时识别·随身", lines: farFieldDebate }], classScheduled: true }, now).scene,
    null,
    "远场双人对答讨论（含你的意思/你觉得/我没写）即使带那么/对吧也不应按课表误判上课",
  );
});

test("🔇✋ 2026-12-11 静音房间不被 7 分钟前旧话延迟拉进课会 + 手动关掉后同地 45 分钟冷却（换地点自动解除）", async () => {
  const { AUTO_SCENE_DISMISS_MS, dismissAutoScene, hasFreshNonSelfSpeech, isAutoSceneDismissed } = await import("./scene");
  const now = Date.parse("2026-12-11T10:47:41+08:00");

  const staleLines = [
    { atMs: now - 7 * 60_000, text: "同学们我们来看这一页的重点实验过程先称量再粉碎然后混合均匀" },
    { atMs: now - 6 * 60_000, text: "那么这个实验老师刚才讲过大家看下这组数据的变化趋势对吧" },
    { atMs: now - 5 * 60_000, text: "接下来我们把第二组实验样本放进去看看最终结果怎么变化" },
    { atMs: now - 4 * 60_000, text: "大家把课件里这一节的推导步骤记在笔记上，期末复习会用到这个公式，下节课继续讲" },
    { atMs: now - 30_000, text: "一一" },
  ];
  assert.equal(hasFreshNonSelfSpeech(staleLines, now), false, "近 2 分钟只有 2 字杂音不算新鲜说话");
  assert.equal(
    sceneFrom({ meeting: false, lines: [{ source: "实时识别·随身", lines: staleLines }], classScheduled: true }, now).scene,
    null,
    "静音 2 分钟以上绝不被 7 分钟前旧话延迟拉进上课",
  );
  assert.equal(
    sceneFrom({ meeting: false, lines: [{ source: "实时识别·随身", lines: staleLines }], classScheduled: true, continuingClass: true }, now).scene,
    "上课",
  );

  _resetSceneForTest();
  const labFix = { lat: 31.9050, lon: 118.9180, accuracyM: 30 };
  const classroomFix = { lat: 31.9085, lon: 118.9180, accuracyM: 30 };
  dismissAutoScene(now, labFix);
  assert.equal(isAutoSceneDismissed(now + 10 * 60_000, labFix), true, "10 分钟后仍在同地 → 冷却生效");
  assert.equal(
    sceneFrom({ meeting: false, lines: [{ source: "麦克风·手机", lines: lecture.map((l) => ({ ...l, atMs: now - 30_000 })) }], classScheduled: true, dismissedAutoScene: true }, now).scene,
    null,
    "冷却期内语音/课表自动课会不重开",
  );
  assert.equal(
    sceneFrom({ meeting: false, manualMeeting: true, lines: [], classScheduled: false, dismissedAutoScene: true }, now).scene,
    "开会",
    "硬证据（手表手动开会/电脑会议软件）不受冷却拦截",
  );
  assert.equal(isAutoSceneDismissed(now + 10 * 60_000, classroomFix), false, "走到 >200m 外新地点自动解除冷却");
  dismissAutoScene(now, labFix);
  assert.equal(isAutoSceneDismissed(now + AUTO_SCENE_DISMISS_MS + 1000, labFix), false, "满 45 分钟自动过期");
  _resetSceneForTest();
});

test("🪑 一对一私人谈话/办公室约谈夹带「点名/期末/签到/下课」不再误触发上课模式", () => {
  const now = T + 4 * 3600_000;
  const oneOnOne = [
    { atMs: now - 5 * 60_000, text: "你来啦，最近这学期我发现你状态特别好，没怎么旷课，我每次点名都会在本子上记一下的" },
    { atMs: now - 4 * 60_000, text: "有个事情我跟你讲一下，考虑到你家里面的经济情况，补助单子找我签字就行，买十四号的票回家过年好不好" },
    { atMs: now - 3 * 60_000, text: "你如果有什么事情随时跟我说好吧，然后期末考试考完就能走，你大一挂科但大二成绩不错" },
    { atMs: now - 1 * 60_000, text: "行那就这样啊，好不客气，下课或者有空再来找我聊一下" },
  ];
  assert.equal(isOneOnOnePersonalTalk(oneOnOne.map((x) => x.text).join("")), true);
  assert.equal(lectureLike(oneOnOne, now), false, "无课表时一对一谈话带点名/期末绝不判成上课");
  assert.equal(
    sceneFrom({ meeting: false, lines: [{ source: "实时识别·随身", lines: oneOnOne }], classScheduled: false }, now).scene,
    null,
  );
  assert.equal(
    sceneFrom({ meeting: false, lines: [{ source: "实时识别·随身", lines: oneOnOne }], classScheduled: true }, now).scene,
    null,
    "即使课表在点上，一对一私人谈话且无真正授课强词也不应误判上课",
  );
});

test("⚖️ 课会入口一次语义裁判（fast_judge）：只在新进入纯语音课会时触发 1 次，拒绝后 5 分钟冷却不重复调用，放行一对一真辅导", async () => {
  assert.deepEqual(parseSceneRefereeReply('{"scene":"无","reason":"导员一对一谈话"}'), { scene: "无", reason: "导员一对一谈话" });
  assert.deepEqual(parseSceneRefereeReply('```json\n{"scene":"上课","reason":"一对一论文辅导"}\n```'), { scene: "上课", reason: "一对一论文辅导" });
  assert.equal(parseSceneRefereeReply("乱说一通"), null);

  const prompt = buildSceneRefereePrompt({
    candidate: "上课",
    transcript: "旁人：翻到第5页我们看这个公式，你这篇论文这里推导有问题",
    placeLabel: "教室",
    placeCategory: "学习 / 教室",
    classScheduled: false,
    meetingScheduled: false,
    oneOnOneHint: true,
  });
  assert.match(prompt.user, /一对一私人谈话特征/);

  _resetSceneForTest();
  let calls = 0;
  _setSceneEntryRefereeForTest(async () => {
    calls++;
    return { scene: "无", reason: "旁人聊天与主人无关" };
  });
  const now = T + 5 * 3600_000;
  noteHeardLines("实时识别·随身", lecture.map((l, idx) => ({ ...l, atMs: now - idx * 20_000 })), now);
  assert.equal(refreshScene(now).scene, null, "等待异步核验期间不闪进上课");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls, 1, "入口应触发 1 次语义裁判");
  assert.equal(refreshScene(now + 30_000).scene, null, "5 分钟拒绝冷却内不再进入");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls, 1, "冷却期内绝不重复调模型");

  _resetSceneForTest();
  let calls2 = 0;
  _setSceneEntryRefereeForTest(async (inp) => {
    calls2++;
    assert.equal(inp.oneOnOneHint, true, "一对一特征应传给裁判作为参考，而不是一刀切拦死");
    return { scene: "上课", reason: "真实一对一论文辅导" };
  });
  const tutoring = [
    { atMs: now - 5 * 60_000, text: "你来啦，我跟你讲一下，翻到第5页这个公式你这篇推导还差一步，先对照讲义把边界条件补全" },
    { atMs: now - 4 * 60_000, text: "这道题的知识点你大二学过，我再给你讲一遍核心步骤，你觉得怎么样，有没有哪里卡住" },
    { atMs: now - 3 * 60_000, text: "你最近写模型的时候把课件里这几个变量对照看清楚，尤其是方差项的假设，有不懂随时跟我说" },
    { atMs: now - 2 * 60_000, text: "下面我们讲下一节的推导过程，把刚才那个公式代进去就能算出来，你看这组样本结果就对齐了" },
    { atMs: now - 30_000, text: "行，今天讲的这两页核心推导你回去再跑一遍数据，下节课我们接着看实验验证部分" },
  ];
  noteHeardLines("实时识别·随身", tutoring, now);
  assert.equal(refreshScene(now).scene, null, "首次等待裁判放行");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls2, 1);
  assert.equal(attentionNow.scene?.scene, "上课", "裁判放行后自动进入上课");
  assert.equal(refreshScene(now + 20_000).scene, "上课", "进入稳态后保持上课且不再重复调裁判");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls2, 1);
  _resetSceneForTest();
});

test("🎤 行业大会 / 峰会 / 协同会 / 专题报告会：日程命中与无日程主旨发言均可识别为「开会」", async () => {
  const { keynoteConferenceLike, meetingCueAlive, meetingLike, meetingScheduledAt } = await import("./scene");
  const due = Date.parse("2026-12-20T08:00:00+08:00");
  const now = due + 15 * 60_000;

  assert.equal(meetingScheduledAt([{ what: "12月20日8:00到星海酒店4楼会场参加区域产业协同会", dueAt: new Date(due).toISOString() }], now), true);
  assert.equal(meetingScheduledAt([{ what: "下午去参加人工智能创新峰会", dueAt: new Date(due).toISOString() }], now), true);
  assert.equal(meetingScheduledAt([{ what: "去听行业年度论坛主旨分享", dueAt: new Date(due).toISOString() }], now), true);

  const keynote = [
    { atMs: now - 8 * 60_000, text: "各位专家各位嘉宾上午好，今天这次研讨会准点开始，非常感谢主办方搭建的交流平台" },
    { atMs: now - 6 * 60_000, text: "我的报告题目是区域产业政策如何高效赋能创新体系发展，先对整体政策导向和核心举措做一个简要回顾" },
    { atMs: now - 5 * 60_000, text: "从国家层面的机制框架来看，今年陆续发布了多项支持落地的关键举措，涵盖研发投入与多元协同路径" },
    { atMs: now - 4 * 60_000, text: "这里引用了年度大会和行业年会上发布的两组调研数据，可以看到战略协同能力越来越具体越来越有效" },
    { atMs: now - 2 * 60_000, text: "根据机构对样本的持续追踪分析，整体覆盖率中位数大约在百分之十二左右，不同区域之间仍有提升空间" },
    { atMs: now - 30_000, text: "最后我们对下一阶段的优化方向与典型案例做一个总结和梳理，也期待各位同仁在圆桌环节继续交流" },
  ];
  assert.equal(keynoteConferenceLike(keynote, now), true, "台上专家单向长讲应命中主题报告会规则");
  assert.equal(meetingLike(keynote, now, false), true, "无日程时也能由主旨发言规则识别为线下开会");
  assert.equal(meetingCueAlive(keynote, now), true, "主旨发言持续进行时应刷新续期宽限");
  assert.equal(
    sceneFrom({ meeting: false, lines: [{ source: "麦克风·手机", lines: keynote }], classScheduled: false, meetingScheduled: false }, now).scene,
    "开会",
  );
});

test("🧬☕ 领域无关长段专业报告 + 茶歇同地续会：0 静态关键词也能进语义裁判，裁判离线保守拒判不误触发", async () => {
  const { sustainedPresentationLike, meetingCueAlive } = await import("./scene");
  const now = T + 8 * 3600_000;
  const pureDomainTalk = [
    { atMs: now - 7 * 60_000, text: "早期大样本临床对照试验共入组六千九百七十七例重症监护室危重患者，按随机双盲分组分别给予百分之四白蛋白与生理盐水复苏治疗，追踪观察二十八天全因死亡率是否存在统计学显著差异" },
    { atMs: now - 6 * 60_000, text: "后续进一步对肝硬化大量腹水合并自发性细菌性腹膜炎亚组展开回顾性分析发现，早期按体重给予标准剂量输注能够维持有效循环血容量，降低肾功能恶化及急性肾损伤发生率" },
    { atMs: now - 5 * 60_000, text: "在肝肾综合征联合血管收缩剂治疗过程中，内脏动脉血管床显著扩张导致肾脏有效灌注压持续下降，联合使用血管活性药物与胶体扩容可以改善微循环血流动力学状态" },
    { atMs: now - 4 * 60_000, text: "临床实践中对于高体重患者如果单纯按每公斤体重一点五克与一克计算，前三天累计剂量往往超过一百五十克，部分中心尝试设置一百克封顶方案并与常规剂量进行对照观察" },
    { atMs: now - 2 * 60_000, text: "结果显示封顶组与非封顶组在主要终点事件发生率上无明显统计学差异，同时显著降低了整体住院药品支出与医保基金消耗，为临床合理用药提供了直接循证医学依据" },
    { atMs: now - 1 * 60_000, text: "此外在大量放腹水后循环功能障碍预防方面，每次放腹水超过五升时同步按每升八克补充人血白蛋白，能够有效减少低钠血症与肾损伤并延长患者生存时间" },
    { atMs: now - 30_000, text: "至于普通肺部感染或泌尿系感染合并低白蛋白血症的非肝硬化患者，多项随机对照试验表明常规外源性补充并不能改善远期生存预后，因此国内外最新临床诊疗共识均不作推荐" },
  ];
  assert.equal(sustainedPresentationLike(pureDomainTalk, now, 500), true, "高密度非本人单向专业长讲应通过结构初筛");
  assert.equal(meetingCueAlive(pureDomainTalk, now), true, "持续高密度专业单向长讲应维持会议保活");

  _resetSceneForTest();
  _sceneDebounceForTest(false);
  let refCalls = 0;
  _setSceneEntryRefereeForTest(async () => {
    refCalls++;
    return { scene: "开会", reason: "临床学术专题报告" };
  });
  noteHeardLines("麦克风·手机", pureDomainTalk, now);
  assert.equal(refreshScene(now).scene, null, "首次等待 1 次语义裁判核验");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(refCalls, 1);
  assert.equal(attentionNow.scene?.scene, "开会", "语义裁判放行后进入开会");
  assert.deepEqual(attentionNow.scene?.basis, ["麦克风·手机"], "不暴露内部待核验标签");

  _resetSceneForTest();
  _sceneDebounceForTest(false);
  _setSceneEntryRefereeForTest(async () => null);
  noteHeardLines("麦克风·手机", pureDomainTalk, now);
  assert.equal(refreshScene(now).scene, null);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(attentionNow.scene?.scene, null, "裁判失效时无关键词通道绝不盲放");

  _resetSceneForTest();
  _sceneDebounceForTest(false);
  let seenBreakHint = "";
  _setSceneEntryRefereeForTest(async (inp) => {
    seenBreakHint = inp.recentBreakHint ?? "";
    return { scene: "开会", reason: "茶歇后下半场继续" };
  });
  const tStart = now;
  noteHeardLines("麦克风·手机", pureDomainTalk, tStart);
  refreshScene(tStart);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(attentionNow.scene?.scene, "开会");
  const tEnd = tStart + 20 * 60_000;
  assert.equal(refreshScene(tEnd).scene, null, "茶歇静默后退出开会");
  const tResume = tEnd + 10 * 60_000;
  const shortResume = pureDomainTalk.slice(0, 6).map((l, idx) => ({
    atMs: tResume - (6 - idx) * 20_000,
    text: l.text.slice(0, 48),
  }));
  noteHeardLines("麦克风·手机", shortResume, tResume);
  refreshScene(tResume);
  await new Promise((r) => setTimeout(r, 20));
  assert.match(seenBreakHint, /刚结束一场 20 分钟的「开会」/, "应把同地茶歇衔接线索传给语义裁判");
  assert.equal(attentionNow.scene?.scene, "开会", "茶歇后下半场应顺利续进开会");
  _resetSceneForTest();
});

test("🚕🍽 2026-12-15 散场乘车/餐厅居家闲聊：voiceTail 立即收敛防拖尾误答题，sustainedPresentationLike 不误唤起语义裁判", async () => {
  const { sustainedPresentationLike, voiceTail } = await import("./scene");
  const now = Date.parse("2026-12-15T12:20:00+08:00");
  const transitChatter = [
    { atMs: now - 75_000, text: "这附近酒店感觉一般啊，一会儿咱们坐地铁去换乘高铁吧" },
    { atMs: now - 55_000, text: "刚打车过来一共花了三十多，我还多少钱转给你就行" },
    { atMs: now - 35_000, text: "下一站快到了请准备下车，别忘了拿外套和包" },
    { atMs: now - 15_000, text: "下去之后找个馆子点菜吃饭吧，顺便看看明天去哪旅游" },
  ];
  assert.equal(voiceTail(transitChatter, now), "conversation", "散场乘车/点菜闲聊应立即判定 conversation 收敛退出");

  const homeDailyMonologue = Array.from({ length: 8 }, (_, idx) => ({
    atMs: now - (8 - idx) * 20_000,
    text: `晚上回家做饭炒菜顺便去超市买菜，明天旅游高铁票和酒店也得提前订好，回来再顺路拿快递收拾洗碗，别忘了结账和点外卖的事。`,
  }));
  assert.equal(
    sustainedPresentationLike(homeDailyMonologue, now, 300),
    false,
    "居家做饭/旅游/外卖长段说话不应通过领域无关长讲初筛反复唤起语义裁判",
  );
});

test("🏠🛋️ 2026-12-29 防宿舍室友闲聊误判课会：PPT 交付待办不算开会点、室友吐槽夹带汇报/问题/上节课被点名绝不触发、居家裁判离线保守拒判", async () => {
  const { lectureLikeWhenScheduled, refereeOfflineFallback } = await import("./scene");
  const now = Date.parse("2026-12-29T12:13:00+08:00");
  const say = (secAgo: number, text: string, self = false) => ({ atMs: now - secAgo * 1000, text, self });

  // 1. PPT 交付/制作类待办的截止时间不是正在开的会或正在上的课；明确写「上台/参加」的才算现场课会
  assert.equal(
    meetingScheduledAt([{ what: "周四 11:30 专业课汇报：负责 PPT 第 1-3 部分、封面及标明分工", dueAt: new Date(now - 40 * 60_000).toISOString() }], now),
    false,
    "PPT 制作/分工交付截止不应触发会议日程",
  );
  assert.equal(
    classScheduledAt([{ what: "周二中午前提交实验课讲稿和报告书", dueAt: new Date(now - 20 * 60_000).toISOString() }], now),
    false,
    "提交实验课材料截止不应触发上课日程",
  );
  assert.equal(
    meetingScheduledAt([{ what: "专业课汇报：本人负责第二章上台，PPT补齐姓名", dueAt: new Date(now - 10 * 60_000).toISOString() }], now),
    true,
    "明确含「上台」的现场汇报照常命中",
  );

  // 2. 宿舍室友吐槽（夹带「汇报」「问题」「健身卡」「难吃」「宿舍」和口癖）：即使真有日程在点上也绝不判开会
  const dormComplaint = [
    say(240, "我操那家外卖太难吃了，今天早上睡了两觉起来还是懒得去食堂"),
    say(200, "上个星期那么闲，最近突然说要去找老师汇报了，让我赶工，然他妈还期末"),
    say(160, "老子不会用啊，反正明天下午再说吧"),
    say(120, "那你先弄着，我去洗个澡", true),
    say(80, "行吧，到时候发群里就行"),
  ];
  assert.equal(meetingLike(dormComplaint, now, true), false, "宿舍吐槽偶提「汇报」+ 粗口绝不算开会");

  const dormGymChat = [
    say(260, "我们宿舍可以评为整栋楼最懒宿舍了，三个人一块吃他妈一点钟的饭"),
    say(210, "挂个课睡到中午牛逼啊"),
    say(160, "哎你还记不记得我们办健身卡是几号办的，有没有一个月了呀"),
    say(120, "哦是八号吧，你一月之后可能去不了了", true),
    say(80, "这跟有没有事情一点关系都没有，问题是你看我都二十天没去过了"),
    say(40, "我靠，能不能在宿舍把这事干完算了"),
  ];
  assert.equal(meetingLike(dormGymChat, now, true), false, "室友聊宿舍/健身卡偶提「问题」绝不算开会");
  assert.equal(
    sceneFrom({ meeting: false, meetingScheduled: true, lines: [{ source: "实时识别·随身", lines: dormGymChat }], classScheduled: false }, now).scene,
    null,
  );

  // 3. 室友闲聊提起「上节课被点名了」「同学」但整体是零碎对答吐槽：即便课表在点上也不判上课
  const dormRollCallChat = [
    say(240, "你去不去啊"),
    say(220, "不去，懒得去，在宿舍睡觉算了"),
    say(190, "晚上上节课我就被点名了呀，这节你们同学替我看着点吧"),
    say(160, "我把答案发给你我不去了", true),
    say(130, "行吧我手机快没电了，昨天做完康复运动今天好多了"),
    say(90, "但是那有点尴尬，我都不好意思", true),
    say(50, "那两门课真难搞，我靠不想去"),
  ];
  assert.equal(lectureLikeWhenScheduled(dormRollCallChat, now), false, "室友闲聊提「上节课被点名」绝不触发上课");
  assert.equal(lectureLike(dormRollCallChat, now), false);
  assert.equal(
    sceneFrom({ meeting: false, lines: [{ source: "实时识别·随身", lines: dormRollCallChat }], classScheduled: true }, now).scene,
    null,
  );

  // 4. 语义裁判离线（如本地模型未开）且主人在家/宿舍无电脑会议声时：保守拒判，绝不盲进课会
  assert.equal(refereeOfflineFallback({ cand: "开会", needsRefereeConfirm: false, oneOnOneHint: false, atHomeNow: true }), "无");
  assert.equal(refereeOfflineFallback({ cand: "上课", needsRefereeConfirm: false, oneOnOneHint: false, atHomeNow: true }), "无");
  assert.equal(refereeOfflineFallback({ cand: "上课", needsRefereeConfirm: false, oneOnOneHint: false, atHomeNow: false }), "上课");

  // 5. 会议续期不再被零星工作词 + 宿舍/粗口闲聊吊着不退
  const zombieDormContinue = [
    say(320, "你这为什么要起床啊，早饭还没吃呢"),
    say(260, "之前PPT改完谁都不知道改了什么，确实很难弄", true),
    say(220, "有的时候感觉保存了其实没保存，翻不到我操很恶心"),
    say(160, "下午去不去啊，不想去，在宿舍歇会儿得了"),
    say(90, "找不到这个工具在哪个地方，算了不管了"),
  ];
  assert.equal(meetingLike(zombieDormContinue, now, false, true, true), false, "含粗口/起床/宿舍且无会议协调词时不维持开会续期");

  // 6. 手动关闭自动课会后的 45 分钟冷却跨进程重启持久生效，不再恢复旧软场合
  const { _setSceneFile, dismissAutoScene, isAutoSceneDismissed, restoreScene } = await import("./scene");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scene-dismiss-"));
  const file = path.join(dir, "scene-state.json");
  try {
    _resetSceneForTest();
    _setSceneFile(file);
    restoreScene(now);
    dismissAutoScene(now, { lat: 31.9051, lon: 118.9181, accuracyM: 30 });
    fs.writeFileSync(file, JSON.stringify({ scene: "开会", basis: ["会议日程", "实时识别·随身"], since: now - 120_000, lastAt: now - 10_000 }), "utf8");
    // 模拟大脑重启（内存清空后再从磁盘恢复）
    _resetSceneForTest();
    _setSceneFile(file);
    restoreScene(now + 5 * 60_000);
    assert.equal(isAutoSceneDismissed(now + 5 * 60_000, { lat: 31.9051, lon: 118.9181, accuracyM: 30 }), true, "重启后 45 分钟同地冷却仍生效");
    assert.equal(attentionNow.scene, null, "冷却期内重启绝不复活旧的软证据开会状态");
    assert.equal(fs.existsSync(file), false, "过期/被否决的软场合文件已自动清理");
  } finally {
    _resetSceneForTest();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("📝🎓 2026-12-31 考前复习课防误判成考试：老师讲考场/考试时间/试卷占比不锁死为考试，且语义裁判确认上课后不再被旧 examUntil 打回", async () => {
  const now = Date.parse("2026-12-31T10:00:00+08:00");
  const say = (agoSec: number, text: string, self = false) => ({ atMs: now - agoSec * 1000, text, self });

  // 1. 复现 2026-12-31 09:55 学术英语写作最后一堂复习课：老师预告下周期末考时间、迟到进不了考场、平时分与试卷占 60%
  const reviewBriefing = [
    say(240, "欢迎大家来到我们最后一堂课，这堂课我主要的目标就是复习，然后帮大家准备考试。"),
    say(210, "我们先来看一下考试的一些细节内容，虽然我在考试之前会通过学习通再去提醒大家。"),
    say(180, "这个到时考试就非常严肃，因为我们考试的时间它是固定的，然后我们这门课是没有补考。如果你9点45才到考场，那你就进不了考场了。"),
    say(140, "这个信息我会在1月7号再提醒一下大家，那天要带好学生证身份证、2B铅笔橡皮。"),
    say(90, "然后它是分两个部分，一个是平时分，这个试卷它占60%，有的考生不一定能及格哦。"),
    say(40, "接下来我们来看一下学术论文摘要和材料方法部分应该怎么组织结构。"),
  ];
  assert.equal(examLike(reviewBriefing, now, false), false, "无考试日程、无现场发卷/开考/交卷口令的考前复习说明绝不误判为考试");
  assert.equal(
    sceneFrom({ meeting: false, lines: [{ source: "麦克风·手机", lines: reviewBriefing }], classScheduled: true, examScheduled: false }, now).scene,
    "上课",
    "复习课正常识别为上课",
  );

  // 2. 即使老师在考前预告中提到了一个动作词（如「下周开考」「平时分」「没有补考」「1月7号提醒」），明确属于未来考前说明也不误触发无日程考试
  const briefingWithOneLiveWord = [
    say(180, "欢迎大家来到我们最后一堂课，下周1月8号正式开考，这门课没有补考，平时分40%试卷占60%。"),
    say(90, "请大家到时候提前进考场，我会在1月7号再发通知提醒。"),
  ];
  assert.equal(examLike(briefingWithOneLiveWord, now, false), false, "考前未来预告即使夹带单个「开考」也不触发正在考试");

  // 3. 真正正在考试（发卷/翻过来/写好名字/开始答题/交卷）仍然立刻触发考试，不降低考试防作弊拦截敏感度
  const realExam = [
    say(90, "请各位考生安静，现在发试卷，拿到试卷后先在卷子上写好名字和学号。"),
    say(40, "考试时间开始，请把卷子翻过来开始答题。"),
  ];
  assert.equal(examLike(realExam, now, false), true, "真实考场发卷与作答口令依然立刻识别为考试");

  // 4. 双语/外语课无中文强教学词走长段演讲待核验时，若课表在点上默认候选「上课」而非「开会」
  const bilingualLecture = [
    say(160, "Okay so let us continue discussing the structure and content of an academic research paper introduction."),
    say(130, "The first step is to explain why you choose this topic and what existing studies have already contributed."),
    say(100, "Then you identify the research gap where previous studies have not explored clearly enough yet."),
    say(75, "And that specific gap becomes your research objective and guides your methodology section directly."),
    say(50, "When providing background facts and established knowledge, we usually use present simple tense."),
    say(25, "When reviewing prior findings that remain relevant today, present perfect tense works much better."),
  ];
  const bilingualGot = sceneFrom({
    meeting: false,
    lines: [{ source: "实时识别·随身", lines: bilingualLecture }],
    classScheduled: true,
    allowDomainAgnosticReferee: true,
  }, now);
  assert.equal(bilingualGot.scene, "上课", "课表在点上的双语/外语连续授课候选应为「上课」而非「开会」");

  // 5. 若某段未排期误触发了考试，随后持续密集讲课，语义裁判判定「上课」后应立即解除 examUntil 不再被拉回考试
  _resetSceneForTest();
  _sceneDebounceForTest(false);
  try {
    let calls = 0;
    _setSceneEntryRefereeForTest(async () => {
      calls++;
      return { scene: "上课", reason: "持续英文写作讲课非笔试考场" };
    });
    const t0 = now;
    noteHeardLines("麦克风·手机", [
      { atMs: t0 - 30_000, text: "同学们拿到试卷先把卷子翻过来写好名字", self: false },
    ], t0);
    assert.equal(refreshScene(t0).scene, "考试", "初始发卷口令先安全进入考试");

    // 4 分钟后现场持续密集讲课（非考场静默作答）
    const t1 = t0 + 4 * 60_000;
    noteHeardLines("麦克风·手机", [
      { atMs: t1 - 150_000, text: "好那么下面我们来看一下今天要讲的学术写作第三章，关于文献综述里面怎么把不同研究脉络串联起来。", self: false },
      { atMs: t1 - 120_000, text: "大家看屏幕上的第一个例句，作者先给出了领域里已经公认的背景事实，所以这里全部用的是现在时态。", self: false },
      { atMs: t1 - 90_000, text: "紧接着第二句他在转折的地方引出了前人研究里还没有解决的空缺，这一步其实就是我们写引言最核心的逻辑。", self: false },
      { atMs: t1 - 60_000, text: "如果你直接把几篇文献按时间顺序堆在一起，审稿人根本看不出你的研究问题是怎么自然推导出来的。", self: false },
      { atMs: t1 - 30_000, text: "所以大家回去修改自己初稿的时候，一定要先把每一段的主题句和衔接词重新梳理一遍，下节课我们抽人点评。", self: false },
    ], t1);
    refreshScene(t1);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(calls, 1, "未排期考试后持续密集授课应触发一次语义裁判复核");
    assert.equal(attentionNow.scene?.scene, "上课", "语义裁判确认上课后立即切换并解除 examUntil");
    // 9 秒后再次刷新不再被旧 examUntil 打回考试
    assert.equal(refreshScene(t1 + 9_000).scene, "上课", "后续刷新保持上课，不再被旧 examUntil 强拉回考试");
  } finally {
    _resetSceneForTest();
    _sceneDebounceForTest(true);
  }
});
