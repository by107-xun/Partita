import test from "node:test";
import assert from "node:assert/strict";
import { makeCompanion } from "../src/j4/companion.js";
import { activePose, exposure } from "../src/j4/rig/poseCut.js";

function run(c, input, frames) {
  let f;
  for (let i = 0; i < frames; i++) {
    f = c.advance(1 / 30, input);
    assert.ok(f.values.every(Number.isFinite));
  }
  return f;
}

test("listen → think → short TTS delay → answer without a second nod between words", () => {
  const c = makeCompanion();
  assert.equal(run(c, { listening: true }, 9).phase, "listen");
  assert.equal(run(c, { thinking: true, listening: true }, 6).phase, "think");
  assert.equal(run(c, { thinking: true }, 9).phase, "think");
  assert.equal(run(c, {}, 8).phase, "think");
  const speech = run(c, { speaking: true, mouth: .7 }, 29);
  assert.equal(speech.phase, "reply");
  assert.ok(speech.values[3] > .3);
  assert.equal(run(c, {}, 6).phase, "reply");
  assert.ok(run(c, { mouth: .4 }, 1).age > speech.age);
  assert.equal(run(c, {}, 10).phase, "rest");
});

test("recording, interruption and mute release the mouth", () => {
  const c = makeCompanion();
  const talking = { speaking: true, mouth: .8 };
  run(c, talking, 30);
  const listen = run(c, { ...talking, recording: true }, 5);
  assert.equal(listen.phase, "listen");
  assert.ok(listen.values[3] < .002);
  run(c, talking, 8);
  assert.equal(run(c, { interrupted: true, listening: true }, 1).phase, "listen");
  const muted = run(c, { ...talking, muted: true }, 6);
  assert.equal(muted.phase, "rest");
  assert.ok(muted.values[3] < .002);
});

test("all painted poses withdraw smoothly on speech and cannot stack", () => {
  for (const name of ["scarf", "glasses", "warm", "ear", "cuff"]) {
    const c = makeCompanion();
    run(c, {}, 1);
    assert.equal(c.playAction(name), true);
    assert.equal(c.playAction("scarf"), false);
    const pose = run(c, {}, 96);
    const index = activePose(pose.values);
    assert.notEqual(index, -1, name);
    assert.ok(exposure(run(c, { listening: true }, 1).values[index]) > .90);
    assert.equal(activePose(run(c, { listening: true }, 44).values), -1);
    assert.equal(c.playAction(name), false);
  }
});

test("idle actions wait for quiet time and never replay on waking", () => {
  const c = makeCompanion(() => 0);
  assert.equal(run(c, { simplify: true }, 1200).gesture, "");
  assert.equal(run(c, { working: true }, 1200).gesture, "");
  assert.equal(run(c, {}, 890).gesture, "");
  assert.equal(run(c, {}, 20).gesture, "scarf");
  assert.equal(run(c, {}, 310).gesture, "");
  assert.equal(run(c, {}, 900).gesture, "distance");
});
