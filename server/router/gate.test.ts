import assert from "node:assert/strict";
import { test } from "node:test";
import { gateRoute } from "./gate";
import { toLabel } from "./route";
import { labelKey } from "./vocab";

const k = (r: ReturnType<typeof gateRoute>) => (r ? labelKey(toLabel(r)) : "交给模型");

test("🚪 门卫：一眼能定的直接给结果", () => {
  assert.equal(k(gateRoute({ userText: "看看这个（还拖了个文件：D:\\a.txt）" })), "none|-|-");
  assert.equal(k(gateRoute({ userText: "好的动手吧", pending: "在桌面建 a.txt" })), "use|-|confirm");
  assert.equal(k(gateRoute({ userText: "算了", pending: "在桌面建 a.txt" })), "use|-|deny");
  assert.equal(k(gateRoute({ userText: "停", running: true })), "use|-|cancel");
  assert.equal(k(gateRoute({ userText: "可以停一下了", running: true })), "use|-|cancel");
  assert.equal(k(gateRoute({ userText: "你可以先暂停一下吧", running: true })), "use|-|cancel");
  assert.equal(k(gateRoute({ userText: "行了，先别做了", running: true })), "use|-|cancel");
  assert.equal(k(gateRoute({ userText: "收手吧", running: true })), "use|-|cancel");
  assert.equal(k(gateRoute({ userText: "停一下然后帮我查天气", running: true })), "交给模型");
  assert.equal(k(gateRoute({ userText: "哈哈哈" })), "none|-|-");
  assert.equal(k(gateRoute({ userText: "做个开心的表情" })), "none|-|-");
  assert.equal(gateRoute({ userText: "做个开心的表情" })!.via, "gate");
});

test("🚪 门卫：宁可放过不错杀——拿不准的都交给模型", () => {
  assert.equal(k(gateRoute({ userText: "好的" })), "none|-|-");
  assert.equal(k(gateRoute({ userText: "好，不过先别动 E 盘", pending: "x" })), "交给模型");
  assert.equal(k(gateRoute({ userText: "在 D 盘建个文件夹" })), "交给模型");
  assert.equal(k(gateRoute({ userText: "部门群有啥事" })), "交给模型");
  assert.equal(k(gateRoute({ userText: "停" })), "交给模型");
  assert.equal(k(gateRoute({ userText: "睡觉", activeGame: true })), "交给模型");
  assert.equal(k(gateRoute({ userText: "哈哈哈", activeGame: true })), "none|-|-");
});

test("⚡ 门卫：保守日常纯闲聊 0ms 直通，疑问/能力/控制/指代一律不放行", () => {
  for (const casual of [
    "昨天睡一觉今天好多了",
    "今天好累啊",
    "终于下课了",
    "吃饱了有点撑",
    "今天心情真不错",
  ]) {
    const r = gateRoute({ userText: casual });
    assert.equal(k(r), "none|-|-", `纯闲聊应 0ms 直通：${casual}`);
    assert.equal(r?.via, "gate");
  }
  for (const needsModel of [
    "明天天气怎么样",
    "帮我查下资料",
    "坐到窗口上",
    "点击当前浏览器中的未超时。",
    "刚才那件事怎么样了",
    "微信里谁找我了",
    "停一下",
    "继续吧",
    "再试一次",
    "部门群有啥事",
  ]) {
    assert.equal(k(gateRoute({ userText: needsModel })), "交给模型", `含疑问/能力/控制/指代必须交模型：${needsModel}`);
  }
  assert.equal(
    k(gateRoute({ userText: "雨水的雨。", hasRecentJob: true })),
    "交给模型",
    "有近期 MiniSkydive/干活上下文时短纠错必须交路由",
  );
  assert.equal(
    k(gateRoute({ userText: "雨水的雨。", recentCtx: "主人：呃，搜索与课堂。\n你：好，我在搜索栏里输「与课堂」（被打断）" })),
    "交给模型",
    "刚打断操作后纠正字词必须交路由",
  );
});
