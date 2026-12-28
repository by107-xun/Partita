import assert from "node:assert/strict";
import { test } from "node:test";
import { allowedOrigin, checkAccess, tokenMatches } from "./access";

const TOKEN = "a".repeat(64);
const tok = () => TOKEN;
const OFF: NodeJS.ProcessEnv = {};
const REMOTE: NodeJS.ProcessEnv = { PARTITA_REMOTE: "1" };

test("自己的页面放行：开发版 Vite、打包版 Tauri、没有来源的脚本", () => {
  for (const o of [undefined, "http://localhost:1420", "http://127.0.0.1:1420", "tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"]) {
    assert.ok(allowedOrigin(o), String(o));
  }
});

test("★★ 随便一个网页不许连本机大脑（跨站 WebSocket）", () => {
  for (const o of ["https://evil.example", "http://localhost.evil.example", "http://localhost:1420.evil.example", "null", "file://"]) {
    assert.ok(!allowedOrigin(o), o);
    assert.equal(checkAccess({ remoteAddress: "127.0.0.1", origin: o, url: "/" }, OFF, tok).ok, false, o);
    assert.equal(checkAccess({ remoteAddress: "127.0.0.1", origin: o, url: `/?token=${TOKEN}` }, REMOTE, tok).ok, false, o);
  }
});

test("本机：自己的页面和脚本都放行，不要口令", () => {
  assert.ok(checkAccess({ remoteAddress: "127.0.0.1", origin: undefined, url: "/" }, OFF, tok).ok);
  assert.ok(checkAccess({ remoteAddress: "::1", origin: "http://localhost:1420", url: "/" }, OFF, tok).ok);
  assert.ok(checkAccess({ remoteAddress: "::ffff:127.0.0.1", origin: "tauri://localhost", url: "/" }, OFF, tok).ok);
});

test("★★ 别的机器：远程没开，带对口令也不行", () => {
  for (const a of ["192.168.1.101", "::ffff:192.168.1.5", "100.64.0.7", undefined]) {
    assert.equal(checkAccess({ remoteAddress: a, origin: undefined, url: `/?token=${TOKEN}` }, OFF, tok).ok, false, String(a));
  }
});

test("★★ 别的机器：远程开了，口令对才放行", () => {
  const lan = (url: string) => checkAccess({ remoteAddress: "192.168.1.101", origin: undefined, url }, REMOTE, tok).ok;
  assert.ok(lan(`/?token=${TOKEN}`));
  assert.ok(lan(`/__recording_upload?name=x&token=${TOKEN}`));
  assert.equal(lan("/"), false);
  assert.equal(lan("/?token="), false);
  assert.equal(lan(`/?token=${"b".repeat(64)}`), false);
  assert.equal(lan(`/?token=${TOKEN.slice(0, 63)}`), false);
  assert.equal(checkAccess({ remoteAddress: "192.168.1.101", origin: undefined, url: `/?token=${TOKEN}` }, { PARTITA_REMOTE: "true" }, tok).ok, false);
});

test("远程没开时不去碰口令文件", () => {
  let asked = false;
  checkAccess({ remoteAddress: "192.168.1.101", origin: undefined, url: "/" }, OFF, () => { asked = true; return TOKEN; });
  assert.equal(asked, false);
});

test("应急开关：PARTITA_ACCESS_CHECK=0 整个放行", () => {
  const env = { PARTITA_ACCESS_CHECK: "0" };
  assert.ok(checkAccess({ remoteAddress: "192.168.1.101", origin: "https://evil.example", url: "/" }, env, tok).ok);
});

test("口令比较：长度不同、空的都不对", () => {
  assert.ok(tokenMatches(TOKEN, TOKEN));
  assert.equal(tokenMatches("", TOKEN), false);
  assert.equal(tokenMatches(null, TOKEN), false);
  assert.equal(tokenMatches(TOKEN + "a", TOKEN), false);
});
