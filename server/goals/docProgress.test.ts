import assert from "node:assert/strict";
import { test } from "node:test";
import { docClause, docKind, docxParas, emptyOf, fingerprint, headingLevel, isEmptySection, looksLikeHeading, placeholdersIn, openCommentIds, openSlideComments, openThreadedComments, pptxSections, progressOf, sectionsOf, snapshotOf, textSections, xlsxCellText, xlsxSections } from "./docProgress";
import { residueFromLeft } from "./pcResidue";
import { resumeLine } from "./resume";

const T = Date.parse("2026-10-28T15:00:00+08:00");
const H = 3600_000;

const p = (text: string, extra = "") => `<w:p>${extra}<w:r><w:t>${text}</w:t></w:r></w:p>`;
const h = (text: string) => p(text, `<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>`);
const report = (s: string[]) => `<w:document><w:body>${[
  h("一、背景"), p(s[0]), h("二、方法"), p(s[1]), h("三、结果"), p(s[2]),
  h("四、讨论"), `<w:p><w:commentRangeStart w:id="7"/><w:r><w:t>${s[3]}</w:t></w:r><w:commentRangeEnd w:id="7"/></w:p>`,
  h("五、结论"), `<w:p><w:ins w:id="9" w:author="x"><w:r><w:t>${s[4]}</w:t></w:r></w:ins></w:p>`,
].join("")}</w:body></w:document>`;
const before = ["旧背景", "旧方法", "旧结果", "旧讨论", "旧结论"];

test("📝 拆部分：有标题样式就按样式；批注和修订记在它所在的那一部分", () => {
  const s = sectionsOf(docxParas(report(before)));
  assert.deepEqual(s.map((x) => x.title), ["一、背景", "二、方法", "三、结果", "四、讨论", "五、结论"]);
  assert.deepEqual(s[3].commentIds, ["7"]);
  assert.equal(s[4].revisions, 1);
  assert.match(s[0].text, /旧背景/);
});

test("📝 没用标题样式的文档：按写法认标题（第一部分 / 一、 / （一） / 1. 引言），正文长句不算", () => {
  for (const t of ["第一部分 研究背景", "二、方法", "（三）结果", "1. 引言", "2.1 数据来源"]) assert.equal(looksLikeHeading(t), true, t);
  for (const t of ["一、本研究采用了问卷调查的方法，共回收有效问卷二百份。", "今天天气不错", "结果"]) assert.equal(looksLikeHeading(t), false, t);
  const s = sectionsOf(docxParas(`<w:body>${p("前言里的几句话")}${p("一、背景")}${p("正文")}${p("二、方法")}${p("正文二")}</w:body>`));
  assert.deepEqual(s.map((x) => x.title), ["开头", "一、背景", "二、方法"]);
  assert.deepEqual(textSections("# 背景\n一些字\n## 方法\n别的字").map((x) => x.title), ["背景", "方法"]);
});

test("📝 批注解没解决：commentsExtended 里 done=1 的算解决；回复不单算；老版本没有那份就全算没解决", () => {
  const comments = `<w:comments><w:comment w:id="7" w:author="老师"><w:p w14:paraId="AA01"><w:r><w:t>这里再展开</w:t></w:r></w:p></w:comment>`
    + `<w:comment w:id="8" w:author="老师"><w:p w14:paraId="AA02"><w:r><w:t>改好了</w:t></w:r></w:p></w:comment>`
    + `<w:comment w:id="9" w:author="我"><w:p w14:paraId="AA03"><w:r><w:t>好的</w:t></w:r></w:p></w:comment></w:comments>`;
  const ext = `<w15:commentsEx><w15:commentEx w15:paraId="AA01" w15:done="0"/><w15:commentEx w15:paraId="AA02" w15:done="1"/><w15:commentEx w15:paraId="AA03" w15:paraIdParent="AA01" w15:done="0"/></w15:commentsEx>`;
  assert.deepEqual([...openCommentIds(comments, ext)], ["7"]);
  assert.deepEqual([...openCommentIds(comments, "")].sort(), ["7", "8", "9"]);
});

test("📝 这一趟改了哪几部分：跟打开时那份比；只是换行 / 空格不算改过", () => {
  const base = snapshotOf(sectionsOf(docxParas(report(before))), T - 2 * H);
  const after = sectionsOf(docxParas(report(["新背景", "新方法", "新结果", "旧讨论", "旧 结论"])));
  const prog = progressOf(base, after, new Set(["7"]), T);
  assert.deepEqual(prog.changed, ["一、背景", "二、方法", "三、结果"]);
  assert.deepEqual(prog.untouched, ["四、讨论", "五、结论"]);
  assert.equal(prog.openComments, 1);
  assert.deepEqual(prog.commentParts, ["四、讨论"]);
  assert.equal(prog.revisions, 1);
  assert.equal(fingerprint("a b\nc"), fingerprint("abc"));
});

test("📝 重新打开时那半句：只说位置，不说「没改完」；有批注 / 修订才提", () => {
  const prog = { at: T - 3 * H, changed: ["一、背景", "二、方法", "三、结果"], untouched: ["四、讨论", "五、结论"], openComments: 1, commentParts: ["四、讨论"], revisions: 1 };
  const c = docClause(prog, T);
  assert.match(c, /上次（今天 12:00）改了「一、背景」「二、方法」「三、结果」，「四、讨论」「五、结论」没动过/);
  assert.match(c, /还有 1 条批注没处理（在「四、讨论」）/);
  assert.match(c, /1 处修订还没接受/);
  assert.doesNotMatch(c, /没改完/);
  assert.equal(docClause({ ...prog, untouched: [], openComments: 0, revisions: 0 }, T), "", "全改过、没批注：没什么可说");
  assert.equal(docClause(undefined, T), "");
  const sw = { key: "看文档/办公：报告.docx", activity: "看文档/办公", detail: "报告.docx", gapMs: 3 * H };
  assert.match(resumeLine({ sw, todos: [], trail: null, doc: c }, T), /^回到「报告\.docx」了，上次（今天 12:00）改了/);
});

test("📝 批注 / 修订是停在半路的证据（比「窗口还开着」准）；窗口关了也照样认", () => {
  const left = { key: "看文档/办公：报告.docx", activity: "看文档/办公", detail: "报告.docx", stretchMs: 40 * 60_000, leftAt: T };
  assert.deepEqual(residueFromLeft(left, { stillOpen: false, openComments: 3, revisions: 0 }), { what: "报告.docx 还有 3 条批注没处理", confidence: 0.8 });
  assert.deepEqual(residueFromLeft(left, { stillOpen: false, openComments: 0, revisions: 2 }), { what: "报告.docx 还有 2 处修订没接受", confidence: 0.6 });
  assert.equal(residueFromLeft(left, { stillOpen: false, openComments: 0, revisions: 0 }), null, "改完三部分保存关掉、没批注：只说位置，不记待办");
});

test("📝 哪些文档看得了", () => {
  assert.equal(docKind("报告.docx"), "docx");
  assert.equal(docKind("笔记.md"), "text");
  assert.equal(docKind("实验数据.xlsx"), "xlsx");
  assert.equal(docKind("组会.pptx"), "pptx");
  assert.equal(docKind("草图.psd"), null);
});

const book = (raw: string, sum: string) => new Map([
  ["xl/workbook.xml", `<workbook><sheets><sheet name="原始数据" sheetId="1" r:id="rId1"/><sheet name="汇总" sheetId="2" r:id="rId2"/></sheets></workbook>`],
  ["xl/_rels/workbook.xml.rels", `<Relationships><Relationship Id="rId1" Type="x/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="x/worksheet" Target="/xl/worksheets/sheet2.xml"/><Relationship Id="rId3" Type="x/sharedStrings" Target="sharedStrings.xml"/></Relationships>`],
  ["xl/sharedStrings.xml", `<sst><si><t>样本</t></si><si><t>${raw}</t></si></sst>`],
  ["xl/worksheets/sheet1.xml", `<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" s="2"/></row></sheetData></worksheet>`],
  ["xl/worksheets/sheet2.xml", `<worksheet><sheetData><row r="1"><c r="A1"><f>SUM(原始数据!B:B)</f><v>${sum}</v></c></row></sheetData></worksheet>`],
  ["xl/worksheets/_rels/sheet1.xml.rels", `<Relationships><Relationship Id="rId1" Type="x/threadedComment" Target="../threadedComments/threadedComment1.xml"/></Relationships>`],
  ["xl/threadedComments/threadedComment1.xml", `<ThreadedComments><threadedComment ref="B1" id="{A}" done="0"><text>这列单位不对</text></threadedComment><threadedComment ref="B1" id="{B}" parentId="{A}"><text>好</text></threadedComment><threadedComment ref="A1" id="{C}" done="1"><text>已改</text></threadedComment></ThreadedComments>`],
]);

test("📊 Excel：一张工作表一部分；有公式的格子只认公式（算出来的数跟着变不算改过）；新式批注 done=1 和回复不算", () => {
  const a = xlsxSections(book("12", "12"));
  assert.deepEqual(a.sections.map((s) => s.title), ["原始数据", "汇总"]);
  assert.deepEqual([...a.open], ["原始数据:{A}"]);
  assert.deepEqual(openThreadedComments(book("", "").get("xl/threadedComments/threadedComment1.xml")!), ["{A}"]);
  const base = snapshotOf(a.sections, T - H);
  const b = xlsxSections(book("15", "15"));
  const prog = progressOf(base, b.sections, b.open, T);
  assert.deepEqual(prog.changed, ["原始数据"]);
  assert.deepEqual(prog.untouched, ["汇总"]);
  assert.equal(prog.openComments, 1);
  assert.deepEqual(prog.commentParts, ["原始数据"]);
  assert.match(xlsxCellText(`<c r="D4" t="inlineStr"><is><t>备注</t></is></c>`, []), /D4=备注/);
});

const deck = (methodBody: string) => new Map([
  ["ppt/presentation.xml", `<p:presentation><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId3"/><p:sldId id="258" r:id="rId4"/></p:sldIdLst></p:presentation>`],
  ["ppt/_rels/presentation.xml.rels", `<Relationships><Relationship Id="rId2" Target="slides/slide1.xml"/><Relationship Id="rId3" Target="slides/slide3.xml"/><Relationship Id="rId4" Target="slides/slide2.xml"/></Relationships>`],
  ["ppt/slides/slide1.xml", `<p:sld><p:sp><p:nvSpPr><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr><a:t>课题汇报</a:t></p:sp></p:sld>`],
  ["ppt/slides/slide3.xml", `<p:sld><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><a:t>方法</a:t></p:sp><p:sp><a:t>${methodBody}</a:t></p:sp></p:sld>`],
  ["ppt/slides/slide2.xml", `<p:sld><p:sp><a:t>一张图</a:t></p:sp></p:sld>`],
  ["ppt/slides/_rels/slide3.xml.rels", `<Relationships><Relationship Id="rId1" Target="../comments/modernComment_101.xml"/></Relationships>`],
  ["ppt/slides/_rels/slide2.xml.rels", `<Relationships><Relationship Id="rId1" Target="../comments/modernComment_102.xml"/></Relationships>`],
  ["ppt/comments/modernComment_101.xml", `<p188:cmLst><p188:cm id="{X}" authorId="{u}" status="active"><p188:replyLst><p188:reply id="{Y}" authorId="{u}"/></p188:replyLst></p188:cm></p188:cmLst>`],
  ["ppt/comments/modernComment_102.xml", `<p188:cmLst><p188:cm id="{Z}" authorId="{u}" status="resolved"/></p188:cmLst>`],
]);

test("📽 PPT：按放映顺序一页一部分，有标题用标题；新式批注 resolved 不算、回复不单算；老式批注全算", () => {
  const a = pptxSections(deck("问卷"));
  assert.deepEqual(a.sections.map((s) => s.title), ["课题汇报", "方法", "第 3 页"]);
  assert.deepEqual(a.sections[1].commentIds, ["2:{X}"]);
  assert.equal(a.open.size, 1);
  const prog = progressOf(snapshotOf(a.sections, T - H), pptxSections(deck("问卷+访谈")).sections, a.open, T);
  assert.deepEqual(prog.changed, ["方法"]);
  assert.match(docClause({ ...prog, unit: "页" }, T), /改了「方法」，「课题汇报」「第 3 页」没动过；还有 1 条批注没处理（在「方法」）/);
  assert.deepEqual(openSlideComments(`<p:cmLst><p:cm authorId="0" idx="1"><p:text>旧的</p:text></p:cm></p:cmLst>`), ["1"]);
});

test("📄 空着的部分：只有标题 / 只写着待补算空；大标题下面紧跟小标题不算；【案例】这种正常括号不算", () => {
  const s = textSections([
    "# 一、背景", "## （一）研究现状", "已有不少研究。", "## （二）问题", "【此处补充数据】",
    "# 二、方法", "问卷，【案例】见附录。TODO 补样本量",
    "# 三、结果", "", "# 四、讨论", "待补充", "# 五、结论",
  ].join("\n"));
  const e = emptyOf(s);
  assert.deepEqual(e.emptyParts, ["（二）问题", "三、结果", "四、讨论", "五、结论"]);
  assert.equal(e.placeholders, 1, "方法里那个 TODO；【案例】不算");
  assert.equal(placeholdersIn("【】和【待填】和【案例】"), 2);
  assert.equal(isEmptySection({ text: "……\n" }), true);
  assert.equal(headingLevel({ text: "第一章 绪论", style: "", outline: null }) < headingLevel({ text: "一、背景", style: "", outline: null }), true);
  assert.equal(headingLevel({ text: "（一）现状", style: "", outline: null }) < headingLevel({ text: "1.1 数据", style: "", outline: null }), true);
});

test("📄 回来时那半句：空着的单独说、不再算进「没动过」；PPT 内容框没填才算空，过渡页不算；Excel 空表不算", () => {
  const prog = { at: T - 3 * H, changed: ["一、背景"], untouched: ["二、方法", "三、结果"], openComments: 0, commentParts: [], revisions: 0, emptyParts: ["三、结果"], placeholders: 2 };
  assert.equal(docClause(prog, T), "上次（今天 12:00）改了「一、背景」，「二、方法」没动过；「三、结果」还空着；还有 2 处标着待补");
  const ph = (type: string, text = "") => `<p:sp><p:nvSpPr><p:nvPr><p:ph ${type}/></p:nvPr></p:nvSpPr>${text ? `<a:t>${text}</a:t>` : ""}</p:sp>`;
  const d = new Map([
    ["ppt/slides/slide1.xml", `<p:sld>${ph('type="title"', "第二部分")}</p:sld>`],
    ["ppt/slides/slide2.xml", `<p:sld>${ph('type="title"', "实验设计")}${ph('idx="1"')}</p:sld>`],
    ["ppt/slides/slide3.xml", `<p:sld>${ph('type="ctrTitle"', "汇报")}${ph('type="subTitle"')}</p:sld>`],
  ]);
  assert.deepEqual(emptyOf(pptxSections(d).sections).emptyParts, ["实验设计"]);
  assert.deepEqual(emptyOf(xlsxSections(book("", "")).sections).emptyParts, []);
});

test("📄 空着的部分进残留待办：只在这一趟真改过时给（调用方判），说几部分空着", () => {
  const left = { key: "看文档/办公：报告.docx", activity: "看文档/办公", detail: "报告.docx", stretchMs: 30 * 60_000, leftAt: T };
  assert.deepEqual(residueFromLeft(left, { stillOpen: false, empty: { parts: 2, unit: "部分", placeholders: 0 } }), { what: "报告.docx 还有 2 部分空着", confidence: 0.7 });
  assert.deepEqual(residueFromLeft(left, { stillOpen: false, empty: { parts: 0, unit: "部分", placeholders: 3 } }), { what: "报告.docx 还有 3 处标着待补", confidence: 0.6 });
  assert.equal(residueFromLeft(left, { stillOpen: false }), null, "没给（没动手改过）：不记");
});

test("📄 只放了一张图 / 一个公式的部分不算空着", () => {
  const s = sectionsOf(docxParas(`<w:body>${h("三、结果")}<w:p><w:r><w:drawing><wp:inline><a:blip r:embed="rId5"/></wp:inline></w:drawing></w:r></w:p>${h("四、推导")}<w:p><m:oMath><m:r><m:t>E=mc²</m:t></m:r></m:oMath></w:p>${h("五、结论")}</w:body>`));
  assert.deepEqual(emptyOf(s).emptyParts, ["五、结论"]);
});
