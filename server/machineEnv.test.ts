import assert from "node:assert/strict";
import { test } from "node:test";
import path from "node:path";
import { machineLines, parseMachineProbe } from "./machineEnv";
import { shortcutPathFor } from "./outShortcut";
import { buildDshBrief } from "./dshBrief";

const PROBE = `#< CLIXML 进度噪音
{"ps":"5.1.1","os":"Windows 11","osVer":"10.0.1","ansiCp":936,"desktop":"C:\\\\Users\\\\someone\\\\Desktop","documents":"D:\\\\Docs",`
  + `"cmds":{"git":"C:\\\\Git\\\\git.exe","python":"C:\\\\Users\\\\someone\\\\AppData\\\\Local\\\\Microsoft\\\\WindowsApps\\\\python.exe","winget":"C:\\\\Users\\\\someone\\\\AppData\\\\Local\\\\Microsoft\\\\WindowsApps\\\\winget.exe"},`
  + `"com":"Word.Application"}`;

test("🖥 这台电脑：认得出探测结果（前面有噪音、COM 只有一个时不是数组）", () => {
  const e = parseMachineProbe(PROBE, Date.parse("2026-10-18T00:00:00Z"));
  assert.ok(e);
  assert.equal(e.ps, "5.1.1");
  assert.equal(e.documents, "D:\\Docs");
  assert.deepEqual(e.com, ["Word.Application"]);
  assert.equal(parseMachineProbe("报错了"), null);
});

test("🖥 给 dsh 的几行：PowerShell 5.1 + GBK 要提醒；商店里的 python 占位不算有，winget 算有", () => {
  const lines = machineLines(parseMachineProbe(PROBE)).join("\n");
  assert.match(lines, /实际跑的是 \*\*Windows PowerShell 5\.1\.1\*\*/);
  assert.match(lines, /GBK（936）/);
  assert.match(lines, /文档在 `D:\\Docs`/);
  assert.match(lines, /现成的命令：`git`、`winget`/);
  assert.match(lines, /没有的：.*`python`.*微软商店的占位/);
  assert.match(lines, /Microsoft Office（Word）/);
  assert.deepEqual(machineLines(null), []);
});

test("🖥 规矩里：查到了就写查到的，没查到就退回通用说法", () => {
  const base = { offLimits: [], backupDir: "D:\\备份" };
  assert.match(buildDshBrief({ ...base, machine: ["- 系统：编的"] }), /装好以后查过一遍[\s\S]*- 系统：编的/);
  assert.match(buildDshBrief(base), /先用 `\$PSVersionTable\.PSVersion` 看一眼/);
});

test("🔗 桌面快捷方式叫文件夹的名字；被占了就加 (2)，不覆盖别人的", () => {
  const desk = "C:\\Users\\someone\\Desktop";
  assert.equal(shortcutPathFor("D:\\桌宠做的", desk, () => false), path.join(desk, "桌宠做的.lnk"));
  const taken = new Set([path.join(desk, "桌宠做的.lnk")]);
  assert.equal(shortcutPathFor("D:\\桌宠做的\\", desk, (p) => taken.has(p)), path.join(desk, "桌宠做的 (2).lnk"));
});
