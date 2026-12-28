import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  _setMultiPersonaStoreForTest,
  buildFallbackMultiPersonaScript,
  buildStageLineRichBubble,
  deleteMultiPersonaScript,
  generateMultiPersonaScript,
  listMultiPersonaScripts,
  playMultiPersonaScript,
  stopMultiPersonaPlayback,
} from "./multiPersonaStage";

test("🎭 多角色同屏互动剧本：离线剧本生成、落盘、桌面富气泡演出与删除闭环", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-mp-"));
  _setMultiPersonaStoreForTest(path.join(tmp, "scripts.json"));
  try {
    const fb = buildFallbackMultiPersonaScript(
      [
        { id: "p1", name: "星野", side: "left" },
        { id: "p2", name: "青岚", side: "right" },
      ],
      "学习监督双簧",
      "写完实验报告",
      1_700_000_000_000,
    );
    assert.equal(fb.lines.length, 4);
    assert.equal(fb.cast[0].name, "星野");
    assert.equal(fb.cast[1].name, "青岚");

    const bubble0 = buildStageLineRichBubble(fb, 0);
    assert.match(bubble0.badge ?? "", /同屏剧场.*星野/);

    const gen = await generateMultiPersonaScript({ scene: "cafe", topic: "下午喝点啥", useLlm: false });
    assert.ok(gen.id.startsWith("mp_"));
    assert.equal(listMultiPersonaScripts().length, 1);

    const emitted: string[] = [];
    const play = playMultiPersonaScript(gen.id, (p) => { emitted.push(p.text); });
    assert.equal(play.started, true);
    assert.equal(emitted.length, 1, "启动演出应立即播出第一句台词");
    stopMultiPersonaPlayback();

    assert.equal(deleteMultiPersonaScript(gen.id), true);
    assert.equal(listMultiPersonaScripts().length, 0);
  } finally {
    _setMultiPersonaStoreForTest(null);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
