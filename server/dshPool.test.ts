import assert from "node:assert/strict";
import { test } from "node:test";
import { DshPool, placeKey, placeLabel, type PoolConn } from "./dshPool";

interface FakeTurn { cwd: string; goal: string; done: boolean; finish(text?: string): void; fail(e: Error): void }

function world(opts: { failOpen?: boolean } = {}) {
  const opened: string[] = [];
  const closed: string[] = [];
  const turns: FakeTurn[] = [];
  const conns: { cwd: string; kill(): void }[] = [];
  const open = async (cwd: string): Promise<PoolConn<string, string>> => {
    opened.push(cwd);
    if (opts.failOpen) throw new Error("起不来");
    let dead = false;
    let cur: FakeTurn | null = null;
    conns.push({ cwd, kill: () => { dead = true; } });
    return {
      run: (goal) => new Promise<string>((resolve, reject) => {
        const t: FakeTurn = {
          cwd, goal, done: false,
          finish: (text = `办完：${goal}`) => { if (t.done) return; t.done = true; resolve(text); },
          fail: (e) => { if (t.done) return; t.done = true; reject(e); },
        };
        cur = t;
        turns.push(t);
      }),
      cancel: async () => { cur?.finish("cancelled"); },
      alive: () => !dead,
      close: () => { dead = true; closed.push(cwd); cur?.fail(new Error("ACP connection closed")); },
    };
  };
  const pool = (max = 3, idleMs = 60_000) =>
    new DshPool<string, string>({ open, max, idleMs, cancelled: () => "CANCELLED" });
  const running = () => turns.filter((t) => !t.done);
  return { opened, closed, turns, conns, pool, running };
}

const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };

test("★★★ 上一件办完、进程还闲着 → 这【不叫忙】，下一件必须真派出去", async () => {
  const w = world();
  const p = w.pool();
  const a = p.submit("E:\\agent_test", "建 seam1/seam2", "建 seam1/seam2");
  await settle();
  w.running()[0].finish();
  await a.done;

  assert.equal(p.busy(), false, "进程还活着，可手上没活——这不叫忙");
  assert.equal(p.jobs().length, 0);
  assert.equal(p.openSessions(), 1, "闲着的会话留着，省下一件的冷启动");

  const b = p.submit("E:\\agent_test", "建 seam3/seam4", "建 seam3/seam4");
  await settle();
  assert.equal(w.turns.length, 2, "第二件必须真派出去");
  assert.equal(w.opened.length, 1, "而且接着用那个闲着的会话");
  w.running()[0].finish();
  await b.done;
});

test("★★ 同一个地方 → 排队：一件跑完才轮到下一件，后交代的结果落在最后", async () => {
  const w = world();
  const p = w.pool();
  const a1 = p.submit("E:\\agent_test", "写 hi", "写 hi");
  const a2 = p.submit("e:\\AGENT_TEST\\", "改成 hello", "改成 hello");
  await settle();
  assert.deepEqual(w.running().map((t) => t.goal), ["写 hi"], "同一个地方不许并行——会互相踩");
  assert.equal(p.ahead(a2.id), 1);
  assert.deepEqual(p.jobs().map((j) => j.state), ["running", "queued"]);

  w.running()[0].finish();
  await a1.done;
  await settle();
  assert.deepEqual(w.running().map((t) => t.goal), ["改成 hello"]);
  assert.equal(w.opened.length, 1, "同一个地方只开一个会话");
  w.running()[0].finish();
  await a2.done;
});

test("★★ 不同地方 → 各开一个会话，并行", async () => {
  const w = world();
  const p = w.pool();
  const a = p.submit("E:\\agent_test", "建文件", "建文件");
  const b = p.submit("D:\\下载", "下 7zip", "下 7zip");
  await settle();
  assert.deepEqual(w.running().map((t) => t.goal).sort(), ["下 7zip", "建文件"]);
  assert.equal(p.openSessions(), 2);
  assert.equal(p.ahead(b.id), 0);
  w.running().forEach((t) => t.finish());
  await Promise.all([a.done, b.done]);
});

test("★★ 满了：先腾【闲着的】那个；个个都在忙就等，绝不超开", async () => {
  const w = world();
  const p = w.pool(2);
  const a = p.submit("E:\\a", "A", "A");
  const b = p.submit("E:\\b", "B", "B");
  await settle();
  w.running().find((t) => t.cwd === "E:\\b")!.finish();
  await b.done;
  await settle();

  const c = p.submit("E:\\c", "C", "C");
  await settle();
  assert.deepEqual(w.closed, ["E:\\b"], "腾的是闲着的那个，不是在跑的");
  assert.equal(p.openSessions(), 2);

  const d = p.submit("E:\\d", "D", "D");
  await settle();
  assert.equal(w.opened.includes("E:\\d"), false, "满了还个个在忙，就不许开第三个");
  assert.equal(p.jobs().find((j) => j.goal === "D")!.state, "queued");

  w.running().find((t) => t.cwd === "E:\\a")!.finish();
  await a.done;
  await settle();
  assert.ok(w.closed.includes("E:\\a"));
  assert.ok(w.opened.includes("E:\\d"));
  assert.ok(p.openSessions() <= 2);
  w.running().forEach((t) => t.finish());
  await Promise.all([c.done, d.done]);
});

test("★★ 叫停：排着的当场交回 cancelled、一步都不跑；在跑的发 session/cancel", async () => {
  const w = world();
  const p = w.pool();
  const a1 = p.submit("E:\\a", "A1", "A1");
  const a2 = p.submit("E:\\a", "A2", "A2");
  await settle();
  assert.equal(await p.cancel(), 2);
  assert.equal(await a2.done, "CANCELLED");
  assert.equal(await a1.done, "cancelled");
  assert.equal(w.turns.length, 1, "排着的那件一步都不许跑");
  assert.equal(p.busy(), false);
  assert.equal(p.openSessions(), 1, "叫停不是关会话：下一件还要接着用");
});

test("★ 按编号叫停：只停那一件，别的照跑", async () => {
  const w = world();
  const p = w.pool();
  const a = p.submit("E:\\a", "A", "A");
  const b = p.submit("D:\\b", "B", "B");
  await settle();
  assert.equal(await p.cancel(b.id), 1);
  assert.equal(await b.done, "cancelled");
  assert.deepEqual(w.running().map((t) => t.goal), ["A"]);
  w.running()[0].finish();
  await a.done;
});

test("★ 在等位置的那件被叫停了 → 就别再去开进程", async () => {
  const w = world();
  const p = w.pool(1);
  const a = p.submit("E:\\a", "A", "A");
  await settle();
  const b = p.submit("E:\\b", "B", "B");
  await settle();
  await p.cancel(b.id);
  assert.equal(await b.done, "CANCELLED");
  w.running()[0].finish();
  await a.done;
  await settle();
  assert.equal(w.opened.includes("E:\\b"), false);
});

test("★ 进程自己死了 → 下一件换个新的，不拿死进程当活的", async () => {
  const w = world();
  const p = w.pool();
  const a1 = p.submit("E:\\a", "A1", "A1");
  await settle();
  w.running()[0].finish();
  await a1.done;
  w.conns[0].kill();
  const a2 = p.submit("E:\\a", "A2", "A2");
  await settle();
  assert.equal(w.opened.length, 2);
  w.running()[0].finish();
  await a2.done;
});

test("★ 开不起来 → 这个地方排着的都按失败交回去（调用方好落回自带循环）", async () => {
  const w = world({ failOpen: true });
  const p = w.pool();
  const a1 = p.submit("E:\\a", "A1", "A1");
  const a2 = p.submit("E:\\a", "A2", "A2");
  await assert.rejects(a1.done, /起不来/);
  await assert.rejects(a2.done, /起不来/);
  assert.equal(p.busy(), false);
  assert.equal(p.openSessions(), 0);
});

test("闲够了自己收掉 —— 桌宠不该在后台白养进程", async () => {
  const w = world();
  const p = w.pool(3, 5);
  const a = p.submit("E:\\a", "A", "A");
  await settle();
  w.running()[0].finish();
  await a.done;
  assert.equal(p.openSessions(), 1);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(p.openSessions(), 0);
  assert.deepEqual(w.closed, ["E:\\a"]);
});

test("大脑退出：全收掉，排着的交回 cancelled", async () => {
  const w = world();
  const p = w.pool();
  const a1 = p.submit("E:\\a", "A1", "A1");
  const a2 = p.submit("E:\\a", "A2", "A2");
  await settle();
  p.closeAll("大脑退出");
  assert.equal(await a2.done, "CANCELLED");
  await assert.rejects(a1.done, /closed/);
  assert.deepEqual(w.closed, ["E:\\a"]);
  assert.equal(p.openSessions(), 0);
});

test("placeKey：同一个地方认成同一个，不被大小写和尾斜杠骗", () => {
  assert.equal(placeKey("E:\\Agent_Test\\"), placeKey("e:\\agent_test"));
  assert.notEqual(placeKey("E:\\a"), placeKey("E:\\ab"));
  assert.equal(placeKey(""), "");
});

test("placeLabel：按地方叫；两个地方恰好同名才报全路径", () => {
  assert.equal(placeLabel("E:\\agent_test", ["D:\\下载"]), "agent_test");
  assert.equal(placeLabel("E:\\agent_test\\", []), "agent_test");
  assert.equal(placeLabel("E:\\a\\新建", ["D:\\b\\新建"]), "E:\\a\\新建");
});
