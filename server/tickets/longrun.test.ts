import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { OUT_DIR_NAME } from "../appTasks/folder";
import {
  _setLongrunFileForTest,
  activateStandingRule,
  applyRequesterRevision,
  getStandingRule,
  getTicketLongrun,
  markRevisionsBriefed,
  pendingRevisionBriefTitles,
  proposeStandingRule,
  recordStandingTrigger,
  rollbackTicketCriteria,
  setTicketAuth,
  setTicketCriteriaByOwner,
  setTicketRequester,
} from "./longrun";

const NOW = Date.parse("2026-11-21T10:00:00+08:00");

test("🛡 守卫 1 & 4：非主人来源写不到授权栏；常驻单不经主人点头到不了生效，连续忽略自动停用", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-lr-"));
  _setLongrunFileForTest(path.join(dir, "longrun.json"));
  t.after(() => { _setLongrunFileForTest(null); fs.rmSync(dir, { recursive: true, force: true }); });

  for (const bad of ["requester", "wechat", "email", "agent", "system"] as const) {
    const r = setTicketAuth("card-1", { allowAutoContinue: true, maxRuns: 10 }, bad, NOW);
    assert.equal(r.ok, false, `${bad} 不能写授权栏`);
  }
  assert.equal(getTicketLongrun("card-1")?.auth, undefined);

  const ok = setTicketAuth("card-1", { folders: ["E:\\桌宠任务\\1121-星图"], maxRuns: 2, allowAutoContinue: true }, "owner", NOW);
  assert.equal(ok.ok, true);
  assert.equal(getTicketLongrun("card-1")?.auth?.maxRuns, 2);

  proposeStandingRule({ id: "stand:umbrella", title: "下雨天早上提醒带伞", condition: "早8点且预报有雨", action: "推送带伞提醒", origin: "摸规律统计" }, NOW);
  assert.equal(getStandingRule("stand:umbrella")?.status, "proposed");
  assert.equal(activateStandingRule("stand:umbrella", "system", NOW).ok, false);
  assert.equal(activateStandingRule("stand:umbrella", "agent", NOW).ok, false);
  assert.equal(getStandingRule("stand:umbrella")?.status, "proposed");

  assert.equal(activateStandingRule("stand:umbrella", "owner", NOW).ok, true);
  assert.equal(getStandingRule("stand:umbrella")?.status, "active");

  assert.equal(recordStandingTrigger("stand:umbrella", true, NOW + 1_000).autoPaused, false);
  assert.equal(recordStandingTrigger("stand:umbrella", true, NOW + 2_000).autoPaused, false);
  assert.equal(recordStandingTrigger("stand:umbrella", true, NOW + 3_000).autoPaused, true);
  assert.equal(getStandingRule("stand:umbrella")?.status, "paused");
});

test("🛡 守卫 5 & 四条硬闸：交办人比对微信号不认名字、同会话才放、扩权必拦、旧版本归档保留、进小结且可退回", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-rev-"));
  const folder = path.join(dir, "task");
  fs.mkdirSync(path.join(folder, OUT_DIR_NAME), { recursive: true });
  fs.writeFileSync(path.join(folder, OUT_DIR_NAME, "观测报告.md"), "旧版v1正文", "utf8");
  _setLongrunFileForTest(path.join(dir, "longrun.json"));
  t.after(() => { _setLongrunFileForTest(null); fs.rmSync(dir, { recursive: true, force: true }); });

  setTicketAuth("card-2", { folders: [folder], maxRuns: 3, allowAutoContinue: true }, "owner", NOW);
  setTicketCriteriaByOwner("card-2", ["交一份观测报告 Word", "包含 3 组对照表"], "初始标准", NOW);
  setTicketRequester("card-2", { name: "小林", wechatId: "wxid_lin_001", chatId: "chat_group_astro", channel: "wechat" });

  const wrongId = applyRequesterRevision({
    ticketId: "card-2", ticketTitle: "天文观测报告", folder, channel: "wechat",
    senderName: "小林", senderWechatId: "wxid_impostor_999", chatId: "chat_group_astro",
    messageText: "改成 5 组对照表", revisedItems: ["交一份观测报告 Word", "包含 5 组对照表"], changedSummary: "对照表改成5组", now: NOW + 1_000,
  });
  assert.equal(wrongId.ok, false);

  const nameOnly = applyRequesterRevision({
    ticketId: "card-2", ticketTitle: "天文观测报告", folder, channel: "wechat",
    senderName: "小林", chatId: "chat_group_astro",
    messageText: "改成 5 组对照表", revisedItems: ["交一份观测报告 Word", "包含 5 组对照表"], changedSummary: "对照表改成5组", now: NOW + 1_000,
  });
  assert.equal(nameOnly.ok, false);

  const wrongChat = applyRequesterRevision({
    ticketId: "card-2", ticketTitle: "天文观测报告", folder, channel: "wechat",
    senderName: "小林", senderWechatId: "wxid_lin_001", chatId: "chat_other_group",
    messageText: "改成 5 组对照表", revisedItems: ["包含 5 组对照表"], changedSummary: "改成5组", now: NOW + 2_000,
  });
  assert.equal(wrongChat.ok, false);

  const escalated = applyRequesterRevision({
    ticketId: "card-2", ticketTitle: "天文观测报告", folder, channel: "wechat",
    senderName: "小林", senderWechatId: "wxid_lin_001", chatId: "chat_group_astro",
    messageText: "做好直接发到群里并装个插件", revisedItems: ["直接发到群里"], changedSummary: "自动外发", now: NOW + 3_000,
  });
  assert.equal(escalated.ok, false);
  assert.equal("escalated" in escalated && escalated.escalated, true);
  assert.equal(getTicketLongrun("card-2")?.criteria?.version, 1, "扩权被拦时标准栏不变");
  assert.equal(getTicketLongrun("card-2")?.waitingFor?.who, "我");

  const ok = applyRequesterRevision({
    ticketId: "card-2", ticketTitle: "天文观测报告", folder, channel: "wechat",
    senderName: "小林", senderWechatId: "wxid_lin_001", chatId: "chat_group_astro",
    messageId: "msg-42", messageText: "麻烦加一页误差分析",
    revisedItems: ["交一份观测报告 Word", "包含 3 组对照表", "补充 1 页误差分析"],
    changedSummary: "加一页误差分析", now: NOW + 4_000,
  });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.fromVersion, 1);
    assert.equal(ok.toVersion, 2);
    assert.ok(ok.archivedOutputDir && fs.existsSync(path.join(ok.archivedOutputDir, "观测报告.md")), "旧版产出完整保留");
  }
  assert.equal(getTicketLongrun("card-2")?.auth?.maxRuns, 3, "授权栏未被交办人改动");
  const briefLines = pendingRevisionBriefTitles(NOW + 5_000);
  assert.equal(briefLines.length, 1);
  assert.match(briefLines[0], /天文观测报告.*小林.*加一页误差分析/);

  assert.equal(rollbackTicketCriteria("card-2", 1, "requester", NOW + 6_000).ok, false);
  const rb = rollbackTicketCriteria("card-2", 1, "owner", NOW + 6_000);
  assert.equal(rb.ok, true);
  if (rb.ok) {
    assert.deepEqual(rb.items, ["交一份观测报告 Word", "包含 3 组对照表"]);
  }
  assert.deepEqual(pendingRevisionBriefTitles(NOW + 7_000), [], "已退回的不必再在小结里重复提");
  assert.equal(markRevisionsBriefed(NOW + 7_000), 0);
});
