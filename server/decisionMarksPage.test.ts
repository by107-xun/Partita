import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { type DecisionItemView, _setMarksFile, decisionMarks, offerKey, saveDecisionMark } from "./decisionMarks";
import { makeHandler, trustedRequest } from "./decisionMarksPage";

const item = (text: string): DecisionItemView => ({ key: offerKey(text), kind: "work_offer", atMs: 1, from: "", text, detail: "", why: "", origin: "", answers: [] });

async function withPage(run: (port: number) => Promise<void>): Promise<void> {
  _setMarksFile(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "marks-page-")), "marks.jsonl"));
  let port = 0;
  const server = http.createServer((req, res) => makeHandler({
    items: async () => [item("要我查一下吗")],
    marks: decisionMarks,
    save: saveDecisionMark,
    html: "<title>点头库</title>",
  }, port)(req, res));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as { port: number }).port;
  try { await run(port); } finally { server.close(); _setMarksFile(null); }
}

function raw(port: number, headers: Record<string, string>, method = "GET", p = "/sheet", body = ""): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: p, headers }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
    req.on("error", reject);
    req.end(body);
  });
}

test("✅ 点头库网页：只认本机这个地址，别的网站和别的 Host 都不认", () => {
  assert.equal(trustedRequest("localhost:18767", undefined, 18767), true);
  assert.equal(trustedRequest("127.0.0.1:18767", "http://127.0.0.1:18767", 18767), true);
  assert.equal(trustedRequest("evil.example:18767", undefined, 18767), false, "改了域名指向本机的那种");
  assert.equal(trustedRequest("localhost:18767", "https://evil.example", 18767), false);
  assert.equal(trustedRequest("localhost:18767", "http://localhost:1420", 18767), false, "别的本机端口也不算");
  assert.equal(trustedRequest(undefined, undefined, 18767), false);
});

test("✅ 点头库网页：打得开页面、读得到表、标了存得下，改主意以最后一次为准", async () => {
  await withPage(async (port) => {
    const base = `http://localhost:${port}`;
    assert.match(await (await fetch(`${base}/`)).text(), /点头库/);
    const sheet = await (await fetch(`${base}/sheet`)).json() as { items: DecisionItemView[]; marks: Record<string, unknown> };
    assert.equal(sheet.items.length, 1);
    const key = sheet.items[0].key;
    const post = (b: unknown) => fetch(`${base}/mark`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });
    assert.equal((await post({ key, label: "quick", note: "查一下就行", at: 10 })).status, 200);
    assert.equal(((await (await fetch(`${base}/sheet`)).json()) as { marks: Record<string, { label: string }> }).marks[key].label, "quick");
    await post({ key, label: "no", note: "", at: 20 });
    assert.equal(decisionMarks()[key].label, "no");
  });
});

test("✅ 点头库网页：别的网站发来的、格式不对的、编号乱写的都存不进去", async () => {
  await withPage(async (port) => {
    const key = offerKey("要我查一下吗");
    const body = JSON.stringify({ key, label: "yes", note: "", at: 5 });
    const type = { "Content-Type": "application/json" };
    assert.equal(await raw(port, { Host: `localhost:${port}`, Origin: "https://evil.example", ...type }, "POST", "/mark", body), 403);
    assert.equal(await raw(port, { Host: `evil.example:${port}`, ...type }, "POST", "/mark", body), 403);
    assert.equal(await raw(port, { Host: `evil.example:${port}` }), 403, "读也不给");
    assert.equal(await raw(port, { Host: `localhost:${port}`, "Content-Type": "text/plain" }, "POST", "/mark", body), 415);
    assert.equal(await raw(port, { Host: `localhost:${port}`, ...type }, "POST", "/mark", "不是 JSON"), 400);
    assert.equal(await raw(port, { Host: `localhost:${port}`, ...type }, "POST", "/mark", JSON.stringify({ key: "../../x", label: "yes", note: "", at: 5 })), 500);
    assert.equal(await raw(port, { Host: `localhost:${port}`, ...type }, "POST", "/mark", `{"note":"${"长".repeat(9000)}"}`), 413);
    assert.equal(await raw(port, { Host: `localhost:${port}` }, "GET", "/owner-decisions.jsonl"), 404);
    assert.deepEqual(decisionMarks(), {});
  });
});
