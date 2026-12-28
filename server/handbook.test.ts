import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Fact } from "./factLedger";
import { DEFAULT_RULES, readRules, renderHandbook, saveRules } from "./handbook";

function tmpFile(): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "hb-")), "handbook.md");
}
const EMPTY = { builtin: [], hands: [], lore: [], facts: [] as Fact[] };
const fact = (p: Partial<Fact> = {}): Fact =>
  ({ kind: "file_write", what: "桌面 8.30.md", ok: true, at: Date.now(), ...p });

test("没写过规矩时给一份能直接用的底子", () => {
  assert.equal(readRules(tmpFile()), DEFAULT_RULES);
});

test("★ 默认规矩里得有那条最要紧的", () => {
  assert.match(DEFAULT_RULES, /绝不许把「?"?我打算做"?」?说成/u, "「打算做」说成「做完了」是这一路最贵的病");
});

test("主人写了就用他的，写空了退回默认", () => {
  const f = tmpFile();
  saveRules("- 只在 E 盘干活", f);
  assert.equal(readRules(f), "- 只在 E 盘干活");
  saveRules("   ", f);
  assert.equal(readRules(f), DEFAULT_RULES, "写空了不该变成一份空规矩");
});

test("★ 改规矩要留备份 —— 这仓栽过一次：直接写把主人调好的东西写没了", () => {
  const f = tmpFile();
  saveRules("第一版", f);
  saveRules("第二版", f);
  assert.equal(fs.readFileSync(`${f}.bak`, "utf8"), "第一版");
});

test("★ 做过的事要进总纲 —— 这是它和 PROJECT.md 的关键差别（那份是死的）", () => {
  const md = renderHandbook({ ...EMPTY, facts: [fact()] });
  assert.match(md, /我最近实际做过什么/);
  assert.match(md, /8\.30\.md/);
});

test("★ 一件都没做过时，那段【更要出】，而且要把话说死", () => {
  const md = renderHandbook(EMPTY);
  assert.match(md, /什么都还没做/);
  assert.match(md, /一件事都没办过/, "空着不写，它就会顺口编一件");
});

test("★ 要写明这一段是代码记的，不是它说的", () => {
  const md = renderHandbook({ ...EMPTY, facts: [fact()] });
  assert.match(md, /代码记的/);
  assert.match(md, /这张单子上没有的事，就是我没做过/);
});

test("没办成的要标出来，不能混进「做过的」里", () => {
  const md = renderHandbook({ ...EMPTY, facts: [fact({ kind: "work_failed", what: "装 Hermes", ok: false })] });
  assert.match(md, /（没成）/);
});

test("做过的事太多时只留最近的，别把提示词撑爆", () => {
  const facts = Array.from({ length: 40 }, (_, i) => fact({ what: `第${i}件` }));
  const md = renderHandbook({ ...EMPTY, facts });
  assert.equal(md.includes("第0件"), false);
  assert.equal(md.includes("第39件"), true);
});

test("★ 空的段整段不出现 —— 摆一堆「暂无」只会撑大提示词还变成噪声", () => {
  const md = renderHandbook(EMPTY);
  assert.equal(md.includes("## 我会什么"), false);
  assert.equal(md.includes("## 撞出来的经验"), false);
  assert.equal(md.includes("## 这次在哪儿干活"), false);
});

test("有内容的段才出现", () => {
  const md = renderHandbook({
    ...EMPTY, builtin: ["建文件", "读文件"], hands: ["Claude Code"],
    lore: ["装 docx 得跑命令打包，光写文件不成"], cwd: "E:\\活儿",
  });
  assert.match(md, /我自己就会.*建文件/);
  assert.match(md, /Claude Code/);
  assert.match(md, /docx/);
  assert.match(md, /E:\\活儿/);
});

test("经验太多也要截", () => {
  const lore = Array.from({ length: 30 }, (_, i) => `经验${i}`);
  const md = renderHandbook({ ...EMPTY, lore });
  assert.equal(md.includes("经验29"), false);
});

test("★ 总纲里绝不能出现机密 —— 它会被送进别的进程", () => {
  const md = renderHandbook({
    ...EMPTY,
    facts: [fact({ what: "搜了 天气（3 条）", kind: "search" })],
    lore: ["用某某工具要先配置"],
  });
  assert.doesNotMatch(md, /sk-[A-Za-z0-9]/, "不许带 key");
  assert.doesNotMatch(md, /API_KEY|api_key/i);
});
