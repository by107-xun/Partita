import assert from "node:assert/strict";
import { test } from "node:test";
import {
  chooseGuiExecutor,
  detectGuiInteractionMode,
  detectMiniSkydiveBlockReason,
  detectPhoneGuiTarget,
  isShowOnlyOverlayAction,
} from "./guiRouter";

test("🧭 统一 GUI 分流器：网页/锁屏无人值守优先 Playwright，原生应用/Show/手机 ADB 精准路由 MiniSkydive", () => {
  const base = { miniSkydiveAvailable: true, playwrightAvailable: true, hasAdbPhone: true };

  const rWeb = chooseGuiExecutor({ ...base, goal: "读一下这个网页正文 https://example.com/notice" });
  assert.equal(rWeb.executor, "playwright");

  const rLockWeb = chooseGuiExecutor({ ...base, desktopLocked: true, goal: "查一下网课系统官网有没有新公告" });
  assert.equal(rLockWeb.executor, "playwright");

  const rLockNative = chooseGuiExecutor({ ...base, desktopLocked: true, goal: "把微信客户端里那个弹窗关掉" });
  assert.equal(rLockNative.executor, "phone_handoff");

  const rNative = chooseGuiExecutor({ ...base, goal: "去网易云音乐里点一下暂停" });
  assert.equal(rNative.executor, "miniskydive_desktop");
  assert.equal(rNative.mode, "do");

  assert.equal(detectGuiInteractionMode("把右上角提交按钮圈出来给我看"), "show");
  const rShow = chooseGuiExecutor({ ...base, goal: "把右上角提交按钮圈出来给我看" });
  assert.equal(rShow.executor, "miniskydive_desktop");
  assert.equal(rShow.mode, "show");

  assert.equal(detectPhoneGuiTarget("帮我在手机上打开微信点一下置顶"), true);
  const rPhone = chooseGuiExecutor({ ...base, goal: "帮我在手机上打开微信点一下置顶" });
  assert.equal(rPhone.executor, "miniskydive_phone");

  const rAway = chooseGuiExecutor({ ...base, userAway: true, goal: "帮我去查一下明天列车余票" });
  assert.equal(rAway.executor, "playwright");
});

test("📱 阻断诊断与 Show-only 权限判定：精准识别 UIPI/验证码/高危确认/锁屏与纯透明标注", () => {
  assert.equal(detectMiniSkydiveBlockReason({ ok: false, summary: "Windows UIPI 管理员权限拦截" }).kind, "uipi_admin");
  assert.equal(detectMiniSkydiveBlockReason({ paused: true, sayText: "需要扫码登录或输入验证码" }).kind, "login_or_captcha");
  assert.equal(detectMiniSkydiveBlockReason({ paused: true, sayText: "这是评分作业我不能代交" }).kind, "payment_or_destructive");
  assert.equal(detectMiniSkydiveBlockReason({ ok: false, summary: "blank screen locked" }).kind, "locked_or_blank");
  assert.equal(detectMiniSkydiveBlockReason({ ok: true, status: "completed", summary: "已打开" }).blocked, false);

  assert.equal(isShowOnlyOverlayAction('circle 800 120 40 color=coral\nlabel 800 80 "点这里"\ndone'), true);
  assert.equal(isShowOnlyOverlayAction('circle 800 120 40\nclick 800 120'), false);
});
