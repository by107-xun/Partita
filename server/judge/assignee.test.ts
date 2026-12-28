import test from "node:test";
import assert from "node:assert/strict";
import { decideAssignee, needsClaiming, claimAsk, namesThirdParty, claimsSelf } from "./assignee";

test("★★★ 主人给的三条真任务 —— 都落在【待认领】，而且那是对的", () => {
  for (const s of ["等会通知一下", "记得给他发个信息", "去楼上202找一下"]) {
    assert.equal(decideAssignee(s, "unknown").assignee, "unknown", s);
  }
});

test("★★ 指名第三方 → 肯定不是主人的活，直接丢，不用问", () => {
  for (const s of ["让小王去交一下", "叫前台寄出去", "他来弄这个", "交给他吧", "我让小李去填表"]) {
    const c = decideAssignee(s, "unknown");
    assert.equal(c.assignee, "other", s);
    assert.equal(needsClaiming(c), false, s);
  }
});

test("★ 「给我发」的「我」是收件的人，不是揽活的人 —— 真实录音撞到的", () => {
  assert.equal(claimsSelf("你回头记得给我发一份表就行"), false);
  assert.equal(claimsSelf("这个我来弄"), true);
});

test("★ 词里的「请」「让」不是派活 —— 真实录音撞到的", () => {
  const s = "这个申请签完再写你来就行然后到时候你把这一页拿下来到楼上四零八二找李老师就行了";
  assert.equal(namesThirdParty(s), false, "★「申请」不是「请某人」");
  assert.deepEqual(decideAssignee(s, "owner"), { assignee: "other", why: "主人自己说的，他把活派出去了" });
  assert.equal(namesThirdParty("这个转让给他"), false);
});

test("★ 指名第三方压过第一人称 —— 「我让小王去」活是小王的", () => {
  assert.equal(decideAssignee("我让小王去交", "owner").assignee, "other");
  assert.ok(namesThirdParty("我让小王去交"));
});

test("★ 认出是主人说的 —— 三种人称各走各的", () => {
  assert.equal(decideAssignee("我来弄这个表", "owner").assignee, "owner");
  assert.equal(decideAssignee("你去把表填了", "owner").assignee, "other", "★ 主人把活派出去了");
  assert.equal(decideAssignee("明天得把报告交了", "owner").assignee, "owner", "没派给谁 = 他自己的");
});

test("★★★ 认不出说话人 ≠ 说话人不是主人", () => {
  assert.equal(decideAssignee("我来弄这个表", "owner").assignee, "owner");
  assert.equal(decideAssignee("我来弄这个表", "unknown").assignee, "unknown");
  assert.equal(decideAssignee("你去把表填了", "owner").assignee, "other");
  assert.equal(decideAssignee("你去把表填了", "unknown").assignee, "unknown");
});

test("★★★ 「帮我记一下…」不许当成派活 —— 那是他对桌宠说待办最常用的说法", () => {
  for (const s of ["帮我记一下明天要交报告", "麻烦你提醒我晚上八点吃药", "帮忙盯一下下午三点的会", "给我记一下三号要交材料"]) {
    assert.equal(decideAssignee(s, "owner").assignee, "owner", s);
  }
  for (const s of ["帮我记一下明天要交报告", "麻烦你提醒我晚上八点吃药"]) {
    assert.notEqual(decideAssignee(s, "unknown").assignee, "other", s);
  }
});

test("★ 真派出去的还是要认出来", () => {
  assert.equal(decideAssignee("你去把表填了", "owner").assignee, "other");
  assert.equal(decideAssignee("这个交给你了", "owner").assignee, "other");
});

test("★ 待认领那句要短 —— 主人的底线", () => {
  const q = claimAsk("去楼上202找一下", "上午十点");
  assert.ok(q.length <= 30, `问句太长了：${q}`);
  assert.ok(q.includes("去楼上202找一下"), "得带上原话，别让他猜是哪件事");
});
