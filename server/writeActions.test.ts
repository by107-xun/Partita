import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { quotaView } from "./quota";
import { _setWorkGrantsFileForTest } from "./workGrants";
import {
  cancelWritePreview, evaluateExternalWriteAction, executeConfirmedWriteAction,
  getPendingWritePreview, listPendingWritePreviews, stageWritePreview, unifiedCapabilitySummary,
} from "./writeActions";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "soul-write-actions-"));
_setWorkGrantsFileForTest(path.join(tmpDir, "work-grants.json"));
after(() => {
  _setWorkGrantsFileForTest(null);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("安全策略评估：隐私/localOnly 硬锁、硬地板绝不免问、守卫 2 未登记读回、配额超限降级", () => {
  assert.equal(evaluateExternalWriteAction({
    toolId: "qq_mail_draft", actionName: "存邮箱草稿", readbackAction: "qq_mail_draft", remote: true,
  }, { privacy: true }).decision, "deny");

  assert.equal(evaluateExternalWriteAction({
    toolId: "qq_mail_draft", actionName: "存邮箱草稿", readbackAction: "qq_mail_draft", remote: true, localOnly: true,
  }, { privacy: false }).decision, "deny");

  assert.equal(evaluateExternalWriteAction({
    toolId: "qq_mail_send", actionName: "发送邮件", readbackAction: "qq_mail_send",
    remote: true, hardFloor: true, consoleTrusted: true,
  }, { privacy: false }).decision, "floor");

  const unreg = evaluateExternalWriteAction({
    toolId: "mcp:demo:write", actionName: "未知写动作", readbackAction: "not_registered_action",
    remote: false, consoleTrusted: true,
  }, { privacy: false });
  assert.equal(unreg.decision, "ask");
  assert.match(unreg.reason, /未登记读回/);

  const overQuota = evaluateExternalWriteAction({
    toolId: "phone_calendar_write", actionName: "写手机日历", readbackAction: "phone_calendar_write",
    remote: false, consoleTrusted: true,
  }, { privacy: false, quota: quotaView(40, 40) });
  assert.equal(overQuota.decision, "ask");
  assert.match(overQuota.reason, /上限 40/);

  assert.equal(evaluateExternalWriteAction({
    toolId: "phone_calendar_write", actionName: "写手机日历", readbackAction: "phone_calendar_write",
    remote: false, consoleTrusted: false,
  }, { privacy: false, quota: quotaView(5, 40) }).decision, "ask");

  assert.equal(evaluateExternalWriteAction({
    toolId: "phone_calendar_write", actionName: "写手机日历", readbackAction: "phone_calendar_write",
    remote: false, consoleTrusted: true,
  }, { privacy: false, quota: quotaView(5, 40) }).decision, "allow_auto");
});

test("预览 → 确认 → 执行 → 读回校验状态机：读回不匹配绝不假装成功，预览后开隐私照样拦", async () => {
  const facts: Array<{ kind: string; what: string; ok: boolean }> = [];
  const runs: Array<{ toolId: string; ok: boolean; text: string }> = [];

  const p1 = stageWritePreview({
    toolId: "phone_calendar_write",
    channel: "calendar",
    actionName: "修改手机日历",
    readbackAction: "phone_calendar_write",
    summary: "将「项目评审」改期到 15:00",
    fields: { 操作: "改期", 标题: "项目评审", 新时间: "15:00-16:00" },
    warnings: [],
    remote: false,
    blockedInPrivacy: true,
    hardFloor: false,
    localOnly: false,
    payload: { op: "update", title: "项目评审" },
  });
  assert.ok(getPendingWritePreview(p1.id));
  assert.ok(listPendingWritePreviews("calendar").some((x) => x.id === p1.id));

  const okRes = await executeConfirmedWriteAction({
    previewId: p1.id,
    privacy: false,
    execute: async () => ({ ok: true, receipt: { eventId: "1:100" } }),
    readback: async () => ({ matched: true, observed: "手机日历已回读到 15:00-16:00" }),
    logFact: (kind, what, ok) => facts.push({ kind, what, ok }),
    recordRun: (toolId, _arg, ok, _ms, text) => runs.push({ toolId, ok, text }),
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.verified, true);
  assert.equal(getPendingWritePreview(p1.id), undefined, "预览消费后不可重复执行");
  assert.equal(facts[0].kind, "work_done");
  assert.equal(runs[0].ok, true);

  const p2 = stageWritePreview({
    toolId: "qq_mail_draft",
    channel: "mail",
    actionName: "存邮箱草稿",
    readbackAction: "qq_mail_draft",
    summary: "保存周报草稿",
    fields: { 收件人: "demo@example.com", 主题: "周报" },
    warnings: [],
    remote: true,
    blockedInPrivacy: true,
    hardFloor: false,
    localOnly: false,
    payload: { subject: "周报" },
  });
  const badRb = await executeConfirmedWriteAction({
    previewId: p2.id,
    privacy: false,
    execute: async () => ({ ok: true }),
    readback: async () => ({ matched: false, observed: "草稿箱未查到该主题" }),
    logFact: (kind, what, ok) => facts.push({ kind, what, ok }),
    recordRun: (toolId, _arg, ok, _ms, text) => runs.push({ toolId, ok, text }),
  });
  assert.equal(badRb.ok, false);
  assert.equal(badRb.executed, true);
  assert.equal(badRb.verified, false);
  assert.equal(facts[1].kind, "work_failed");

  let called = false;
  const p3 = stageWritePreview({
    toolId: "qq_mail_send",
    channel: "mail",
    actionName: "发送邮件",
    readbackAction: "qq_mail_send",
    summary: "发信给合作方",
    fields: { 收件人: "partner@example.com", 主题: "确认时间" },
    warnings: [],
    remote: true,
    blockedInPrivacy: true,
    hardFloor: true,
    localOnly: false,
    payload: {},
  });
  const blocked = await executeConfirmedWriteAction({
    previewId: p3.id,
    privacy: true,
    execute: async () => { called = true; return { ok: true }; },
    readback: async () => ({ matched: true, observed: "ok" }),
  });
  assert.equal(blocked.ok, false);
  assert.equal(called, false, "隐私硬锁必须在执行前拦截");

  const p4 = stageWritePreview({
    toolId: "phone_calendar_write",
    channel: "calendar",
    actionName: "取消日程",
    readbackAction: "phone_calendar_write",
    summary: "取消旧日程",
    fields: {},
    warnings: [],
    remote: false,
    blockedInPrivacy: true,
    hardFloor: false,
    localOnly: false,
    payload: {},
  });
  assert.equal(cancelWritePreview(p4.id), true);
  assert.equal(getPendingWritePreview(p4.id), undefined);
});

test("单一能力真相盘点：汇总工具、路由能力、MCP、Skills 与写动作读回登记", () => {
  const s = unifiedCapabilitySummary();
  assert.ok(s.toolsTotal >= 5);
  assert.ok(s.routeCapabilities.length >= 6);
  const actions = s.registeredWriteReadbacks.map((r) => r.action);
  assert.ok(actions.includes("phone_calendar_write"));
  assert.ok(actions.includes("qq_mail_draft"));
  assert.ok(actions.includes("qq_mail_send"));
});
