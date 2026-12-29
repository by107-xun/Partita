import test from "node:test";
import assert from "node:assert/strict";
import { makeCompanion } from "../src/j4/companion.js";
import { poseRig, transform } from "../src/j4/rig/skeleton.js";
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
  // A gesture waits for the current weight shift, even if the gap has elapsed.
  for (const expected of ["scarf", "distance"]) {
    let f;
    for (let i = 0; i < 8 * 30; i++) {
      f = run(c, {}, 1);
      if (f.gesture) break;
    }
    assert.equal(f.gesture, expected);
    assert.equal(f.idleBeat, "");
    assert.ok(Math.abs(f.values[0]) < 1);
    assert.equal(run(c, {}, 310).gesture, "");
    assert.equal(run(c, {}, 870).gesture, "");
  }
});

test("full-size idle reads at desktop scale while both boots stay planted", () => {
  const sample = (input) => {
    const c = makeCompanion(() => .5);
    const points = { head: [], hip: [], wristL: [], wristR: [] };
    for (let i = 0; i <= 27 * 30; i++) {
      const f = c.advance(1 / 30, input);
      const { bones, landmarks } = poseRig(f.values, f.trace);
      for (const [key, xs] of Object.entries(points)) xs.push(landmarks[key][0]);
      for (const side of ["L", "R"]) {
        const ankle = landmarks["ankle" + side];
        const current = transform(bones["shin" + side], ankle);
        assert.ok(current.every((v, j) => Math.abs(v - ankle[j]) < .001));
      }
      assert.equal(f.gesture, "");
    }
    const range = (xs) => (Math.max(...xs) - Math.min(...xs)) * (580 - 54 - 120) / 1520;
    return Object.fromEntries(Object.entries(points).map(([k, xs]) => [k, range(xs)]));
  };
  const quiet = sample({ simplify: true }), full = sample({});
  for (const key of Object.keys(full)) {
    assert.ok(full[key] >= 8 && full[key] < 16, key);
    assert.ok(full[key] > 1.75 * quiet[key], key);
  }
});

test("loose arm settles before a hand drawing or spoken reply takes over", () => {
  for (const action of ["scarf", "reply"]) {
    const c = makeCompanion(() => .5);
    let swing = 0;
    for (let i = 0; i < 8 * 30 && swing <= .5; i++) {
      swing = Math.abs(run(c, {}, 1).trace.restSwing);
    }
    assert.ok(swing > .5);
    if (action === "scarf") assert.ok(c.playAction(action));
    const frame = run(c, action === "reply" ? { speaking: true } : {}, 60);
    assert.ok(Math.abs(frame.trace.restSwing) < .01);
    if (action === "scarf") assert.notEqual(activePose(frame.values), -1);
    else assert.equal(frame.phase, "reply");
  }
});

function seeded(seed) {
  return () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
}

test("both idle repertoires vary order, avoid recent repeats and settle between poses", () => {
  const c = makeCompanion(seeded(42));
  const idle = [], actions = [];
  let last, gap = 0;
  function record(history, id) {
    assert.ok(!history.slice(-3).includes(id), id);
    history.push(id);
  }
  for (let i = 0; i < 30 * 600; i++) {
    const f = c.advance(1 / 30, {});
    if (f.idleBeat && f.idleBeat !== last?.idleBeat) record(idle, f.idleBeat);
    if (f.gesture && !last?.gesture) {
      record(actions, f.gesture);
      assert.ok(gap >= 899 && gap <= 65 * 30);
      assert.equal(last?.idleBeat, "");
      gap = 0;
    }
    if (!f.gesture) gap++;
    if (last) {
      assert.ok(Math.abs(last.values[0] - f.values[0]) < 1, "abrupt head turn");
      assert.ok(Math.abs(last.values[14] - f.values[14]) < .06, "abrupt change of support");
    }
    last = f;
  }
  assert.equal(new Set(actions.slice(0, 8)).size, 8);
  assert.equal(new Set(idle.slice(0, 8)).size, 8);
  assert.notDeepEqual(idle.slice(0, 8), idle.slice(8, 16));
});

test("a conversation cancels the old glance and returns to a short pause", () => {
  const c = makeCompanion(seeded(42));
  const before = run(c, {}, 65);
  assert.ok(before.idleBeat);
  assert.equal(run(c, { recording: true }, 24).idleBeat, "");
  assert.equal(run(c, { thinking: true }, 22).phase, "think");
  assert.equal(run(c, { speaking: true }, 30).phase, "reply");
  const pause = run(c, {}, 18);
  assert.equal(pause.phase, "rest");
  assert.equal(pause.idleBeat, "");
  const resumed = run(c, {}, 48);
  assert.ok(resumed.idleBeat);
  assert.notEqual(resumed.idleBeat, before.idleBeat);
});

test("conversation styles vary across turns without restarting at each audio packet", () => {
  const c = makeCompanion(seeded(140));
  const seen = { listen: [], think: [], reply: [] };
  for (let round = 0; round < 10; round++) {
    for (const input of [{ recording: true }, { thinking: true }, { speaking: true, mouth: .46 }]) {
      const start = run(c, input, 3);
      const end = run(c, input, 84);
      assert.equal(start.style, end.style);
      seen[end.phase].push(end.style);
    }
    run(c, {}, 44);
  }
  for (const seq of Object.values(seen)) {
    assert.equal(new Set(seq.slice(0, 4)).size, 4);
    assert.notEqual(seq[3], seq[4]);
  }
  assert.ok(Object.values(seen).some(seq => seq.slice(0,4).join() !== seq.slice(4,8).join()));
});

test("reply waits for voice, keeps the mouth independent and follows actual pauses", () => {
  const c = makeCompanion(seeded(87));
  const waiting = run(c, { speaking: true }, 104);
  assert.equal(waiting.cue, "");
  assert.equal(waiting.values[3], 0);
  const voiced = run(c, { speaking: true, mouth: .82, cadence: .35 }, 8);
  assert.ok(voiced.cue);
  assert.ok(voiced.values[3] > .41);
  const pause = run(c, { speaking: true }, 6);
  assert.equal(pause.phase, "reply");
  assert.ok(pause.values[3] < .002);
  assert.equal(run(c, { recording: true }, 1).phase, "listen");
});

test("a mid-cut interruption never holds two hands or reverses a visible tuck immediately", () => {
  for (const fps of [24, 30, 60]) {
    for (const seconds of [1.88, 1.96, 2, 2.04, 2.08, 3.5, 5.28, 5.35]) {
      const c = makeCompanion(seeded(37));
      c.advance(0, {});
      assert.ok(c.playAction("ear"));
      let f;
      for (let i = 0; i < Math.round(seconds * fps); i++) f = c.advance(1 / fps, {});
      const start = exposure(f.values[23]), levels = [];
      let longest = 0, overlap = 0;
      for (let i = 0; i < 1.6 * fps; i++) {
        const next = c.advance(1 / fps, { recording: true });
        assert.equal(next.phase, "listen");
        if (!i) assert.ok(next.values[2] - f.values[2] < .13);
        const value = exposure(next.values[23]);
        levels.push(value);
        overlap = value > .43 && value < .55 ? overlap + 1 : 0;
        longest = Math.max(longest, overlap);
        f = next;
      }
      if (seconds < 2.5 && start >= .48) {
        assert.ok(levels.filter(x => x > .94).length >= .16 * fps);
      } else assert.ok(Math.max(...levels) <= start + 1e-6);
      assert.ok(longest / fps <= .13);
      assert.equal(levels.at(-1), 0);
    }
  }
});

test("turn-taking keeps gaze and body continuous even from a deep idle turn", () => {
  const c = makeCompanion(seeded(42));
  let prev = run(c, {}, 68);
  for (const state of [{ recording:true }, { thinking:true }, { speaking:true, mouth:.55 },
    { interrupted:true, listening:true }, { thinking:true }, { speaking:true, mouth:.4 }, {}]) {
    for (let i = 0; i < 68; i++) {
      const f = run(c, state, 1);
      assert.ok(Math.abs(f.values[0] - prev.values[0]) < 1.6);
      assert.ok(Math.abs(f.values[14] - prev.values[14]) < .045);
      assert.ok(Math.abs(f.values[11] - prev.values[11]) < .055);
      prev = f;
    }
  }
});
