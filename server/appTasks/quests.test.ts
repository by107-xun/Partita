import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { deskResponse } from "./taskDesk";
import { revisionDocument } from "./revisionDocument";
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import { QuestBudget, TaskLimit } from "./questBudget";
import { reloadLlmKeys } from "../llm";
import { exhaustedAgentQuota, resolveDoerModelForAudit, resolveQuestReviewCandidate, verifyMaterial } from "./questModel";
import { _setModelRouterFilesForTest, setSlotConfig } from "../modelRouter";
import { dataDir } from "../paths";
import { initMemory } from "../memory";
import { initTodos, addTodo, closeTodo, todoById } from "../todos";
import { setLocalJudgeOn, setPrivateViaCloud } from "../localModel";
import { saveBackupConfig } from "../filePolicy";
import { setPrivacy } from "../privacy";
import {
  startQuests,
  setQuestBudget,
  submitQuestText,
  adoptQuestReport,
  questPanel,
  tickQuests,
  acceptQuestEvidence,
  checkQuestChild,
  phoneQuestMaterial,
} from "./quests";

test("预算持久化、跨午夜结算、并行预留、关闭付费、重复回执", () => {
  const conn = new Database(":memory:");
  try {
    const a = new QuestBudget(conn),
      b = new QuestBudget(conn);
    assert.equal(a.limit, 5);
    a.setLimit(0.003);
    const settle = a.reserve(12, 150, "day1");
    assert.throws(() => b.reserve(12, 150, "day1"));
    assert.equal(b.used("day2"), 0);
    settle(10, 10);
    settle(10, 10);
    assert.equal(a.used("day1"), 0.0001);
    b.setLimit(0);
    assert.throws(() => a.reserve(1, 1, "day2"));
    assert.throws(() => a.setLimit(-1));
  } finally {
    conn.close();
  }
});
test("Office 修订保留其他单元格、公式、附件和版式", () => {
  const pack=(parts:Record<string,string>)=>Buffer.from(zipSync(Object.fromEntries(Object.entries(parts).map(([k,v])=>[k,strToU8(v)]))));
  const workbook=pack({
    "xl/workbook.xml":'<workbook xmlns="urn:s" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="预算" r:id="r1"/></sheets><calcPr/></workbook>',
    "xl/_rels/workbook.xml.rels":'<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
    "xl/sharedStrings.xml":"<sst><si><t>项目</t></si></sst>",
    "xl/worksheets/sheet1.xml":'<worksheet xmlns="urn:s"><sheetData><row><c r="A1" t="s" s="4"><v>0</v></c><c r="B1"><v>12</v></c><c r="C1"><f>B1*2</f><v>24</v></c></row></sheetData></worksheet>',
    "xl/styles.xml":"<styleSheet/>"
  });
  const edits=[{key:"预算!A1",before:"项目",after:"项目名称"},{key:"预算!B1",before:"12",after:"20"}];
  const newBook=revisionDocument("预算.xlsx",workbook).apply(edits);
  const archive=unzipSync(newBook);
  assert.deepEqual(revisionDocument("预算.xlsx",newBook).context.slice(0,2).map(s=>s.value),["项目名称","20"]);
  assert.match(strFromU8(archive["xl/worksheets/sheet1.xml"]),/<f>B1\*2<\/f>/);
  assert.match(strFromU8(archive["xl/worksheets/sheet1.xml"]),/s="4"/);
  assert.equal(revisionDocument("预算.xlsx",workbook).context[0].value,"项目");
  for(const [file,part,key] of [["任务.docx","word/document.xml","document#1"],["汇报.pptx","ppt/slides/slide2.xml","slide2#1"]]){
    const old=pack({[part]:'<d xmlns="urn:office"><t>原题</t><t>旁注</t></d>',"media/pic":"keep"});
    const data=revisionDocument(file,old).apply([{key,before:"原题",after:"新标题"}]);
    assert.deepEqual(revisionDocument(file,data).context.map(s=>s.value),["新标题","旁注"]);
    assert.equal(strFromU8(unzipSync(data)["media/pic"]),"keep");
  }
});

test("核验拒绝错类型、空材料与模型虚构的引文", async () => {
  const ask = { spec: "带日期的原图", kind: "photo" as const, who: "" };
  const judge = async () => '{"ok":true,"quotes":["12月9日"]}';
  assert.equal(await verifyMaterial(ask, "活动", { kind: "text", text: "12月9日" }, judge), null);
  assert.equal(await verifyMaterial(ask, "活动", { kind: "photo", text: "材料待定" }, judge), null);
  assert.equal(await verifyMaterial(ask, "活动", { kind: "photo", text: "12月9日" }, judge), "12月9日");
});
test("新待办起草 → 手机补料 → 只续跑一次 → 独立模型离线时等核对", async (t) => {
  assert.ok(path.relative(os.tmpdir(), dataDir()).startsWith("partita-test-data-"), "需要隔离的运行时目录");
  initMemory();
  initTodos();
  setPrivacy(false);
  setPrivateViaCloud(false);
  setLocalJudgeOn(true);
  saveBackupConfig({ outDir: dataDir() });
  let drafts = 0;
  t.mock.method(globalThis, "fetch", async (_url: string, opts: RequestInit) => {
    const sys = JSON.parse(String(opts.body)).messages[0].content as string;
    if(sys.includes("任务产出的编辑")){
      const body=JSON.parse(JSON.parse(String(opts.body)).messages[1].content);
      const before=body.当前正文[0].value;
      const content={summary:"按要求调整表述",edits:[{key:"正文",before,after:before+"\n"+body.本轮要求}]};
      return new Response(JSON.stringify({message:{content:JSON.stringify(content)}}));
    }
    const content = sys.includes("交付复核员")
      ? { verdict: "pass", issues: [] }
      : sys.includes("补料子任务")
        ? { ok: true, quotes: ["周三14点在三楼"] }
        : {
            draft: ++drafts === 1 ? "活动安排初稿，时间地点待补。" : "活动定于周三14点在三楼举行。",
            missing: drafts === 1 ? [{ spec: "提供活动时间地点的照片", kind: "photo", who: "" }] : [],
          };
    return new Response(JSON.stringify({ message: { content: JSON.stringify(content) } }));
  });
  const bubbles: string[] = [];
  startQuests(
    () => {},
    (s) => bubbles.push(s),
  );
  const parent = addTodo({ what: "撰写活动报告", origin: "told", discharge: "on_say_done" });
  await tickQuests();
  const get = () => questPanel()!.jobs.find((j) => j.id === "todo:" + parent)!;
  assert.equal(get().stage, "waiting");
  const a = get().asks[0];
  assert.ok(checkQuestChild(a.child));
  assert.equal(todoById(a.child)?.state, "open");
  await acceptQuestEvidence(a.id, { kind: "text", source: "测试", text: "周三14点在三楼" });
  assert.equal(get().stage, "waiting");
  await Promise.all(
    [1, 2].map(() => phoneQuestMaterial(Date.now() + 1, "手机·照片", "photo", "通知：周三14点在三楼")),
  );
  assert.equal(get().stage, "queued");
  assert.equal(todoById(a.child)?.state, "done");
  assert.equal(bubbles.length, 1);
  await tickQuests();
  await tickQuests();
  assert.equal(drafts, 2);
  assert.equal(get().stage, "review");
  assert.equal(todoById(parent)?.state, "open");
  assert.ok(fs.existsSync(path.join(get().folder, "素材", get().asks[0].attachment)));
  assert.ok(fs.existsSync(path.join(get().folder, "产出", get().artifact)));
  adoptQuestReport(get().id, get().title, get().folder, "", {
    status: "done",
    summary: "活动安排已核对",
    produced: [get().artifact],
    at: Date.now(),
    agent: "Claude",
  });
  await tickQuests();
  assert.equal(get().stage, "ready");
  assert.equal(todoById(parent)?.state, "open");
  closeTodo(parent, "done", "主人已确认交付");
  assert.equal(get().stage, "closed");
  const p={request:"fixture",id:get().id};
  const base=deskResponse(p);
  const make=(token:string,instruction:string,digest:string)=>({token,instruction,digest});
  assert.ok(base.preview?.includes("活动"));
  const first={...p,file:base.file,revise:make("test-revision-one","补充讨论安排",base.digest!)};
  deskResponse(first);
  assert.equal(deskResponse(first).turns?.length,1);
  assert.throws(()=>deskResponse({...first,revise:{...first.revise,token:"test-revision-two"}}),/仍在执行/);
  await tickQuests();
  const v2=deskResponse(p);
  assert.equal(v2.turns?.at(-1)?.state,"done");
  assert.ok(v2.preview?.includes("补充讨论安排"));
  assert.equal(deskResponse({...p,file:base.file}).preview,base.preview);
  assert.throws(()=>deskResponse({...p,file:"../非法.md"}),/移走/);
  assert.throws(()=>deskResponse({...p,file:v2.file,revise:make("test-revision-two","补充地点",base.digest!)}),/已变化/);
  deskResponse({...p,file:v2.file,revise:make("test-revision-two","补充地点",v2.digest!)});
  await tickQuests();
  const v3=deskResponse(p);
  assert.equal(v3.turns?.length,2);
  assert.ok(v3.preview?.includes("补充讨论安排\n补充地点"));
  assert.equal(deskResponse({...p,file:v2.file}).preview,v2.preview);
  assert.equal(get().stage,"closed");
});

test("每日预算确认绑定日期、任务和当前暂停，调高限额或重开账本也不能放行其他任务", () => {
  const db = new Database(":memory:");
  try {
    const a = new QuestBudget(db);
    a.setLimit(0.001);
    assert.throws(() => a.reserve(100, 100, "day1", "a"), TaskLimit);
    a.park("a", new TaskLimit("budget", "day1"));
    const token = a.hold("a", "day1")!.token;
    const reopened = new QuestBudget(db);
    reopened.setLimit(1);
    assert.throws(() => reopened.check("b", "day1"), TaskLimit);
    assert.throws(() => reopened.resume("b", token, "day1"));
    assert.throws(() => reopened.resume("a", token, "day2"));
    reopened.resume("a", token, "day1");
    assert.throws(() => reopened.resume("a", token, "day1"));
    const settle = reopened.reserve(200, 900000, "day1", "a");
    settle(100, 300000);
    assert.equal(reopened.used("day1"), 2.4002);
    assert.throws(() => reopened.check("b", "day1"), TaskLimit);
    reopened.finish("a");
    assert.throws(() => reopened.check("a", "day1"), TaskLimit);
    reopened.check("b", "day2");
    reopened.park("b", new TaskLimit("budget", "day1"));
    assert.equal(reopened.hold("b", "day2")!.overBudget, false);
    reopened.resume("b", reopened.hold("b", "day2")!.token, "day2");
    assert.throws(() => reopened.reserve(200, 900000, "day2", "b"), TaskLimit);
  } finally {
    db.close();
  }
});

test("供应商余额用完与临时限流、网络和凭据故障分开提示", () => {
  for (const e of [
    { status: 402 },
    { status: 429, error: { code: "insufficient_quota" } },
    { code: "usage_limit_reached" },
  ])
    assert.equal(exhaustedAgentQuota(e), true);
  for (const e of [{ status: 429, message: "Too many requests" }, { status: 401 }, new Error("fetch failed")])
    assert.equal(exhaustedAgentQuota(e), false);
});

test("首稿被拦后只放行一项，供应商拒绝后停在原步骤，再次改稿需要单独确认", async (t) => {
  assert.ok(path.relative(os.tmpdir(), dataDir()).startsWith("partita-test-data-"));
  initMemory();
  initTodos();
  setPrivacy(false);
  setPrivateViaCloud(true);
  setLocalJudgeOn(true);
  saveBackupConfig({ outDir: dataDir() });
  let paid = 0,
    outOfCredit = true,
    needsDate = false;
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, opts?: RequestInit) => {
    const external = String(url).startsWith("https://api.deepseek.com/");
    const json = (obj: unknown, status = 200) =>
      new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });
    if (!external) return json({ message: { content: JSON.stringify({ verdict: "pass", issues: [] }) } });
    paid++;
    if (outOfCredit) return json({ error: { code: "insufficient_quota", message: "Insufficient Balance" } }, 402);
    const messages = JSON.parse(String(opts!.body)).messages;
    const edit = messages[0].content.includes("任务产出的编辑");
    const doc = edit ? JSON.parse(messages[1].content).当前正文[0] : undefined;
    const answer = edit
      ? { summary: "已改", edits: [{ key: doc.key, before: doc.value, after: "修改后的草稿" }] }
      : { draft: "任务首稿", missing: [] };
    let content: unknown = answer;
    if (messages[0].content.includes("补料子任务")) content = { ok: true, quotes: ["周三下午两点"] };
    else if (needsDate) {
      needsDate = false;
      content = { draft: "活动日期待定", missing: [{ spec: "提供活动日期", kind: "text", who: "" }] };
    }
    return json({
      choices: [{ message: { content: JSON.stringify(content) } }],
      usage: { prompt_tokens: 100, completion_tokens: 100 },
    });
  });
  const key = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "test-only";
  reloadLlmKeys();
  t.after(() => {
    if (key === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = key;
    reloadLlmKeys();
    setPrivateViaCloud(false);
  });
  const bubbles: string[] = [];
  startQuests(
    () => {},
    (s) => bubbles.push(s),
  );
  setQuestBudget(0.0001);
  const add = (what: string) => "todo:" + addTodo({ what, origin: "told", discharge: "on_say_done" });
  const id = add("撰写春季展览报告"),
    other = add("整理读书交流方案");
  const view = (job: string) => deskResponse({ request: "check", id: job });
  const resume = (job: string, token: string) => deskResponse({ request: "resume", id: job, resume: token });
  await tickQuests();
  assert.equal(paid, 0);
  const first = view(id);
  assert.equal(first.hold?.kind, "budget");
  assert.equal(first.files?.length, 0);
  assert.throws(() => resume(other, first.hold!.token));
  resume(id, first.hold!.token);
  await tickQuests();
  assert.equal(paid, 1);
  assert.equal(view(id).hold?.kind, "quota");
  assert.equal(questPanel()!.used, 0);
  await tickQuests();
  assert.equal(paid, 1);
  outOfCredit = false;
  resume(id, view(id).hold!.token);
  await tickQuests();
  await tickQuests();
  assert.equal(view(id).preview, "任务首稿");
  assert.equal(view(other).hold?.kind, "budget");
  assert.equal(questPanel()!.used, 0.001);
  assert.equal(bubbles.filter((s) => s.includes("春季展览报告") && s.includes("今日自动任务预算不足")).length, 1);
  const draft = view(id);
  deskResponse({
    request: "edit",
    id,
    file: draft.file,
    revise: { token: "revision-budget-test", digest: draft.digest!, instruction: "改一下措辞" },
  });
  await tickQuests();
  const pending = view(id);
  assert.equal(pending.hold?.kind, "budget");
  assert.equal(paid, 2);
  resume(id, pending.hold!.token);
  await tickQuests();
  assert.equal(view(id).turns?.length, 1);
  assert.equal(view(id).turns?.[0].state, "done");
  assert.equal(view(id).preview, "修改后的草稿");
  assert.equal(view(other).hold?.kind, "budget");
  needsDate = true;
  resume(other, view(other).hold!.token);
  await tickQuests();
  const ask = questPanel()!.jobs.find((j) => j.id === other)!.asks[0];
  outOfCredit = true;
  await assert.rejects(submitQuestText(ask.id, "活动定在周三下午两点"), /材料已保存/);
  assert.equal(view(other).hold?.kind, "quota");
  outOfCredit = false;
  resume(other, view(other).hold!.token);
  await tickQuests();
  assert.equal(todoById(ask.child)?.state, "done");
});

test("多页模板分批乱序入库，缺页、冲突、同名任务不自动验收，整套按页码保留", async () => {
  assert.ok(path.relative(os.tmpdir(), dataDir()).startsWith("partita-test-data-"));
  initMemory();
  const { initPageStore, pageInfo, pageTarget, stagePage, assembledPages } = await import("./questPages");
  const { default: sharp } = await import("sharp");
  initPageStore();
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "page-test-"));
  fs.mkdirSync(path.join(folder, "素材"));
  const target = { id: 899, title: "整理北坡水系调查", spec: "补齐北坡水系调查模板12页", folder, kind: "file" as const };
  const page = (n: number) => pageInfo("北坡水系调查模板.pptx\n第" + n + "页 共12页")!;
  assert.equal(pageInfo("发于 6/12 上午"), null);
  assert.equal(pageTarget([target, { ...target, id: 900 }], page(2)), undefined);
  assert.equal(pageTarget([target], { ...page(1), doc: "另一份方案" }), undefined);
  const make = async (n: number) => ({ source: "手机·截图", kind: "photo" as const, text: "版式说明#" + n + "。",
    file: { ext: ".png", bytes: await sharp({create: {width: 40, height: 30, channels: 3, background: {r: 10, g: n, b: 210}}}).png().toBuffer() } });
  for (let n = 12; n > 1; n--) {
    const material = await make(n);
    assert.equal(pageTarget([target], page(n))?.id, target.id);
    assert.match(stagePage(target, page(n), material), /还缺/);
    assert.match(stagePage(target, page(n), material), /还缺/);
  }
  assert.equal(await assembledPages(target), null);
  assert.match(stagePage(target, page(1), await make(2)), /冲突/);
  assert.equal(stagePage(target, page(1), await make(1)), "");
  const complete = await assembledPages(target);
  assert.ok(complete);
  assert.ok(complete.text.startsWith("第1页"));
  assert.ok(complete?.text.endsWith("版式说明#12。"));
  assert.equal(complete.file?.ext, ".pdf");
  assert.match(complete.file!.bytes.toString("latin1"), /\/Count 12\b/);
});

test("关闭本机 Ollama 且内置「自己动手」或同族云端模型执行时，独立复核仍能自动匹配异族云端槽位", (t) => {
  const prevSf = process.env.SILICONFLOW_API_KEY;
  const prevDs = process.env.DEEPSEEK_API_KEY;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "quest-model-route-"));
  process.env.SILICONFLOW_API_KEY = "test-sf-key-only";
  delete process.env.DEEPSEEK_API_KEY;
  _setModelRouterFilesForTest({
    routes: path.join(tmpDir, "routes.json"),
    keys: path.join(tmpDir, "keys.json"),
    env: path.join(tmpDir, ".env"),
  });
  setLocalJudgeOn(false);
  setPrivateViaCloud(true);
  setSlotConfig({ id: "chat", mode: "cloud", providerId: "siliconflow", model: "deepseek-ai/DeepSeek-V4.1-Flash" });
  setSlotConfig({
    id: "quest_review",
    mode: "cloud",
    providerId: "siliconflow",
    model: "Qwen/Qwen3.5-35B-A3B",
    fallback: { enabled: true, mode: "local", providerId: "ollama", model: "qwen3.5:4b" },
  });
  t.after(() => {
    if (prevSf === undefined) delete process.env.SILICONFLOW_API_KEY;
    else process.env.SILICONFLOW_API_KEY = prevSf;
    if (prevDs === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = prevDs;
    _setModelRouterFilesForTest(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
    setPrivateViaCloud(false);
    setLocalJudgeOn(true);
  });

  assert.equal(resolveDoerModelForAudit("自己动手"), "deepseek-ai/DeepSeek-V4.1-Flash");
  const forSelf = resolveQuestReviewCandidate("自己动手", false, true);
  assert.ok(forSelf, "关闭 Ollama 时内置自己动手应能找到异族云端复核模型");
  assert.equal(forSelf!.mode, "cloud");
  assert.equal(forSelf!.slotId, "quest_review");
  assert.equal(forSelf!.family, "qwen");

  const forQwen = resolveQuestReviewCandidate("Qwen/Qwen3.5-35B-A3B", false, true);
  assert.ok(forQwen, "quest_review 与执行方同族时应自动回退到异族云端槽位");
  assert.equal(forQwen!.mode, "cloud");
  assert.equal(forQwen!.slotId, "chat");
  assert.equal(forQwen!.family, "deepseek");
});
