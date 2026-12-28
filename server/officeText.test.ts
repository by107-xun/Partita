import assert from "node:assert/strict";
import { test } from "node:test";
import {
  colIndex, docxText, pptxSlideText, slideNo, unxml,
  xlsxSharedStrings, xlsxSheetNames, xlsxSheetRows,
} from "./officeText";
import { folderTree, humanSize, type FolderEntry } from "./readDoc";

test("★ &amp; 必须最后还原 —— 先还原它会把 &amp;lt; 变成 <", () => {
  assert.equal(unxml("a &amp;lt; b"), "a &lt; b");
  assert.equal(unxml("&lt;tag&gt; &amp; &quot;q&quot; &apos;s&apos;"), `<tag> & "q" 's'`);
});

test("数字实体也认", () => {
  assert.equal(unxml("&#65;&#x4e2d;"), "A中");
});

test("Word：段落之间要换行，不然整篇糊成一行", () => {
  const xml = `<w:body><w:p><w:r><w:t>第一段</w:t></w:r></w:p><w:p><w:r><w:t>第二段</w:t></w:r></w:p></w:body>`;
  assert.equal(docxText(xml), "第一段\n第二段");
});

test("Word：一个段落里被拆成多段的字要拼回去", () => {
  const xml = `<w:p><w:r><w:t>今天</w:t></w:r><w:r><w:t xml:space="preserve">天气</w:t></w:r><w:r><w:t>不错</w:t></w:r></w:p>`;
  assert.equal(docxText(xml), "今天天气不错");
});

test("Word：一连串空段落压成最多一个空行，别让几百个空行把预算吃光", () => {
  const blanks = "<w:p></w:p>".repeat(8);
  const xml = `<w:p><w:r><w:t>A</w:t></w:r></w:p>${blanks}<w:p><w:r><w:t>B</w:t></w:r></w:p>`;
  assert.equal(docxText(xml), "A\n\nB");
});

test("PPT：一页里的文字按出现顺序摞起来", () => {
  const xml = `<p:sp><a:t>标题</a:t></p:sp><p:sp><a:t>要点一</a:t><a:t>要点二</a:t></p:sp>`;
  assert.equal(pptxSlideText(xml), "标题\n要点一\n要点二");
});

test("PPT：空文本框不占行", () => {
  assert.equal(pptxSlideText(`<a:t>A</a:t><a:t>   </a:t><a:t>B</a:t>`), "A\nB");
});

test("★ 页要按数字排，不能按字典序（否则是 1,10,11,2）", () => {
  const files = ["slide10.xml", "slide2.xml", "slide1.xml"];
  assert.deepEqual(files.slice().sort((a, b) => slideNo(a) - slideNo(b)), ["slide1.xml", "slide2.xml", "slide10.xml"]);
});

test("Excel：列号认得出来", () => {
  assert.equal(colIndex("A1"), 0);
  assert.equal(colIndex("B2"), 1);
  assert.equal(colIndex("Z9"), 25);
  assert.equal(colIndex("AA1"), 26);
  assert.equal(colIndex("BC12"), 54);
});

test("Excel：共享字符串表读得出来", () => {
  const xml = `<sst><si><t>姓名</t></si><si><t>年</t><t>龄</t></si></sst>`;
  assert.deepEqual(xlsxSharedStrings(xml), ["姓名", "年龄"]);
});

test("Excel：字符串单元格要去共享表里查", () => {
  const shared = ["姓名", "小王"];
  const xml = `<row><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>`;
  assert.deepEqual(xlsxSheetRows(xml, shared).rows, ["姓名\t小王"]);
});

test("★ 取的是公式【算出来的值】——那才是人打开表格看到的东西", () => {
  const xml = `<row><c r="A1"><f>SUM(B1:B9)</f><v>250</v></c></row>`;
  assert.deepEqual(xlsxSheetRows(xml, []).rows, ["250"]);
});

test("★ 稀疏的行要补空列，不然整行串位", () => {
  const xml = `<row><c r="A1"><v>1</v></c><c r="D1"><v>4</v></c></row>`;
  assert.deepEqual(xlsxSheetRows(xml, []).rows, ["1\t\t\t4"]);
});

test("整行空的不占地方（表格底下常拖着几百个空行）", () => {
  const xml = `<row><c r="A1"><v>1</v></c></row><row><c r="A2"><v></v></c></row>`;
  assert.deepEqual(xlsxSheetRows(xml, []).rows, ["1"]);
});

test("单元格里的换行/制表要抹平，不然行列全乱", () => {
  const xml = `<row><c r="A1" t="inlineStr"><is><t>上\n下</t></is></c><c r="B1"><v>x</v></c></row>`;
  assert.deepEqual(xlsxSheetRows(xml, []).rows, ["上 下\tx"]);
});

test("★ 行数封顶要报出来 —— 不说的话它会拿前 200 行当整张表", () => {
  const many = Array.from({ length: 250 }, (_, i) => `<row><c r="A${i + 1}"><v>${i}</v></c></row>`).join("");
  const r = xlsxSheetRows(many, []);
  assert.equal(r.truncated, true);
  assert.equal(r.rows.length, 200);
});

test("Excel：表名按顺序取得到", () => {
  const wb = `<sheets><sheet name="第一季度" sheetId="1"/><sheet name="汇总" sheetId="2"/></sheets>`;
  assert.deepEqual(xlsxSheetNames(wb), ["第一季度", "汇总"]);
});

test("目录树按层缩进，文件带大小、目录带斜杠", () => {
  const entries: FolderEntry[] = [
    { rel: "src", dir: true, size: 0 },
    { rel: "src/a.ts", dir: false, size: 2048 },
    { rel: "readme.md", dir: false, size: 300 },
  ];
  assert.equal(folderTree(entries), "📁 src/\n  a.ts  2KB\nreadme.md  300B");
});

test("大小说人话", () => {
  assert.equal(humanSize(300), "300B");
  assert.equal(humanSize(2048), "2KB");
  assert.equal(humanSize(3 * 1048576), "3.0MB");
});
