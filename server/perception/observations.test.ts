import assert from "node:assert/strict";
import { test } from "node:test";
import { activityDetail } from "../envAwareness";
import { mergeOwnerState } from "../ownerState";
import { ownerStateNow } from "../ownerNow";
import { envState } from "../state/envState";
import { focus } from "../state/focus";
import { observationSourceNames, readObservations, registerObservationSource } from "./observations";

function before(now: number) {
  return mergeOwnerState(
    { label: focus.currentFocus, since: focus.focusSince, updatedAt: focus.focusAt, watching: focus.currentMode === "task_watch" },
    { label: envState.envCategory, detail: activityDetail(envState.envCategory, envState.envStableTitle), since: envState.envSince, updatedAt: envState.envUpdatedAt },
    now, null,
  );
}
const strip = (v: ReturnType<typeof ownerStateNow>) => { const { focus: _f, activities: _a, ...rest } = v; return rest; };

test("★ A1 只搬家：几种常见情形下，读观测层算出来的「他在做什么」跟搬家前一样", () => {
  const savedEnv = { ...envState }, savedFocus = { ...focus };
  try {
    const now = 1_000_000;
    const cases: [string, () => void][] = [
      ["什么都不知道", () => { Object.assign(envState, { envCategory: "", envStableTitle: "", envSince: 0, envUpdatedAt: 0 }); Object.assign(focus, { currentFocus: "", focusAt: 0, focusSince: 0 }); }],
      ["只有窗口", () => { Object.assign(envState, { envCategory: "写代码", envStableTitle: "a.ts - 某项目 - Visual Studio Code", envSince: now - 60_000, envUpdatedAt: now - 1000 }); }],
      ["窗口过期", () => { Object.assign(envState, { envUpdatedAt: now - 10 * 60_000 }); }],
      ["他说的 + 窗口", () => { Object.assign(envState, { envUpdatedAt: now - 1000 }); Object.assign(focus, { currentFocus: "整理报告数据", focusAt: now - 5 * 60_000, focusSince: now - 20 * 60_000 }); }],
      ["他说的有阵子没动静", () => { Object.assign(focus, { focusAt: now - 40 * 60_000 }); }],
    ];
    for (const [name, setup] of cases) {
      setup();
      assert.deepEqual(strip(ownerStateNow(now)), before(now), name);
    }
  } finally { Object.assign(envState, savedEnv); Object.assign(focus, savedFocus); }
});

test("观测层：三个现成来源都登记了；坏掉的来源不带崩别的", () => {
  for (const n of ["你说的", "前台窗口", "电脑声音"]) assert.ok(observationSourceNames().includes(n), n);
  const off = registerObservationSource({ name: "坏掉的", read() { throw new Error("模拟坏了"); } });
  const real = console.warn; console.warn = () => {};
  try { assert.doesNotThrow(() => readObservations(Date.now())); } finally { console.warn = real; off(); }
  assert.ok(!observationSourceNames().includes("坏掉的"), "撤销函数能撤掉");
});

test("★ 以后加传感器 = 登记一个来源：新来源的观测直接读得到，不用改别处", () => {
  const off = registerObservationSource({
    name: "测试手环", read: (now) => [{ source: "测试手环", scope: "person", subject: "owner", kind: "presence", value: "在睡觉", confidence: 0.6, at: now }],
  });
  try {
    const got = readObservations(1000, { subject: "owner", kind: "presence" });
    assert.ok(got.some((o) => o.source === "测试手环" && o.value === "在睡觉"));
    assert.ok(readObservations(1000, { kind: "activity" }).every((o) => o.source !== "测试手环"), "按种类过滤");
  } finally { off(); }
});
