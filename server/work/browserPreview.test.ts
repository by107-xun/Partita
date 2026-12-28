import test from "node:test";
import assert from "node:assert/strict";
import { isSafePortalUrl, parseHtmlFormSummary } from "./browserPreview";

test("🌐📸 受控执行器网页预览安全校验与 HTML 表单字段探测", () => {
  assert.equal(isSafePortalUrl("https://example.edu/submit"), true);
  assert.equal(isSafePortalUrl("file:///C:/Windows/win.ini"), false);
  assert.equal(isSafePortalUrl("javascript:alert(1)"), false);
  assert.equal(isSafePortalUrl("http://169.254.169.254/latest/meta-data/"), false);

  const sampleHtml = `
    <html><head><title>  课程作业提交系统  </title></head>
    <body>
      <form>
        <input type="hidden" name="csrf" value="abc" />
        <input type="text" name="student_id" placeholder="请输入学号" />
        <textarea name="remark" aria-label="补充说明"></textarea>
        <input type="file" name="homework_pdf" aria-label="上传PDF附件" />
        <button type="submit">提交</button>
      </form>
    </body></html>
  `;
  const parsed = parseHtmlFormSummary(sampleHtml);
  assert.equal(parsed.pageTitle, "课程作业提交系统");
  assert.equal(parsed.hasFileUpload, true);
  assert.equal(parsed.fields.length, 3);
  assert.equal(parsed.fields[0].label, "请输入学号");
  assert.equal(parsed.fields[2].type, "file");
});
