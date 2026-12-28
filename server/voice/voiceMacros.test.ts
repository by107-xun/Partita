import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  _setVoiceMacrosFileForTest,
  deleteVoiceMacro,
  executeVoiceMacro,
  listVoiceMacros,
  matchVoiceMacro,
  parseCreateVoiceMacroUtterance,
  toggleVoiceMacro,
  upsertVoiceMacro,
} from "./voiceMacros";

test("🎙️⚡ 自定义口令宏：0ms 精准匹配、口语新建解析、防长句误触、多步串联执行与持久化", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-macros-"));
  _setVoiceMacrosFileForTest(path.join(tmp, "voice-macros.json"));
  try {
    const defaults = listVoiceMacros();
    assert.ok(defaults.length >= 3);
    assert.equal(matchVoiceMacro("帮我开启专注模式")?.id, "macro_focus_study");
    assert.equal(matchVoiceMacro("准备学习吧")?.id, "macro_focus_study");
    assert.equal(matchVoiceMacro("下班放松")?.id, "macro_relax_offwork");

    assert.equal(matchVoiceMacro("专注模式是什么意思呀？"), null);
    assert.equal(matchVoiceMacro("我今天本来准备学习的结果朋友喊我去打球了聊了好久"), null);

    const parsed = parseCreateVoiceMacroUtterance("新建口令宏「深夜观影」：音量调到35，副屏熄屏，打开床头灯，说一句电影时间到");
    assert.ok(parsed);
    assert.equal(parsed.name, "深夜观影");
    assert.equal(parsed.steps.length, 4);

    const created = upsertVoiceMacro(parsed);
    assert.equal(matchVoiceMacro("启动深夜观影")?.id, created.id);

    const trace: string[] = [];
    const runRes = await executeVoiceMacro(created, {
      setVolume: async (v) => { trace.push(`vol:${v}`); return { ok: true, detail: `音量调至 ${v}%` }; },
      setDeskMode: async (m) => { trace.push(`desk:${m}`); return { ok: true, detail: `副屏→${m}` }; },
      smartHomePhrase: async (p) => { trace.push(`home:${p}`); return { ok: true, detail: `家居→${p}` }; },
      petSay: (t) => { trace.push(`say:${t}`); },
    });
    assert.equal(runRes.ok, true);
    assert.deepEqual(trace, ["vol:35", "desk:off", "home:打开床头灯", "say:电影时间到"]);
    assert.equal(runRes.spokenReply, "电影时间到");
    assert.equal(runRes.macro.runCount, 1);

    toggleVoiceMacro(created.id, false);
    assert.equal(matchVoiceMacro("深夜观影"), null);
    assert.equal(deleteVoiceMacro(created.id), true);
  } finally {
    _setVoiceMacrosFileForTest(null);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
