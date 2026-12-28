import fs from "node:fs";
import path from "node:path";

const RESERVED = new Set(["runtime"]);

export interface AvatarDeleteResult {
  removedDir?: string;
  files: number;
  bytes: number;
  keptForOthers: boolean;
}

export function avatarDirOf(rel: string): string | undefined {
  const clean = rel.trim().replace(/\\/g, "/");
  if (!clean || clean.startsWith("/")) return undefined;
  const top = clean.split("/")[0] ?? "";
  if (!top || top === "." || top === ".." || top.startsWith("_") || top.startsWith(".")) return undefined;
  if (RESERVED.has(top)) return undefined;
  return top;
}

function measure(dir: string): { files: number; bytes: number } {
  let files = 0;
  let bytes = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const inner = measure(full);
      files += inner.files;
      bytes += inner.bytes;
    } else {
      files++;
      bytes += fs.statSync(full).size;
    }
  }
  return { files, bytes };
}

export function deleteImportedAvatar(
  avatarDir: string, rel: string, otherRels: readonly string[],
): AvatarDeleteResult {
  const top = avatarDirOf(rel);
  if (!top) throw new Error("形象路径不合法，拒绝删除");

  const target = path.join(avatarDir, top);
  const inside = path.resolve(target);
  if (inside !== path.resolve(avatarDir, top) || !inside.startsWith(path.resolve(avatarDir) + path.sep)) {
    throw new Error("形象路径越界，拒绝删除");
  }
  if (otherRels.some((other) => avatarDirOf(other) === top)) {
    return { files: 0, bytes: 0, keptForOthers: true };
  }
  if (!fs.existsSync(inside)) return { files: 0, bytes: 0, keptForOthers: false };

  const { files, bytes } = measure(inside);
  fs.rmSync(inside, { recursive: true, force: true });
  return { removedDir: top, files, bytes, keptForOthers: false };
}
