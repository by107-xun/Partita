import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { strToU8, zipSync } from "fflate";
import {
  applyModulePreset,
  buildGitHubReleaseAssetUrl,
  checkGitHubReleaseUpdate,
  compareSemver,
  extractModuleZipArchive,
  getModulesOverview,
  isConnectionModuleEnabled,
  loadModuleConfig,
  setOnboardingCompleted,
  toggleConnectionModule,
  uninstallModule,
  updateModuleMirrorConfig,
} from "./moduleManager";
import { isOptionalPackageAvailable, moduleInstallDir, resolveOptionalPackage } from "./optionalModules";

test("模块中心：默认两层目录完备且按硬件红绿灯标明本地 LLM 警告", () => {
  const ov = getModulesOverview();
  assert.ok(ov.connections.length >= 6);
  assert.ok(ov.localModels.length >= 7);
  const llm = ov.localModels.find((m) => m.id === "model-local-llm");
  assert.ok(llm, "应包含本地 LLM 条目");
  assert.equal(llm.hardwareTier, "red");
  assert.match(llm.hardwareHint || "", /轻薄本/);
  const by107 = ov.connections.find((c) => c.id === "avatar-by107-full");
  assert.ok(by107 && by107.name.includes("by107"));
});

test("模块中心：开关连接模块与应用预设实时更新隐藏导航列表", () => {
  applyModulePreset("lite_laptop");
  let ov = getModulesOverview();
  assert.equal(ov.preset, "lite_laptop");
  assert.ok(ov.hiddenNavTabs.includes("smarthome"));
  assert.ok(ov.hiddenNavTabs.includes("files"));
  assert.ok(!ov.hiddenNavTabs.includes("wechat"));

  toggleConnectionModule("conn-space", true);
  ov = getModulesOverview();
  assert.equal(ov.preset, "custom");
  assert.ok(!ov.hiddenNavTabs.includes("smarthome"));

  applyModulePreset("daily_all");
  ov = getModulesOverview();
  assert.equal(ov.preset, "daily_all");
  assert.equal(ov.hiddenNavTabs.length, 0);
});

test("模块中心：GitHub Releases 地址拼接与镜像前缀生效", () => {
  updateModuleMirrorConfig({ githubRepo: "by107-xun/soul-link", releaseTag: "v0.1.0", mirrorPrefix: "" });
  assert.equal(
    buildGitHubReleaseAssetUrl("helper-dsh"),
    "https://github.com/by107-xun/soul-link/releases/download/v0.1.0/helper-dsh-v0.1.0-win-x64.partita-mod.zip",
  );
  updateModuleMirrorConfig({ mirrorPrefix: "https://gh-proxy.example/" });
  assert.equal(
    buildGitHubReleaseAssetUrl("helper-dsh"),
    "https://gh-proxy.example/https://github.com/by107-xun/soul-link/releases/download/v0.1.0/helper-dsh-v0.1.0-win-x64.partita-mod.zip",
  );
  updateModuleMirrorConfig({ mirrorPrefix: "" });
  assert.equal(loadModuleConfig().mirrorPrefix, "");
});

test("模块中心：离线 .partita-mod.zip 原子解包、防 Zip-Slip、动态解析与安全卸载", () => {
  const badIdZip = zipSync({
    "module.json": strToU8(JSON.stringify({ id: "malicious-pkg", version: "1.0.0" })),
  });
  assert.throws(() => extractModuleZipArchive(badIdZip), /白名单/);

  const slipZip = zipSync({
    "module.json": strToU8(JSON.stringify({ id: "avatar-by107-full", version: "0.1.0" })),
    "../escape.txt": strToU8("nope"),
  });
  const okZip = zipSync({
    "module.json": strToU8(JSON.stringify({ id: "avatar-by107-full", version: "0.1.0" })),
    "node_modules/partita-fake-test-pkg/package.json": strToU8(JSON.stringify({ name: "partita-fake-test-pkg", main: "index.cjs" })),
    "node_modules/partita-fake-test-pkg/index.cjs": strToU8("module.exports = { ok: 42 };"),
  });
  const res = extractModuleZipArchive(okZip, "avatar-by107-full");
  assert.equal(res.pkgId, "avatar-by107-full");
  assert.ok(fs.existsSync(path.join(moduleInstallDir("avatar-by107-full"), "installed.json")));
  assert.ok(isOptionalPackageAvailable("partita-fake-test-pkg", "avatar-by107-full"));
  assert.ok(resolveOptionalPackage("partita-fake-test-pkg", "avatar-by107-full")?.endsWith("index.cjs"));

  const un = uninstallModule("avatar-by107-full");
  assert.equal(un.ok, true);
  assert.equal(fs.existsSync(moduleInstallDir("avatar-by107-full")), false);
  assert.equal(isOptionalPackageAvailable("partita-fake-test-pkg", "avatar-by107-full"), false);

  const parentEscape = path.join(path.dirname(moduleInstallDir("avatar-by107-full")), "escape.txt");
  extractModuleZipArchive(slipZip, "avatar-by107-full");
  assert.equal(fs.existsSync(parentEscape), false);
  uninstallModule("avatar-by107-full");
});

test("模块中心：语义版本对比、首启向导状态持久化与 GitHub Releases 更新检查", async () => {
  assert.equal(compareSemver("v0.2.0", "0.1.0"), 1);
  assert.equal(compareSemver("0.1.0", "v0.1.0"), 0);
  assert.equal(compareSemver("0.1.0", "0.1.1"), -1);

  setOnboardingCompleted(false);
  assert.equal(getModulesOverview().onboardingCompleted, false);
  setOnboardingCompleted(true);
  assert.equal(getModulesOverview().onboardingCompleted, true);

  applyModulePreset("lite_laptop");
  assert.equal(isConnectionModuleEnabled("conn-files"), false);
  assert.equal(isConnectionModuleEnabled("conn-rana"), false);
  assert.equal(isConnectionModuleEnabled("conn-wechat"), true);
  toggleConnectionModule("conn-qq", false);
  assert.equal(isConnectionModuleEnabled("conn-qq"), false);
  toggleConnectionModule("conn-qq", true);
  assert.equal(isConnectionModuleEnabled("conn-qq"), true);

  const mockFetch = (async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      tag_name: "v9.9.0",
      html_url: "https://github.com/by107-xun/soul-link/releases/tag/v9.9.0",
      published_at: "2027-01-01T00:00:00Z",
      name: "Partita v9.9.0 未来更新测试",
    }),
  })) as unknown as typeof fetch;
  const upd = await checkGitHubReleaseUpdate({ force: true, fetchImpl: mockFetch });
  assert.equal(upd.ok, true);
  assert.equal(upd.hasUpdate, true);
  assert.equal(upd.latestVersion, "9.9.0");
});
