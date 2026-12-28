import test from "node:test";
import assert from "node:assert/strict";
import { buildEmailDraftArtifacts, launchManagedEdgeCdp, matchProfileFieldsToForm, prefillPortalViaCdp, submitCdpFormAndCaptureReceipt } from "./cdpPrefill";
import type { DetectedFormField } from "./browserPreview";

test("matchProfileFieldsToForm 映射标题/正文/邮箱/附件并严格跳过密码与验证码", () => {
  const fields: DetectedFormField[] = [
    { tag: "input", type: "text", name: "title", label: "申请标题" },
    { tag: "input", type: "email", name: "contact_email", label: "联系邮箱" },
    { tag: "input", type: "password", name: "login_pwd", label: "登录密码" },
    { tag: "input", type: "text", name: "captcha_code", label: "图形验证码" },
    { tag: "textarea", type: "textarea", name: "remark", label: "说明正文" },
    { tag: "input", type: "file", name: "doc_file", label: "上传材料" },
  ];
  const actions = matchProfileFieldsToForm(fields, {
    goal: "提交实验汇报材料",
    draftText: "附上最新实验报告与 PPT 草稿，请查收。",
    recipient: "demo@example.edu",
    matchedFiles: [{ name: "report.pdf", path: "E:\\docs\\report.pdf" }],
    owner: { name: "示例同学", studentId: "20250001" },
  });

  assert.equal(actions.some((a) => a.type === "password"), false);
  assert.equal(actions.some((a) => /captcha|验证码/i.test(a.name + a.label)), false);
  assert.equal(actions.find((a) => a.name === "title")?.value, "提交实验汇报材料");
  assert.equal(actions.find((a) => a.name === "contact_email")?.value, "demo@example.edu");
  assert.equal(actions.find((a) => a.name === "remark")?.value, "附上最新实验报告与 PPT 草稿，请查收。");
  assert.equal(actions.find((a) => a.name === "doc_file")?.isFile, true);
  assert.equal(actions.find((a) => a.name === "doc_file")?.value, "E:\\docs\\report.pdf");
});

test("prefillPortalViaCdp 拒绝非安全协议链接，演练模式返回预填字段清单且不提交", async () => {
  const bad = await prefillPortalViaCdp({
    url: "file:///C:/Windows/win.ini",
    goal: "测试",
    draftText: "正文",
    outPngPath: "unused.png",
    dryRun: true,
  });
  assert.equal(bad.ok, false);

  const ok = await prefillPortalViaCdp({
    url: "https://portal.example.edu/submit",
    goal: "提交课程报告",
    draftText: "报告正文已准备好",
    matchedFiles: [{ name: "slides.pptx", path: "E:\\work\\slides.pptx" }],
    outPngPath: "unused.png",
    dryRun: true,
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.cdpUsed, true);
  assert.equal(ok.filledFields.length, 3);
  assert.match(ok.note, /等待批复/);
});

test("submitCdpFormAndCaptureReceipt 演练模式返回已提交回执", async () => {
  const r = await submitCdpFormAndCaptureReceipt({
    targetId: "dry_target",
    port: 9222,
    outPngPath: "unused-receipt.png",
    dryRun: true,
  });
  assert.equal(r.ok, true);
  assert.equal(r.submitted, true);
  assert.match(r.receiptSnippet ?? "", /提交成功/);
});

test("launchManagedEdgeCdp 演练模式与 buildEmailDraftArtifacts 生成合规 RFC 822 .eml 与 mailto", async () => {
  const l = await launchManagedEdgeCdp({ dryRun: true, port: 9222 });
  assert.equal(l.ok, true);
  assert.equal(l.port, 9222);

  const mail = buildEmailDraftArtifacts({
    recipient: "advisor@example.edu",
    subject: "本周汇报材料",
    body: "您好，附上最新汇报 PPT。",
    matchedFiles: [{ name: "deck.pptx", path: "E:\\work\\deck.pptx" }],
  });
  assert.match(mail.mailtoUrl, /^mailto:advisor%40example\.edu\?/);
  assert.match(mail.emlContent, /To: advisor@example\.edu/);
  assert.match(mail.emlContent, /X-Unsent: 1/);
  assert.match(mail.emlContent, /deck\.pptx/);
});
