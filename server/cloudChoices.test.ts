import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { _setCloudChoicesFile, arrivalCloudOn, cloudChoices, isCloudChoiceKey, liveStrictOn, routinesCloudOn, setCloudChoice } from "./cloudChoices";

function tmp(): string { return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cloud-")), "c.json"); }

test("☁ 没选过：摸规律只走本机，上课不收紧", () => {
  _setCloudChoicesFile(tmp());
  assert.deepEqual(cloudChoices(), { routinesCloud: false, liveStrict: false, arrivalCloud: true });
  assert.equal(routinesCloudOn(), false);
  assert.equal(liveStrictOn(), false);
  _setCloudChoicesFile(null);
});

test("☁ 选了存得下，互不影响；重新读还在", () => {
  _setCloudChoicesFile(tmp());
  assert.equal(setCloudChoice("routinesCloud", true), true);
  assert.deepEqual(cloudChoices(), { routinesCloud: true, liveStrict: false, arrivalCloud: true });
  setCloudChoice("liveStrict", true);
  setCloudChoice("routinesCloud", false);
  assert.deepEqual(cloudChoices(), { routinesCloud: false, liveStrict: true, arrivalCloud: true });
  _setCloudChoicesFile(null);
});

test("☁ 文件坏了按默认（不上云、不收紧）；写不进去照实说；别的键不认", () => {
  const f = tmp();
  fs.writeFileSync(f, "坏了");
  _setCloudChoicesFile(f);
  assert.deepEqual(cloudChoices(), { routinesCloud: false, liveStrict: false, arrivalCloud: true });
  fs.writeFileSync(f, JSON.stringify({ routinesCloud: "yes" }));
  assert.equal(routinesCloudOn(), false, "不是 true 就不算开");
  _setCloudChoicesFile(path.join(f, "下面不能建目录", "c.json"));
  assert.equal(setCloudChoice("liveStrict", true), false);
  _setCloudChoicesFile(null);
  assert.equal(isCloudChoiceKey("routinesCloud"), true);
  assert.equal(isCloudChoiceKey("__proto__"), false);
});

test("☁ 老的环境变量照旧能开摸规律上云", () => {
  _setCloudChoicesFile(tmp());
  const old = process.env.PARTITA_ROUTINES_CLOUD;
  process.env.PARTITA_ROUTINES_CLOUD = "1";
  assert.equal(routinesCloudOn(), true);
  if (old === undefined) delete process.env.PARTITA_ROUTINES_CLOUD; else process.env.PARTITA_ROUTINES_CLOUD = old;
  _setCloudChoicesFile(null);
});

test("☁ 出门判去干嘛：默认上云（主人 11-29 允许），关了就只走本机；坏值按开", () => {
  _setCloudChoicesFile(tmp());
  assert.equal(arrivalCloudOn(), true);
  assert.equal(setCloudChoice("arrivalCloud", false), true);
  assert.equal(arrivalCloudOn(), false);
  assert.equal(isCloudChoiceKey("arrivalCloud"), true);
  _setCloudChoicesFile(null);
});
