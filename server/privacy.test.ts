import assert from "node:assert/strict";
import { test } from "node:test";
import { envAllowed, lookAllowed, lookBlocked, privacyOn, setPrivacy } from "./privacy";

function reset(): void { setPrivacy(false); }

test("默认不隐私 —— 反过来会把浏览器里跑的情况静默锁死", () => {
  reset();
  assert.equal(privacyOn(), false);
  assert.equal(lookAllowed("auto"), true);
});

test("★ 开了隐私，自己瞥一眼直接不许 —— 这一档最该拦，主人根本没开口", () => {
  setPrivacy(true);
  assert.equal(lookAllowed("auto"), false);
  reset();
});

test("★ 开了隐私，主人说「你看下我这个」也不看", () => {
  setPrivacy(true);
  assert.equal(lookAllowed("manual"), false, "话说满了也不行——不然这个开关只挡得住轻的");
  reset();
});

test("★ 但主人自己递过来的图照看 —— 那是主人在给，不是它在看", () => {
  setPrivacy(true);
  assert.equal(lookAllowed("given"), true);
  reset();
});

test("环境察觉也一并受管（第二道，防将来多出别的上报路径）", () => {
  setPrivacy(true);
  assert.equal(envAllowed(), false);
  reset();
  assert.equal(envAllowed(), true);
});

test("关掉就恢复", () => {
  setPrivacy(true);
  setPrivacy(false);
  assert.equal(lookAllowed("auto"), true);
  assert.equal(lookAllowed("manual"), true);
});

test("只认真正的 true —— 别让含糊的值把开关拧开或拧上", () => {
  reset();
  setPrivacy(undefined as unknown as boolean);
  assert.equal(privacyOn(), false);
  setPrivacy("true" as unknown as boolean);
  assert.equal(privacyOn(), false, "非布尔一律当没开：这个开关只该由外壳的真状态驱动");
  reset();
});

test("★ 被挡住时必须说清是被什么挡的 —— 否则主人会去查一个没坏的东西", () => {
  const s = lookBlocked();
  assert.match(s, /隐私模式/);
  assert.match(s, /托盘/, "得告诉他上哪儿关");
  assert.match(s, /别装作看过/, "不许假装看过，同 lookFailure 那条");
  assert.match(s, /别改去猜/, "★也不许退化成「凭窗口标题猜」——那是编，不是看");
});
