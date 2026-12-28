import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = path.join(root, "node_modules", "@yohawing", "three-mmd-loader", "dist");
const to = path.join(root, "public", "mmd");

const sources = [
  { dir: path.join(pkg, "physics", "mmd"), only: null },
  { dir: path.join(pkg, "parser", "wasm", "generated"), only: /^mmd_anim_wasm_bg\.wasm$/ },
];

fs.mkdirSync(to, { recursive: true });
let copied = 0;
let found = false;
for (const { dir, only } of sources) {
  if (!fs.existsSync(dir)) continue;
  found = true;
  for (const name of fs.readdirSync(dir)) {
    if (only && !only.test(name)) continue;
    const src = path.join(dir, name);
    const dst = path.join(to, name);
    if (!fs.statSync(src).isFile()) continue;
    if (fs.existsSync(dst) && fs.statSync(dst).size === fs.statSync(src).size) continue;
    fs.copyFileSync(src, dst);
    copied++;
  }
}
if (!found) {
  console.warn("[MMD] 没找到运行时文件，跳过同步（还没装 @yohawing/three-mmd-loader？）");
  process.exit(0);
}
if (copied) console.log(`[MMD] 运行时已同步 ${copied} 个文件 → public/mmd/`);
