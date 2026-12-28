import type { JudgeChat } from "./judge/JudgeChat";

export const SHAPE_PATTERNS: readonly { name: string; re: RegExp }[] = [
  { name: "身份证", re: /(?<!\d)\d{17}[\dXx](?!\d)/ },
  { name: "手机号", re: /(?<!\d)1[3-9]\d{9}(?!\d)/ },
  { name: "银行卡", re: /(?<!\d)\d{16,19}(?!\d)/ },
  { name: "密钥", re: /(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})/ },
];

export function shapeGateHit(text: string): string {
  for (const p of SHAPE_PATTERNS) if (p.re.test(text)) return p.name;
  return "";
}

export interface PrivacyVerdict {
  send: boolean;
  why: string;
}

const PASS: PrivacyVerdict = { send: true, why: "" };

const SYS = `你是隐私过滤器。判断下面这句话里**有没有不该发到外部服务器的私密信息**。

回 BLOCK 的：身份证/银行卡/密码/密钥、家庭住址门牌、病历与就诊细节、
具体薪资数额、他人的私事（别人的病情/离婚/官司/收入）、还没公开的工作机密。

回 OK 的：日常聊天、工作里不敏感的部分、情绪表达、公开信息、技术问题。

⚠ 拿不准回 BLOCK。少发一句没损失，发错一句收不回来。
只回 OK 或 BLOCK。`;

export async function decideCanSend(
  localOnly: JudgeChat, text: string, deep: boolean,
): Promise<PrivacyVerdict> {
  const t = text.trim();
  if (!t) return PASS;

  const shape = shapeGateHit(t);
  if (shape) return { send: false, why: `形状闸·${shape}` };

  if (!deep) return PASS;
  try {
    const out = await localOnly({ maxTokens: 4, temperature: 0, system: SYS, user: t.slice(0, 500) });
    const v = out.toUpperCase();
    if (v.includes("BLOCK")) return { send: false, why: "本机模型·语义" };
    if (!v.includes("OK")) return { send: false, why: "本机模型·没给准话" };
    return PASS;
  } catch {
    return { send: false, why: "本机模型不在·按拦处理" };
  }
}

export function blockedPlaceholder(): string {
  return "（主人刚说了一句，含隐私内容，没有留在这里。）";
}
