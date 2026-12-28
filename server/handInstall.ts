import { spawn } from "node:child_process";
import { KNOWN_HANDS, hiddenHands, resolveBin, type KnownHand } from "./hands";

export const INSTALL_TIMEOUT_MS = 8 * 60_000;

export interface InstallPlan {
  hand: KnownHand;
  command: string;
  undo: string;
}

export function installPlan(handId: string): InstallPlan | null {
  const hand = KNOWN_HANDS.find((h) => h.id === handId);
  if (!hand?.install) return null;
  const { pkg } = hand.install;
  return {
    hand,
    command: `npm install -g ${pkg}`,
    undo: `npm uninstall -g ${pkg}`,
  };
}

export function alreadyInstalled(handId: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const hand = KNOWN_HANDS.find((h) => h.id === handId);
  return Boolean(hand && resolveBin(hand.bin, env));
}

export function suggestHand(env: NodeJS.ProcessEnv = process.env): KnownHand | null {
  const hidden = hiddenHands(env);
  const agents = KNOWN_HANDS.filter((h) => h.kind === "agent" && h.install);
  if (agents.some((h) => !hidden.has(h.id) && resolveBin(h.bin, env))) return null;
  return agents[0] ?? null;
}

const ORDINAL_NEXT_TAIL = /^(?:月|周|星期|礼拜|学期|学年|季度|年|天|日|号|小时|分钟|秒|点|班|站|路口|地方|人|位|名|排|局|把|场|轮|集|期|章|节|页|行|条|句|段|题|问题|阶段|环节|步骤|话题|目标|任务|项目|计划|活动|比赛|视频|节目|东西|周末|假期|寒假|暑假|春天|夏天|秋天|冬天|早上|中午|下午|晚上|回合|课程|会议|老板|客户|甲方|朋友|同学|老师|了|吗|呢|吧|啊|的|就|再|要|去|回|来|到|在|是|有|没|$)/;
const DOWNLOAD_NOUN_TAIL = /^(?:[A-Za-z][A-Za-z0-9._-]*|软件|工具|应用|插件|安装包|安装程序|客户端|程序|脚本|驱动|模型|框架|引擎|命令行|桌面端|播放器|浏览器|编辑器|压缩包|离线包)/;
const DOWNLOAD_REQ_HEAD = /(?:帮我|给我|替我|帮忙|顺便|顺手|再去|再|重新|去|要|想|得)$/;

function hasColloquialDownloadNext(t: string): boolean {
  for (const m of t.matchAll(/下一?个/g)) {
    const idx = m.index ?? 0;
    const head = t.slice(Math.max(0, idx - 6), idx);
    const tail = t.slice(idx + m[0].length);
    if (ORDINAL_NEXT_TAIL.test(tail)) continue;
    if (DOWNLOAD_NOUN_TAIL.test(tail) || DOWNLOAD_REQ_HEAD.test(head)) return true;
  }
  return false;
}

export function looksLikeInstall(text: string): boolean {
  const t = String(text || "").replace(/\s/g, "");
  if (!t) return false;
  if (/(装好了|装完了|装上了没|假装|装作|装一?个(?:傻|死|睡|病|逼|样子|门面|孙子))/.test(t)) return false;
  if (/(安装|下载|装一?个|装上|装到|弄一?个.{0,6}(软件|工具|CLI|命令行)|npm.{0,4}install|pip.{0,4}install|winget|choco)/.test(t)) return true;
  return hasColloquialDownloadNext(t);
}

const INSTALL_NOUNS = /(安装包|安装程序|安装文件|安装器|安装盘|离线包|压缩包|客户端)/g;
const WANTS_A_FILE = /(安装包|安装程序|安装文件|安装器|安装盘|离线包|压缩包|\.exe|\.msi|\.zip|\.dmg|\.pkg|\.deb|\.rpm|\.7z|\.tar|https?:\/\/)/i;
const HAS_LANDING_PLACE = /((?<![A-Za-z0-9])[A-Za-z]:[\\/]|到.{0,20}(文件夹|目录|桌面|盘))/;

export type FetchKind = "install" | "download";

export function fetchKind(said: string, want = ""): FetchKind {
  const s = String(said || "").replace(/\s/g, "");
  const w = String(want || "").replace(/\s/g, "");
  const both = `${s}｜${w}`;
  const acts = (s || w).replace(INSTALL_NOUNS, "＃");
  if (/(安装|装一?个|装上|装到|装好|npm.{0,4}install|pip.{0,4}install|winget|choco)/.test(acts)) return "install";
  if (/(下载|下一?个|下到|拉一?个|拿一?个)/.test(both)
    && (WANTS_A_FILE.test(both) || HAS_LANDING_PLACE.test(both))) return "download";
  return "install";
}

export function fetchRules(kind: FetchKind): string {
  return kind === "download"
    ? `这件事要【把文件弄下来】。\n`
      + `要求：\n`
      + `1. 找到能**直接下**的地址（官网下载页 / 官方仓库 release），不是搜索结果页的地址。\n`
      + `2. 下到**主人指定的位置**；目录不在就先建。⚠ 绝不许下到临时目录了事。\n`
      + `3. 下完确认文件真的在、大小对得上（只有几 KB 多半是下到了错误页）。\n`
      + `4. 说清楚下到哪了、多大。⚠ 这一步只管把文件弄下来，**不用装、也别去装**。`
    : `这件事要【装个东西】。\n`
      + `要求：\n`
      + `1. 先查官方来源（官网 / 官方仓库 / 官方文档）确认这到底是什么、正式名称是什么、官方推荐的安装方式是什么。\n`
      + `2. **按官方说法装**。⚠ 不许凭名字相近就装一个同名包——装错东西比装不上糟得多。\n`
      + `3. 查不到官方来源、或者拿不准是哪个，就**停下来别装**，回来说清楚你查到了什么、卡在哪。\n`
      + `4. 装完验证一下真的能用（能跑起来 / 命令找得到），然后说清楚装到哪了、怎么调用它。`;
}

export function sameInstallTarget(a: string, b: string): boolean {
  const key = (t: string): Set<string> => new Set(
    (String(t || "").toLowerCase().match(/[a-z][a-z0-9._-]{2,}/g) || [])
      .filter((w) => !/^(install|download|setup|npm|pip|winget|choco|cli|exe|msi|the|for|and|version)$/.test(w)),
  );
  const ka = key(a), kb = key(b);
  if (!ka.size || !kb.size) {
    const norm = (t: string): string => String(t || "").replace(/[\s，。！？、~～]/g, "");
    return norm(a) === norm(b) && norm(a).length > 0;
  }
  for (const w of ka) if (kb.has(w)) return true;
  return false;
}

export function handFromText(text: string): KnownHand | undefined {
  const t = String(text || "").toLowerCase().replace(/\s/g, "");
  return KNOWN_HANDS.find((h) => h.install && (
    t.includes(h.bin.toLowerCase()) || t.includes(h.name.toLowerCase().replace(/\s/g, ""))
  ));
}

export interface InstallResult { ok: boolean; note: string; output: string }

export function installVerdict(
  opts: { undo: boolean; code: number | null; found: boolean; name: string; bin: string },
): { ok: boolean; note: string } {
  const { undo, code, found, name, bin } = opts;
  if (undo) {
    if (!found) return { ok: true, note: `${name} 已经卸掉了` };
    return { ok: false, note: code === 0 ? `npm 说卸了，但 ${bin} 还在 PATH 里——可能它不是 npm 装的` : `npm 退出码 ${code}，${name} 还在` };
  }
  if (code !== 0) return { ok: false, note: `npm 退出码 ${code}` };
  if (!found) return { ok: false, note: `npm 说装好了，但 PATH 里还是找不到 ${bin}——可能要重开一个终端才认得到` };
  return { ok: true, note: `装好了，${name} 已经能用` };
}

export type CommandRunner = (
  command: string, onLine: (line: string) => void, timeoutMs: number,
) => Promise<{ code: number | null; output: string }>;

export const spawnRunner: CommandRunner = (command, onLine, timeoutMs) => new Promise((resolve) => {
  let out = "";
  let done = false;
  const finish = (code: number | null): void => {
    if (done) return;
    done = true; clearTimeout(timer);
    resolve({ code, output: out.slice(-2000) });
  };
  const full = `chcp 65001 | Out-Null; [Console]::OutputEncoding=[System.Text.Encoding]::UTF8; ${command}`;
  const child = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", full], { windowsHide: true });
  const timer = setTimeout(() => {
    try { child.kill(); } catch {  }
    onLine(`等了 ${Math.round(timeoutMs / 60_000)} 分钟还没好，先停了`);
    finish(null);
  }, timeoutMs);
  const onData = (b: Buffer): void => {
    const t = b.toString("utf8");
    out = (out + t).slice(-8000);
    for (const line of t.split(/\r?\n/)) { const s = line.trim(); if (s) onLine(s.slice(0, 200)); }
  };
  child.stdout?.on("data", onData);
  child.stderr?.on("data", onData);
  child.on("error", (e) => { onLine(`跑不起来：${e.message}`); finish(null); });
  child.on("exit", finish);
});

export interface RunOpts {
  onLine?: (line: string) => void;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  run?: CommandRunner;
}

export async function runInstall(plan: InstallPlan, opts: RunOpts = {}): Promise<InstallResult> {
  return runPlan(plan, false, opts);
}

export async function runUninstall(plan: InstallPlan, opts: RunOpts = {}): Promise<InstallResult> {
  return runPlan(plan, true, opts);
}

async function runPlan(plan: InstallPlan, undo: boolean, opts: RunOpts): Promise<InstallResult> {
  const { onLine = () => {}, timeoutMs = INSTALL_TIMEOUT_MS, env = process.env, run = spawnRunner } = opts;
  const { code, output } = await run(undo ? plan.undo : plan.command, onLine, timeoutMs);
  const v = installVerdict({
    undo, code, name: plan.hand.name, bin: plan.hand.bin,
    found: Boolean(resolveBin(plan.hand.bin, env)),
  });
  return { ...v, output };
}

export type InstallRoute =
  | "hand_now"
  | "self"
  | "ask_hand"
  | "alone";

export function routeUnknownInstall(s: {
  hasHand: boolean;
  askedSameTargetRecently: boolean;
  selfGaveUp: boolean;
}): InstallRoute {
  if (s.hasHand && s.askedSameTargetRecently) return "hand_now";
  if (!s.selfGaveUp) return "self";
  return s.hasHand ? "ask_hand" : "alone";
}
