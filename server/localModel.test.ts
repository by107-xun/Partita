import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { dataDir, underTest } from "./paths";
import { LOCAL_MODEL_SETTINGS_PATH, autostartCommand, autostartTarget, localJudgeOn, ollamaExe, parseAutostartValue, parseUserEnvValue, setLocalJudgeOn } from "./localModel";

test("找 ollama：找不到就老实返回空串，别抛异常", () => {
  const p = ollamaExe();
  assert.equal(typeof p, "string");
  if (p) {
    assert.ok(fs.existsSync(p), "给出来的路径必须真的存在");
    assert.match(p, /ollama\.exe$/i);
  }
});

test("判断走不走本机：切了立刻生效，不用重启大脑", () => {
  const before = localJudgeOn();
  try {
    setLocalJudgeOn(true);
    assert.equal(localJudgeOn(), true);
    setLocalJudgeOn(false);
    assert.equal(localJudgeOn(), false);
    setLocalJudgeOn("是" as unknown as boolean);
    assert.equal(localJudgeOn(), true);
  } finally { setLocalJudgeOn(before); }
});

test("开关会落盘，重启大脑还认得", () => {
  const file = LOCAL_MODEL_SETTINGS_PATH;
  const before = localJudgeOn();
  const had = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
  try {
    setLocalJudgeOn(true);
    assert.ok(fs.existsSync(file), "得存下来");
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).judgeOn, true);
    setLocalJudgeOn(false);
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).judgeOn, false);
  } finally {
    setLocalJudgeOn(before);
    if (had === null) { try { fs.unlinkSync(file); } catch {  } }
    else fs.writeFileSync(file, had, "utf8");
  }
});

test("放在数据目录下（开发版 = server/），且是 gitignore 的——这是主人的本机设置", () => {
  assert.equal(path.basename(LOCAL_MODEL_SETTINGS_PATH), "local-model.json");
  assert.notEqual(path.resolve(path.dirname(LOCAL_MODEL_SETTINGS_PATH)), path.resolve(path.dirname(fileURLToPath(import.meta.url))));
  const ignore = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ".gitignore"), "utf8");
  assert.match(ignore, /server\/local-model\.json/, "主人的本机设置不进仓库");
});

test("⚠ 测试进程的数据目录是临时的，碰不到主人的真实数据（2026-11-29 教训）", () => {
  assert.equal(underTest(), true);
  assert.notEqual(path.resolve(dataDir()), path.resolve(path.dirname(fileURLToPath(import.meta.url))), "测试里 dataDir() 不许是 server/");
});

test("★★ 开机自启的路径必须带引号 —— 那条没生效的自启", () => {
  const tray = "C:\\Users\\demo\\AppData\\Local\\Programs\\Ollama\\ollama app.exe";
  const cmd = autostartCommand(tray);
  assert.ok(cmd.startsWith('"') && cmd.endsWith('"'), "带空格的路径不加引号，开机时会被拆成两截");
  assert.equal(autostartTarget(cmd), tray);
});

test("★ 不判断有没有空格，一律加引号 —— 多余的引号无害，漏掉的要人命", () => {
  const plain = "C:\\tools\\ollama.exe";
  assert.equal(autostartCommand(plain), `"${plain}"`);
  assert.equal(autostartTarget(autostartCommand(plain)), plain);
});

test("reg query 的输出里挖得出我们那一项（新旧两种写法都得认）", () => {
  const want = "C:\\P\\Ollama\\ollama app.exe";
  const quoted = `    PartitaOllama    REG_SZ    "${want}"`;
  const bare = `    PartitaOllama    REG_SZ    ${want}`;
  assert.equal(autostartTarget(parseAutostartValue(quoted)), want);
  assert.equal(autostartTarget(parseAutostartValue(bare)), want);
  assert.equal(parseAutostartValue("    别人的项    REG_SZ    C:\\x.exe"), "", "别人写的项一个字都不许认");
});

test("🗂 用户环境变量（注册表）：REG_SZ 原样；REG_EXPAND_SZ 展开 %X%；没有这一项 → 空", () => {
  const out = "\r\nHKEY_CURRENT_USER\\Environment\r\n    OLLAMA_MODELS    REG_SZ    E:\\AI-cache\\ollama\\models\r\n\r\n";
  assert.equal(parseUserEnvValue(out, "OLLAMA_MODELS"), "E:\\AI-cache\\ollama\\models");
  const ex = "    OLLAMA_MODELS    REG_EXPAND_SZ    %USERPROFILE%\\models\r\n";
  assert.equal(parseUserEnvValue(ex, "OLLAMA_MODELS", { USERPROFILE: "C:\\Users\\me" } as NodeJS.ProcessEnv), "C:\\Users\\me\\models");
  assert.equal(parseUserEnvValue("错误: 系统找不到指定的注册表项或值。", "OLLAMA_MODELS"), "");
  assert.equal(parseUserEnvValue("    OLLAMA_MODELS_X    REG_SZ    别的\r\n", "OLLAMA_MODELS"), "", "名字要整个对上");
});
