import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { keyShapeOk, keyViews, saveKey, testKey, upsertEnv } from "./apiKeys";

const FAKE = "sk-test-0123456789abcdefWXYZ";
const ok200 = (async () => new Response("{}", { status: 200 })) as typeof fetch;
const no401 = (async () => new Response("{}", { status: 401 })) as typeof fetch;

test("🔑 .env 改一行：有就换、没有就加、空值就删，别的行原样", () => {
  const t = "# 注释\nBOCHA_API_KEY=b1\nSILICONFLOW_API_KEY=old\n";
  assert.equal(upsertEnv(t, "SILICONFLOW_API_KEY", "new"), "# 注释\nBOCHA_API_KEY=b1\nSILICONFLOW_API_KEY=new\n");
  assert.equal(upsertEnv(t, "DEEPSEEK_API_KEY", "d1"), "# 注释\nBOCHA_API_KEY=b1\nSILICONFLOW_API_KEY=old\nDEEPSEEK_API_KEY=d1\n");
  assert.equal(upsertEnv(t, "SILICONFLOW_API_KEY", ""), "# 注释\nBOCHA_API_KEY=b1\n");
  assert.equal(upsertEnv("", "X", "1"), "X=1\n");
});

test("🔑 往外只给配没配和末四位；像不像 key", () => {
  const v = keyViews({ DEEPSEEK_API_KEY: FAKE } as NodeJS.ProcessEnv);
  assert.deepEqual(v.map((x) => [x.provider, x.set, x.tail]), [["deepseek", true, "WXYZ"], ["siliconflow", false, ""], ["dashscope", false, ""], ["mimo", false, ""]]);
  assert.ok(!JSON.stringify(v).includes(FAKE), "整把 key 不许出去");
  assert.ok(keyShapeOk(FAKE));
  assert.ok(!keyShapeOk("sk-有 空格 的东西-0123456789"));
  assert.ok(!keyShapeOk("short"));
});

test("🔑 存之前先试：不对就不存；对了写 .env、当场进 process.env；空 = 删", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keys-"));
  const file = path.join(dir, ".env");
  fs.writeFileSync(file, "BOCHA_API_KEY=b1\n");
  const before = process.env.SILICONFLOW_API_KEY;
  try {
    assert.equal((await testKey("siliconflow", FAKE, no401)).ok, false);
    const bad = await saveKey("siliconflow", FAKE, { fetcher: no401, file });
    assert.equal(bad.ok, false);
    assert.equal(fs.readFileSync(file, "utf8"), "BOCHA_API_KEY=b1\n", "试不过就一个字不改");
    const good = await saveKey("siliconflow", FAKE, { fetcher: ok200, file });
    assert.equal(good.ok, true);
    assert.equal(fs.readFileSync(file, "utf8"), `BOCHA_API_KEY=b1\nSILICONFLOW_API_KEY=${FAKE}\n`);
    assert.equal(process.env.SILICONFLOW_API_KEY, FAKE);
    assert.equal((await saveKey("siliconflow", "", { file })).ok, true);
    assert.equal(fs.readFileSync(file, "utf8"), "BOCHA_API_KEY=b1\n");
    assert.equal(process.env.SILICONFLOW_API_KEY, undefined);
    assert.equal((await saveKey("siliconflow", "有 空格", { file })).ok, false);
  } finally {
    if (before === undefined) delete process.env.SILICONFLOW_API_KEY; else process.env.SILICONFLOW_API_KEY = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🔑 通过 saveKey 删除密钥时同步清空 model-provider-keys.json，防止被 modelRouter 回退复活（2026-12-08）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keys-sync-"));
  const prevData = process.env.PARTITA_DATA_DIR;
  const before = process.env.SILICONFLOW_API_KEY;
  process.env.PARTITA_DATA_DIR = dir;
  const { _setModelRouterFilesForTest, getProviderApiKey, saveProvider } = await import("../modelRouter");
  _setModelRouterFilesForTest({
    routes: path.join(dir, "model-routes.json"),
    keys: path.join(dir, "model-provider-keys.json"),
    env: path.join(dir, ".env"),
  });
  try {
    const saved = saveProvider({ id: "siliconflow", apiKey: FAKE });
    assert.equal(saved.ok, true);
    assert.equal(getProviderApiKey("siliconflow"), FAKE);
    const cleared = await saveKey("siliconflow", "");
    assert.equal(cleared.ok, true);
    assert.equal(process.env.SILICONFLOW_API_KEY, undefined);
    assert.equal(getProviderApiKey("siliconflow"), "", "删掉的 Key 绝不能从 model-provider-keys.json 复活");
  } finally {
    if (before === undefined) delete process.env.SILICONFLOW_API_KEY; else process.env.SILICONFLOW_API_KEY = before;
    if (prevData === undefined) delete process.env.PARTITA_DATA_DIR; else process.env.PARTITA_DATA_DIR = prevData;
    _setModelRouterFilesForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
