import assert from "node:assert/strict";
import { test } from "node:test";
import { OPEN_JOB_IDLE_MS, focusIsTheJob, followUpOnOpenJob, openJobView, type OpenJob } from "./openJob";

const job = (over: Partial<OpenJob> = {}): OpenJob => ({
  goal: "在D:\\demo文件夹里新建一个bat文件，双击运行后显示文字“你好”",
  lastAt: 1000,
  did: ["跑过 Set-Content D:\\demo\\script.bat"],
  running: false,
  stopped: false,
  ...over,
});

test("★★ 刚办完的 dsh 活也算手上的活 —— 主人挑毛病恰恰是在这时候", () => {
  const v = openJobView(job(), 2000);
  assert.ok(v, "办完两秒就看不见了，那「乱码了」永远接不住");
  assert.equal(v!.done, true);
  assert.match(v!.did, /script\.bat/, "判断器要知道这件活真碰过什么");
});

test("★ 还在跑的 → done=false（判断器那句要说「正在办」，不是「刚办完」）", () => {
  assert.equal(openJobView(job({ running: true }), 2000)!.done, false);
});

test("★ 隔太久 / 被叫停 / 手上没活 → 这一栏不给", () => {
  assert.equal(openJobView(job(), 1000 + OPEN_JOB_IDLE_MS + 1), null, "隔太久那句话多半是新话题");
  assert.equal(openJobView(job({ stopped: true }), 2000), null, "叫停的是他不要了，不是手上的活");
  assert.equal(openJobView(null), null);
});

test("★★★ 焦点说的就是手上这件活 → 不是能记进规则库的场景", () => {
  const j = job({ goal: "在 E:\\agent_test\\killA 里建一个 run.bat，内容是一行 echo hi" });
  assert.equal(focusIsTheJob("在 E:\\agent_test\\killA 里建 run.bat（内容一行 echo hi）", j, 2000), true);
  assert.equal(focusIsTheJob("装 left-pad", job({ goal: "在 E:\\agent_test\\instA 里用 npm 装一个 left-pad" }), 2000), true);
  assert.equal(focusIsTheJob("在 E:\\agent_test\\killA 里建 run.bat", job({ ...j, stopped: true }), 2000), true);
  assert.equal(focusIsTheJob("看 TeamB vs G2 的无畏契约比赛", j, 2000), false);
  assert.equal(focusIsTheJob("在 E:\\agent_test\\killA 里建 run.bat", null, 2000), false);
  assert.equal(focusIsTheJob("在 E:\\agent_test\\killA 里建 run.bat", j, 1000 + OPEN_JOB_IDLE_MS + 1), false);
  const browserJob = job({ goal: "帮我看一下浏览器里的网页表格，然后整理各栏数据", did: [] });
  assert.equal(focusIsTheJob("帮用户在浏览器里查看网页表格并整理各栏数据", browserJob, 2000), true);
  const resumeJob = job({ goal: "可以继续了", did: [], running: true });
  assert.equal(focusIsTheJob("继续做浏览器里还没整理完的表格数据", resumeJob, 2000), true);
  assert.equal(focusIsTheJob("在Playwright浏览器里查看网页列表并翻页整理", resumeJob, 2000), true);
  assert.equal(focusIsTheJob("打无畏契约（VALORANT）", resumeJob, 2000), false);
});

test("★★ 挑毛病 = 接着办：「乱码了哦，检查一下是什么问题」不许掉成闲聊", () => {
  const again = followUpOnOpenJob("乱码了哦，检查一下是什么问题", job(), 2000);
  assert.ok(again, "这句必须被接住");
  assert.match(again!, /bat/, "接着办的得是【那件活】，不能只把抱怨原话交出去");
  assert.match(again!, /乱码/, "他说的毛病也得带上，不然接手的不知道要修什么");
});

test("★ 什么都没碰过 → 没有「结果」可挑毛病，不接", () => {
  assert.equal(followUpOnOpenJob("不对啊", job({ did: [] }), 2000), null);
});

test("★ 手上没活、隔太久、或者被叫停了 → 不接", () => {
  assert.equal(followUpOnOpenJob("乱码了", null, 2000), null);
  assert.equal(followUpOnOpenJob("乱码了", job(), 1000 + OPEN_JOB_IDLE_MS + 1), null, "隔太久就算新话题");
  assert.equal(followUpOnOpenJob("乱码了", job({ stopped: true }), 2000), null, "他亲手停掉的，不许自己又跑起来");
});

test("★ 他在喊停不是在催 —— 「算了不用了」不许被当成接着办", () => {
  for (const t of ["算了", "不用了", "先别弄了", "不管了"]) {
    assert.equal(followUpOnOpenJob(t, job(), 2000), null, t);
  }
});

test("★ 认得窄：道谢、闲扯、长篇都不当挑毛病", () => {
  for (const t of [
    "谢谢啦", "好的", "你今天怎么样", "嗯嗯", "那个电影挺好看的",
    "我今天在公司遇到一件很奇怪的事情说出来你可能都不信总之就是特别离谱的那种不对劲",
  ]) assert.equal(followUpOnOpenJob(t, job(), 2000), null, t);
});
