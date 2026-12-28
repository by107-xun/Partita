import assert from "node:assert/strict";
import { test } from "node:test";
import type { ObservedItem } from "../observed/store";
import { collectRecentWechatFiles } from "./recentFiles";

test("📎 collectRecentWechatFiles：提取近期微信文件、语境与关联待办，跳过 localOnly 并支持关键词筛选", () => {
  const now = Date.parse("2026-04-12T15:00:00+08:00");
  const mk = (overrides: Partial<ObservedItem>): ObservedItem => ({
    id: "b1",
    channel: "chat",
    statement: "老周 发来文件：季度汇总表.xlsx",
    confidence: 0.7,
    status: "active",
    sourceLabel: "项目交流群",
    doing: "",
    fromMs: now - 3600_000,
    toMs: now - 3600_000,
    groupId: "wx:12345@chatroom:1712900000",
    episodeId: null,
    localOnly: false,
    domain: "life",
    ...overrides,
  });

  const items: ObservedItem[] = [
    mk({ id: "b1", statement: "老周 发来文件：季度汇总表.xlsx", fromMs: now - 1000 }),
    mk({ id: "b2", statement: "老周 发来文件：季度汇总表.xlsx", fromMs: now - 5000 }),
    mk({ id: "b3", statement: "我（主人自己） 发来文件：会议纪要草稿.docx", sourceLabel: "小林", groupId: "wx:user_lin:1712900001", fromMs: now - 2000 }),
    mk({ id: "b4", statement: "机密联系人 发来文件：机密报价.pdf", localOnly: true, domain: "work", fromMs: now - 500 }),
    mk({ id: "b5", statement: "陈同学 发来文件：很早的资料.pdf", fromMs: now - 40 * 86_400_000 }),
  ];

  const list = collectRecentWechatFiles(
    items,
    { now, days: 14 },
    {
      contextLines: (chatName) => chatName === "项目交流群" ? ["老周：请把季度汇总表里的第三列核对一下", "老周 发来文件：季度汇总表.xlsx"] : [],
      todos: [{ what: "核对季度汇总表第三列数据" }],
      cards: [{ title: "季度汇总表校对", sources: [], files: [{ name: "季度汇总表.xlsx", path: "", dir: "", mtime: now, size: 1024, clue: "", where: "name", final: false }] }],
      isStaged: (sName) => sName === "季度汇总表.xlsx",
    },
  );

  assert.equal(list.length, 2);
  assert.equal(list[0].name, "季度汇总表.xlsx");
  assert.equal(list[0].stagedName, "季度汇总表.xlsx");
  assert.equal(list[0].relatedTodo, "核对季度汇总表第三列数据");
  assert.equal(list[0].relatedCardTitle, "季度汇总表校对");
  assert.deepEqual(list[0].contextLines, ["老周：请把季度汇总表里的第三列核对一下"]);
  assert.equal(list[1].self, true);
  assert.equal(list[1].sender, "我");

  const filtered = collectRecentWechatFiles(items, { now, days: 14, query: "纪要" });
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].name, "会议纪要草稿.docx");
});
