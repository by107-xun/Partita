import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { strToU8, zipSync } from "fflate";
import { OPTIONAL_MODULE_DEPS, dirMb, pruneNonWinX64Binaries } from "./build-brain.mjs";

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = path.join(REPO, "dist-modules");
const rootPkg = JSON.parse(fs.readFileSync(path.join(REPO, "package.json"), "utf8"));
const VERSION = String(rootPkg.version || "0.1.0");

const onlyArg = process.argv.find((a) => a.startsWith("--only="))?.split("=")[1] || "";
const repoArg = process.argv.find((a) => a.startsWith("--repo="))?.split("=")[1] || "by107-xun/soul-link";
const tagArg = process.argv.find((a) => a.startsWith("--tag="))?.split("=")[1] || `v${VERSION}`;
const allowTagMismatch = process.argv.includes("--allow-tag-mismatch");
if (!allowTagMismatch && tagArg !== `v${VERSION}`) {
  throw new Error(`发布标签（${tagArg}）与 package.json version（v${VERSION}）不一致，请先同步版本号或传入 --allow-tag-mismatch`);
}

function collectZipEntries(rootDir, prefix = "") {
  const out = {};
  const walk = (dir, relBase) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      const rel = relBase ? `${relBase}/${ent.name}` : ent.name;
      if (ent.isDirectory()) walk(full, rel);
      else out[rel] = new Uint8Array(fs.readFileSync(full));
    }
  };
  walk(rootDir, prefix);
  return out;
}

function buildRuntimeModule(moduleId, pkgNames) {
  console.log(`\n[模块打包] 开始构建 ${moduleId}（${pkgNames.join(", ")}）…`);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `partita-mod-${moduleId}-`));
  try {
    const deps = {};
    for (const name of pkgNames) {
      const ver = rootPkg.dependencies[name];
      if (!ver) throw new Error(`package.json 缺少依赖：${name}`);
      deps[name] = ver;
    }
    fs.writeFileSync(
      path.join(tmpDir, "package.json"),
      `${JSON.stringify({ name: `partita-mod-${moduleId}`, private: true, type: "module", dependencies: deps }, null, 2)}\n`,
    );
    execFileSync("npm", ["install", "--omit=dev", "--no-audit", "--no-fund"], {
      cwd: tmpDir,
      stdio: "inherit",
      shell: process.platform === "win32",
    });
    const nmDir = path.join(tmpDir, "node_modules");
    pruneNonWinX64Binaries(nmDir);
    const unpackedMb = dirMb(nmDir);

    const manifest = {
      id: moduleId,
      version: VERSION,
      arch: "win-x64",
      packages: pkgNames,
      unpackedMb,
      builtAt: new Date().toISOString(),
    };
    const entries = {
      "module.json": strToU8(`${JSON.stringify(manifest, null, 2)}\n`),
      ...collectZipEntries(nmDir, "node_modules"),
    };
    const zipped = zipSync(entries, { level: 6 });
    const fileName = `${moduleId}-${tagArg}-win-x64.partita-mod.zip`;
    const outFile = path.join(OUT_DIR, fileName);
    fs.writeFileSync(outFile, zipped);
    const sha256 = crypto.createHash("sha256").update(zipped).digest("hex");
    const sizeMb = Math.round((zipped.byteLength / 1024 / 1024) * 100) / 100;
    console.log(`[模块打包] ✅ ${fileName}：解包 ${unpackedMb} MB → 压缩 ${sizeMb} MB（sha256=${sha256.slice(0, 12)}…）`);
    return {
      id: moduleId,
      version: VERSION,
      fileName,
      bytes: zipped.byteLength,
      sizeMb,
      unpackedMb,
      sha256,
      downloadUrl: `https://github.com/${repoArg}/releases/download/${tagArg}/${fileName}`,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function buildAssetModule(moduleId, collectFn) {
  const entries = collectFn();
  const assetKeys = Object.keys(entries);
  if (!assetKeys.length) {
    console.log(`[模块打包] ⏭ 跳过 ${moduleId}（本机未找到对应合法素材文件）`);
    return null;
  }
  const unpackedBytes = assetKeys.reduce((sum, k) => sum + entries[k].byteLength, 0);
  const unpackedMb = Math.round((unpackedBytes / 1024 / 1024) * 100) / 100;
  const manifest = {
    id: moduleId,
    version: VERSION,
    arch: "any",
    kind: "asset",
    files: assetKeys.length,
    unpackedMb,
    builtAt: new Date().toISOString(),
  };
  const zipped = zipSync(
    { "module.json": strToU8(`${JSON.stringify(manifest, null, 2)}\n`), ...entries },
    { level: 6 },
  );
  const fileName = `${moduleId}-${tagArg}-win-x64.partita-mod.zip`;
  const outFile = path.join(OUT_DIR, fileName);
  fs.writeFileSync(outFile, zipped);
  const sha256 = crypto.createHash("sha256").update(zipped).digest("hex");
  const sizeMb = Math.round((zipped.byteLength / 1024 / 1024) * 100) / 100;
  console.log(`[模块打包] ✅ ${fileName}：解包 ${unpackedMb} MB → 压缩 ${sizeMb} MB（${assetKeys.length} 文件，sha256=${sha256.slice(0, 12)}…）`);
  return {
    id: moduleId,
    version: VERSION,
    fileName,
    bytes: zipped.byteLength,
    sizeMb,
    unpackedMb,
    sha256,
    downloadUrl: `https://github.com/${repoArg}/releases/download/${tagArg}/${fileName}`,
  };
}

const ASSET_MODULE_BUILDERS = {
  "avatar-by107-full": () => {
    const dir = path.join(REPO, "public", "models", "by107");
    if (!fs.existsSync(dir)) return {};
    return collectZipEntries(dir, "by107");
  },
  "avatar-live2d-engine": () => {
    const out = {};
    const coreCandidates = [
      path.join(REPO, "public", "live2dcubismcore.min.js"),
      path.join(REPO, "public", "vendor", "live2dcubismcore.min.js"),
    ];
    const coreJs = coreCandidates.find((p) => fs.existsSync(p));
    if (!coreJs) {
      return {};
    }
    out["live2dcubismcore.min.js"] = new Uint8Array(fs.readFileSync(coreJs));
    const shaderCandidates = [
      path.join(REPO, "vendor", "CubismWebFramework", "Shaders", "WebGL"),
      path.join(REPO, "public", "vendor", "CubismWebFramework", "Shaders", "WebGL"),
    ];
    const shaderDir = shaderCandidates.find((p) => fs.existsSync(p));
    if (shaderDir) {
      Object.assign(out, collectZipEntries(shaderDir, "CubismWebFramework/Shaders/WebGL"));
    }
    return out;
  },
};

fs.mkdirSync(OUT_DIR, { recursive: true });
const runtimeTargets = Object.entries(OPTIONAL_MODULE_DEPS).filter(([id]) => !onlyArg || id === onlyArg);
const assetTargets = Object.entries(ASSET_MODULE_BUILDERS).filter(([id]) => !onlyArg || id === onlyArg);
if (!runtimeTargets.length && !assetTargets.length) {
  throw new Error(`未找到匹配模块：${onlyArg}`);
}

const modules = [];
for (const [id, pkgs] of runtimeTargets) {
  modules.push(buildRuntimeModule(id, pkgs));
}
for (const [id, fn] of assetTargets) {
  const res = buildAssetModule(id, fn);
  if (res) modules.push(res);
}

const manifestPath = path.join(OUT_DIR, "modules-manifest.json");
const manifestBody = `${JSON.stringify({ version: VERSION, tag: tagArg, repo: repoArg, generatedAt: new Date().toISOString(), modules }, null, 2)}\n`;
fs.writeFileSync(manifestPath, manifestBody, "utf8");
const manifestSha = crypto.createHash("sha256").update(manifestBody, "utf8").digest("hex");
const sumsLines = [
  ...modules.map((m) => `${m.sha256}  ${m.fileName}`),
  `${manifestSha}  modules-manifest.json`,
];
const sumsPath = path.join(OUT_DIR, "SHA256SUMS.txt");
fs.writeFileSync(sumsPath, `${sumsLines.join("\n")}\n`, "utf8");
console.log(`\n[模块打包] 全部完成，清单已写入：${manifestPath}（附校验和 ${sumsPath}）`);
