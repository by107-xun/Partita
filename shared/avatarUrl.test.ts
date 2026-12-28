import assert from "node:assert/strict";
import { test } from "node:test";
import { AVATAR_PORT, BRAIN_PORT, normalizeAvatarUrl, normalizeAvatarUrlKeys } from "./protocol";

test("★两个端口都得在 WinNAT 的动态段之外", () => {
  for (const port of [BRAIN_PORT, AVATAR_PORT]) {
    assert.ok(port > 15000, `端口 ${port} 落在动态段里，早晚被 WinNAT 抽中`);
    assert.ok(port < 49152, `端口 ${port} 进了临时端口区，别占那儿`);
  }
  assert.notEqual(BRAIN_PORT, AVATAR_PORT);
});

test("存下来的形象 URL 归一到当前端口", () => {
  assert.equal(
    normalizeAvatarUrl("http://localhost:8766/团子/model.pmx"),
    `http://localhost:${AVATAR_PORT}/团子/model.pmx`,
  );
  assert.equal(
    normalizeAvatarUrl("http://127.0.0.1:8766/a/b.vrm"),
    `http://localhost:${AVATAR_PORT}/a/b.vrm`,
  );
  assert.equal(
    normalizeAvatarUrl(`http://localhost:${AVATAR_PORT}/已经是新的.pmx`),
    `http://localhost:${AVATAR_PORT}/已经是新的.pmx`,
    "已经是当前端口的不该被改",
  );
});

test("只动本机地址，外部 URL 和相对路径原样放行", () => {
  assert.equal(normalizeAvatarUrl("https://example.com:8766/x.vrm"), "https://example.com:8766/x.vrm");
  assert.equal(normalizeAvatarUrl("/runtime/ren.model3.json"), "/runtime/ren.model3.json");
  assert.equal(normalizeAvatarUrl(""), "");
});

test("整张表按键归一，值一个字不动", () => {
  const out = normalizeAvatarUrlKeys({
    "http://localhost:8766/a.pmx": { hide: ["帽子"] },
    "/内置/b.json": { hide: [] },
  });
  assert.deepEqual(Object.keys(out).sort(), [`http://localhost:${AVATAR_PORT}/a.pmx`, "/内置/b.json"].sort());
  assert.deepEqual(out[`http://localhost:${AVATAR_PORT}/a.pmx`], { hide: ["帽子"] });
  assert.deepEqual(normalizeAvatarUrlKeys(undefined), {});
});
