import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const home = os.homedir();
const existingEncoded = (process.env.CARGO_ENCODED_RUSTFLAGS || "").trim();
const existingPlain = !existingEncoded && process.env.RUSTFLAGS ? process.env.RUSTFLAGS.trim().split(/\s+/).filter(Boolean) : [];
const remapArgs = [
  ...(existingEncoded ? existingEncoded.split("\x1f") : existingPlain),
  `--remap-path-prefix=${home}=/home/builder`,
  `--remap-path-prefix=${REPO}=/workspace/partita`,
];

const env = {
  ...process.env,
  PARTITA_RELEASE_BUILD: "1",
  VITE_PARTITA_RELEASE: "1",
  CARGO_ENCODED_RUSTFLAGS: remapArgs.join("\x1f"),
};
delete env.RUSTFLAGS;

console.log("[发行构建] 1/3 运行构建前隐私与密钥门禁…");
execFileSync(process.execPath, [path.join(REPO, "scripts", "check-no-leaks.mjs")], {
  cwd: REPO,
  stdio: "inherit",
  env,
});

console.log("[发行构建] 2/3 构建 Slim Core NSIS 安装包（已启用路径重映射擦除本机用户名）…");
execFileSync(process.platform === "win32" ? "npx.cmd" : "npx", ["tauri", "build", "--bundles", "nsis"], {
  cwd: REPO,
  stdio: "inherit",
  env,
  shell: process.platform === "win32",
});

console.log("[发行构建] 3/3 运行构建后发行产物与二进制隐私门禁…");
execFileSync(process.execPath, [path.join(REPO, "scripts", "check-no-leaks.mjs"), "--release", "--check-bin"], {
  cwd: REPO,
  stdio: "inherit",
  env,
});
