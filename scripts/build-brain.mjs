import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build as esbuildBuild } from "esbuild";

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(REPO, "src-tauri", "brain");

export const CORE_RUNTIME_DEPS = [
  "better-sqlite3",
  "dotenv",
  "fflate",
  "msedge-tts",
  "openai",
  "pinyin-pro",
  "qrcode",
  "ws",
];

export const OPTIONAL_MODULE_DEPS = {
  "voice-local": ["sherpa-onnx-node"],
  "semantic-local": ["@huggingface/transformers", "sqlite-vec"],
  "helper-dsh": ["@agentclientprotocol/sdk", "@deepseek-ai/dsh"],
  "local-connectors": ["7zip-bin", "node-7z", "node-unrar-js", "sharp", "unpdf"],
};

export const ALL_RUNTIME_DEPS = [
  ...CORE_RUNTIME_DEPS,
  ...Object.values(OPTIONAL_MODULE_DEPS).flat(),
];

function say(s) {
  console.log(`[打包大脑] ${s}`);
}

export function dirMb(dir) {
  let total = 0;
  const walk = (d) => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else { try { total += fs.statSync(p).size; } catch {  } }
    }
  };
  walk(dir);
  return Math.round((total / 1024 / 1024) * 10) / 10;
}

export function pruneNonWinX64Binaries(nmRoot) {
  if (!fs.existsSync(nmRoot)) return;
  const ortBinRoots = [
    path.join(nmRoot, "onnxruntime-node", "bin"),
    path.join(nmRoot, "@huggingface", "transformers", "node_modules", "onnxruntime-node", "bin"),
  ];
  for (const binRoot of ortBinRoots) {
    if (!fs.existsSync(binRoot)) continue;
    const before = dirMb(binRoot);
    for (const abi of fs.readdirSync(binRoot)) {
      const abiDir = path.join(binRoot, abi);
      if (!fs.statSync(abiDir).isDirectory()) continue;
      for (const plat of fs.readdirSync(abiDir)) {
        const platDir = path.join(abiDir, plat);
        if (plat !== "win32") {
          fs.rmSync(platDir, { recursive: true, force: true });
          continue;
        }
        for (const arch of fs.readdirSync(platDir)) {
          if (arch !== "x64") {
            fs.rmSync(path.join(platDir, arch), { recursive: true, force: true });
          }
        }
      }
    }
    say(`onnxruntime 裁平台（${path.relative(nmRoot, binRoot)}）：${before} MB → ${dirMb(binRoot)} MB`);
  }

  for (const webDist of [
    path.join(nmRoot, "onnxruntime-web", "dist"),
    path.join(nmRoot, "@huggingface", "transformers", "node_modules", "onnxruntime-web", "dist"),
  ]) {
    if (!fs.existsSync(webDist)) continue;
    const before = dirMb(webDist);
    for (const f of fs.readdirSync(webDist)) {
      if (f.endsWith(".wasm") || f.endsWith(".mjs") || f.endsWith(".map")) {
        fs.rmSync(path.join(webDist, f), { recursive: true, force: true });
      }
    }
    say(`onnxruntime-web 裁 WASM（${path.relative(nmRoot, webDist)}）：${before} MB → ${dirMb(webDist)} MB`);
  }

  const sevenRoot = path.join(nmRoot, "7zip-bin");
  if (fs.existsSync(sevenRoot)) {
    for (const sub of ["linux", "mac"]) {
      fs.rmSync(path.join(sevenRoot, sub), { recursive: true, force: true });
    }
    for (const arch of ["ia32", "arm64"]) {
      fs.rmSync(path.join(sevenRoot, "win", arch), { recursive: true, force: true });
    }
  }

  const ptyPrebuilds = path.join(nmRoot, "node-pty", "prebuilds");
  if (fs.existsSync(ptyPrebuilds)) {
    for (const ent of fs.readdirSync(ptyPrebuilds)) {
      if (ent !== "win32-x64") {
        fs.rmSync(path.join(ptyPrebuilds, ent), { recursive: true, force: true });
      }
    }
  }
}

async function main() {
  const modeArg = process.argv.find((a) => a.startsWith("--mode="))?.split("=")[1]
    || process.env.PARTITA_BRAIN_MODE
    || "core";
  const buildMode = modeArg === "full" ? "full" : "core";
  const selectedDeps = buildMode === "full" ? ALL_RUNTIME_DEPS : CORE_RUNTIME_DEPS;

  say(`构建形态：${buildMode}（运行时依赖 ${selectedDeps.length} 项）`);

  fs.mkdirSync(OUT, { recursive: true });
  for (const f of [
    "brain.mjs",
    "transcribe.mjs",
    "transcribeWorker.mjs",
    "fileIndexWorker.mjs",
    "voiceBookWorker.mjs",
    "fileFind.mjs",
    "embedWorker.mjs",
    "ttsLocalWorker.mjs",
    "package.json",
    "package-lock.json",
    "node.exe",
  ]) {
    try { fs.rmSync(path.join(OUT, f), { force: true }); } catch {  }
  }
  for (const d of ["res", "voice"]) {
    try { fs.rmSync(path.join(OUT, d), { recursive: true, force: true }); } catch {  }
  }

  const modeMarker = path.join(OUT, "node_modules", ".partita-build-mode");
  const prevMode = fs.existsSync(modeMarker) ? fs.readFileSync(modeMarker, "utf8").trim() : "";
  if (fs.existsSync(path.join(OUT, "node_modules")) && prevMode !== buildMode) {
    say(`检测到依赖形态切换（${prevMode || "legacy"} → ${buildMode}），重建干净 node_modules…`);
    fs.rmSync(path.join(OUT, "node_modules"), { recursive: true, force: true });
  }

  const entries = [
    { src: ["server", "index.ts"], out: "brain.mjs" },
    { src: ["server", "voice", "transcribe.ts"], out: "transcribe.mjs" },
    { src: ["server", "screenrec", "transcribeWorker.ts"], out: "transcribeWorker.mjs" },
    { src: ["server", "fileIndexWorker.ts"], out: "fileIndexWorker.mjs" },
    { src: ["server", "wechat", "voiceBookWorker.ts"], out: "voiceBookWorker.mjs" },
    { src: ["server", "fileFind.ts"], out: "fileFind.mjs" },
  ];
  for (const e of entries) {
    await esbuildBuild({
      entryPoints: [path.join(REPO, ...e.src)],
      bundle: true,
      platform: "node",
      target: "node22",
      format: "esm",
      outfile: path.join(OUT, e.out),
      banner: { js: 'import{createRequire as __cr}from"node:module";const require=__cr(import.meta.url);' },
      external: ALL_RUNTIME_DEPS,
      logLevel: "warning",
    });
    say(`${e.out} ${Math.round(fs.statSync(path.join(OUT, e.out)).size / 1024)} KB`);
  }

  const rootPkg = JSON.parse(fs.readFileSync(path.join(REPO, "package.json"), "utf8"));
  const deps = {};
  for (const d of selectedDeps) {
    const v = rootPkg.dependencies[d];
    if (!v) throw new Error(`package.json 里没有 ${d}——依赖清单和主仓漂了`);
    deps[d] = v;
  }
  fs.writeFileSync(
    path.join(OUT, "package.json"),
    `${JSON.stringify({ name: "partita-brain", private: true, type: "module", dependencies: deps }, null, 2)}\n`,
  );
  say(`npm install --omit=dev（${buildMode} 模式）…`);
  execFileSync("npm", ["install", "--omit=dev", "--no-audit", "--no-fund"], {
    cwd: OUT,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  try { fs.rmSync(path.join(OUT, "package-lock.json"), { force: true }); } catch {  }
  fs.writeFileSync(modeMarker, buildMode, "utf8");

  pruneNonWinX64Binaries(path.join(OUT, "node_modules"));

  const pinnedNodeBin = (process.env.PARTITA_NODE_BIN || "").trim();
  const nodeSrc = pinnedNodeBin || process.execPath;
  if (!fs.existsSync(nodeSrc)) {
    throw new Error(`PARTITA_NODE_BIN 指向的 Node 不存在：${nodeSrc}`);
  }
  const nodeVer = execFileSync(nodeSrc, ["-v"], { encoding: "utf8" }).trim();
  const nodeMajor = Number(nodeVer.replace(/^v/, "").split(".")[0] || 0);
  const hostMajor = Number(process.versions.node.split(".")[0] || 0);
  if (nodeMajor < 22) {
    throw new Error(`随包 Node 版本过低（${nodeVer}），需要 Node >= 22`);
  }
  if (pinnedNodeBin && nodeMajor !== hostMajor) {
    throw new Error(`PARTITA_NODE_BIN 主版本（${nodeVer}）与构建机 Node（v${process.versions.node}）不一致，原生依赖 ABI 可能不兼容`);
  }
  fs.copyFileSync(nodeSrc, path.join(OUT, "node.exe"));
  say(`node.exe ${Math.round(fs.statSync(path.join(OUT, "node.exe")).size / 1024 / 1024)} MB（${pinnedNodeBin ? "固定发行包" : "本机回落"} ${nodeVer}）`);

  const seedDir = path.join(OUT, "res", "persona");
  fs.mkdirSync(seedDir, { recursive: true });
  for (const f of ["rule.md", "soul-core.md"]) {
    fs.copyFileSync(path.join(REPO, "server", "persona", f), path.join(seedDir, f));
  }
  fs.mkdirSync(path.join(OUT, "res", "wechat"), { recursive: true });
  fs.copyFileSync(path.join(REPO, "server", "wechat", "momentsSnapshot.py"), path.join(OUT, "res", "wechat", "momentsSnapshot.py"));
  fs.copyFileSync(path.join(REPO, "server", "wechat", "detectMomentFaces.py"), path.join(OUT, "res", "wechat", "detectMomentFaces.py"));
  fs.copyFileSync(path.join(REPO, "server", "dshGate.mjs"), path.join(OUT, "res", "dshGate.mjs"));
  fs.copyFileSync(path.join(REPO, "server", "embedWorker.mjs"), path.join(OUT, "embedWorker.mjs"));
  fs.copyFileSync(path.join(REPO, "server", "ttsLocalWorker.mjs"), path.join(OUT, "ttsLocalWorker.mjs"));
  fs.mkdirSync(path.join(OUT, "voice"), { recursive: true });
  fs.copyFileSync(path.join(REPO, "server", "voice", "whisperMel.mjs"), path.join(OUT, "voice", "whisperMel.mjs"));

  const scriptsOut = path.join(OUT, "res", "scripts");
  fs.mkdirSync(scriptsOut, { recursive: true });
  for (const pyName of ["video_to_motion.py", "desktop_uia.py", "air_gesture.py", "sortformer_diarize.py"]) {
    const srcPy = path.join(REPO, "server", "scripts", pyName);
    if (fs.existsSync(srcPy)) fs.copyFileSync(srcPy, path.join(scriptsOut, pyName));
  }
  fs.copyFileSync(path.join(REPO, "server", "dshTools.mjs"), path.join(OUT, "res", "dshTools.mjs"));
  const ctxMcpSrc = path.join(REPO, "server", "partitaContextMcp.mjs");
  if (fs.existsSync(ctxMcpSrc)) fs.copyFileSync(ctxMcpSrc, path.join(OUT, "res", "partitaContextMcp.mjs"));
  const ctxSkillSrc = path.join(REPO, "skills", "partita-context", "SKILL.md");
  if (fs.existsSync(ctxSkillSrc)) {
    fs.mkdirSync(path.join(OUT, "res", "skills", "partita-context"), { recursive: true });
    fs.copyFileSync(ctxSkillSrc, path.join(OUT, "res", "skills", "partita-context", "SKILL.md"));
  }

  const linearHeadSrc = path.join(REPO, "server", "router", "linear-head-weights.json");
  if (fs.existsSync(linearHeadSrc)) {
    fs.mkdirSync(path.join(OUT, "res", "router"), { recursive: true });
    fs.copyFileSync(linearHeadSrc, path.join(OUT, "res", "router", "linear-head-weights.json"));
  }

  fs.writeFileSync(
    path.join(OUT, "res", "build-manifest.json"),
    `${JSON.stringify({ version: rootPkg.version, buildMode, coreDeps: CORE_RUNTIME_DEPS, builtAt: new Date().toISOString() }, null, 2)}\n`,
    "utf8",
  );

  const profileArg = process.argv.find((a) => a.startsWith("--profile="))?.split("=")[1]
    || process.env.PARTITA_BUILD_PROFILE
    || "";
  if (profileArg === "local_only" || profileArg === "with_server") {
    fs.writeFileSync(
      path.join(OUT, "res", "install-profile.json"),
      `${JSON.stringify({ version: 1, topology: profileArg, builtAt: new Date().toISOString() }, null, 2)}\n`,
      "utf8",
    );
    say(`res/install-profile.json：已预置为 ${profileArg}`);
  }

  say(`✅ 完成（${buildMode} 模式），src-tauri/brain 共 ${dirMb(OUT)} MB（node_modules ${dirMb(path.join(OUT, "node_modules"))} MB）`);

  execFileSync(process.execPath, [path.join(REPO, "scripts", "check-no-leaks.mjs"), "--release"], {
    cwd: REPO,
    stdio: "inherit",
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
