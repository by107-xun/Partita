import assert from "node:assert/strict";
import { test } from "node:test";
import { appAtDayKey, appHm } from "../timezone";
import { classEndTime } from "../judge/todoJudge";
import { askedAboutObserved } from "../observed/recall";
import { heardForOwner, explicitlyJoking, unclaimedInvitation } from "./ownLine";
import { matchedClosedTodo, obsoleteEventCandidate, type EventTodo } from "../observed/eventTodos";
import type { TodoRow } from "../todos";
import { checkNeed, parseChatTodos } from "./eventOffers";
import { completionProof } from "./recordingCompletion";
import { Completions } from "openai/resources/chat/completions";
import { privateLongJudge } from "../judge/privateLong";
import { privateViaCloudOn, setPrivateViaCloud } from "../localModel";
import { privacyOn, setPrivacy } from "../privacy";
import { looksLikeQuestion, QuestionWatcher } from "../live/trigger";
import type { TimetableEntry } from "../schedule/logic";

test("全员安排、公开邀请、授课期待和玩笑分别处理", () => {
  assert.ok(heardForOwner("全班同学周四下午集合参加参访", [], true));
  assert.ok(heardForOwner("各组整理这周的样本，明天下午汇报", [], true));
  assert.ok(heardForOwner("小组任选一个公开望远镜案例分析并在第18周汇报", [], true));
  assert.ok(heardForOwner("今天的课堂作业下课前提交上来", [], true));
  assert.ok(heardForOwner("期末论文具体要求下周公布", [], true));
  assert.ok(!heardForOwner("小组任选一个公开望远镜案例分析并在第18周汇报", [], false), "不在上课/开会时不因小组二字误收");
  assert.ok(!heardForOwner("有没有同学愿意给活动拍照", [], true));
  assert.ok(!heardForOwner("同学们要掌握这种计算方法", [], true));
  assert.ok(!heardForOwner("各位把图书馆盘下来，开个玩笑", [], true));
  assert.ok(!explicitlyJoking("不是开玩笑的，明天下午交证件"));
  assert.ok(!unclaimedInvitation("有兴趣可以报名，我报名参加"));
});

test("按所指半天的第几门课取结束时间，单节作息单独处理", () => {
  const now = appAtDayKey("2026-12-01", "10:15");
  const entry = (start: string, end: string): TimetableEntry => ({ id: start, course: "实践", weekday: 2, start, end, source: "控制台", createdAt: now });
  const blocks = [entry("08:15","09:45"),entry("13:20","14:55")];
  const end = (text: string, entries = blocks) => classEndTime(text, now, { 5: { start: "13:20", end: "14:05" } }, entries)?.at;
  assert.equal(appHm(Date.parse(end("明明说的是今天下午第一节下课拿材料")!)), "14:55");
  assert.equal(appHm(Date.parse(end("今天下午那节课下课提醒我去领书")!)), "14:55");
  assert.equal(appHm(Date.parse(end("下午第一小节下课领书")!)), "14:05");
  assert.equal(end("今天下午那节课下课领书", [...blocks,entry("15:15","16:55")]), "");
  assert.equal(end("下午第一节下课领书", []), "");
  const inClassNow = appAtDayKey("2026-12-01", "14:40");
  assert.equal(appHm(Date.parse(classEndTime("做一个案例分析，下课前交", inClassNow, {}, blocks)!.at)), "14:55");
  assert.equal(classEndTime("做一个案例分析，下课前交", appAtDayKey("2026-12-01", "12:10"), {}, blocks)?.at, "");
});

test("短前缀等内容说全，识别器收句时最后一题也能触发", () => {
  let words = "大家能不能", end = false;
  const w = new QuestionWatcher({ feed() {}, partial: () => words, endpoint: () => end, reset() {} });
  const pcm = new Int16Array(1600);
  for (let i = 0; i < 10; i++) assert.equal(w.feed(pcm), null);
  words += "比较一下这两种运输方式"; end = true;
  assert.equal(w.feed(pcm)?.tail, words);
  assert.ok(looksLikeQuestion("请解释这两种策略的差异"));
});

test("显式查询才能调手机通知", () => {
  assert.deepEqual(askedAboutObserved("帮我读一下通知栏"), { asked:true, channel:"notify", mine:false });
  assert.equal(askedAboutObserved("我的手机通知已经关了").asked, false);
  assert.notEqual(askedAboutObserved("学校通知开会了吗").channel, "notify");
});

test("核对流程要有先前行动和后续结果，两句均须可回溯", async () => {
  const task = { id: 1, what:"把展板运到礼堂",createdAt:new Date(1000).toISOString() };
  const before = "展板已经装上我们的货车", result = "展板在礼堂已经固定好了";
  const steps = [{ at:2000,text:before },{ at:9000,text:result }];
  const judge = async (req: { system: string }) => {
    assert.match(req.system, /\bjson\b/i, "云端 JSON 模式要求提示词明示输出格式");
    return JSON.stringify({ completed:true,step:0,before,result });
  };
  assert.ok(await completionProof(task, steps, judge));
  assert.equal(await completionProof(task, steps.slice(1), judge), null);
  assert.equal(await completionProof(task, [steps[0],{at:9000,text:"明天再去礼堂"}], judge), null);
  assert.equal(await completionProof(task, steps, async ()=>'{"completed":false}'), null);
});

test("云端长文判断器发送 JSON 对象请求时明确格式，保留调用方指令与证据", async (t) => {
  const wasPrivate = privacyOn();
  setPrivacy(false);
  const wasCloud = privateViaCloudOn();
  t.after(() => { setPrivateViaCloud(wasCloud); setPrivacy(wasPrivate); });
  setPrivateViaCloud(true);
  const previousKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "test-only";
  t.after(() => {
    if (previousKey === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = previousKey;
  });
  const system = "核对两段现场原话是否属于同一件事。";
  const user = "上一段正在装车，这一段已经送达。";
  const transport = t.mock.method(Completions.prototype, "create", async () => ({
    choices: [{ message: { content: '{"completed":false}' } }],
  }));
  await privateLongJudge({ system, user, temperature: 0, maxTokens: 240 });
  assert.equal(transport.mock.callCount(), 1);
  const request = transport.mock.calls[0].arguments[0];
  assert.ok(request);
  const { messages, response_format } = request;
  assert.equal(response_format?.type, "json_object");
  assert.match(String(messages[0].content), /\bJSON\b/i);
  assert.ok(String(messages[0].content).includes(system));
  assert.equal(messages[1].content, user);
});

test("历史候选保留人工选择；待办页和事件页按同一原话同步完成状态", () => {
  const t: EventTodo = { id:"e", at:1000, endAt:4000, where:"随身听·录音", segIds:[], userTodo:"运送展板", appTask:null, quote:"老师说有同学愿意参与展览布置吗", createdAt:5000 };
  assert.ok(obsoleteEventCandidate(t));
  assert.equal(obsoleteEventCandidate({ ...t, verdict:"yes" }), false);
  const quote = "活动用的四块展板请运到礼堂入口交给老师";
  const assignment = { ...t, quote:"小林："+quote };
  const row = { id:8, what:"周五运送展板到礼堂", createdAt:new Date(2000).toISOString(), closedAt:new Date(8000).toISOString(), closedWhy:"已签收", state:"done", originNote:"微信原话（群里）："+quote } as TodoRow;
  assert.equal(matchedClosedTodo(assignment, [row])?.line, "已签收");
  assert.equal(matchedClosedTodo(assignment, [{ ...row, state:"open" }]), undefined);
  assert.equal(matchedClosedTodo(assignment, [row, { ...row, id:9 }]), undefined);
});

test("公开招募的推荐需要具体目标，用户明确接下才进待办", () => {
  const quote = "舞台组招募志愿者，周五负责布展";
  const seg = { from: "微信·展览群", points: ["小路："+quote] };
  const raw = JSON.stringify({ quote, need:"挂着的事要用", goal:1, use:"核对布展岗位的报名时间", todos:[{ what:"参加布展", quote, mine:false }] });
  assert.ok("blocked" in checkNeed(raw, seg, ["校对译稿"]));
  assert.ok("goal" in checkNeed(raw, seg, ["参加艺术节布展"]));
  assert.equal(parseChatTodos(raw, seg.points, undefined, seg.from).length, 0);
  assert.equal(parseChatTodos(raw, [...seg.points, "我（主人自己）：我报名参加布展"], undefined, seg.from).length, 1);
});

test("星空与画像保留长期偏好、社交经历和交付成果", async () => {
  const { hiddenStarReason, operationalMemory } = await import("../../shared/memorySelection");
  assert.ok(operationalMemory("常让助手在桌面复制文件再写入内容"));
  assert.ok(!operationalMemory("默认用 Markdown 文件整理采访"));
  assert.ok(!hiddenStarReason("把正式报告提交给项目组"));
  assert.ok(hiddenStarReason("打游戏时提醒队友去B点拆包"));
  assert.ok(!hiddenStarReason("周末和朋友一起打游戏庆祝生日"));
});
