import assert from "node:assert/strict";
import { test } from "node:test";
import { findNameCandidates, groupBySound, sameSounding } from "./nameCandidates";

const MEETING = [
  "这次主要是晓楠师姐来带大家，然后陈晓楠师姐那边会统一收材料",
  "问卷统计和结果描述由德明和子涵负责，子涵这边先把表做出来",
  "得明师兄说统计和描述要分开写，项目和工作量也要写清楚",
  "后面请德明和晓楠一起对一下",
].join("");

test("★★ 称谓、点人的并排都算强证据：真名字都找得到", () => {
  const strong = findNameCandidates(MEETING).filter((c) => c.strong).map((c) => c.name);
  for (const n of ["晓楠", "陈晓楠", "德明", "子涵", "得明"]) assert.ok(strong.includes(n), `${n} 应该在强候选里：${strong.join(",")}`);
});

test("★★★ 普通词不能混进强候选：「统计和描述」「项目和工作」并排但没在点人", () => {
  const strong = findNameCandidates(MEETING).filter((c) => c.strong).map((c) => c.name);
  for (const n of ["统计", "描述", "项目", "工作"]) assert.ok(!strong.includes(n), `${n} 不该是强候选`);
});

test("三个字的候选得以常见姓氏开头；带代词、虚词、「师」的不算", () => {
  const all = findNameCandidates("卷结果那边你们看一下，和我们一起，师兄师姐都在").map((c) => c.name);
  for (const n of ["卷结果", "我们", "师兄", "兄师"]) assert.ok(!all.includes(n), `${n} 不该是候选`);
});

test("★★ 同音的归一组：读音一样、或者一个是另一个去掉姓", () => {
  assert.ok(sameSounding("德明", "得明"));
  assert.ok(sameSounding("晓楠", "陈晓楠"));
  assert.ok(!sameSounding("晓楠", "子涵"));
  assert.ok(!sameSounding("明", "德明"), "一个字的不算");
  const groups = groupBySound(findNameCandidates(MEETING).filter((c) => c.strong)).map((g) => g.members.map((m) => m.name).sort().join("/"));
  assert.ok(groups.includes("得明/德明"), groups.join(" "));
  assert.ok(groups.includes("晓楠/陈晓楠"), groups.join(" "));
});

test("👥 叫法：姓 + 总 / 哥 / 姐 / 老师 一次就算；老X / 小X 要出现两次；常用词不算（句子是编的）", async () => {
  const { findNicknames, nickSurname } = await import("./nameCandidates");
  const t = "王总说明天开会，老黄你记一下。等了一个小时，老黄还没来。师姐和大哥都在，李老师让交表。小米手机，小于三";
  const got = findNicknames(t).map((c) => `${c.name}${c.strong ? "!" : ""}`);
  assert.ok(got.includes("王总!"));
  assert.ok(got.includes("李老师!"));
  assert.ok(got.includes("老黄"), "老黄出现两次");
  assert.ok(!got.some((n) => /小时|小米|小于|师姐|大哥/.test(n)), `常用词不算：${got.join(",")}`);
  assert.equal(findNicknames("小张来了").length, 0, "老X / 小X 只出现一次不算");
  assert.equal(nickSurname("老黄"), "黄");
  assert.equal(nickSurname("王老师"), "王");
  assert.equal(nickSurname("老大"), "");
  assert.equal(nickSurname("陈晓楠"), "");
});
