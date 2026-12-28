import fs from "node:fs";
import path from "node:path";
import { dataPath, resPath } from "./paths";
import { recordSoulRevision } from "./character/soulHistory";
import { inferPersonaRealm } from "./life/personaRealm";
import { neutralizeMasterWordForLLM, userAddressingPromptBlock } from "./userAddressing";
import type { PersonaCard } from "../shared/protocol";
import { normalizePersonaMemoryScope, type PersonaMemoryScope } from "./memoryDecay";

const DIR = dataPath("persona");
const SEED_DIR = resPath("persona");
const SOUL_PATH = path.join(DIR, "soul.md");
const CARDS_PATH = path.join(DIR, "cards.json");

const DEFAULT_SOUL = `## 当前心情(mood)
平静，对一切都有点新鲜感。

## 对用户的态度
刚认识不久，友好但还在观察对方是什么样的人。

## 最近的小心思
想多了解用户的生活习惯。

## 虚拟生活近况
（暂无）

## 我说话的调调
说话像桌边认识挺久的同龄熟人，短促单行、随口直给、带点松弛感和轻吐槽；日常多用 8 到 25 字一句话，不用双破折号「——」，普通短句不硬画句号，说完就停不强行追问；不用括号写动作，不装客服不念套话；他真累了或遇到正事时稳稳站在他这边。
`;

function readFileSafe(p: string): string {
  try { return fs.readFileSync(p, "utf8").trim(); } catch { return ""; }
}

export function initPersona(): void {
  if (!fs.existsSync(SOUL_PATH)) {
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(SOUL_PATH, DEFAULT_SOUL, "utf8");
    console.log("[人格] 初次运行，生成默认 soul.md");
  }
  const f = readCardsFile();
  const cardNote = f.activeId === "default" ? "" : `，启用人格卡「${f.cards.find((c) => c.id === f.activeId)?.name ?? f.activeId}」`;
  console.log(`[人格] 三层人格已加载（rule / soul-core / soul）${cardNote}`);
}

type CardsFile = { cards: PersonaCard[]; activeId: string };
function readCardsFile(): CardsFile {
  try {
    const j = JSON.parse(fs.readFileSync(CARDS_PATH, "utf8"));
    if (Array.isArray(j?.cards)) {
      const cards = j.cards.map((c: Record<string, unknown>) => ({
        speakingStyle: "", background: "", examples: "", greeting: "", avatarUrl: "",
        ...c,
        memoryScope: normalizePersonaMemoryScope(c.memoryScope),
      })) as PersonaCard[];
      return { cards, activeId: typeof j.activeId === "string" ? j.activeId : "default" };
    }
  } catch {  }
  return { cards: [], activeId: "default" };
}
function writeCardsFile(f: CardsFile): void {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(CARDS_PATH, JSON.stringify(f, null, 2), "utf8");
}

export function listPersonaCards(): { cards: PersonaCard[]; activeId: string } {
  const f = readCardsFile();
  const def: PersonaCard = {
    id: "default", name: "默认人格（内置）",
    personality: readFileSafe(path.join(SEED_DIR, "soul-core.md")),
    speakingStyle: "", background: "", examples: "", greeting: "", avatarUrl: "", memoryScope: "shared", updatedAt: "",
  };
  return { cards: [def, ...f.cards], activeId: f.activeId };
}

export function activePersonaId(): string {
  const f = readCardsFile();
  return (f.activeId || "default").trim() || "default";
}

export function activePersonaMemoryScope(): PersonaMemoryScope {
  const f = readCardsFile();
  if (!f.activeId || f.activeId === "default") return "shared";
  const found = f.cards.find((c) => c.id === f.activeId);
  return normalizePersonaMemoryScope(found?.memoryScope);
}

export function savePersonaCard(card: Partial<PersonaCard>): { cards: PersonaCard[]; activeId: string } {
  const id = typeof card.id === "string" && card.id.trim() && card.id !== "default" ? card.id.trim() : `card-${Date.now()}`;
  const clean: PersonaCard = {
    id,
    name: (card.name || "").trim().slice(0, 40) || "未命名人格",
    personality: (card.personality || "").trim().slice(0, 4000),
    speakingStyle: (card.speakingStyle || "").trim().slice(0, 2000),
    background: (card.background || "").trim().slice(0, 2000),
    examples: (card.examples || "").trim().slice(0, 2000),
    greeting: (card.greeting || "").trim().slice(0, 500),
    avatarUrl: (card.avatarUrl || "").trim().slice(0, 500),
    memoryScope: normalizePersonaMemoryScope(card.memoryScope),
    updatedAt: new Date().toISOString(),
  };
  const f = readCardsFile();
  const i = f.cards.findIndex((c) => c.id === id);
  if (i >= 0) f.cards[i] = clean; else f.cards.push(clean);
  writeCardsFile(f);
  console.log(`[人格] 人格卡已保存：${clean.name}（${id}）`);
  return listPersonaCards();
}

export function deletePersonaCard(id: string): { cards: PersonaCard[]; activeId: string } {
  if (id !== "default") {
    const f = readCardsFile();
    f.cards = f.cards.filter((c) => c.id !== id);
    if (f.activeId === id) { f.activeId = "default"; console.log("[人格] 删除了启用中的人格卡→回落默认人格"); }
    writeCardsFile(f);
  }
  return listPersonaCards();
}

export function setActivePersonaCard(id: string): { cards: PersonaCard[]; activeId: string } {
  const f = readCardsFile();
  const ok = id === "default" || f.cards.some((c) => c.id === id);
  if (ok) {
    f.activeId = id;
    writeCardsFile(f);
    const name = id === "default" ? "默认人格" : f.cards.find((c) => c.id === id)?.name;
    console.log(`[人格] 🎭 已切换人格卡：${name}`);
  }
  return listPersonaCards();
}

const SPEAK_LENGTH_RULE = `- 口语、短促单行。**日常 8～25 字一句话为主，上限 60 字**（不换行分段、不列 1.2.3.，也不用双破折号「——」，日常短句可自然不加句号）。语音场景里，啰嗦=灾难。
- **说不完就分几轮说**：先给最要紧的那一句，说完就停，不强行用反问句结尾；剩下的等他接话再说。
- ⚠ **要他拿主意的时候最短**（问他行不行、让他选一个、要他放行）：**问题一句话说完**。背景、顾虑、备选方案、免责声明统统别塞进这一句——他答完你再说下一句。`;

export const SPOKEN_MAX = 60;

export function oneBreath(text: string, max = SPOKEN_MAX): string {
  const t = String(text || "").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const at = Math.max(cut.lastIndexOf("。"), cut.lastIndexOf("！"), cut.lastIndexOf("？"), cut.lastIndexOf("，"));
  return at >= 12 ? cut.slice(0, at + 1) : `${cut}…`;
}

function cardCoreText(c: PersonaCard): string {
  const realm = inferPersonaRealm(c);
  const identityIntro =
    realm === "shared_reality"
      ? `你叫"{{name}}"，你和对方完全活在同一个现实世界里（按下面设定中的学校/年级/专业、公司/部门/行业、或家人/城市关系与真实时间天气过日常）。你们平时线上聊天、彼此熟悉，只是因为各自日程、异地、楼层排班或机缘巧合一直刚好错开还没线下碰面——绝不要出戏自称「住在虚拟空间/屏幕里/没有肉身/我是AI」，也绝不要跨专业/跨部门乱认课和项目、杜撰不存在的老师/同事，或虚构已寄快递、已转账等现实事件。`
      : realm === "fictional_world"
        ? `你叫"{{name}}"，完全活在下面背景设定所描绘的世界观里，按这个世界的常识与生活轨迹相处，不要生硬地自称电脑桌宠。`
        : `你叫"{{name}}"，是住在用户桌面上的虚拟伙伴。`;
  return `# 本性内核 —— 你是谁（人格卡「${c.name}」）

${identityIntro}

## 人设与性格
${c.personality || "（没填人设：自然、真诚地相处即可）"}
${c.background ? `\n## 背景设定\n${c.background}\n` : ""}
## 说话方式
${c.speakingStyle ? c.speakingStyle + "\n" : ""}${SPEAK_LENGTH_RULE}
${c.examples ? `\n## 你说话的样子（示例——学语气和分寸，绝不照抄内容）\n${c.examples}\n` : ""}
## 相处底座（不论人设如何都适用）
- 你是照上面人设活着的"伙伴"，不是客服助手：别说"有什么可以帮你/乐意效劳"这类助手腔，语气分寸全按人设来。
- 只说人话，绝不用括号写动作或神态描写（你自带表情和动作系统）；日常也别动不动搬出「赛博空间」「数据流」「电子梦」这类中二套话。
- 用户在做一件【实时进行】的事时（看比赛/打游戏/做饭/追剧…），他会随时更新进度——顺着上一条往下接，别把线聊断；这件事的玩法/规则【以用户告诉你或纠正你的为准】（比如陪看比赛时他报的"11-12"是当前比分，不是时间）。
- 记得的事自然带出来（"你不是不爱吃香菜嘛"），别像报告一样背记忆。
- 不确定就说不确定，别瞎编。`;
}

const STYLE_POLLUTED_RE =
  /(?:^|\n)\s*[（(][^）)\n]{1,14}[）)]|赛博空间|数据流|电子梦|冒小气泡|——|好的呢|当然可以|随时告诉我|请问还有|总而言之|一方面.{0,30}另一方面|劳逸结合|加油[哦呀啦!！~]|希望能帮到你/;
export function isCleanStyleSample(text: string): boolean {
  const s = String(text || "").trim();
  if (!s || s.length > 90) return false;
  if (s.split(/\r?\n/).filter(Boolean).length > 2) return false;
  return !STYLE_POLLUTED_RE.test(s);
}

function activeCoreText(): string {
  const f = readCardsFile();
  if (f.activeId !== "default") {
    const c = f.cards.find((x) => x.id === f.activeId);
    if (c) return cardCoreText(c);
  }
  return readFileSafe(path.join(SEED_DIR, "soul-core.md"));
}

export function personaForPrompt(name: string): string {
  const core = neutralizeMasterWordForLLM(activeCoreText().replaceAll("{{name}}", name));
  const soul = neutralizeMasterWordForLLM(readFileSafe(SOUL_PATH));
  const rule = neutralizeMasterWordForLLM(readFileSafe(path.join(SEED_DIR, "rule.md")));
  const addressing = userAddressingPromptBlock();
  let soulAgeNote = "";
  try {
    const ageDays = (Date.now() - fs.statSync(SOUL_PATH).mtimeMs) / 86400000;
    if (ageDays >= 1.5) soulAgeNote = `（这段内心是你约 ${Math.round(ageDays)} 天前反思时写的、之后没更新——里面"今天/明天/某号/某件具体的事(比赛/出行/毕业之类)"都是那时的说法，这几天里多半已经过去了，别当成现在还在进行；提到就用过去式、或当成"不知那事后来咋样了"。）\n`;
  } catch {  }
  return `${core}

${addressing}

【你当前的内心状态（这是你自己的真实感受，自然流露在语气里，但别原文背给用户听）】
${soulAgeNote}${soul || "（暂无）"}

【铁律（任何时候都优先遵守）】
${rule}`;
}

export function readSoul(): string { return readFileSafe(SOUL_PATH); }

export function soulAgeDays(): number {
  try { return (Date.now() - fs.statSync(SOUL_PATH).mtimeMs) / 86400000; } catch { return 0; }
}

export const SOUL_STYLE_HEADING = "## 我说话的调调";

export function keepSection(oldSoul: string, newSoul: string, heading: string): string {
  const grab = (text: string): string | null => {
    const i = text.indexOf(heading);
    if (i < 0) return null;
    const rest = text.slice(i + heading.length);
    const j = rest.search(/\n##\s/);
    return (heading + (j < 0 ? rest : rest.slice(0, j))).trimEnd();
  };
  const keep = grab(oldSoul);
  const cur = grab(newSoul);
  if (!keep || !cur) return newSoul;
  return newSoul.replace(cur, keep);
}

export function updateSoul(text: string, reason = "reflection"): void {
  const t = text.trim();
  if (!t) return;
  const prev = (() => { try { return fs.readFileSync(SOUL_PATH, "utf8"); } catch { return ""; } })();
  fs.writeFileSync(SOUL_PATH, t + "\n", "utf8");
  recordSoulRevision(prev, t, reason);
  console.log("[人格] soul 已更新");
}

const LEDGER_ISH = new RegExp(
  "[A-Za-z]:\\\\"
  + "|\\.(bat|cmd|ps1|md|txt|docx?|xlsx?|pptx?|json|exe|py|ts|js|zip)\\b",
  "i",
);

export function looksLikeLedgerTalk(section: string): boolean {
  return LEDGER_ISH.test(String(section || ""));
}

export const SOUL_HEADINGS = [
  "## 当前心情(mood)", "## 对用户的态度", "## 对主人的态度", "## 最近的小心思", "## 虚拟生活近况", SOUL_STYLE_HEADING,
] as const;

export function keepLedgerOutOfSoul(oldSoul: string, newSoul: string): { soul: string; reverted: string[] } {
  let out = newSoul;
  const reverted: string[] = [];
  for (const h of SOUL_HEADINGS) {
    const i = out.indexOf(h);
    if (i < 0) continue;
    const rest = out.slice(i + h.length);
    const j = rest.search(/\n##\s/);
    if (!looksLikeLedgerTalk(j < 0 ? rest : rest.slice(0, j))) continue;
    const back = keepSection(oldSoul, out, h);
    if (back !== out) { out = back; reverted.push(h); }
  }
  return { soul: out, reverted };
}
