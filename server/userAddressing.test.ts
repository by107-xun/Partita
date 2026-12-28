import assert from "node:assert/strict";
import { test } from "node:test";
import {
  _resetUserAddressingForTest,
  getPetCallName,
  neutralizeMasterWordForLLM,
  setPetCallName,
  userAddressingPromptBlock,
  userPromptTerm,
} from "./userAddressing";
import { personaForPrompt } from "./persona";
import { closenessLabel, relationshipLabel } from "./relationship";

test("🪪 默认未指定称呼：系统统一称「用户」，严禁擅自叫「主人」，并喂入其他人对用户的称呼", () => {
  _resetUserAddressingForTest("");
  assert.equal(getPetCallName(), "");
  assert.equal(userPromptTerm(), "用户");

  const block = userAddressingPromptBlock({ petCallName: "", aliases: ["小陈", "阿明", "Alex"] });
  assert.match(block, /严禁擅自叫「主人」/);
  assert.match(block, /小陈、阿明、Alex/);
  assert.match(block, /生疏阶段不要冒昧直呼过于亲密的绰号/);

  const cleaned = neutralizeMasterWordForLLM("我（主人自己）：下午去交表\n## 对主人的态度\n主人说：别催我");
  assert.doesNotMatch(cleaned, /主人/);
  assert.match(cleaned, /用户本人：下午去交表/);
  assert.match(cleaned, /## 对用户的态度/);
  assert.match(cleaned, /用户说：别催我/);
});

test("🪪 用户指定专属称呼（如「阿明」）：系统提示与清洗出口按指定称呼生效，不擅自叫「主人」", () => {
  _resetUserAddressingForTest("");
  setPetCallName("阿明");
  assert.equal(getPetCallName(), "阿明");
  assert.equal(userPromptTerm(), "阿明");

  const block = userAddressingPromptBlock({ petCallName: "阿明", aliases: ["陈明", "小明"] });
  assert.match(block, /平时称呼对方为「阿明」/);
  assert.match(block, /绝不要擅自改叫「主人」/);
  assert.match(block, /陈明、小明/);

  const cleaned = neutralizeMasterWordForLLM("我（主人自己）：到了\n主人刚递给你看的东西");
  assert.doesNotMatch(cleaned, /主人/);
  assert.match(cleaned, /阿明（用户本人）：到了/);
  assert.match(cleaned, /阿明刚递给你看的东西/);

  assert.match(relationshipLabel(), /你和阿明从/);
  assert.match(closenessLabel(), /你和阿明现在的熟稔程度/);
});

test("🪪 若用户自己明确把称呼设为「主人」，尊重用户选择不强行替换", () => {
  _resetUserAddressingForTest("主人");
  assert.equal(userPromptTerm(), "主人");
  assert.equal(neutralizeMasterWordForLLM("对主人的态度"), "对主人的态度");
  assert.match(userAddressingPromptBlock({ petCallName: "主人" }), /明确指定你平时称呼对方为「主人」/);
});

test("🧬 personaForPrompt 默认不包含「主仆式主人」诱导并注入称呼与关系分寸块", () => {
  _resetUserAddressingForTest("");
  const prompt = personaForPrompt("测试宠");
  assert.match(prompt, /【称呼与关系分寸】/);
  assert.match(prompt, /严禁擅自叫「主人」/);
  assert.doesNotMatch(prompt, /住在主人电脑桌边/);
  assert.doesNotMatch(prompt, /不伤害主人/);
});
