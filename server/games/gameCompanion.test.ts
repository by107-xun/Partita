import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  _setGameCompanionConfigFileForTest,
  checkGomokuWin,
  getGameSpectateMode,
  identifyGameFromWindow,
  playGomokuMove,
  resetGomoku,
  setGameSpectateMode,
} from "./gameCompanion";

test("🎮🤝 游戏陪玩引擎：识别多品类游戏、持久化陪玩档位与内置五子棋智能堵棋/胜负判定", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-game-"));
  _setGameCompanionConfigFileForTest(path.join(tmp, "game-companion.json"));
  try {
    assert.equal(identifyGameFromWindow("Balatro.exe", "Balatro")?.id, "balatro");
    assert.equal(identifyGameFromWindow("javaw.exe", "Minecraft 1.21.4")?.coPlayTier, "L2_agent_bridge");
    assert.equal(identifyGameFromWindow("VRChat.exe", "VRChat")?.coPlayTier, "VR_osc");

    setGameSpectateMode("companion");
    assert.equal(getGameSpectateMode(), "companion");

    resetGomoku();
    const m1 = playGomokuMove(4, 4);
    assert.equal(m1.ok, true);
    assert.equal(m1.state.moves, 2, "主人落子后桌宠应立即回一手");
    assert.ok(m1.state.lastPetMove);
    assert.ok(m1.state.petLine.length > 0);

    const dup = playGomokuMove(4, 4);
    assert.equal(dup.ok, false);

    const b = Array.from({ length: 9 }, () => Array<0 | 1 | 2>(9).fill(0));
    for (let i = 0; i < 5; i++) b[2][i] = 1;
    assert.equal(checkGomokuWin(b, 2, 4, 1), true);
  } finally {
    _setGameCompanionConfigFileForTest(null);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
