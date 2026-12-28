import fs from "node:fs";
import path from "node:path";
import { TOOL_BRIEF } from "../dshTools.mjs";
import { appCompactDayKey, appMdHm } from "../timezone";

export const TASKS_DIR_NAME = "桌宠任务";
export const OUT_DIR_NAME = "产出";
export const SOURCES_DIR_NAME = "素材";
export const SOURCES_INDEX_NAME = "素材清单.md";
export const LEGACY_SOURCES_MD = "素材.md";

export function sourcesIndexPath(folder: string): string {
  const legacy = path.join(folder, LEGACY_SOURCES_MD);
  return fs.existsSync(legacy) ? legacy : path.join(folder, SOURCES_DIR_NAME, SOURCES_INDEX_NAME);
}

export interface TaskSource { at: number; where: string; text: string }
export interface TaskMaterial { atMs: number; where: string; use: string; quote: string }
export interface TaskMatter {
  said: readonly { at: number; where: string; text: string }[];
  direct: readonly TaskMaterial[];
  maybe: readonly TaskMaterial[];
}

export interface TaskInput {
  matter?: TaskMatter;
  guide?: string;
  ready?: { lines: readonly string[]; done: boolean };
  userTodo: string;
  appTask: string;
  where: string;
  fromMs: number;
  toMs: number;
  sources: readonly TaskSource[];
  raws?: readonly { name: string; text: string; note?: string }[];
  files?: string | null;
  steps?: readonly string[];
  mentioned?: readonly string[];
  quote: string | null;
  agentName: string;
  approvedAt: number;
  lore?: readonly string[];
  knowledgeLines?: readonly string[];
}

const fmt = (ms: number) => appMdHm(ms);

export function folderName(appTask: string, at: number): string {
  const name = appTask.replace(/[\\/:*?"<>|\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 20) || "任务";
  return `${appCompactDayKey(at).slice(4)}-${name}`;
}

export function safeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|\r\n\t]+/g, "_").trim().slice(0, 80) || "素材.txt";
}

export function briefMd(t: TaskInput, folder: string): string {
  const src = path.join(folder, SOURCES_DIR_NAME);
  return `# 任务书：${t.appTask}
${t.guide?.trim() ? `
## 主人交代的做法（最优先）

${t.guide.trim()}

照这个做，顺序和方法都以这里为准；跟下面的写法或你自己的判断不一样时，听这里的。只有「不许编、数字和原话要有出处」不变。这样做不下去就在交接里说清，别自己换办法。
` : ""}
- 这件事：${t.userTodo}
- 从哪来：${t.where}，${fmt(t.fromMs)}${t.toMs - t.fromMs > 90_000 ? ` ～ ${fmt(t.toMs)}` : ""}
- 要你做的：${(t.steps?.length ?? 0) > 1 ? `同一次交代里的这几件，当成一份活一起做（别拆成几份各干各的）：\n${t.steps!.map((s, i) => `  ${i + 1}. ${s}`).join("\n")}` : t.appTask}${t.mentioned?.length ? `\n- 同一次交代里还提到的（主人没逐条认，顺手看看，做不了就在交接里说一声）：\n${t.mentioned.map((s) => `  - ${s}`).join("\n")}` : ""}
- 要交的文件：${t.files ? `${t.files}（` : ""}文档用 Word（.docx）、表格用 Excel（.xlsx）、演示用 PPT（.pptx）、代码给能直接跑的源文件；Markdown 只用来写说明${t.files ? "）" : "，按这件事的需要定交哪几样"}
- 截止：素材里说了就照素材；没说就写【待确认】，别自己定
- 素材放哪：${src}（清单：${path.join(src, SOURCES_INDEX_NAME)}）
- 产出放哪：${path.join(folder, OUT_DIR_NAME)}
- 谁来做：${t.agentName}
${readyMd(t.ready)}${t.knowledgeLines?.length ? `
## 收藏库与相关参考线索（来自 Rana 与本地索引，详稿见 素材/收藏与参考知识.md）

${t.knowledgeLines.map((x) => `- ${x}`).join("\n")}
` : ""}${t.lore?.length ? `
## 这类交付过往攒下来的心得

${t.lore.map((x) => `- ${x}`).join("\n")}
` : ""}
## 先弄清被交代了什么

素材/ 里有那段时间的录音原话（机器转写，人名、专业词常被听成别的字或一串字母，按上下文认出本来是什么）。
要点是桌宠从原话里摘的，可能漏了要紧的交代 —— 以原话为准。认出来的关键词（做什么、关于什么、几号前）写进 交接.md。

## 规矩（有文件产出，一律按「正式」）

1. **找材料**：先在主人电脑里找跟这件事有关的文件（他以前做过的、别人发给他的），也可以上网查。
   用到的每一份都**复制一份**进 素材/（网上下载的放 素材/下载/），然后在 素材清单.md 里加一行：「文件名 —— 原来在哪 / 网址 —— 拿来干什么」。原文件不改、不删、不挪。
2. **有出处**：产出里的每个数字、每句引号里的话，必须能在 素材/ 里的文件找到，或者是主人点过头的。找不到就写【待确认】，不许编。
3. **缺数据**：缺的数据可以先用模拟数据把流程跑通，但模拟的文件名里带「模拟」，产出里、交接.md 里、最后跟主人汇报时都写明：哪些是模拟的、真数据缺什么、该找谁要。绝不能把模拟出来的结果说成真结果。
4. **缺东西**：把缺什么写进 交接.md 的「缺的东西」下面，一条一行、缩进写成「  - 要什么 要找：谁」（主人会在控制台一条条补，补的写进 素材清单.md 的「主人补的」）。做得了的部分先做。
5. **交接**：这次做了什么、用了哪些工具和文件、踩了什么坑、做到哪、卡在哪、下一步，随时写进 交接.md —— 换谁接手都先读它。
6. 只在这个文件夹里写东西；外面的文件只读不改；不替主人发消息。
7. **桌宠自己的工具**（名字是 mcp__partita__…，你手上有就用）：${Object.values(TOOL_BRIEF).join("、")}。要转录音就用它，别自己装语音识别、别传到网上去转。
8. **收工报告**：每趟收尾在文件夹根目录写一份 \`收工报告.json\`（JSON 对象）：\`{"status":"done|progress|need_input|waiting_external|blocked|failed","summary":"一句话说明做了什么/卡在哪","produced":["产出文件名"],"ask":{"text":"最要紧的材料及验收条件","who":"可选","kind":"text|file|photo"},"waiting":{"who":"等谁","reason":"等什么"}}\`。\`交接.md\` 留给人读，代码优先读 \`收工报告.json\`。
`;
}

export function readyMd(r: TaskInput["ready"]): string {
  if (!r?.lines.length) return "";
  const what = r.done
    ? "这件像是**已经做好了**。先打开核对这几份是不是就是要交的东西（能安全带进来的已自动复制到 `素材/电脑里找到的/`，直接打开核对即可，无需越界操作原文件）：要交的每一样都在不在、内容对不对。\n"
      + "**对得上就不要重做**：直接复制一份进 产出/（或基于它整理成要求的交付格式），在 交接.md 写清哪里对上了、还缺什么；只缺一部分就只补缺的那部分。"
      + "对不上才自己做，并在交接里写清为什么不是它。"
    : "这几份跟这件事有关（以前的底稿、参考、做到一半的；能安全带进来的已复制到 `素材/电脑里找到的/`）。先看能不能用：能当底稿就在它上面改（原文件不动），别从头做。";
  return `
## 电脑里找到的（先看这里）

桌宠在主人电脑的文件索引里找到的，跟这件事对得上：

${r.lines.join("\n")}

${what}
`;
}

export function matterMd(m: TaskMatter | undefined): string {
  if (!m) return "";
  const mat = (d: TaskMaterial) => `- ${fmt(d.atMs)} ${d.where}：${d.use}\n  原话：「${d.quote}」`;
  return [
    `## 这件事的几种说法\n\n桌宠把不同地方说的合成了一件事，可能合错；对不上就在交接里说。\n\n${m.said.map((s) => `- ${fmt(s.at)} ${s.where}：${s.text}`).join("\n") || "（没有）"}`,
    `## 这件事的材料\n\n先读这些。\n\n${m.direct.map(mat).join("\n") || "（没有找到）"}`,
    ...(m.maybe.length ? [`## 别的事里的，可能用得上\n\n不是这件事自己的材料，不能直接当依据，用之前先核对。\n\n${m.maybe.map(mat).join("\n")}`] : []),
    "",
  ].join("\n\n");
}

export function sourcesMd(t: TaskInput): string {
  const items = t.sources.map((s, i) => `## ${i + 1}. ${fmt(s.at)} ${s.where}\n\n${s.text}`).join("\n\n");
  const files = (t.raws ?? []).map((r) => `- ${safeFileName(r.name)} —— ${r.note ?? `桌宠录到的原话（${t.where}，${fmt(t.fromMs)} 起）—— 弄清交代了什么`}`);
  return `# 素材清单

这个文件夹里每一份文件都是证据：产出里用到的数字和原话，必须出自这里。
用到主人电脑上的文件、网上下载的东西，复制一份进来（下载的放 下载/），并在下面「文件」里加一行写清从哪来。

## 文件

${files.length ? files.join("\n") : "（还没有）"}

${matterMd(t.matter)}## 桌宠记下的要点

这些是桌宠摘的要点，不是逐字原文；原话见上面的录音原话文件。

${items || "（没有找到）"}

## 主人点头的

- ${fmt(t.approvedAt)}，主人在控制台认了「${t.userTodo}」是他要做的，并让桌宠先做「${t.appTask}」${t.quote ? `\n- 看出这件事的那句：「${t.quote}」` : ""}
`;
}

export function handoffMd(t: TaskInput): string {
  return `# 交接

- 状态：还没开始
- 认出来的交代（做什么、关于什么、几号前）：
- 这次做了什么：
- 用了哪些工具、哪些文件：
- 踩的坑：
- 做到哪了：
- 卡在哪：
- 缺的东西（要主人补的）：
- 下一步：

## 记录

- ${fmt(t.approvedAt)} 建了任务文件夹，交给 ${t.agentName}
`;
}

export function agentInstruction(appTask: string, folder: string): string {
  return `按任务文件夹「${folder}」办：${appTask}。先读 任务书.md、交接.md 和 素材 文件夹（录音原话、素材清单.md），照任务书的规矩做；用到的文件复制进 素材 并记进清单；要交的文件放进「${OUT_DIR_NAME}」；这次做了什么、用了什么、踩了什么坑、缺什么写进 交接.md。`;
}

export function createTaskFolder(root: string, t: TaskInput): string {
  const base = path.join(root, TASKS_DIR_NAME, folderName(t.appTask, t.approvedAt));
  let dir = base;
  for (let k = 2; fs.existsSync(dir); k++) dir = `${base}-${k}`;
  fs.mkdirSync(path.join(dir, OUT_DIR_NAME), { recursive: true });
  fs.mkdirSync(path.join(dir, SOURCES_DIR_NAME, "下载"), { recursive: true });
  fs.writeFileSync(path.join(dir, "任务书.md"), briefMd(t, dir), "utf8");
  fs.writeFileSync(path.join(dir, SOURCES_DIR_NAME, SOURCES_INDEX_NAME), sourcesMd(t), "utf8");
  for (const r of t.raws ?? []) fs.writeFileSync(path.join(dir, SOURCES_DIR_NAME, safeFileName(r.name)), r.text, "utf8");
  fs.writeFileSync(path.join(dir, "交接.md"), handoffMd(t), "utf8");
  return dir;
}
