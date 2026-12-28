import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { JudgeChat } from "../judge/JudgeChat";
import { _setEventTodoFile, type EventTodo, doneLater, markDoneLater, eventTodoState, pickEpisodes, runEventTodos, setEventTodoMode, setEventTodoVerdict } from "./eventTodos";
import type { Segment } from "./segments";
import { closeObservedForTest, initObserved, recordObserved } from "./store";
import { episodesOf } from "./threads";

const H = 3600_000, M = 60_000;
const seg = (id: string, at: number, label: string): Segment => ({ id, at, endAt: at, channel: "chat", label, doing: "", gist: "x", people: [], ref: id });

test("🧵 试运行挑段落：还在说的不理；下次从最早那个还在说的开头看（别的群说完了也不跳过它）", () => {
  const now = Date.parse("2026-10-29T12:00:00+08:00");
  const eps = episodesOf([seg("a", now - 5 * H, "天文社群"), seg("b", now - 3 * H, "物理课群"), seg("c", now - 20 * M, "物理课群2"), seg("d", now - 10 * M, "天文社群")]);
  const p = pickEpisodes(eps, new Set(["a"]), now);
  assert.deepEqual(p.todo.map((e) => e.id), ["b"]);
  assert.equal(p.nextCursor, now - 20 * M - 1);
  assert.equal(pickEpisodes(episodesOf([seg("a", now - 5 * H, "天文社群")]), new Set(), now).nextCursor, now - H);
});

test("🧵 试运行：默认关着不跑；打开后理过去一天、存下来、认 / 不认；再跑不重复理", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "evtodo-"));
  const now = Date.now();
  assert.ok(initObserved(":memory:"));
  try {
    _setEventTodoFile(path.join(dir, "event-todos.json"));
    recordObserved({ channel: "chat", points: ["小林：周六晚上去山顶看流星雨，你来吗", "我（主人自己）：来"], sourceLabel: "天文社群", doing: "微信群聊", fromMs: now - 3 * H, toMs: now - 3 * H, groupId: "wx:g1:1" });
    recordObserved({ channel: "chat", points: ["哈哈哈今天好冷"], sourceLabel: "宿舍群", doing: "微信群聊", fromMs: now - 2 * H, toMs: now - 2 * H, groupId: "wx:g2:1" });
    let calls = 0;
    const judge: JudgeChat = async (req) => {
      calls++;
      if (req.system.includes("合成一组")) return `{"groups":[{"todo":"周六去山顶看流星雨","items":[1]}]}`;
      if (req.user.includes("好冷")) return `{"todos":[]}`;
      return `{"todos":[{"userTodo":"周六去山顶看流星雨","appTask":"查周六晚上天气","quote":"周六晚上去山顶看流星雨"}]}`;
    };
    assert.equal(await runEventTodos(now, judge), null, "默认关着");
    assert.equal(calls, 0);
    setEventTodoMode("cloud", now);
    assert.equal(await runEventTodos(now, judge), 1);
    const s = eventTodoState();
    assert.equal(s.todos[0].userTodo, "周六去山顶看流星雨");
    assert.equal(s.todos[0].where, "微信·天文社群");
    assert.ok(s.todos[0].quote?.includes("山顶"));
    setEventTodoVerdict(s.todos[0].id, "yes");
    const before = calls;
    assert.equal(await runEventTodos(now + 5 * M, judge), 0, "理过的不再理");
    assert.equal(calls, before);
    _setEventTodoFile(null);
    _setEventTodoFile(path.join(dir, "event-todos.json"));
    assert.equal(eventTodoState().todos[0].verdict, "yes", "存在文件里");
  } finally { _setEventTodoFile(null); closeObservedForTest(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test("🧵 试运行：模型全没答上来 = 报出来、游标不动（不悄悄显示「出了 0 条」）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "evtodo-"));
  const now = Date.now();
  assert.ok(initObserved(":memory:"));
  try {
    _setEventTodoFile(path.join(dir, "event-todos.json"));
    recordObserved({ channel: "chat", points: ["小林：周六晚上去山顶看流星雨"], sourceLabel: "天文社群", doing: "微信群聊", fromMs: now - 3 * H, toMs: now - 3 * H, groupId: "wx:g1:1" });
    setEventTodoMode("cloud", now);
    const broken: JudgeChat = async () => { throw new Error("没读到密钥"); };
    assert.equal(await runEventTodos(now, broken), null);
    assert.match(eventTodoState().lastError, /全没理成：没读到密钥/);
    const ok: JudgeChat = async () => `{"todos":[{"userTodo":"周六去山顶看流星雨","appTask":null,"quote":null}]}`;
    assert.equal(await runEventTodos(now + M, ok), 1, "下次重理");
    assert.equal(eventTodoState().lastError, "");
  } finally { _setEventTodoFile(null); closeObservedForTest(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test("🧵 一个段落出几条：编号各不相同；旧文件里撞号的读的时候改开、撞号上点过的清掉", async () => {
  const { toEventTodos, repairIds } = await import("./eventTodos");
  const now = Date.now();
  const [ep] = episodesOf([seg("a", now - 3 * H, "天文社群")]);
  const todos = [{ threadId: "a", userTodo: "带望远镜", appTask: null, quote: null }, { threadId: "a", userTodo: "周六去山顶", appTask: null, quote: null }];
  const out = toEventTodos(todos, [{ todo: "", items: [0] }, { todo: "", items: [1] }], new Map([["a", ep]]), now);
  assert.equal(new Set(out.map((t) => t.id)).size, 2);
  const old = out.map((t) => ({ ...t, id: "et:a:1", verdict: "yes" as const }));
  assert.equal(repairIds(old), true);
  assert.deepEqual(old.map((t) => t.id), ["et:a:1:1", "et:a:1:2"]);
  assert.ok(old.every((t) => !t.verdict));
  assert.equal(repairIds(old), false);
});

test("📁 一次交代一个文件夹：同一段落里要交文件、还没交出去的一起做；他认了的算步骤、没认的顺手看看；快查 / 说不是的 / 别的段落不掺", async () => {
  const { bundleOf } = await import("./eventTodos");
  const mk = (id: string, seg0: string, extra: Record<string, unknown> = {}) => ({ id, at: 0, endAt: 0, where: "随身听", segIds: [seg0, "z"], userTodo: id, appTask: `做${id}`, quote: null, createdAt: 0, kind: "deliver" as const, ...extra });
  const todos = [
    mk("表一", "s1", { verdict: "yes" }), mk("表二", "s1", { verdict: "yes" }), mk("表三", "s1"),
    mk("查一下", "s1", { kind: "quick", verdict: "yes" }), mk("不是我的", "s1", { verdict: "no" }),
    mk("交过了", "s1", { verdict: "yes", task: { folder: "x", agent: "a", at: 1 } }), mk("别处的", "s2", { verdict: "yes" }),
  ];
  const b = bundleOf(todos, todos[0]);
  assert.deepEqual(b.steps.map((x) => x.id), ["表一", "表二"]);
  assert.deepEqual(b.mentioned.map((x) => x.id), ["表三"]);
});

test("✔ 事件线理出的事，后来在同一个聊天里办了：标「像是办了」（2026-11-09，例子是编的）", () => {
  const t = { userTodo: "整理阿木发来的访谈录音", appTask: "把访谈录音整理成文字", quote: "阿木：先帮我整理下" };
  assert.equal(doneLater(t, ["阿木：快点", "我（主人自己） 发来文件：访谈1 - 整理稿.txt"]), "发来文件：访谈1 - 整理稿.txt");
  assert.equal(doneLater(t, ["我（主人自己）：录音整理好了发你了"]), "录音整理好了发你了");
  assert.equal(doneLater(t, ["我（主人自己） 发来文件：报销单.xlsx"]), "");
  assert.equal(doneLater({ ...t, userTodo: "整理访谈1.m4a" }, ["我（主人自己） 发来文件：访谈1.m4a"]), "");
  assert.equal(doneLater(t, ["我（主人自己）：录音还没整理完"]), "");

  const mk = (id: string, segId: string, extra: Partial<EventTodo> = {}): EventTodo => ({ id, at: 10, endAt: 20, where: "微信·阿木", segIds: [segId], userTodo: t.userTodo, appTask: t.appTask, quote: t.quote, createdAt: 30, ...extra });
  const todos = [mk("a", "wx:amu:1"), mk("b", "wx:amu:1", { verdict: "no" as const }), mk("c", "wx:other:1"), mk("d", "phone-mic:x")];
  const segs = [
    { id: "wx:amu:2", at: 15, gist: "我（主人自己） 发来文件：访谈1 - 整理稿.txt" },
    { id: "wx:amu:3", at: 500, gist: "阿木：快点 / 我（主人自己） 发来文件：访谈1 - 整理稿.txt / 阿木：收到" },
  ];
  const hit = markDoneLater(todos, segs);
  assert.deepEqual(hit.map((x) => x.id), ["a"], "只认同一个聊天、这件事之后的；他说了不是的不管");
  assert.equal(todos[0].done?.at, 500);
  assert.equal(markDoneLater(todos, segs).length, 0, "标过的不再标");
});

test("🔗 事件线跨群互通（2026-12-04）：甲要的 PROJECTX 结果，在乙私聊随口说「睡醒发过去」→ 注入跨群提示且硬拦误归给乙", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "evtodo-cross-"));
  const now = Date.now();
  assert.ok(initObserved(":memory:"));
  try {
    _setEventTodoFile(path.join(dir, "event-todos.json"));
    recordObserved({
      channel: "chat",
      points: ["老周：PROJECTX 的分析结果跑完记得发我一下", "我（主人自己）：好的，我弄完发你"],
      sourceLabel: "老周",
      doing: "微信私聊",
      fromMs: now - 4 * H,
      toMs: now - 4 * H,
      groupId: "wx:laozhou:1",
    });
    recordObserved({
      channel: "chat",
      points: ["小陈：你昨晚那么晚睡现在困不困", "我（主人自己）：我将睡一觉，然后醒了之后把 PROJECTX 的结果发过去"],
      sourceLabel: "小陈",
      doing: "微信私聊",
      fromMs: now - 2 * H,
      toMs: now - 2 * H,
      groupId: "wx:xiaochen:1",
    });

    let chenPrompt = "";
    const judge: JudgeChat = async (req) => {
      if (req.system.includes("合成一组")) return `{"groups":[]}`;
      if (req.user.includes("小陈：你昨晚那么晚睡")) {
        chenPrompt = req.user;
        return `{"todos":[{"userTodo":"把 PROJECTX 结果发给小陈","appTask":null,"quote":"我（主人自己）：我将睡一觉，然后醒了之后把 PROJECTX 的结果发过去"}]}`;
      }
      if (req.user.includes("老周：PROJECTX 的分析结果")) {
        return `{"todos":[{"userTodo":"把 PROJECTX 分析结果发给老周","appTask":null,"quote":"老周：PROJECTX 的分析结果跑完记得发我一下"}]}`;
      }
      return `{"todos":[]}`;
    };

    setEventTodoMode("cloud", now);
    assert.equal(await runEventTodos(now, judge), 1, "只能产出老周那 1 条，必须拦掉错归给小陈的条目");
    assert.match(chenPrompt, /其他聊天里已挂着的关联事项/, "理小陈段落时必须注入跨群关联提示");
    assert.match(chenPrompt, /微信·老周/, "提示里必须带出原归属老周");
    const todos = eventTodoState().todos;
    assert.equal(todos.length, 1);
    assert.equal(todos[0].userTodo, "把 PROJECTX 分析结果发给老周");
  } finally {
    _setEventTodoFile(null);
    closeObservedForTest();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🏃 事件线离线跑腿护栏：盖章 / 贴公示栏只留待办，绝不包成「翻微信查在哪」帮办（2026-12-05 回归）", async () => {
  const { parseThreadTodo } = await import("./threadTodo");
  const now = Date.now();
  const [ep] = episodesOf([{
    id: "wx:t1:1",
    at: now - 2 * H,
    endAt: now - 2 * H,
    channel: "chat",
    label: "周老师",
    doing: "微信私聊",
    gist: "周老师：麻烦去我办公桌拿纸质公示到202盖章，再贴到一楼公示栏拍张照发我",
    people: [],
    ref: "wx:t1:1",
  }]);
  const thread = { id: ep.id, title: "盖章并公示", segIds: [ep.id], episodeIds: [ep.id], firstAt: ep.at, lastAt: ep.endAt, last: ep };
  const raw = JSON.stringify({
    todos: [{
      userTodo: "去202盖章并贴到一楼公示栏",
      appTask: "翻微信聊天记录确认公示和用印申请位置并整理说明",
      kind: "deliver",
      files: "文档",
      query: null,
      quote: "周老师：麻烦去我办公桌拿纸质公示到202盖章，再贴到一楼公示栏拍张照发我",
    }],
  });
  const parsed = parseThreadTodo(raw, thread, [ep]);
  assert.ok(parsed && parsed.length === 1);
  assert.equal(parsed[0].userTodo, "去202盖章并贴到一楼公示栏");
  assert.equal(parsed[0].appTask, null, "纯线下盖章贴公示栏不能强行凑翻微信查位置的帮办");
});

test("🛡️ 事件线护栏：拦掉「对方自己要做的事」与无约定的即时休闲过渡念头，保留真实约定与明确指派", async () => {
  const { parseThreadTodo } = await import("./threadTodo");
  const { obsoleteEventCandidate } = await import("./eventTodos");
  const now = Date.now();
  const [ep] = episodesOf([{
    id: "amb:1",
    at: now - 2 * H,
    endAt: now - 2 * H,
    channel: "ambient",
    label: "语音通话",
    doing: "排查网络",
    gist: "对方说要把电源配置再退一个，并把鼠标连上 / 外卖还得半小时直接开一把是可以的 / 对方让主人明天把总结发给他 / 约晚上7:30一起五排",
    people: [],
    ref: "amb:1",
  }]);
  const thread = { id: ep.id, title: "语音闲聊", segIds: [ep.id], episodeIds: [ep.id], firstAt: ep.at, lastAt: ep.endAt, last: ep };
  const raw = JSON.stringify({
    todos: [
      { userTodo: "退电源配置并连鼠标", appTask: null, quote: "对方说要把电源配置再退一个，并把鼠标连上" },
      { userTodo: "开游戏等外卖", appTask: null, quote: "外卖还得半小时直接开一把是可以的" },
      { userTodo: "明天把总结发给对方", appTask: null, quote: "对方让主人明天把总结发给他" },
      { userTodo: "晚上7:30一起五排", appTask: null, quote: "约晚上7:30一起五排" },
    ],
  });
  const parsed = parseThreadTodo(raw, thread, [ep]);
  assert.ok(parsed);
  assert.deepEqual(parsed.map((x) => x.userTodo), ["明天把总结发给对方", "晚上7:30一起五排"]);

  assert.equal(obsoleteEventCandidate({
    id: "et:1", at: now - 2 * H, endAt: now - 2 * H, where: "环境·语音", segIds: ["amb:1"],
    userTodo: "退电源配置并连鼠标", appTask: null, quote: "对方说要把电源配置再退一个，并把鼠标连上", createdAt: now,
  }), true);
  assert.equal(obsoleteEventCandidate({
    id: "et:2", at: now - 2 * H, endAt: now - 2 * H, where: "随身听·手机麦克风", segIds: ["pm:1"],
    userTodo: "开游戏等外卖", appTask: null, quote: "外卖还得半小时直接开一把是可以的", createdAt: now,
  }), true);
  assert.equal(obsoleteEventCandidate({
    id: "et:3", at: now - 2 * H, endAt: now - 2 * H, where: "随身听·手机麦克风", segIds: ["pm:2"],
    userTodo: "晚上7:30一起五排", appTask: null, quote: "约晚上7:30一起五排", createdAt: now,
  }), false);
});

test("🔓 关掉事件线影子待办（off）不连带掐死事件卡与盯梢云端许可，显式 local 和隐私模式仍硬拦", async () => {
  const { backgroundExtractCloudAllowed } = await import("./eventTodos");
  const { privateViaCloudOn, setPrivateViaCloud } = await import("../localModel");
  const { privacyOn, setPrivacy } = await import("../privacy");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-et-cloud-"));
  const prevCloud = privateViaCloudOn();
  const prevPriv = privacyOn();
  _setEventTodoFile(path.join(dir, "event-todos.json"));
  try {
    setPrivacy(false);
    setPrivateViaCloud(true);
    setEventTodoMode("off");
    assert.equal(backgroundExtractCloudAllowed(), true, "off 仅停影子待办，全局允许云端时事件卡/盯梢照常用云端");

    setEventTodoMode("local");
    assert.equal(backgroundExtractCloudAllowed(), false, "显式 local 尊重本机偏好");

    setEventTodoMode("cloud");
    assert.equal(backgroundExtractCloudAllowed(), true);

    setPrivacy(true);
    assert.equal(backgroundExtractCloudAllowed(), false, "隐私模式永远阻断云端");

    setPrivacy(false);
    setPrivateViaCloud(false);
    setEventTodoMode("off");
    assert.equal(backgroundExtractCloudAllowed(), false, "未开全局云端且事件线 off 时不擅自上云");
  } finally {
    setPrivacy(prevPriv);
    setPrivateViaCloud(prevCloud);
    _setEventTodoFile(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🧭 双轨收拢（skipChat=true）：跳过已由主链 V2 处理的微信段落不重复调用模型，照常处理非微信段落", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "evtodo-skipchat-"));
  const now = Date.now();
  assert.ok(initObserved(":memory:"));
  try {
    _setEventTodoFile(path.join(dir, "event-todos.json"));
    recordObserved({ channel: "chat", points: ["老周：明天把表格发群里"], sourceLabel: "老周", doing: "微信私聊", fromMs: now - 3 * H, toMs: now - 3 * H, groupId: "wx:zhou:1" });
    recordObserved({ channel: "ambient", points: ["对方让主人周五前把实验报告初稿整理出来"], sourceLabel: "语音会议", doing: "开会", fromMs: now - 2 * H, toMs: now - 2 * H, groupId: "amb:rec1" });
    const seenPrompts: string[] = [];
    const judge: JudgeChat = async (req) => {
      if (req.system.includes("合成一组")) return `{"groups":[{"todo":"周五前整理实验报告初稿","items":[1]}]}`;
      seenPrompts.push(req.user);
      return `{"todos":[{"userTodo":"周五前整理实验报告初稿","appTask":"起草实验报告初稿","kind":"deliver","files":"Word","quote":"对方让主人周五前把实验报告初稿整理出来"}]}`;
    };
    setEventTodoMode("cloud", now);
    const added = await runEventTodos(now, judge, { skipChat: true });
    assert.equal(added, 1);
    assert.equal(seenPrompts.length, 1, "只应理 1 个非微信段落，微信段落零调用");
    assert.doesNotMatch(seenPrompts[0], /老周/, "微信段落不得进入旧 threadTodo");
    assert.match(seenPrompts[0], /实验报告/, "非微信段落照常处理");
    const todos = eventTodoState().todos;
    assert.equal(todos.length, 1);
    assert.equal(todos[0].where, "环境·语音会议");
  } finally {
    _setEventTodoFile(null);
    closeObservedForTest();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🧹 影子库退役迁移：带合法 origin/discharge 写入且 migratedToTodosDbAt 跨重载持久化幂等，跳过超 14 天陈旧项", async () => {
  const { migrateLegacyEventTodosToTodosDb } = await import("./eventTodos");
  const { initMemory } = await import("../memory");
  const { closeTodo, initTodos, listTodos } = await import("../todos");
  initMemory();
  initTodos();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "evtodo-migrate-"));
  const jsonFile = path.join(dir, "event-todos.json");
  const now = Date.now();
  const freshTitle = `退役迁移测试近项_${now}`;
  const staleTitle = `退役迁移测试陈旧项_${now}`;
  const createdIds: number[] = [];
  try {
    fs.writeFileSync(jsonFile, JSON.stringify({
      mode: "off",
      cursor: 0,
      runAt: 0,
      lastError: "",
      doneEps: [],
      todos: [
        {
          id: "t1",
          at: now - 3600_000,
          endAt: now - 3600_000,
          where: "微信·林同学",
          segIds: ["s1"],
          userTodo: freshTitle,
          appTask: null,
          quote: "周五前提交整理稿",
          verdict: "yes",
          createdAt: now - 3600_000,
        },
        {
          id: "t2",
          at: now - 20 * 86_400_000,
          endAt: now - 20 * 86_400_000,
          where: "微信·旧会话",
          segIds: ["s2"],
          userTodo: staleTitle,
          appTask: null,
          quote: "三周前的旧事",
          verdict: "yes",
          createdAt: now - 20 * 86_400_000,
        },
      ],
    }), "utf8");

    _setEventTodoFile(jsonFile);
    const first = migrateLegacyEventTodosToTodosDb(now);
    assert.equal(first.migrated, 1, "近 14 天内已确认项应合法写入 todos 表");
    assert.equal(first.skipped, 1, "超 14 天陈旧项应跳过");

    const row = listTodos(200).find((t) => t.what === freshTitle);
    assert.ok(row, "迁移项应真正落入 todos 表（不因缺少 origin/discharge 报 SQLite NOT NULL 错误）");
    assert.equal(row!.origin, "extracted");
    assert.equal(row!.discharge, "on_say_done");
    createdIds.push(row!.id);

    _setEventTodoFile(jsonFile);
    const second = migrateLegacyEventTodosToTodosDb(now + 60_000);
    assert.equal(second.migrated, 0, "重启重新 load 后已迁移标记必须生效，零重复迁移");
    assert.equal(second.skipped, 0);
  } finally {
    for (const id of createdIds) {
      try { closeTodo(id, "dropped", "测试清理"); } catch {  }
    }
    _setEventTodoFile(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
