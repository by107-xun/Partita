import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { askedAboutObserved, pickObserved, type RecallItem } from "../observed/recall";
import { _resetNotifyForTest, handlePhoneNotification } from "./notifications";
import {
  _resetWorkNotifyForTest,
  currentWorkTrigger,
  getWorkNotifyConfig,
  isHiddenWorkNotification,
  isWorkAppName,
  isWorkPackage,
  noteWorkTrigger,
  setWorkNotifyConfig,
  shouldMarkShotWorkLocalOnly,
  workNotifyStateView,
} from "./workNotify";

const AT = Date.parse("2026-12-06T14:00:00+08:00");

test("💼 模式 A/B 识别与默认包名匹配", () => {
  assert.equal(isHiddenWorkNotification("企业微信", "收到 1 条新消息"), true);
  assert.equal(isHiddenWorkNotification("飞书", "你有新消息"), true);
  assert.equal(isHiddenWorkNotification("钉钉", "通知内容已隐藏"), true);
  assert.equal(isHiddenWorkNotification("企业微信", ""), true);
  assert.equal(isHiddenWorkNotification("老周", "下午三点前把方案发群里"), false);

  const cfg = { packages: ["com.tencent.wework", "com.ss.android.lark", "com.alibaba.android.rimet"] };
  assert.equal(isWorkPackage("com.tencent.wework", cfg), true);
  assert.equal(isWorkPackage("com.tencent.mm", cfg), false);
  assert.equal(isWorkAppName("企业微信", cfg), true);
  assert.equal(isWorkAppName("飞书", cfg), true);
  assert.equal(isWorkAppName("小红书", cfg), false);
});

test("💼 双模通知拦截：关闭时不处理；模式 A 标 localOnly+work；模式 B 不落空见闻只开 5 分钟窗口", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "work-notify-"));
  _resetNotifyForTest(path.join(dir, "phone-notify.json"));
  _resetWorkNotifyForTest(path.join(dir, "work-notify.json"));

  try {
    const writes: Array<{ line: string; sec?: { localOnly?: boolean; domain?: "life" | "work" } }> = [];
    const sink = (line: string, _m: unknown, sec?: { localOnly?: boolean; domain?: "life" | "work" }) => {
      writes.push({ line, sec });
    };

    assert.equal(getWorkNotifyConfig().enabled, false);
    assert.equal(
      handlePhoneNotification({ pkg: "com.tencent.wework", app: "企业微信", title: "老周", text: "周报记得发", at: AT }, sink),
      false,
    );
    assert.equal(writes.length, 0);
    assert.equal(currentWorkTrigger(AT + 1000), null);

    setWorkNotifyConfig({ enabled: true, windowMin: 5 });

    assert.equal(
      handlePhoneNotification({ pkg: "com.tencent.wework", app: "企业微信", title: "企业微信", text: "收到 1 条新消息", at: AT + 10_000 }, sink),
      false,
    );
    assert.equal(writes.length, 0);
    const trigB = currentWorkTrigger(AT + 60_000);
    assert.ok(trigB);
    assert.equal(trigB.pkg, "com.tencent.wework");
    assert.ok(workNotifyStateView(AT + 60_000).triggerActiveUntil > AT + 60_000);

    assert.equal(
      handlePhoneNotification({ pkg: "com.ss.android.lark", app: "飞书", title: "小林", text: "测试环境接口已更新", at: AT + 120_000 }, sink),
      true,
    );
    assert.equal(writes.length, 1);
    assert.equal(writes[0].sec?.localOnly, true);
    assert.equal(writes[0].sec?.domain, "work");
    assert.match(writes[0].line, /测试环境接口已更新/);

    const recallItem: RecallItem = {
      id: "wn-1",
      channel: "notify",
      statement: writes[0].line,
      doing: "手机收到办公通知",
      sourceLabel: "飞书",
      confidence: 0.6,
      fromMs: AT + 120_000,
      groupId: "g-wn",
      vec: null,
      lastRecalledAt: null,
      localOnly: true,
      domain: "work",
    };
    const asked = askedAboutObserved("手机上有什么通知");
    assert.equal(
      pickObserved([recallItem], { bigrams: ["测试", "接口", "飞书"], vec: null, now: AT + 180_000, proactive: false, asked, targetModel: "cloud" }).length,
      0,
      "云端绝不能召回 localOnly 办公通知",
    );
    assert.equal(
      pickObserved([recallItem], { bigrams: ["测试", "接口", "飞书"], vec: null, now: AT + 180_000, proactive: false, asked, targetModel: "local" }).length,
      1,
      "本机模型可正常召回",
    );
  } finally {
    _resetNotifyForTest(null);
    _resetWorkNotifyForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("💼 截屏自动 localOnly 双触发：前台办公命中 / 5 分钟窗口命中 / 切回生活 App 不误伤 / 超时与关闭不触发", () => {
  const cfg = { enabled: true, packages: ["com.tencent.wework", "com.ss.android.lark"], windowMin: 5 };
  const trigger = { pkg: "com.tencent.wework", app: "企业微信", at: AT };

  const r1 = shouldMarkShotWorkLocalOnly(AT + 10_000, { screenOn: true, app: "飞书", at: AT + 5_000 }, cfg, null);
  assert.equal(r1.protect, true);

  const r2 = shouldMarkShotWorkLocalOnly(AT + 120_000, { screenOn: false, app: "", at: 0 }, cfg, trigger);
  assert.equal(r2.protect, true);

  const r3 = shouldMarkShotWorkLocalOnly(AT + 120_000, { screenOn: true, app: "小红书", at: AT + 115_000 }, cfg, trigger);
  assert.equal(r3.protect, false);

  const r4 = shouldMarkShotWorkLocalOnly(AT + 6 * 60_000, { screenOn: false, app: "", at: 0 }, cfg, trigger);
  assert.equal(r4.protect, false);

  const r5 = shouldMarkShotWorkLocalOnly(AT + 10_000, { screenOn: true, app: "企业微信", at: AT + 5_000 }, { ...cfg, enabled: false }, trigger);
  assert.equal(r5.protect, false);
});

test("💼 noteWorkTrigger 只记录最新触发并在关开关后清空", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "work-trig-"));
  _resetWorkNotifyForTest(path.join(dir, "wn.json"));
  try {
    setWorkNotifyConfig({ enabled: true, windowMin: 5 });
    noteWorkTrigger("com.tencent.wework", "企业微信", AT);
    assert.equal(currentWorkTrigger(AT + 1000)?.app, "企业微信");
    setWorkNotifyConfig({ enabled: false });
    assert.equal(currentWorkTrigger(AT + 2000), null);
  } finally {
    _resetWorkNotifyForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🔔 扩展通知提炼：短信面试/教务截止 + 办公通知纯本地提炼 + QQ 通知桥接标准信封", async () => {
  const { extractActionableNotification, extractWorkNotificationAction } = await import("./notifyAction");
  const { buildQqNotifyEnvelope } = await import("./notifications");

  const sms = extractActionableNotification({
    pkg: "com.android.mms.service",
    app: "信息",
    title: "招聘通知",
    text: "您好，请于明天下午2点准时参加研发岗复试面试安排",
    at: AT,
  }, AT);
  assert.ok(sms);
  assert.equal(sms?.kind, "deadline");
  assert.ok(sms?.dueAt, "短信面试通知应解析出 dueAt");

  assert.equal(extractActionableNotification({
    pkg: "com.android.mms.service",
    app: "信息",
    title: "验证码",
    text: "您的面试系统登录验证码 456789，请勿泄露",
    at: AT,
  }, AT), null);

  assert.equal(extractActionableNotification({
    pkg: "com.android.mms.service",
    app: "信息",
    title: "10086",
    text: "中国移动：【某省商务厅】2026年汽车报废更新补贴政策倒计时！请符合条件的消费者抓紧提交申请材料，截止日期将至，详情可拨打12345。",
    at: AT,
  }, AT), null, "运营商/政务普发补贴宣传短信不得误抽为待办");

  assert.equal(extractActionableNotification({
    pkg: "com.android.mms.service",
    app: "信息",
    title: "10086",
    text: "中国移动：【某省反恐怖工作领导小组】全民反恐，共筑安全防线，请于日常提高警惕。",
    at: AT,
  }, AT), null, "反恐/反诈公益宣传短信不得误抽为待办");

  const workAct = extractWorkNotificationAction({
    pkg: "com.tencent.wework",
    app: "企业微信",
    title: "审批中心",
    text: "您有一条报销申请待审批，请于明天17:00前处理",
    at: AT,
  }, AT);
  assert.ok(workAct);
  assert.equal(workAct?.kind, "work");
  assert.match(workAct?.source ?? "", /仅本机/);
  assert.ok(workAct?.dueAt);

  const qqGroup = buildQqNotifyEnvelope({
    pkg: "com.tencent.mobileqq",
    app: "QQ",
    title: "实验课程群(3条新消息)",
    text: "[3条]林同学: 明天上午十点前把报告交到群文件",
    at: AT,
  });
  assert.ok(qqGroup);
  assert.equal(qqGroup?.platform, "qq");
  assert.equal(qqGroup?.conversationType, "group");
  assert.equal(qqGroup?.conversationName, "实验课程群");
  assert.deepEqual(qqGroup?.sender, { name: "林同学", isSelf: false });
  assert.equal(qqGroup?.text, "明天上午十点前把报告交到群文件");

  const qqDm = buildQqNotifyEnvelope({
    pkg: "com.tencent.mobileqq",
    app: "QQ",
    title: "陈同学",
    text: "周四下午有空一起核对数据吗",
    at: AT,
  });
  assert.equal(qqDm?.conversationType, "dm");
  assert.equal(qqDm?.conversationName, "陈同学");

  assert.equal(buildQqNotifyEnvelope({
    pkg: "com.tencent.mobileqq",
    app: "QQ",
    title: "QQ",
    text: "收到3条新消息",
    at: AT,
  }), null, "折叠汇总条不得桥接为假会话");
});
