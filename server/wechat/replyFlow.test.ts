import assert from "node:assert/strict";
import { test } from "node:test";
import type { EventCard } from "../observed/eventCards";
import {
  eventCardFlowLines,
  extractWorkConclusion,
  sharedGroupFlowLines,
  workResultFlowLines,
} from "./replyFlow";

const NOW = Date.parse("2026-12-02T16:30:00+08:00");
const H = 3600_000;

function makeCard(partial: Partial<EventCard> & Pick<EventCard, "id" | "title" | "sources">): EventCard {
  return {
    needsMaterial: true,
    at: NOW - 4 * H,
    endAt: NOW - 1 * H,
    removed: [],
    createdAt: NOW - 4 * H,
    ...partial,
  };
}

test("🔄 事件卡流转：命中对方或共同群的活跃卡带出文件与帮办状态；第三人私聊卡和陌生群卡绝不串圈泄露", () => {
  const person = { label: "阿林", aliases: ["林师姐"], groups: ["实验讨论群"] };
  const cards: EventCard[] = [
    makeCard({
      id: "c1",
      title: "季度汇总表格核对",
      sources: [
        { key: "e1", kind: "event", title: "阿林要季度汇总表格核对", quote: "表格帮我核一下", where: "微信·阿林", atMs: NOW - 2 * H, said: "open" },
        { key: "e2", kind: "event", title: "实验讨论群同步了最新版口径", quote: "最新口径看群公告", where: "微信群「实验讨论群」", atMs: NOW - 1 * H, said: "open" },
      ],
      files: [{ path: "D:/docs/季度汇总_终版.xlsx", dir: "D:/docs", name: "季度汇总_终版.xlsx", mtime: NOW - H, size: 1024, clue: "季度汇总", where: "name", final: true }],
      filesDone: true,
      task: { folder: "D:/tasks/1202-table", agent: "dsh", at: NOW - H },
    }),
    makeCard({
      id: "c2",
      title: "季度汇总表格核对（小周私事）",
      sources: [
        { key: "e3", kind: "event", title: "小周私下发来一份表格", quote: "别跟别人说", where: "微信·小周", atMs: NOW - H, said: "open" },
      ],
    }),
    makeCard({
      id: "c3",
      title: "季度汇总表格核对（陌生群）",
      sources: [
        { key: "e4", kind: "event", title: "陌生群发的表格通知", quote: "表格改时间了", where: "微信群「外部门通知群」", atMs: NOW - H, said: "open" },
      ],
    }),
    makeCard({
      id: "c4",
      title: "已标非本人事项",
      notMine: NOW - H,
      sources: [
        { key: "e5", kind: "event", title: "阿林提到的旧表格", quote: "旧表格", where: "微信·阿林", atMs: NOW - H, said: "open" },
      ],
    }),
  ];

  const { lines, matchedFolders } = eventCardFlowLines(cards, person, ["表格核对得怎么样了"], NOW, 3);
  assert.equal(lines.length, 1, `只应命中 c1：${JSON.stringify(lines)}`);
  assert.match(lines[0], /季度汇总表格核对/);
  assert.match(lines[0], /季度汇总_终版\.xlsx/);
  assert.match(lines[0], /已交帮办处理/);
  assert.ok(!lines.some((l) => l.includes("小周") || l.includes("外部门")), "绝不泄露第三人私聊或陌生群卡");
  assert.deepEqual(matchedFolders, ["D:/tasks/1202-table"]);
});

test("🔄 共同群动态流转：只抽对方也在的群里同话题或近期提对方的有效消息，滤掉陌生群与极短应答", () => {
  const person = { label: "阿林", groups: ["实验讨论群"] };
  const rows = [
    {
      content: "小葵：实验讨论群通知，下午四点改到三楼会议室汇报",
      context_json: JSON.stringify({ channel: "chat", sourceLabel: "实验讨论群", groupId: "wx:111@chatroom:1" }),
      captured_at: NOW - 2 * H,
    },
    {
      content: "小葵：好的",
      context_json: JSON.stringify({ channel: "chat", sourceLabel: "实验讨论群", groupId: "wx:111@chatroom:2" }),
      captured_at: NOW - H,
    },
    {
      content: "老张：下午汇报改到五楼了",
      context_json: JSON.stringify({ channel: "chat", sourceLabel: "别的项目群", groupId: "wx:222@chatroom:3" }),
      captured_at: NOW - H,
    },
    {
      content: "我（主人自己）：汇报材料我带了",
      context_json: JSON.stringify({ channel: "chat", sourceLabel: "小周", groupId: "wx:u_zhou:4" }),
      captured_at: NOW - H,
    },
  ];
  const lines = sharedGroupFlowLines(rows, person, ["下午汇报在哪个教室来着"], NOW, 4);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /共同群「实验讨论群」/);
  assert.match(lines[0], /三楼会议室汇报/);
});

test("🔄 近期帮办结果流转：48 小时内已完成且对得上事件文件夹或联系人的结论流转进来，不串给别人", () => {
  const person = { label: "阿林", groups: ["实验讨论群"] };
  const tasks = [
    {
      id: 41,
      input: "核对阿林要的季度汇总表格交付版",
      status: "done" as const,
      output: "检查完成\n结论：交付版里缺少第三季度明细，12月1日定稿版已补全。",
      endedAt: new Date(NOW - 30 * 60_000).toISOString(),
      cwd: "D:/tasks/1202-table",
      reportSummary: "核对完成：旧交付版缺第三季度明细，12月1日定稿版已跑通可直接使用。",
    },
    {
      id: 42,
      input: "核对小周要的季度汇总表格交付版",
      status: "done" as const,
      output: "结论：小周那份还没跑完。",
      endedAt: new Date(NOW - 20 * 60_000).toISOString(),
      cwd: "D:/tasks/1202-zhou",
    },
    {
      id: 43,
      input: "核对阿林要的旧表",
      status: "done" as const,
      output: "结论：三天前的旧任务。",
      endedAt: new Date(NOW - 72 * H).toISOString(),
      cwd: "D:/tasks/old",
    },
    {
      id: 44,
      input: "核对阿林要的新表",
      status: "running" as const,
      output: "正在运行",
      endedAt: "",
      cwd: "D:/tasks/running",
    },
  ];
  const lines = workResultFlowLines(tasks, person, ["季度汇总表格核对好了吗"], ["D:/tasks/1202-table"], ["小周", "阿杰"], NOW, 2);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /12月1日定稿版已跑通/);
  assert.ok(!lines[0].includes("小周"), "不把明确给别人的帮办结果流转过来");

  assert.equal(
    extractWorkConclusion("运行日志...\n结论：已核对通过，数据一致。\n"),
    "结论：已核对通过，数据一致。",
  );
});

test("旧通知按原话日期解释，纠错和已完结事项不作新安排", async () => {
  const { datedFlowText } = await import("./replyFlow");
  const { critiquesAssistantOutput } = await import("../observed/outputFeedback");
  assert.equal(datedFlowText("明天开会", NOW - 3*86400000, NOW), null);
  assert.match(datedFlowText("明天开会", NOW - 86400000, NOW)!, /2026-12-02开会/);
  assert.ok(critiquesAssistantOutput("主动回复提到明天开会，这个时间错了"));
  assert.ok(!critiquesAssistantOutput("主动回复时间错了，请帮我确认明天几点开会"));
  const src = {key:"todo:1",kind:"todo" as const,title:"确认研讨会名单",where:"待办",quote:"请确认研讨会名单",atMs:NOW,said:"yes" as const};
  const card = makeCard({id:"c",title:src.title,sources:[src]});
  assert.equal(eventCardFlowLines([card],{label:"小林",groups:[]},[src.title],NOW).lines.length,1);
  assert.equal(eventCardFlowLines([card],{label:"小林",groups:[]},[src.title],NOW,3,new Set([src.key])).lines.length,0);
});
