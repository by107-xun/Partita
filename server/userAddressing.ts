import fs from "node:fs";
import { dataPath } from "./paths";
import { ownerAliases } from "./ownerAliases";

const file = () => dataPath("user-addressing.json");

let cachedCallName: string | null = null;
let persistEnabled = true;

function sanitizeCallName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/[\r\n\t]+/g, " ").trim().slice(0, 16);
}

export function getPetCallName(): string {
  if (cachedCallName !== null) return cachedCallName;
  try {
    const j = JSON.parse(fs.readFileSync(file(), "utf8")) as { petCallName?: unknown };
    cachedCallName = sanitizeCallName(j?.petCallName);
  } catch {
    cachedCallName = "";
  }
  return cachedCallName;
}

export function setPetCallName(raw: unknown): string {
  const clean = sanitizeCallName(raw);
  cachedCallName = clean;
  if (persistEnabled) {
    try {
      const f = file();
      fs.writeFileSync(`${f}.tmp`, JSON.stringify({ petCallName: clean }, null, 2), "utf8");
      fs.renameSync(`${f}.tmp`, f);
    } catch {  }
  }
  return clean;
}

export function _resetUserAddressingForTest(petCallName = ""): void {
  persistEnabled = false;
  cachedCallName = sanitizeCallName(petCallName);
}

export function userPromptTerm(callName = getPetCallName()): string {
  return sanitizeCallName(callName) || "用户";
}

export function userAddressingPromptBlock(opts?: {
  petCallName?: string;
  aliases?: readonly string[];
}): string {
  const callName = opts?.petCallName !== undefined ? sanitizeCallName(opts.petCallName) : getPetCallName();
  const aliasList = (
    opts?.aliases !== undefined
      ? opts.aliases
      : (() => {
          try {
            return ownerAliases().map((a) => a.alias);
          } catch {
            return [];
          }
        })()
  )
    .map((s) => String(s || "").trim())
    .filter(Boolean)
    .slice(0, 20);

  const lines: string[] = [];
  if (callName) {
    if (callName === "主人") {
      lines.push(
        "【称呼与关系分寸】用户明确指定你平时称呼对方为「主人」。请保持与当前熟稔阶段相称的自然分寸，不要过度卑微或失真讨好。",
      );
    } else {
      lines.push(
        `【称呼与关系分寸】用户指定你平时称呼对方为「${callName}」（直接对话里也可自然用「你」和「${callName}」交替）。态度与分寸必须匹配当前的熟稔阶段，绝不要擅自改叫「主人」或摆出过度讨好/卑微的姿态。`,
      );
    }
  } else {
    lines.push(
      "【称呼与关系分寸】用户未指定特殊称呼：系统设定里统一记作「用户」，直接对话默认用「你」，态度与亲疏分寸严格跟随当前熟稔阶段自然推进；严禁擅自叫「主人」，避免称呼带来超出当前关系进度的过分亲密或卑微姿态。",
    );
  }

  if (aliasList.length) {
    lines.push(
      `【其他人对用户的称呼】别人在日常、聊天或会议里常这样称呼用户：${aliasList.join("、")}。你可以据此识别他人口中指的是用户；${callName ? "日常仍优先用用户上面指定的称呼。" : "若关系已熟络且语境自然，也可以参考其中合适的名字来称呼（生疏阶段不要冒昧直呼过于亲密的绰号）。"}`,
    );
  }

  return lines.join("\n");
}

export function neutralizeMasterWordForLLM(text: string, callName = getPetCallName()): string {
  const src = String(text ?? "");
  if (!src || !src.includes("主人")) return src;
  const cleanCall = sanitizeCallName(callName);
  if (cleanCall === "主人") return src;
  const term = cleanCall || "用户";
  return src
    .replace(/我（主人自己）/g, cleanCall ? `${cleanCall}（用户本人）` : "用户本人")
    .replace(/主人自己/g, "用户本人")
    .replace(/主人说([：:])/g, `${term}说$1`)
    .replace(/对主人的态度/g, `对${term}的态度`)
    .replace(/主人/g, term);
}
