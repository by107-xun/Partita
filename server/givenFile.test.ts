import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DOC_CAVEAT, MAX_TEXT_CHARS, clipText, extOf, fileKind, givenFileUnsupported,
  givenFolderNote, givenTextNote, looksBinary, nameOf, unsupportedWhy,
} from "./givenFile";

test("图片按扩展名认得出来", () => {
  for (const p of ["a.png", "B.JPG", "c.jpeg", "d.webp", "e.bmp", "f.gif"]) {
    assert.equal(fileKind(p), "image", p);
  }
});

test("文本和代码都当文本读", () => {
  for (const p of ["a.txt", "b.md", "c.log", "d.json", "e.ts", "f.py", "g.csv", "h.yml"]) {
    assert.equal(fileKind(p), "text", p);
  }
});

test("PDF / Office 三件套各走各的路", () => {
  assert.equal(fileKind("a.pdf"), "pdf");
  assert.equal(fileKind("b.docx"), "docx");
  assert.equal(fileKind("c.xlsx"), "xlsx");
  assert.equal(fileKind("c.xlsm"), "xlsx");
  assert.equal(fileKind("d.pptx"), "pptx");
});

test("★ 认不出来的一律 unsupported —— 白名单，不赌", () => {
  for (const p of ["d.zip", "e.mp4", "f.exe", "g.weirdext", "noext"]) {
    assert.equal(fileKind(p), "unsupported", p);
  }
});

test("★ 老版 .doc/.xls/.ppt 是私有二进制，跟 .docx 完全两回事 —— 读不了，但要给条出路", () => {
  for (const [p, ext] of [["a.doc", ".docx"], ["a.xls", ".xlsx"], ["a.ppt", ".pptx"]] as const) {
    assert.equal(fileKind(p), "unsupported", p);
    assert.match(unsupportedWhy(p), new RegExp("另存成 " + ext.replace(".", "\\.")), p);
  }
});

test("路径分隔符和大小写都不该影响判断", () => {
  assert.equal(fileKind("D:/a b/c.MD"), "text");
  assert.equal(extOf("D:/x/y.PNG"), ".png");
  assert.equal(nameOf("D:/a b/c.md"), "c.md");
  assert.equal(nameOf(""), "这个文件");
});

test("★ 有 NUL 就是二进制，不管它叫什么名字", () => {
  assert.equal(looksBinary(new Uint8Array([0x50, 0x4b, 0x03, 0x00])), true);
  assert.equal(looksBinary(new Uint8Array([])), false);
});

test("正常中文文本不该被当成二进制", () => {
  assert.equal(looksBinary(new Uint8Array(Buffer.from("你好，这是一段中文\n第二行", "utf8"))), false);
});

test("★ 认得出的格式要点名 —— 说得具体，主人才知道下一步干嘛", () => {
  assert.match(unsupportedWhy("a.zip"), /压缩包/);
  assert.match(unsupportedWhy("a.mp4"), /视频/);
  assert.match(unsupportedWhy("a.qqq"), /\.qqq/);
  assert.match(unsupportedWhy("README"), /没有扩展名/);
});

test("★ 打不开就别装读过，也别看文件名瞎猜", () => {
  const t = givenFileUnsupported("年终总结.zip", unsupportedWhy("年终总结.zip"));
  assert.match(t, /年终总结.zip/);
  assert.match(t, /压缩包/);
  assert.match(t, /别装作读过/);
  assert.match(t, /别看着文件名瞎猜/, "★文件名最容易诱它编——「年终总结」四个字就够它编一篇了");
  assert.match(t, /贴给你/, "得给主人一条出路");
});

test("短文件原样带过去", () => {
  const r = clipText("就两行\n没了");
  assert.equal(r.truncated, false);
  assert.equal(r.text, "就两行\n没了");
});

test("★ 截断了必须说 —— 否则它会拿开头当全文去下结论", () => {
  const long = "字".repeat(MAX_TEXT_CHARS + 500);
  const r = clipText(long);
  assert.equal(r.truncated, true);
  assert.equal(r.text.length, MAX_TEXT_CHARS);
  const note = givenTextNote("大日志.log", r.text, true, "帮我看看");
  assert.match(note, /只看到了/);
  assert.match(note, /后面还有/);
});

test("没截断就别提截断的事", () => {
  assert.doesNotMatch(givenTextNote("a.md", "内容", false, ""), /只看到了/);
});

test("换行统一，别把 CRLF 原样带进上下文", () => {
  assert.equal(clipText("a\r\nb").text, "a\nb");
});

test("★ 他说了话就顺着那句答；没说就别硬猜他想干嘛", () => {
  const withSaid = givenTextNote("a.ts", "code", false, "这段为啥报错");
  assert.match(withSaid, /这段为啥报错/);
  assert.match(withSaid, /顺着他那句话答/);

  const noSaid = givenTextNote("a.ts", "code", false, "");
  assert.match(noSaid, /没说要干嘛/);
  assert.match(noSaid, /问他想让你看哪部分/);
});

test("★ 别把整份文件复述一遍 —— 他有原文件，他要的是判断", () => {
  const t = givenTextNote("a.md", "正文", false, "看看");
  assert.match(t, /别把整份文件复述一遍/);
  assert.match(t, /他自己有原文件/);
});

test("★ 内容到此为止，别脑补后面还有什么", () => {
  assert.match(givenTextNote("a.md", "正文", false, ""), /别脑补/);
});

test("文件里的私人信息，知道就行别念出来", () => {
  assert.match(givenTextNote("a.md", "正文", false, ""), /私人信息/);
});

test("★ Office/PDF 读的只是文字，这个边界必须进上下文", () => {
  const t = givenTextNote("报表.xlsx", "A	B", false, "这个季度怎么样", DOC_CAVEAT.xlsx);
  assert.match(t, /算出来的值/);
  assert.match(t, /图表/, "★否则它会拿一份只剩文字的报表，去回答一个关于图表的问题");
  assert.match(t, /别就你没看到的那部分下结论/);
});

test("普通文本没有这一句 —— 那是原原本本的全文，没丢东西", () => {
  assert.doesNotMatch(givenTextNote("a.md", "正文", false, ""), /别就你没看到的那部分下结论/);
});

test("★ 只读了几个文件，就必须说清其余的只看到名字", () => {
  const t = givenFolderNote("我的项目", "a.ts  1KB\nb.ts  2KB", [{ rel: "a.ts", body: "code" }], true, "这是啥");
  assert.match(t, /其余的只看到名字，没看内容/);
  assert.match(t, /别拿看到的这几个文件去替整个文件夹下结论/);
  assert.match(t, /这是啥/);
});

test("一个都没读到，也要明说", () => {
  const t = givenFolderNote("素材", "a.psd  9MB", [], true, "");
  assert.match(t, /一个都没看内容/);
  assert.match(t, /问他想看哪个/);
});

test("★ 目录列不全时要说，别让它以为看到了全部", () => {
  const all = givenFolderNote("x", "a", [], true, "");
  const part = givenFolderNote("x", "a", [], false, "");
  assert.match(all, /全在这儿了/);
  assert.match(part, /只列到这儿/);
});

test("★ 空文本 + 只递了东西：用户那一轮不能是空的", () => {
  const name = "8.22记录.txt";
  const typed = "";
  const said = typed || `（把「${name}」递给你看）`;
  assert.match(said, /递给你看/);
  assert.notEqual(said.trim(), "");
});

test("★ 名字是名字，不是整条路径 —— 路径不该进提示词", () => {
  const B = String.fromCharCode(92);
  const win = "C:" + B + "Users" + B + "me" + B + "Desktop" + B + "记录.txt";
  assert.equal(nameOf(win), "记录.txt");
  assert.equal(nameOf("D:/a b/c.png"), "c.png");
});
