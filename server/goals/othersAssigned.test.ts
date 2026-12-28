import assert from "node:assert/strict";
import { test } from "node:test";
import { assignedToOthers, listedNames, namedOthersOnly, rosterWithoutOwner } from "./othersAssigned";

const OWNER = ["韩小舟", "小舟"];

test("👥 名单里单独列出来的人名：姓开头才算，普通两字词不算", () => {
  assert.deepEqual(listedNames("本周值日：罗亦帆、苏米 扫地拖地"), ["罗亦帆", "苏米"]);
  assert.deepEqual(listedNames("本周 扫地 拖地"), []);
});

test("👥 ① 点了别人、没有他、也没对大家说 → 别人的事", () => {
  const got = namedOthersOnly("本周值日：罗亦帆和苏米负责扫地拖地", OWNER);
  assert.ok(got.includes("罗亦帆") && got.includes("苏米"), got.join(","));
  const bc = namedOthersOnly("从本周开始轮流值日，本周值日生是罗亦帆和苏米两位同学@所有人", OWNER);
  assert.ok(bc.includes("罗亦帆"), "@所有人 只是群发提醒，不算对大家派活");
});

test("👥 ① 名字是事情的去处、或者 @ 了谁（可能是他的群昵称）→ 不下结论（他标的 125 题重放出来的形状，句子是编的）", () => {
  assert.deepEqual(namedOthersOnly("@罗亦帆 明天把表交一下", OWNER), [], "@ 的可能就是他");
  assert.deepEqual(namedOthersOnly("材料最后交到行政楼柯明老师那里", OWNER), [], "交给谁");
  assert.deepEqual(namedOthersOnly("我去问问罗亦帆和苏米", OWNER), [], "问谁");
  assert.equal(assignedToOthers("本周值日：罗亦帆和苏米扫地", [], OWNER, false), "", "私聊不管");
});

test("👥 ① 下面这些都不能拦：点到他 / 对大家说 / 对着你说 / 只有一个普通词", () => {
  assert.deepEqual(namedOthersOnly("本周值日：罗亦帆、韩小舟", OWNER), [], "名单里有他");
  assert.deepEqual(namedOthersOnly("罗亦帆和韩晓舟扫地", OWNER), [], "转写写成同音字也算他");
  assert.deepEqual(namedOthersOnly("罗亦帆统计一下，大家明天前填表", OWNER), [], "对大家说的");
  assert.deepEqual(namedOthersOnly("@所有人 大家明天前把表交给罗亦帆", OWNER), [], "@所有人 + 大家");
  assert.deepEqual(namedOthersOnly("罗亦帆你和苏米对接一下", OWNER), [], "有「你」，不确定在跟谁说");
  assert.deepEqual(namedOthersOnly("周三之前把材料发群里", OWNER), [], "没点人");
});

test("👥 ② 说的是「值班的那批」，名单图里列了好几个人、没有他 → 别人的事", () => {
  const material = ["钱老师 发了图片：[图片] 图上的字：「时间 / 周一 / 周二 / 周三 / 罗亦帆 / 苏米 / 白若溪 / 柯明」"];
  assert.equal(rosterWithoutOwner("原本周三值班的同学直接记入名单，记得填表", material, OWNER), 4);
  const quoted = "钱老师：（回复 钱老师「[图片] 图上的字：周三 罗亦帆 苏米 白若溪」）[引用] 周三值班的同学记得填表";
  assert.equal(rosterWithoutOwner(quoted, [], OWNER), 3, "引用里带着图上的字也算");
});

test("👥 ② 不能拦：名单里有他 / 名单没看过（只有「[图片·还没看]」）/ 名单太短 / 对大家说", () => {
  const withOwner = ["钱老师 发了图片：[图片] 图上的字：「周三 / 罗亦帆 / 韩小舟 / 苏米」"];
  assert.equal(rosterWithoutOwner("周三值班的同学记得填表", withOwner, OWNER), 0);
  assert.equal(rosterWithoutOwner("周三值班的同学记得填表", ["钱老师 发了图片：[图片·还没看]"], OWNER), 0);
  assert.equal(rosterWithoutOwner("周三值班的同学记得填表", ["钱老师 发了图片：[图片] 图上的字：「罗亦帆 / 苏米」"], OWNER), 0);
  assert.equal(rosterWithoutOwner("名单如下，大家都填一下", ["名单：罗亦帆 苏米 白若溪 柯明"], OWNER), 0);
  assert.equal(rosterWithoutOwner("周三值班的同学记得填表", ["名单：罗亦帆 苏米 白若溪 柯明"], []), 0, "称呼表空着：不下结论");
});

test("👥 合起来：给日志一句为什么；不是就空串", () => {
  assert.match(assignedToOthers("本周值日：罗亦帆和苏米扫地", [], OWNER), /罗亦帆/);
  assert.equal(assignedToOthers("明天下午三点交作业", [], OWNER), "");
});
