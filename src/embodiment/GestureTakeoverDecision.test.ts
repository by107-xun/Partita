import assert from "node:assert/strict";
import { test } from "node:test";
import { decideGestureTakeover } from "./GestureTakeoverDecision";

test("routine empty gesture updates never interrupt the action that is still playing", () => {
  assert.deepEqual(
    decideGestureTakeover({ effectiveMode: "legacy", writer: "legacy", downgradeCause: "no_command" }),
    { kind: "idle_tick" },
  );
  assert.deepEqual(
    decideGestureTakeover({ effectiveMode: "legacy", writer: "legacy", downgradeCause: "unsupported" }),
    { kind: "idle_tick" },
  );
  assert.deepEqual(
    decideGestureTakeover({ effectiveMode: "active", writer: "none" }),
    { kind: "idle_tick" },
  );
});

test("a real handoff to the legacy writer still takes the body back immediately", () => {
  assert.deepEqual(
    decideGestureTakeover({ effectiveMode: "legacy", writer: "legacy" }),
    { kind: "handoff", reason: "gate_closed" },
  );
  assert.deepEqual(
    decideGestureTakeover({ effectiveMode: "legacy", writer: "legacy", downgradeCause: "adapter_failure" }),
    { kind: "handoff", reason: "gate_closed" },
  );
  assert.deepEqual(
    decideGestureTakeover({ effectiveMode: "legacy", writer: "legacy", downgradeCause: "parameter_ownership" }),
    { kind: "handoff", reason: "gate_closed" },
  );
  assert.deepEqual(
    decideGestureTakeover({ effectiveMode: "active", writer: "legacy", command: { commandId: "c" } }),
    { kind: "handoff", reason: "writer_not_runtime" },
  );
});

test("shadow observes and an active runtime command dispatches", () => {
  assert.deepEqual(
    decideGestureTakeover({ effectiveMode: "shadow", writer: "legacy", command: { commandId: "c" } }),
    { kind: "shadow" },
  );
  assert.deepEqual(
    decideGestureTakeover({ effectiveMode: "active", writer: "runtime", command: { commandId: "c" } }),
    { kind: "dispatch" },
  );
});
