import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const checkRelease = process.argv.includes("--release");
const checkBin = process.argv.includes("--check-bin");

const RELEASE_ALLOWED_MODEL_DIRS = new Set(["by107"]);

const FORBIDDEN_TRACKED_FILE_RE = /(?:^|\/)(?:\.env(?:\.(?!example$).+)?|\.local-leak-patterns\.json|owner-voiceprint.*\.json|owner-face\.json.*|known-faces-cache\.json.*|voice-book\.json|rana-auth\.json.*|\.rana-seal\.key.*|rana-config\.json.*|rana-local\.db.*|rana-knowledge\.db.*|smart-watchers\.json.*|life-goal-plans\.json.*|phone\.json.*|phone-link\.json.*|cloud-config\.json.*|wechat\.json.*|mail-settings\.json.*|model-provider-keys\.json.*|vision-settings\.json.*|video-gen-config\.json.*|memory\.db.*|people\.db.*|observed\.db.*|files\.db.*|recordings\/.*|vendor\/CubismWebFramework\/.*|live2dcubismcore\.(?:min\.js|d\.ts)|.*\.pem|.*\.key|.*\.jks|.*\.keystore|.*\.p12)$/i;

const BINARY_EXT = new Set([
  ".png", ".jpg", ".jpeg", ".webp", ".gif", ".ico", ".icns", ".mp4", ".webm", ".wasm",
  ".moc3", ".vrm", ".glb", ".fbx", ".ttf", ".otf", ".woff", ".woff2", ".zip", ".7z",
  ".exe", ".dll", ".node", ".so", ".jar", ".dex", ".pdf", ".psd", ".iki", ".pmx", ".vmd", ".bmp",
]);

const BUILTIN_RULES = [
  {
    name: "REAL_SK_API_KEY",
    re: /\b(?:sk|pk)-(?!test|1234|abcd|demo|fake|mock|example|placeholder|xxxx)[A-Za-z0-9_-]{24,}\b/g,
    allowInTest: true,
  },
  { name: "GOOGLE_AI_KEY", re: /\bAIza[0-9A-Za-z_-]{35}\b/g, allowInTest: false },
  { name: "GITHUB_PAT", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/g, allowInTest: false },
  { name: "PRIVATE_KEY_PEM", re: /-----BEGIN (?:RSA |EC |OPENSSH |PRIVATE )?PRIVATE KEY-----/g, allowInTest: false },
  {
    name: "REAL_PLATFORM_COOKIE",
    re: /\b(?:SESSDATA|bili_jct|sessionid_ss|sid_tt|passport_csrf_token)\s*=\s*(?!fake|demo|test|qr_sess|bili_valid|dy_valid|【)[^\s;"'`,]{10,}/g,
    allowInTest: true,
  },
];

function loadLocalPatterns() {
  const p = process.env.PARTITA_LEAK_PATTERNS_FILE || path.join(REPO, ".local-leak-patterns.json");
  if (!fs.existsSync(p)) return { rules: [], binStrings: [] };
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(p, "utf8"));
  } catch (err) {
    console.error(`❌ 无法解析本地泄露规则文件 ${p}: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
  const rules = [];
  if (Array.isArray(raw?.rules)) {
    for (const r of raw.rules) {
      if (!r || typeof r.name !== "string" || typeof r.pattern !== "string" || !r.pattern.length) {
        console.error(`❌ 本地泄露规则格式非法：${JSON.stringify(r)}`);
        process.exit(1);
      }
      try {
        rules.push({
          name: r.name,
          re: new RegExp(r.pattern, typeof r.flags === "string" ? r.flags : "g"),
          allowInTest: Boolean(r.allowInTest),
        });
      } catch (err) {
        console.error(`❌ 本地泄露规则正则编译失败 [${r.name}]: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
      }
    }
  }
  const binStrings = Array.isArray(raw?.binStrings)
    ? raw.binStrings.filter((s) => typeof s === "string" && s.length > 0)
    : [];
  return { rules, binStrings };
}

const localCfg = loadLocalPatterns();
const errors = [];

const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: REPO, maxBuffer: 50 * 1024 * 1024 })
  .toString("utf8")
  .split("\0")
  .filter(Boolean);

for (const rel of tracked) {
  const full = path.join(REPO, rel);
  if (!fs.existsSync(full)) continue;
  if (FORBIDDEN_TRACKED_FILE_RE.test(rel)) {
    errors.push(`[跟踪敏感/专有文件] ${rel}`);
    continue;
  }
  const ext = path.extname(rel).toLowerCase();
  if (BINARY_EXT.has(ext)) continue;
  let st;
  try { st = fs.statSync(full); } catch { continue; }
  if (!st.isFile() || st.size > 4 * 1024 * 1024) continue;
  let txt;
  try { txt = fs.readFileSync(full, "utf8"); } catch { continue; }
  if (txt.includes("\0")) continue;
  const isSelf = rel === "scripts/check-no-leaks.mjs";
  const isTestFile = /(?:^|\/).*\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(rel);
  const rulesToCheck = isSelf ? localCfg.rules : [...BUILTIN_RULES, ...localCfg.rules];
  const lines = txt.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    for (const rule of rulesToCheck) {
      if (rule.allowInTest && isTestFile) continue;
      rule.re.lastIndex = 0;
      if (rule.re.test(lines[i])) {
        errors.push(`[${rule.name}] ${rel}:${i + 1}`);
      }
    }
  }
}

if (checkRelease) {
  const brainDir = path.join(REPO, "src-tauri", "brain");
  if (fs.existsSync(brainDir)) {
    const walkBrain = (dir, relBase = "") => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const rel = relBase ? `${relBase}/${ent.name}` : ent.name;
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          if (ent.name === "node_modules") continue;
          walkBrain(full, rel);
        } else if (FORBIDDEN_TRACKED_FILE_RE.test(rel)) {
          errors.push(`[打包brain混入敏感文件] src-tauri/brain/${rel}`);
        }
      }
    };
    walkBrain(brainDir);
  }

  const distDir = path.join(REPO, "dist");
  if (fs.existsSync(distDir)) {
    const modelsDir = path.join(distDir, "models");
    if (fs.existsSync(modelsDir)) {
      for (const ent of fs.readdirSync(modelsDir, { withFileTypes: true })) {
        if (!RELEASE_ALLOWED_MODEL_DIRS.has(ent.name)) {
          errors.push(`[发行dist混入非白名单模型] dist/models/${ent.name}`);
        }
      }
    }
    for (const forbidden of ["_mmd-test", "sprite-test", "live2dcubismcore.min.js", "vendor/CubismWebFramework"]) {
      if (fs.existsSync(path.join(distDir, forbidden))) {
        errors.push(`[发行dist混入非授权资产] dist/${forbidden}`);
      }
    }
  }
}

if (checkBin) {
  const releaseDir = path.join(REPO, "src-tauri", "target", "release");
  const exePath = [path.join(releaseDir, "Partita.exe"), path.join(releaseDir, "partita.exe")].find((p) => fs.existsSync(p));
  if (!exePath) {
    errors.push("[Partita.exe缺失] 未找到 src-tauri/target/release/partita.exe");
  } else {
    const raw = fs.readFileSync(exePath).toString("latin1");
    for (const bad of ["_mmd-test", "live2dcubismcore.min.js", "SESSDATA=", ...localCfg.binStrings]) {
      if (raw.includes(bad)) errors.push(`[可执行文件包含违禁串] ${bad}`);
    }
    const homeBase = path.basename(os.homedir());
    if (homeBase && homeBase.length >= 4 && !/^(?:runneradmin|runner|github|builder)$/i.test(homeBase)) {
      if (raw.includes(`\\Users\\${homeBase}\\`)) {
        errors.push(`[可执行文件包含构建机本地用户名路径] \\Users\\${homeBase}\\`);
      }
    }
  }
}

if (errors.length) {
  console.error(`\n❌ 隐私/密钥/版权防泄漏门禁未通过（共 ${errors.length} 项）：`);
  for (const e of errors.slice(0, 40)) console.error(`  - ${e}`);
  if (errors.length > 40) console.error(`  ... 其余 ${errors.length - 40} 项省略`);
  process.exit(1);
}

console.log(`✅ 隐私/密钥/版权防泄漏门禁通过（已检 ${tracked.length} 个跟踪文件，本地规则 ${localCfg.rules.length} 条${checkRelease ? " + 发行暂存目录" : ""}${checkBin ? " + 二进制" : ""}，零泄露）`);
