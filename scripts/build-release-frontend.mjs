import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = {
  ...process.env,
  PARTITA_RELEASE_BUILD: "1",
  VITE_PARTITA_RELEASE: "1",
};

execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "build"], {
  cwd: REPO,
  stdio: "inherit",
  env,
  shell: process.platform === "win32",
});
