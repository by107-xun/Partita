import fs from "node:fs";
import { dataPath } from "./paths";
import { recentFacts, type Fact } from "./factLedger";

export const HANDBOOK_PATH = dataPath("handbook.md");

export const DEFAULT_RULES = `- 动手之前先说一句你要干什么，别闷头做完再报。
- 只在主人给的工作目录里动东西，别往别处写。
- 拿不准就问一句，别猜着做——问一句的代价是他回一声，做错的代价是他得收拾。
- 做完要说清楚：东西在哪、叫什么、有多大。别只说"好了"。
- ★ 没做成就说没做成。**绝不许把"我打算做"说成"我做完了"**。`;

export function readRules(file = HANDBOOK_PATH): string {
  try {
    const t = fs.readFileSync(file, "utf8").trim();
    if (t) return t;
  } catch {  }
  return DEFAULT_RULES;
}

export function changedRules(file = HANDBOOK_PATH): string {
  const r = readRules(file).trim();
  return r === DEFAULT_RULES.trim() ? "" : r;
}

export function saveRules(text: string, file = HANDBOOK_PATH): void {
  const body = String(text ?? "").slice(0, 8000);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, body, "utf8");
  if (fs.existsSync(file)) { try { fs.copyFileSync(file, `${file}.bak`); } catch {  } }
  fs.renameSync(tmp, file);
}

export interface HandbookInput {
  builtin: readonly string[];
  hands: readonly string[];
  lore: readonly string[];
  facts: readonly Fact[];
  cwd?: string;
  rules?: string;
}

const KIND_WORD: Record<Fact["kind"], string> = {
  file_write: "写了文件", file_read: "读了", work_start: "起了任务",
  work_done: "办成了", work_failed: "没办成", install: "装东西",
  open: "打开了", search: "搜了", device_act: "操作了设备",
};

export function renderHandbook(input: HandbookInput): string {
  const parts: string[] = ["# 干活总纲", "", "## 规矩", "", (input.rules ?? readRules())];

  if (input.cwd) parts.push("", "## 这次在哪儿干活", "", input.cwd);

  const can: string[] = [];
  if (input.builtin.length) can.push(`- 我自己就会（不用装任何东西）：${input.builtin.join("、")}`);
  if (input.hands.length) can.push(`- 我手上有这几只手可以使唤：${input.hands.join("、")}`);
  if (can.length) parts.push("", "## 我会什么", "", ...can);

  if (input.lore.length) {
    parts.push("", "## 撞出来的经验（照着做，别再撞一遍）", "");
    parts.push(...input.lore.slice(0, 12).map((l) => `- ${l}`));
  }

  if (input.facts.length) {
    parts.push("", "## 我最近实际做过什么", "",
      "⚠ 这一段是**代码记的**，不是我说的——我说过什么不算数，这里写的才是真发生过的。", "");
    parts.push(...input.facts.slice(-14).map(
      (f) => `- ${f.ok ? "" : "（没成）"}${KIND_WORD[f.kind]}：${f.what}`,
    ));
    parts.push("", "**这张单子上没有的事，就是我没做过。** 别把「打算做」记成「做完了」。");
  } else {
    parts.push("", "## 我最近实际做过什么", "", "- （什么都还没做）", "",
      "**这张单子是空的，所以我到这会儿一件事都没办过。** 别说得像我已经办过什么。");
  }
  return parts.join("\n") + "\n";
}

export function buildHandbook(
  opts: { builtin: readonly string[]; hands: readonly string[]; lore: readonly string[]; cwd?: string },
): string {
  return renderHandbook({ ...opts, facts: recentFacts() });
}
