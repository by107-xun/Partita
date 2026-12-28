import assert from "node:assert/strict";
import { test } from "node:test";
import { OFF_LIMITS, buildDshBrief, turnPrompt } from "./dshBrief";

const brief = (over: Partial<Parameters<typeof buildDshBrief>[0]> = {}) =>
  buildDshBrief({
    offLimits: [],
    backupDir: "C:\\Users\\me\\Documents\\partita-备份",
    ...over,
  });

test("★★ 完成判据必须在 —— dsh 自己有「零工具调用就算办完了」那个洞", () => {
  const t = brief();
  assert.match(t, /断言，不是一种感觉/);
  assert.match(t, /跟「办完了」不矛盾/, "codex 那句「merely consistent with completion」要留着");
  assert.match(t, /接下来我去/, "「最后一句别停在打算上」也要写进去 —— 真机 19:20 就是这么收的场");
});

test("★★★ 硬地板：AgentHub 那几个目录一个都不许少", () => {
  const t = brief();
  for (const p of OFF_LIMITS) assert.ok(t.includes(p), `少了 ${p}`);
  assert.match(t, /先备份/);
  assert.match(t, /不外传/);
  assert.match(t, /System32|系统/);
});

test("★★★ 备份要用【桌宠自己那套】，绝不许就地丢 .bak", () => {
  const t = brief();
  assert.ok(t.includes("C:\\Users\\me\\Documents\\partita-备份"), "得指向桌宠真正在用的那个目录");
  assert.ok(/别在原地留\s*`?\.bak/.test(t), "得明说别就地留 .bak");
  assert.ok(!/先在旁边留一份/.test(t), "老那条教它就地留 .bak 的话必须没了");
  assert.ok(t.includes("别自己建备份目录"), "也不许它自己发明一个备份目录");
});

test("★★ 主人把自动备份关了 → 别偷偷备，覆盖前问一句", () => {
  const t = brief({ backupOff: true });
  assert.ok(t.includes("先问他一句"));
  assert.ok(!t.includes("partita-备份"), "关了就别再指路了");
});

test("★ 调用方还能再加不许碰的地方", () => {
  const t = brief({ offLimits: ["D:\\主人的私人东西"] });
  assert.ok(t.includes("D:\\主人的私人东西"));
  assert.ok(t.includes(OFF_LIMITS[0]), "加了新的，原来的也不能丢");
});

test("★★ 那几条【为了省步数】的老规矩，一条都不许搬过来", () => {
  const t = brief();
  assert.ok(!t.includes("走神"), "「别走神」是给弱循环省步数的，塞给 dsh 有害");
  assert.ok(!/UTF-16|echo\s*>/.test(t), "机器特性让它自己查，手抄的不如现场查的准");
  assert.ok(!t.includes("一步一步来"), "dsh 自带 todo/goal");
});

test("★ 别写成又一份 8.6KB —— 短是这次的目的", () => {
  const t = brief();
  assert.ok(t.length < 3000, `太长了：${t.length} 字（老的那份 8644）`);
  assert.ok(t.length > 400, "也别短到没内容");
});

test("★★★ 共用的 AGENTS.md 里不许有【这一趟在哪儿】—— 会话池会让它互相串", () => {
  assert.ok(!/工作目录：/.test(brief()), "工作目录得跟着每一趟的话走");
});

test("★ 工作目录跟着这一趟的交代走 —— 它得知道自己在哪儿干活", () => {
  const t = turnPrompt("建个 a.txt", "E:\\somewhere");
  assert.ok(t.startsWith("建个 a.txt"), "主人的话在前（见 briefHead）");
  assert.ok(t.includes("E:\\somewhere"));
  assert.equal(turnPrompt("建个 a.txt", ""), "建个 a.txt", "没有地方就别凭空加一行");
});

test("🗃 只是找文件：找到复制过去就算办完，不写总结（主人 2026-11-05）", () => {
  const b = brief();
  assert.match(b, /只是要找文件的活/);
  assert.match(b, /不写总结/);
});

test("📕 主人改过的规矩进 dsh 的说明，排在硬地板后面；没改过不带", () => {
  const on = brief({ ownerRules: "- 文件名都用英文" });
  assert.ok(on.includes("文件名都用英文"));
  assert.ok(on.indexOf("硬地板") < on.indexOf("文件名都用英文"));
  assert.match(on, /主人定的规矩（跟上面的硬地板冲突时，按硬地板）/);
  assert.ok(!brief({}).includes("主人定的规矩"));
  assert.ok(!brief({ ownerRules: "   " }).includes("主人定的规矩"));
});
