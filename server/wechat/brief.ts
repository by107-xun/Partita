import fs from "node:fs";
import path from "node:path";
import { privacyOn } from "../privacy";
import { appDayKey } from "../timezone";
import { wechatConfig, wechatDbDirs, wechatOn } from "./source";
import { detectWechatFileSourceDir } from "./syncView";

const WECHAT_REF = /微信|聊天|群里|群聊|私聊|发给我|发来|发过|发的|转发|附件|聊天记录/;
export function mentionsWechat(text: string): boolean { return WECHAT_REF.test(text || ""); }

export function decryptedDir(toolPath: string, fallback: string, read = (p: string) => fs.readFileSync(p, "utf8")): string {
  if (toolPath) {
    try {
      const dir = String((JSON.parse(read(path.join(toolPath, ".wechat_exp_config.json"))) as { last_backup_data_dir?: unknown }).last_backup_data_dir ?? "");
      if (dir) return dir;
    } catch {  }
  }
  return fallback;
}

export function wechatDataBlock(p: { decrypted: string; accountRoots: string[]; dashboardUrl: string; now?: Date }): string {
  const lines: string[] = [];
  const ym = appDayKey((p.now ?? new Date()).getTime()).slice(0, 7);
  if (p.decrypted) {
    lines.push(`· 解好的聊天库（SQLite）：${p.decrypted}\\message\\message_*.db —— 每个会话一张 Msg_<会话 id 的 md5> 表，message_content 可能是 zstd 压缩；联系人 / 群在 ${p.decrypted}\\contact\\ 下`);
  }
  for (const r of p.accountRoots) {
    lines.push(`· 他收到的文件原样在：${r}\\msg\\file\\（本月在 ${r}\\msg\\file\\${ym}\\）和 ${r}\\msg\\attach\\（按月份分）`);
  }
  if (p.dashboardUrl) {
    const u = p.dashboardUrl.replace(/\/+$/, "");
    lines.push(`· 也可以问本机接口：${u}/api/contacts?q=名字（找会话 id）、${u}/api/messages?chat_id=<会话id>&page=1&per_page=200（page=1 是最新的）`);
  }
  if (!lines.length) return "";
  return "【他的微信数据（他同意你读，只读）】\n" + lines.join("\n")
    + "\n规矩：只读、在原处读（数据库用只读方式打开）；别改、删、挪这些文件；别把整个库复制出去 —— 要临时文件放工作目录下的 _tmp，办完删掉。找刚收到的微信文件直接查上面当月/上月 `msg\\file\\YYYY-MM\\`，别扫整块盘。";
}

export function wechatDataBrief(text: string): string {
  if (!wechatOn() || privacyOn() || !mentionsWechat(text)) return "";
  try {
    const cfg = wechatConfig();
    const roots = [...new Set(wechatDbDirs().map((d) => d.replace(/[\\/]+$/, "").replace(/[\\/]db_storage$/i, "")))];
    if (!roots.length) {
      const fileDir = detectWechatFileSourceDir();
      if (fileDir) {
        const accountRoot = path.dirname(path.dirname(fileDir));
        if (accountRoot) roots.push(accountRoot);
      }
    }
    return wechatDataBlock({ decrypted: decryptedDir(cfg.toolPath, cfg.backupOutputDir), accountRoots: roots, dashboardUrl: cfg.dashboardUrl });
  } catch { return ""; }
}
