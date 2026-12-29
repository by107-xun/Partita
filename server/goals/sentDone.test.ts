import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { deliverableMismatch, dropSentDone, noteSentFiles, ownSentFiles, resetSentDoneForTest, sentDoneBrief, sentDoneFor, sentFor } from "./sentDone";
import { _setProofFile, proofsFor } from "../tickets/proofs";

test("📤 这批里他自己发出去的文件：只认他的「发来文件」，带正文的也认；别人发的不算", () => {
  assert.deepEqual(ownSentFiles([
    "小林：发我一下",
    "我（主人自己） 发来文件：观测数据和脚本.zip",
    "我（主人自己） 发来文件：说明.docx，正文：「第一部分……」",
    "小林 发来文件：模板.xlsx",
    "我（主人自己）：好了",
  ]), ["观测数据和脚本.zip", "说明.docx"]);
});

test("📤 发的文件对得上这件事：名字里有一段对得上（去掉聊天名字再比）；对不上 = 空", () => {
  assert.equal(sentFor("把观测数据和脚本发给小林-23级-天文", "微信·小林-23级-天文", ["照片.jpg", "观测数据和脚本.zip"]), "观测数据和脚本.zip");
  assert.equal(sentFor("把观测数据和脚本发给小林-23级-天文", "微信·小林-23级-天文", ["小林-23级-天文.docx"]), "", "只对上聊天名字不算");
  assert.equal(sentFor("交问卷汇总表", "微信·小林", ["周末照片.zip"]), "");
});

test("📤 记下来等着问：对得上的才记，记过的不重记；问那句说清看到了什么、只问不判", () => {
  resetSentDoneForTest();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-sent-"));
  _setProofFile(path.join(dir, "proofs.jsonl"));
  const pts = ["我（主人自己） 发来文件：观测数据和脚本.zip"];
  const todos = [{ id: 7, what: "把观测数据和脚本发给小林" }, { id: 8, what: "交问卷汇总表" }];
  const at = Date.parse("2026-10-20T16:01:00+08:00");
  assert.equal(noteSentFiles(["小林：收到"], "微信·小林", todos, at), 0, "没发文件不看");
  assert.equal(noteSentFiles(pts, "微信·小林", todos, at), 1);
  assert.equal(noteSentFiles(pts, "微信·小林", todos, at), 0, "记过的不重记");
  const s = sentDoneFor(7)!;
  assert.deepEqual({ name: s.name, from: s.from, local: s.local }, { name: "观测数据和脚本.zip", from: "微信·小林", local: "" }, "文件索引没开：不知道电脑里那份在哪");
  assert.equal(sentDoneFor(8), undefined);
  const brief = sentDoneBrief("把观测数据和脚本发给小林", { ...s, local: String.raw`天文社\输出\最终版` });
  assert.match(brief, /16:01 前后在「小林」自己发了「观测数据和脚本\.zip」，就是他电脑里「天文社\\输出\\最终版」那份/);
  assert.match(brief, /问他这件是不是办完了/);
  assert.match(brief, /别说你已经划掉了/);
  dropSentDone(7);
  assert.equal(sentDoneFor(7), undefined);
  const kept = proofsFor(["todo:7"]);
  assert.equal(kept.length, 1);
  assert.deepEqual([kept[0].step, kept[0].kind, kept[0].at], ["交出去了", "发出去", at]);
  assert.match(kept[0].line, /在「小林」发了「观测数据和脚本\.zip」/);
  assert.equal(proofsFor(["todo:8"]).length, 0);
  _setProofFile(null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("📤 跨群/新建群发交付文件：命中原群或随身听的近期待办（只问不判），无关群或纯图片不误触", () => {
  resetSentDoneForTest();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-sent-cross-"));
  _setProofFile(path.join(dir, "proofs.jsonl"));
  const todos = [
    { id: 101, what: "下午去会议室审评优申报材料（班长要的）" },
    { id: 102, what: "整理实验基线统计表（师姐要）" },
    { id: 103, what: "给猫买驱虫药" },
  ];
  const at = Date.parse("2026-10-20T17:12:00+08:00");
  assert.equal(
    noteSentFiles(["我（主人自己） 发来文件：2026年申报汇总表.xlsx"], "微信群「10.20评优材料审核」", todos, at, { crossChat: true }),
    1,
  );
  assert.equal(sentDoneFor(101)?.name, "2026年申报汇总表.xlsx");
  assert.equal(sentDoneFor(103), undefined);
  assert.equal(
    noteSentFiles(["我（主人自己） 发来文件：实验基线统计表_终版.xlsx"], "微信群「临时传文件」", todos, at, { crossChat: true }),
    1,
  );
  assert.equal(sentDoneFor(102)?.name, "实验基线统计表_终版.xlsx");
  assert.equal(sentFor("下午去会议室审评优申报材料", "微信群「10.20评优材料审核」", ["现场照片.jpg"], { crossChat: true }), "");
  _setProofFile(null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("📤 同聊天多条相关待办：一份文件只匹配最对得上的交付物，绝不广播挂到 MAIC/检索等兄弟待办（2026-12-07 回归）", () => {
  resetSentDoneForTest();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-sent-spec-"));
  _setProofFile(path.join(dir, "proofs.jsonl"));
  try {
    const at = Date.parse("2026-12-07T18:37:00+08:00");
    const todos = [
      { id: 201, what: "小林要：用星海单臂和月影中国人群做非锚定MAIC疗效结果" },
      { id: 202, what: "给小林检索中国人群月影三期临床疗效数据" },
      { id: 203, what: "小林要：星海与月影疗效数据分布（直接对照数据）" },
    ];
    const pts = [
      "我（主人自己） 发来文件：星海单臂vs月影中国人群_疗效数据分布12.7.xlsx",
      "我（主人自己）：打扰了师姐，这里是疗效数据分布的表格，有遗漏我再改",
    ];
    assert.equal(noteSentFiles(pts, "微信·小林", todos, at), 1);
    assert.equal(sentDoneFor(203)?.name, "星海单臂vs月影中国人群_疗效数据分布12.7.xlsx");
    assert.equal(sentDoneFor(201), undefined, "疗效分布表绝不能挂到非锚定MAIC待办上");
    assert.equal(sentDoneFor(202), undefined, "疗效分布表绝不能挂到三期临床检索待办上");

    resetSentDoneForTest();
    assert.equal(noteSentFiles(pts, "微信·小林", todos.slice(0, 2), at), 0);
    assert.equal(sentDoneFor(201), undefined);
    assert.equal(sentDoneFor(202), undefined);

    assert.equal(
      noteSentFiles(pts, "微信·小林", todos, at, { excludeNames: ["星海单臂vs月影中国人群_疗效数据分布12.7.xlsx"] }),
      0,
    );

    assert.equal(
      noteSentFiles(["我（主人自己） 发来文件：非锚定MAIC疗效结果_星海vs月影.xlsx"], "微信·小林", todos, at),
      1,
    );
    assert.equal(sentDoneFor(201)?.name, "非锚定MAIC疗效结果_星海vs月影.xlsx");
    assert.equal(sentFor("下课后把MAIC分析代码和数据发给小林", "微信·小林", ["代码和数据.zip"]), "代码和数据.zip");

    const brief = sentDoneBrief(todos[0].what, sentDoneFor(201)!);
    assert.match(brief, /必须直接点出这条待办的具体事项名/);
  } finally {
    _setProofFile(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test("📤 防跨课串账与历史已读取文件行解析：兼容冒号/（已读取…）尾注，不凭「卫生/PPT」串挂到别课，不把无关 .docx 挂到 PPT 待办", () => {
  assert.deepEqual(
    ownSentFiles([
      "我（主人自己）：发来文件：第一部分_封面分工及1-3部分_测试.pptx（已读取，内容：=== 第 1 页 ===）",
    ]),
    ["第一部分_封面分工及1-3部分_测试.pptx"],
  );

  resetSentDoneForTest();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-sent-course-"));
  _setProofFile(path.join(dir, "proofs.jsonl"));
  try {
    const at = Date.parse("2026-12-29T18:00:00+08:00");
    const todos = [
      { id: 301, what: "12.29卫生法规政策18组汇报：本人负责第二章上台，PPT补组员信息" },
      { id: 302, what: "卫生评估方法1班小组：完成第一部分PPT并发送群里" },
      { id: 303, what: "卫生评估方法 1 班汇报：基于新模板完成 PPT 第 1-3 部分及封面制作" },
    ];
    assert.equal(
      noteSentFiles(
        ["我（主人自己）：发来文件：星图价格管理_速通学习手册.docx（已读取，内容：...）"],
        "微信群「闲聊群」",
        todos,
        at,
        { crossChat: true },
      ),
      0,
    );
    assert.equal(sentDoneFor(303), undefined);

    assert.equal(
      sentFor(todos[0].what, "微信群「卫生评估方法PPT」", ["第一部分_封面分工及1-3部分_测试.pptx"], { crossChat: true }),
      "",
      "不能仅凭泛词「卫生」+「PPT」把评估课文件串到政策课",
    );
    assert.equal(
      sentFor(todos[1].what, "微信群「卫生评估方法PPT」", ["第一部分_封面分工及1-3部分_测试.pptx"], { crossChat: true }),
      "第一部分_封面分工及1-3部分_测试.pptx",
    );
    assert.equal(
      deliverableMismatch("卫生评估方法 1 班汇报：基于新模板完成 PPT 第 1-3 部分及封面制作", "第三部分_7-9部分_队友乙.pptx"),
      true,
      "外层「第三部分」不得覆盖细粒度区间「7-9部分」而误撞第 1-3 部分",
    );
    assert.equal(
      deliverableMismatch("完成卫生评估方法 PPT 第 7-9 部分制作并上传群内", "第三部分_7-9部分_队友乙.pptx"),
      false,
    );
  } finally {
    _setProofFile(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
