import fs from "node:fs";
import path from "node:path";

const WIN_RENAME_RETRY_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);

export function writeFileAtomic(filePath: string, data: string | Uint8Array): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    if (typeof data === "string") {
      fs.writeFileSync(tmp, data, "utf8");
    } else {
      fs.writeFileSync(tmp, data);
    }
    try {
      fs.renameSync(tmp, filePath);
    } catch (err: any) {
      if (WIN_RENAME_RETRY_CODES.has(String(err?.code || ""))) {
        fs.copyFileSync(tmp, filePath);
        try { fs.rmSync(tmp, { force: true }); } catch {  }
      } else {
        throw err;
      }
    }
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch {  }
    throw err;
  }
}
