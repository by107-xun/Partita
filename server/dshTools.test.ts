import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { callTool, checkInput, checkOutput, convertJob, excelJob, fileFind, isUnder, TOOLS, XL_IN } from "./dshTools.mjs";

const mk = () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "sl-tools-"));
  fs.writeFileSync(path.join(ws, "模型.xlsm"), "x");
  fs.writeFileSync(path.join(ws, "说明.docx"), "x");
  fs.writeFileSync(path.join(ws, "脚本.bat"), "x");
  return ws;
};

test("🧰 路径：父子要带分隔符比；只认工作目录里面的", () => {
  assert.equal(isUnder("E:\\a\\b.txt", "E:\\a"), true);
  assert.equal(isUnder("E:\\ab\\b.txt", "E:\\a"), false, "E:\\ab 不在 E:\\a 底下");
  const ws = mk();
  assert.equal(checkInput("模型.xlsm", ws, XL_IN), path.join(ws, "模型.xlsm"), "相对路径按工作目录算");
  assert.throws(() => checkInput("..\\外面.xlsx", ws, XL_IN), /不在工作目录里/);
  assert.throws(() => checkInput("C:\\Windows\\win.xlsx", ws, XL_IN), /先复制一份进来/);
  assert.throws(() => checkInput("脚本.bat", ws, XL_IN), /不支持这种文件/);
  assert.throws(() => checkInput("没有.xlsx", ws, XL_IN), /找不到文件/);
  fs.rmSync(ws, { recursive: true, force: true });
});

test("🧰 路径：工作目录里的联接点指到外面 → 也算外面（不能拿 junction 绕出去）", { skip: process.platform !== "win32" }, () => {
  const ws = mk();
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "sl-out-"));
  fs.writeFileSync(path.join(outside, "别人的.xlsx"), "x");
  execFileSync("cmd", ["/c", "mklink", "/J", path.join(ws, "门"), outside], { stdio: "ignore" });
  assert.throws(() => checkInput("门\\别人的.xlsx", ws, XL_IN), /不在工作目录里/);
  assert.throws(() => checkOutput("门\\新的.pdf", ws, [".pdf"]), /不在工作目录里/);
  fs.rmdirSync(path.join(ws, "门"));
  fs.rmSync(ws, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

test("🧰 产出：不许覆盖已有文件；后缀要对", () => {
  const ws = mk();
  assert.throws(() => checkOutput("说明.docx", ws, [".docx"]), /不覆盖/);
  assert.throws(() => checkOutput("新.exe", ws, [".pdf"]), /输出只能是/);
  assert.equal(checkOutput("新.pdf", ws, [".pdf"]), path.join(ws, "新.pdf"));
  fs.rmSync(ws, { recursive: true, force: true });
});

test("🧰 Excel：能起程序 / 联网的公式不许写；另存后缀要跟原文件一样；算完总得拿点什么走", () => {
  const ws = mk();
  const base = { path: "模型.xlsm", read: [{ sheet: "表", range: "A1:B2" }] };
  for (const f of ["=cmd|'/c calc'!A1", "=WEBSERVICE(\"http://x\")", "=call(\"a\",\"b\")", "=HYPERLINK(\"http://x\")"]) {
    assert.throws(() => excelJob({ ...base, set: [{ sheet: "表", cell: "A1", formula: f }] }, ws), /不许写/, f);
  }
  assert.throws(() => excelJob({ ...base, set: [{ sheet: "表", cell: "A1", value: "=cmd|'/c calc'!A1" }] }, ws), /不许写/, "拿 value 塞公式也不行");
  assert.throws(() => excelJob({ ...base, set: [{ sheet: "表", cell: "A1:B2", value: 1 }] }, ws), /单个单元格/);
  assert.throws(() => excelJob({ path: "模型.xlsm" }, ws), /至少要一个/);
  assert.throws(() => excelJob({ ...base, save_as: "新.xlsx" }, ws), /输出只能是 \.xlsm/);
  assert.throws(() => excelJob({ ...base, read: [{ sheet: "表", range: "A1:ZZ9999" }] }, ws), /最多读/);
  const j = excelJob({ ...base, set: [{ sheet: "表 ", cell: "E7", formula: "=48/WeekInTree" }, { sheet: "表", cell: "E8", value: 0 }], save_as: "副本.xlsm" }, ws);
  assert.equal(j.set[0].sheet, "表 ", "表名末尾的空格要留着");
  assert.deepEqual(j.set[1], { sheet: "表", cell: "E8", value: 0 });
  assert.equal(j.recalc, true);
  fs.rmSync(ws, { recursive: true, force: true });
});

test("🧰 转换：按后缀选程序；Excel 不能转 docx", () => {
  const ws = mk();
  assert.equal(convertJob({ path: "说明.docx", output: "说明.pdf" }, ws).app, "word");
  assert.throws(() => convertJob({ path: "模型.xlsm", output: "模型.docx" }, ws), /输出只能是 \.pdf/);
  assert.throws(() => convertJob({ path: "脚本.bat", output: "x.pdf" }, ws), /不支持/);
  fs.rmSync(ws, { recursive: true, force: true });
});

test("🧰 查索引：隐私模式 / 没扫过（没有命令）照实说，不假装没结果；工具的错说回给模型", async () => {
  assert.throws(() => fileFind("报表", { findArgv: [] }), /现在不能查/);
  assert.throws(() => fileFind("", { findArgv: ["x"] }), /没给关键词/);
  const r = await callTool("file_find", { query: "报表" }, { stateFile: path.join(os.tmpdir(), "没有这个文件.json"), workspace: os.tmpdir(), lockFile: "" });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /现在不能查/);
  assert.equal((await callTool("别的", {}, {})).isError, true);
  assert.deepEqual(TOOLS.map((t) => t.name), [
    "file_find",
    "excel_recalc",
    "office_convert",
    "audio_transcribe",
    "browser_open",
    "browser_tabs",
    "browser_read",
    "browser_elements",
    "browser_click",
    "browser_type",
    "browser_scroll",
  ]);
});

test("🌐 内置浏览器工具 URL 与交互安全门禁：只放行 http/https，拦截支付/删除/密码/验证码", async () => {
  const { isSafeBrowserUrl, isSensitiveBrowserField, isUnsafeBrowserClickText } = await import("./dshTools.mjs");
  assert.equal(isSafeBrowserUrl("https://example.com/docs"), true);
  assert.equal(isSafeBrowserUrl("http://localhost:3000/app"), true);
  assert.equal(isSafeBrowserUrl("file:///C:/Windows/win.ini"), false);
  assert.equal(isSafeBrowserUrl("javascript:alert(1)"), false);
  assert.equal(isSafeBrowserUrl("http://169.254.169.254/latest/meta-data"), false);
  const bad = await callTool("browser_open", { url: "file:///C:/a.txt" }, {});
  assert.equal(bad.isError, true);
  assert.match(bad.content[0].text, /只允许打开 http/);

  assert.equal(isUnsafeBrowserClickText("确认支付"), true);
  assert.equal(isUnsafeBrowserClickText("提交订单"), true);
  assert.equal(isUnsafeBrowserClickText("提交试卷"), true);
  assert.equal(isUnsafeBrowserClickText("删除账号"), true);
  assert.equal(isUnsafeBrowserClickText("下一页"), false);
  assert.equal(isUnsafeBrowserClickText("搜索"), false);

  assert.equal(isSensitiveBrowserField({ type: "password" }), true);
  assert.equal(isSensitiveBrowserField({ type: "text", placeholder: "请输入短信验证码" }), true);
  assert.equal(isSensitiveBrowserField({ type: "text", name: "bank_card_num" }), true);
  assert.equal(isSensitiveBrowserField({ type: "search", placeholder: "搜索论文或课程" }), false);
});

test("🎙 转写：交给大脑排队、等它转完；桌宠没开 / 不在工作目录 / 格式不对 / 会覆盖，都照实说（2026-11-09）", async () => {
  const http = await import("node:http");
  const { audioTranscribe } = await import("./dshTools.mjs");
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "sl-tr-"));
  const stateFile = path.join(ws, "..", `sl-tr-state-${process.pid}.json`);
  const got: unknown[] = [];
  let polls = 0;
  const srv = http.createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.method === "POST") { let b = ""; for await (const c of req) b += c; got.push(JSON.parse(b)); res.end(JSON.stringify({ id: "abcdefgh" })); return; }
    polls++;
    res.end(JSON.stringify({ state: polls < 2 ? "transcribing" : "done" }));
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  try {
    const env = { workspace: ws, stateFile, lockFile: "" };
    fs.writeFileSync(path.join(ws, "访谈.m4a"), "x");
    await assert.rejects(audioTranscribe({ path: "访谈.m4a", output: "访谈.txt" }, env), /桌宠没开着/);
    const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}/__tool_transcribe`;
    fs.writeFileSync(stateFile, JSON.stringify({ transcribe: { url, token: "t0", exts: [".m4a"] } }));
    await assert.rejects(audioTranscribe({ path: "访谈.docx", output: "访谈.txt" }, env), /不支持这种文件|找不到/);
    await assert.rejects(audioTranscribe({ path: path.join(os.tmpdir(), "外面.m4a"), output: "访谈.txt" }, env), /工作目录/);
    fs.writeFileSync(path.join(ws, "已有.txt"), "x");
    await assert.rejects(audioTranscribe({ path: "访谈.m4a", output: "已有.txt" }, env), /不覆盖/);
    const msg = await audioTranscribe({ path: "访谈.m4a", output: "稿/访谈.txt" }, env, 5000, 10);
    assert.match(msg, /转好了/);
    assert.deepEqual(got, [{ token: "t0", file: path.join(ws, "访谈.m4a"), out: path.join(ws, "稿", "访谈.txt") }]);
  } finally { srv.close(); fs.rmSync(ws, { recursive: true, force: true }); fs.rmSync(stateFile, { force: true }); }
});

test("🔎 fileFind 热目录浅层直查：忽略文件名空格差异，秒找刚落盘未入索引的文件", async () => {
  const { searchFreshDirs, formatFreshHits } = await import("./fileFind");
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "sl-fresh-"));
  try {
    const f1 = path.join(d, "示例录音 12(1).mp4");
    const f2 = path.join(d, "无关文档.docx");
    fs.writeFileSync(f1, "audio-bytes");
    fs.writeFileSync(f2, "doc-bytes");
    const hits = searchFreshDirs("示例录音12(1)", [d], 5);
    assert.equal(hits.length, 1);
    assert.equal(hits[0].path, f1);
    assert.match(formatFreshHits(hits), /示例录音 12\(1\)\.mp4/);
    assert.equal(searchFreshDirs("不存在的词", [d], 5).length, 0);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});
