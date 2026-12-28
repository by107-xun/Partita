import fs from "node:fs";
import path from "node:path";
import { unzipSync } from "fflate";
import { importOptionalPackage, loadOptionalPackage } from "../system/optionalModules";

export function safeExtractPath(destDir: string, entry: string): string | undefined {
  const cleaned = entry.replace(/\\/g, "/").split("/").filter((part) => part && part !== "." && part !== "..");
  if (!cleaned.length) return undefined;
  const full = path.normalize(path.join(destDir, ...cleaned));
  const root = path.normalize(destDir);
  return full === root || full.startsWith(root + path.sep) ? full : undefined;
}

export function isRarArchive(fileName: string): boolean {
  return /\.rar$/i.test(fileName);
}

function extractZipWithFflate(archivePath: string, destDir: string): void {
  const raw = fs.readFileSync(archivePath);
  const files = unzipSync(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
  let written = 0;
  for (const [entryName, content] of Object.entries(files)) {
    if (entryName.endsWith("/")) continue;
    const out = safeExtractPath(destDir, entryName);
    if (!out) continue;
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, content);
    written++;
  }
  if (!written) throw new Error("zip 压缩包里没有可解压的有效文件");
}

export async function extractArchive(archivePath: string, destDir: string, originalName = archivePath): Promise<void> {
  if (isRarArchive(originalName)) return extractRar(archivePath, destDir);
  const Seven = loadOptionalPackage<any>("node-7z", "local-connectors");
  const sevenBin = loadOptionalPackage<{ path7za?: string }>("7zip-bin", "local-connectors");
  if (!Seven?.extractFull || !sevenBin?.path7za) {
    if (/\.zip$/i.test(originalName) || /\.iki$/i.test(originalName)) {
      extractZipWithFflate(archivePath, destDir);
      return;
    }
    throw new Error("当前为核心精简版，解压 .7z/.tar 需先在控制台「设置 → 模块与模型」安装「本机文件与文档索引」模块（.zip 可直接导入）");
  }
  await new Promise<void>((resolve, reject) => {
    const stream = Seven.extractFull(archivePath, destDir, { $bin: sevenBin.path7za });
    stream.on("end", () => resolve());
    stream.on("error", (error: unknown) => reject(new Error(describe(error))));
  });
}

async function extractRar(archivePath: string, destDir: string): Promise<void> {
  const unrar = await importOptionalPackage<{ createExtractorFromData?: any }>("node-unrar-js", "local-connectors");
  if (!unrar?.createExtractorFromData) {
    throw new Error("当前为核心精简版，解压 .rar 需先在控制台「设置 → 模块与模型」安装「本机文件与文档索引」模块");
  }
  const data = fs.readFileSync(archivePath);
  const bytes = new Uint8Array(data.byteLength);
  bytes.set(data);
  let extractor;
  try {
    extractor = await unrar.createExtractorFromData({ data: bytes.buffer });
  } catch (error) {
    throw new Error(`rar 打不开：${describe(error)}`);
  }
  let written = 0;
  for (const file of extractor.extract().files) {
    if (file.fileHeader.flags.directory) continue;
    const content = file.extraction;
    if (!content) continue;
    const out = safeExtractPath(destDir, file.fileHeader.name);
    if (!out) continue;
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, content);
    written++;
  }
  if (!written) throw new Error("rar 里面没有解出任何文件（可能加密或已损坏）");
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
