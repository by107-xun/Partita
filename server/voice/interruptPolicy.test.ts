import test from "node:test";
import assert from "node:assert/strict";
import {
  matchesInterruptStopWord,
  resolveInterruptReaction,
  shouldAllowMidSentenceInterject,
} from "./interruptPolicy";
import { parseVoiceControlIntent } from "../voiceSettings";

test("resolveInterruptReaction adapts to lively / gentle / minimal styles", () => {
  const lively = resolveInterruptReaction({ style: "lively", isQuietContext: false, rng: () => 0 });
  assert.equal(lively.emotion, "surprised");
  assert.equal(lively.suppressBubble, false);
  assert.ok(lively.bubbleText && lively.bubbleText.length > 0);

  const gentle = resolveInterruptReaction({ style: "gentle", isQuietContext: false, rng: () => 0 });
  assert.equal(gentle.emotion, "curious");
  assert.equal(gentle.suppressBubble, false);
  assert.ok(gentle.intensity < lively.intensity);
  assert.ok(gentle.bubbleText && gentle.bubbleText.length > 0);

  const minimal = resolveInterruptReaction({ style: "minimal", isQuietContext: false });
  assert.equal(minimal.emotion, "neutral");
  assert.equal(minimal.suppressBubble, true);
  assert.equal(minimal.bubbleText, null);
});

test("resolveInterruptReaction suppresses bubble & surprise jolt in quiet_office or explicit PTT", () => {
  const office = resolveInterruptReaction({ style: "lively", isQuietContext: true, rng: () => 0 });
  assert.equal(office.style, "minimal");
  assert.equal(office.emotion, "neutral");
  assert.equal(office.bubbleText, null);
  assert.equal(office.suppressBubble, true);

  const ptt = resolveInterruptReaction({ style: "lively", isQuietContext: false, explicit: true });
  assert.equal(ptt.bubbleText, null);
  assert.equal(ptt.suppressBubble, true);
});

test("matchesInterruptStopWord matches default and custom stop words", () => {
  assert.equal(matchesInterruptStopWord("等等别说了"), true);
  assert.equal(matchesInterruptStopWord("那啥我觉得"), false);
  assert.equal(matchesInterruptStopWord("先暂停一下吧", ["先暂停"]), true);
});

test("shouldAllowMidSentenceInterject guards quiet_office and non-group social contexts", () => {
  assert.equal(
    shouldAllowMidSentenceInterject({ ambientMode: "quiet_office", isQuietContext: true, othersPresent: false, groupMode: false }),
    false,
  );
  assert.equal(
    shouldAllowMidSentenceInterject({ ambientMode: "social", isQuietContext: false, othersPresent: true, groupMode: false }),
    false,
  );
  assert.equal(
    shouldAllowMidSentenceInterject({ ambientMode: "solo", isQuietContext: false, othersPresent: false, groupMode: false }),
    true,
  );
  assert.equal(
    shouldAllowMidSentenceInterject({ ambientMode: "social", isQuietContext: false, othersPresent: true, groupMode: true }),
    true,
  );
});

test("parseVoiceControlIntent recognizes interrupt feedback style voice commands", () => {
  const m = parseVoiceControlIntent("打断时安静让话");
  assert.equal(m?.kind, "interrupt_style");
  if (m?.kind === "interrupt_style") assert.equal(m.style, "minimal");

  const l = parseVoiceControlIntent("打断你的时候活泼点");
  assert.equal(l?.kind, "interrupt_style");
  if (l?.kind === "interrupt_style") assert.equal(l.style, "lively");

  const g = parseVoiceControlIntent("打断时温柔点");
  assert.equal(g?.kind, "interrupt_style");
  if (g?.kind === "interrupt_style") assert.equal(g.style, "gentle");
});
