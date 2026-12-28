import assert from "node:assert/strict";
import { test } from "node:test";
import type { OngoingView } from "../../../shared/behavior/BehaviorTypes";
import { OngoingProvider, type OngoingSource } from "./OngoingProvider";

function goal(
  id: string,
  kind: OngoingView["kind"],
  updatedAt: number,
  status: OngoingView["status"] = "active",
): OngoingView {
  return {
    id,
    kind,
    label: id,
    status,
    startedAt: updatedAt - 10,
    updatedAt,
  };
}

function candidate(key: string, source: OngoingSource, value: OngoingView) {
  return { key, source, ongoing: value };
}

test("goal providers are isolated by conversation scope", () => {
  const provider = new OngoingProvider();
  provider.upsert("conversation-a", candidate("focus-a", "conversation", goal("focus-a", "conversation", 100)));
  provider.upsert("conversation-b", candidate("focus-b", "conversation", goal("focus-b", "conversation", 200)));

  assert.equal(provider.current("conversation-a")?.id, "focus-a");
  assert.equal(provider.current("conversation-b")?.id, "focus-b");
});

test("work outranks conversation, then falls back when removed", () => {
  const provider = new OngoingProvider();
  const scope = "default";
  provider.upsert(scope, candidate("conversation", "conversation", goal("conversation", "conversation", 200)));
  provider.upsert(scope, candidate("work", "work_task", goal("work", "work_task", 100)));

  assert.equal(provider.current(scope)?.id, "work");
  provider.remove(scope, "work");
  assert.equal(provider.current(scope)?.id, "conversation");
  provider.remove(scope, "conversation");
  assert.equal(provider.current(scope), undefined, "都撤了就该是没有，别留个幽灵");
});

test("newest active goal wins within a source and non-current goals are ignored", () => {
  const provider = new OngoingProvider();
  const scope = "default";
  provider.upsert(scope, candidate("older", "work_task", goal("older", "work_task", 100)));
  provider.upsert(scope, candidate("waiting", "work_task", goal("waiting", "work_task", 300, "waiting")));
  provider.upsert(scope, candidate("newer", "work_task", goal("newer", "work_task", 200)));
  provider.upsert(scope, candidate("done", "work_task", goal("done", "work_task", 400, "completed")));

  assert.equal(provider.current(scope, "work_task")?.id, "newer");
});

test("replaceSource changes one provider without disturbing the others", () => {
  const provider = new OngoingProvider();
  const scope = "default";
  provider.upsert(scope, candidate("conversation", "conversation", goal("conversation", "conversation", 100)));
  provider.upsert(scope, candidate("old-work", "work_task", goal("old-work", "work_task", 200)));
  provider.replaceSource(scope, "work_task", [
    candidate("new-work", "work_task", goal("new-work", "work_task", 300)),
  ]);

  assert.equal(provider.current(scope)?.id, "new-work");
  provider.replaceSource(scope, "work_task", []);
  assert.equal(provider.current(scope)?.id, "conversation", "★ 旁观者那一路一根汗毛都不该动");
  assert.throws(() => provider.replaceSource(scope, "work_task", [
    candidate("wrong", "conversation", goal("wrong", "conversation", 400)),
  ]), /does not belong/);
  assert.equal(provider.current(scope)?.id, "conversation");
});
