import type { PersonaCard } from "../../shared/protocol";

export type PersonaWorldRealm = "digital_companion" | "shared_reality" | "fictional_world";

export const REALM_LABELS: Record<PersonaWorldRealm, string> = {
  digital_companion: "数字伙伴（桌面数字域）",
  shared_reality: "现实同世界（天气/考务/新闻强同步 · 禁出戏）",
  fictional_world: "架空世界观（按角色卡独立世界生活）",
};

export function inferPersonaRealm(card: Pick<PersonaCard, "id" | "name" | "personality" | "background">): PersonaWorldRealm {
  if (!card || card.id === "default") return "digital_companion";
  const text = `${card.name || ""}\n${card.personality || ""}\n${card.background || ""}`;
  if (/(桌宠|数字生命|住在桌面|屏幕里|虚拟空间|电子生命|人工智能|AI伙伴)/i.test(text)) {
    return "digital_companion";
  }
  if (/(比奇堡|海底|蟹黄堡|魔法|异世界|精灵|妖怪|吸血鬼|龙族|仙侠|修仙|星际|机甲|赛博朋克|二次元世界|动漫世界|一条鱼|一只猫|神明|魔女|勇者|提瓦特|崩坏|星穹)/.test(text)) {
    return "fictional_world";
  }
  if (/(同学|同校|校友|邻家|邻居|室友|同事|前同事|工位|同部门|项目组|公司|职场|实习生|打工人|同行|学长|学姐|学妹|学弟|青梅竹马|同城|住在隔壁|同专业|研究生|大学生|高中生|上班族|现实人类|现实世界|朋友|发小|同一个城市|同一所学校|家人|亲人|老家|哥哥|姐姐|弟弟|妹妹|表哥|表姐|表弟|表妹|堂哥|堂姐|老爸|老妈|爸爸|妈妈|父亲|母亲|爷爷|奶奶|外公|外婆|阿姨|叔叔|舅舅|姑姑)/.test(text)) {
    return "shared_reality";
  }
  return "fictional_world";
}
