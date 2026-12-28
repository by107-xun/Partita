import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BodyWriterLeaseTable,
  afterglowWeight,
  assessBodyTargetWrite,
  composeBodyScalar,
  evaluateBodyContribution,
  temporalPolicy,
  type BodyScalarContribution,
} from "../../../shared/embodiment/BodyComposition";

function contribution(
  contributionId: string,
  patch: Partial<BodyScalarContribution> = {},
): BodyScalarContribution {
  return {
    contributionId,
    modelId: "avatar.vrm",
    channel: "posture",
    layer: "event_gesture",
    writerId: "body_runtime",
    value: 10,
    priority: 50,
    policy: "additive",
    enteredAt: 1_000,
    temporal: temporalPolicy(),
    releasePolicy: { mode: "fade_to_latest_baseline", fadeOutMs: 200 },
    afterglowPolicy: { mode: "none" },
    ...patch,
  };
}

test("gesture release fades only its own contribution into the latest baseline", () => {
  const gesture = contribution("wave", { releaseRequestedAt: 1_500 });

  assert.equal(composeBodyScalar(3, [gesture], 1_500).value, 13);
  assert.equal(composeBodyScalar(7, [gesture], 1_600).value, 12);
  assert.deepEqual(composeBodyScalar(9, [gesture], 1_700), {
    value: 9,
    writerId: "body_composer",
    appliedContributionIds: [],
    suppressedContributionIds: [],
  });
});

test("minimum hold delays release without freezing the baseline", () => {
  const accent = contribution("accent", {
    enteredAt: 1_000,
    releaseRequestedAt: 1_100,
    temporal: temporalPolicy({ minimumHoldMs: 500, fadeOutMs: 500 }),
    releasePolicy: { mode: "fade_to_latest_baseline" },
  });

  assert.equal(evaluateBodyContribution(accent, 1_400).phase, "held");
  assert.equal(composeBodyScalar(2, [accent], 1_400).value, 12);
  assert.equal(composeBodyScalar(6, [accent], 1_750).value, 11);
});

test("exclusive contribution suppresses lower layers but still crossfades from the latest baseline", () => {
  const activity = contribution("activity", {
    layer: "activity_modifier",
    policy: "additive",
    value: 2,
  });
  const gesture = contribution("gesture", {
    policy: "exclusive",
    value: 20,
    temporal: temporalPolicy({ fadeInMs: 200 }),
  });
  const result = composeBodyScalar(4, [activity, gesture], 1_100);

  assert.equal(result.value, 12);
  assert.deepEqual(result.appliedContributionIds, ["gesture"]);
  assert.deepEqual(result.suppressedContributionIds, ["activity"]);
});

test("release blend and semantic afterglow remain independent", () => {
  const released = contribution("smile", {
    releaseRequestedAt: 1_500,
    releasePolicy: { mode: "immediate" },
    afterglowPolicy: { mode: "decay", durationMs: 1_000 },
  });

  assert.equal(evaluateBodyContribution(released, 1_600).active, false);
  assert.equal(afterglowWeight(released.afterglowPolicy, 1_500, 1_600), 0.9);
});

test("one model channel admits only one real writer and release is idempotent", () => {
  const leases = new BodyWriterLeaseTable();
  const runtime = { modelId: "a.vrm", channel: "gesture", writerId: "runtime", leaseToken: "a:1" };

  assert.equal(leases.acquire(runtime), true);
  assert.equal(leases.acquire(runtime), true);
  assert.equal(leases.acquire({ ...runtime, writerId: "legacy", leaseToken: "a:legacy" }), false);
  assert.equal(leases.release("a:1"), true);
  assert.equal(leases.release("a:1"), false);
  assert.equal(leases.acquire({ ...runtime, writerId: "legacy", leaseToken: "a:legacy" }), true);
});

test("model cleanup cannot leak a writer into the next model", () => {
  const leases = new BodyWriterLeaseTable();
  leases.acquire({ modelId: "a.vrm", channel: "gesture", writerId: "runtime", leaseToken: "a:1" });
  leases.acquire({ modelId: "b.vrm", channel: "gesture", writerId: "legacy", leaseToken: "b:1" });

  assert.equal(leases.clearModel("a.vrm"), 1);
  assert.deepEqual(leases.snapshot(), [{ modelId: "b.vrm", channel: "gesture", writerId: "legacy", leaseToken: "b:1" }]);
  assert.equal(leases.release("a:1"), false);
});

test("unknown targets and channels without ownership remain protected", () => {
  assert.deepEqual(assessBodyTargetWrite({ targetId: "customBone", known: false, allowedChannels: ["gesture"] }, "gesture"), {
    allowed: false,
    reason: "unknown body target is protected",
  });
  assert.equal(assessBodyTargetWrite({ targetId: "head", known: true, allowedChannels: ["gaze"] }, "gesture").allowed, false);
  assert.equal(assessBodyTargetWrite({ targetId: "head", known: true, allowedChannels: ["gaze"] }, "gaze").allowed, true);
});
