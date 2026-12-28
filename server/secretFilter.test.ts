import assert from "node:assert/strict";
import { test } from "node:test";
import { mapDashMsg } from "./wechat/dashClient";
import { CODE_MARK, COOKIE_MARK, filterSecrets, LINK_MARK, looksLikeOtpNotice } from "./secretFilter";

test("🧹 验证码：各种说法都滤，句子留着", () => {
  assert.equal(filterSecrets("【枫叶银行】验证码：482913，5分钟内有效"), `【枫叶银行】验证码：${CODE_MARK}，5分钟内有效`);
  assert.equal(filterSecrets("您的登录验证码是 738201"), `您的登录验证码是 ${CODE_MARK}`);
  assert.equal(filterSecrets("校验码为A7K2M9"), `校验码为${CODE_MARK}`);
  assert.equal(filterSecrets("动态码 9931"), `动态码 ${CODE_MARK}`);
  assert.equal(filterSecrets("482913 是您的验证码"), `${CODE_MARK} 是您的验证码`);
  assert.equal(filterSecrets("Your verification code is 482913"), `Your verification code is ${CODE_MARK}`);
  assert.equal(filterSecrets("OTP: 123456"), `OTP: ${CODE_MARK}`);
});

test("🧹 不该动的：没有码的、取件码、普通数字", () => {
  for (const s of ["验证码发你了", "验证码已发送，请查收", "验证码10分钟内有效", "取件码 6-2-3021，快递到了", "取餐码 8021", "我的手机尾号 4829", "下午三点半开会，地点 1208", "今天跑了 5000 米", ""]) {
    assert.equal(filterSecrets(s), s);
  }
});

test("🧹 重置和激活链接滤掉，普通网址留着", () => {
  assert.equal(filterSecrets("点这里重置 https://a.example.com/reset?u=9 ，1小时有效"), `点这里重置 ${LINK_MARK} ，1小时有效`);
  assert.equal(filterSecrets("https://a.example.com/login?token=abc123"), LINK_MARK);
  assert.equal(filterSecrets("激活：https://a.example.com/activate/xyz。"), `激活：${LINK_MARK}。`);
  assert.equal(filterSecrets("看这个 https://a.example.com/news/2026/hello"), "看这个 https://a.example.com/news/2026/hello");
});

test("🧹 开关关了原样返回；微信消息一读进来就滤过了", () => {
  process.env.PARTITA_SECRET_FILTER = "0";
  assert.equal(filterSecrets("验证码：482913"), "验证码：482913");
  delete process.env.PARTITA_SECRET_FILTER;
  const m = mapDashMsg({ id: "1", type: 1, content: "验证码：482913", create_time: 1_780_000_000, sender: "x", is_sender: 0 });
  assert.ok(m, "这条该认得出来");
  assert.ok(!m.content.includes("482913"), m.content);
});

test("🧹 looksLikeOtpNotice 统一识别中英文验证码与登录安全提醒（2026-12-08）", () => {
  assert.equal(looksLikeOtpNotice("您的登录确认动态密码 482913"), true);
  assert.equal(looksLikeOtpNotice("New sign-in attempt detected"), true);
  assert.equal(looksLikeOtpNotice("Your one-time code is 998811"), true);
  assert.equal(looksLikeOtpNotice("下午三点半开会讨论项目方案"), false);
});

test("🧹 B站与抖音登录态 Cookie 自动滤除，防聊天/日志/见闻误留凭据", () => {
  const s = filterSecrets("误贴了 SESSDATA=demo_cookie_1234567890; bili_jct=demo_jct_998877; sessionid_ss=dy_sess_abcdef123456");
  assert.ok(!s.includes("demo_cookie_1234567890"));
  assert.ok(!s.includes("demo_jct_998877"));
  assert.ok(!s.includes("dy_sess_abcdef123456"));
  assert.ok(s.includes(`SESSDATA=${COOKIE_MARK}`));
  assert.ok(s.includes(`sessionid_ss=${COOKIE_MARK}`));
});
