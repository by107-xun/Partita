import { defineConfig, type Plugin } from "vite";
import vue from "@vitejs/plugin-vue";
import fs from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const isReleaseBuild = process.env.PARTITA_RELEASE_BUILD === "1" || process.env.VITE_PARTITA_RELEASE === "1";
const hasLocalCubismSdk =
  !isReleaseBuild &&
  fs.existsSync(resolve(root, "vendor", "CubismWebFramework", "src", "live2dcubismframework.ts"));

const RELEASE_ALLOWED_MODEL_DIRS = new Set(["by107"]);
const RELEASE_STRIPPED_PUBLIC_ENTRIES = ["_mmd-test", "sprite-test", "live2dcubismcore.min.js"];

function copyDirRecursive(src: string, dst: string) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = join(src, ent.name);
    const d = join(dst, ent.name);
    if (ent.isDirectory()) copyDirRecursive(s, d);
    else fs.copyFileSync(s, d);
  }
}

function partitaReleaseAssetFilter(): Plugin {
  return {
    name: "partita-release-asset-filter",
    apply: "build",
    transformIndexHtml(html) {
      if (!isReleaseBuild && hasLocalCubismSdk) return html;
      return html.replace(/<script[^>]*src=["']\/live2dcubismcore\.min\.js["'][^>]*><\/script>\s*/gi, "");
    },
    closeBundle() {
      const distDir = resolve(root, "dist");
      if (isReleaseBuild) {
        const removed: string[] = [];
        const modelsDir = join(distDir, "models");
        if (fs.existsSync(modelsDir)) {
          for (const ent of fs.readdirSync(modelsDir, { withFileTypes: true })) {
            if (!RELEASE_ALLOWED_MODEL_DIRS.has(ent.name)) {
              fs.rmSync(join(modelsDir, ent.name), { recursive: true, force: true });
              removed.push(`models/${ent.name}`);
            }
          }
        }
        for (const rel of [...RELEASE_STRIPPED_PUBLIC_ENTRIES, "vendor/CubismWebFramework"]) {
          const target = join(distDir, rel);
          if (fs.existsSync(target)) {
            fs.rmSync(target, { recursive: true, force: true });
            removed.push(rel);
          }
        }
        if (removed.length) {
          console.log(`[release-filter] 已按白名单剔除非发行资产：${removed.join(", ")}`);
        }
        return;
      }
      if (hasLocalCubismSdk) {
        const shaderSrc = resolve(root, "vendor", "CubismWebFramework", "Shaders", "WebGL");
        const shaderDst = join(distDir, "vendor", "CubismWebFramework", "Shaders", "WebGL");
        if (fs.existsSync(shaderSrc)) {
          copyDirRecursive(shaderSrc, shaderDst);
        }
      }
    },
  };
}

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;

export default defineConfig(async () => ({
  plugins: [vue(), partitaReleaseAssetFilter()],

  resolve: hasLocalCubismSdk
    ? {
        alias: [
          {
            find: /^\.\/live2d\/officialModel$/,
            replacement: resolve(root, "scripts", "optional-live2d", "officialModel.cubism.ts"),
          },
        ],
      }
    : undefined,

  build: {
    rollupOptions: {
      input: {
        index: resolve(root, "index.html"),
        pet: resolve(root, "pet.html"),
        admin: resolve(root, "admin.html"),
        rain: resolve(root, "rain.html"),
        overlay: resolve(root, "overlay.html"),
      },
    },
  },

  optimizeDeps: {
    entries: ["index.html", "pet.html", "admin.html", "rain.html", "overlay.html"],
    include: [
      "vue",
      "@tauri-apps/api/window",
      "@tauri-apps/api/event",
      "@tauri-apps/api/core",
      "@tauri-apps/plugin-opener",
      "three",
      "@pixiv/three-vrm",
    ],
    exclude: ["@yohawing/three-mmd-loader"],
  },

  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    warmup: { clientFiles: ["./src/main.ts"] },
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: [
        "**/src-tauri/**",
        "**/server/**",
        "**/engines/**",
        "**/dist/**",
        "**/docs/**",
        "**/scripts/**",
        "**/models/**",
      ],
    },
  },
}));
