import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { RANA_BODY_MAX, ranaGet, ranaPathAllowed } from "./cloud/rana";
import { PcEdgeBridge } from "./edge/bridge";
import {
  _setRanaConfigFileForTest,
  activeRanaRoute,
  ranaBrief,
  ranaDigestsBrief,
  ranaItemDetailSnippet,
  ranaLocalGet,
  recentFavLines,
  resolveLocalRanaEndpoint,
  saveRanaStoredConfig,
} from "./rana";

test("📚 云端只放行 rana 文档里那几个只读接口；带 token、参数编码、超大结果不回", async () => {
  assert.equal(ranaPathAllowed("/api/v1/library/search"), true);
  assert.equal(ranaPathAllowed("/api/v1/library/search/../admin"), false);
  assert.equal(ranaPathAllowed("/api/sync"), false);
  const seen: { url: string; token: string }[] = [];
  const fake = (async (url: string, init?: RequestInit) => {
    seen.push({ url, token: String((init?.headers as Record<string, string>)["X-Token"]) });
    return new Response(JSON.stringify({ ok: true, total: 1, items: [] }), { status: 200 });
  }) as unknown as typeof fetch;
  const r = await ranaGet("/api/v1/library/search", { q: "时间 管理", view: "both" }, fake, { port: 9999, token: "t0k" });
  assert.equal(r.ok, true);
  assert.deepEqual(r.body, { ok: true, total: 1, items: [] });
  assert.equal(seen[0].token, "t0k");
  assert.match(seen[0].url, /^http:\/\/127\.0\.0\.1:9999\/api\/v1\/library\/search\?q=%E6%97%B6%E9%97%B4\+%E7%AE%A1%E7%90%86&view=both$/);
  assert.equal((await ranaGet("/api/sync", {}, fake, { port: 1, token: "x" })).error, "这个接口不放行");
  assert.equal((await ranaGet("/api/digests", {}, fake, null)).error, "云端没找到 rana 的配置");
  const big = (async () => new Response("x".repeat(RANA_BODY_MAX + 1))) as unknown as typeof fetch;
  assert.equal((await ranaGet("/api/digests", {}, big, { port: 1, token: "x" })).ok, false);
});

test("📚 检索结果整理给回复看：标平台、有笔记写笔记、明说只是预览；没搜到照实说", () => {
  const s = ranaBrief("时间管理", { total: 3, items: [
    { item: { platform: "bilibili", kind: "video", title: "三招管好时间", url: "https://example.org/v1" }, notes: { available: true, current: true, preview: "# 三招\n> 先列清单" }, raw: { body_available: true, preview: "大家好今天讲" } },
    { item: { platform: "wechat", title: "番茄钟怎么用" }, notes: { available: false }, raw: { body_available: false } },
  ] });
  assert.match(s, /按「时间管理」搜到 3 条，下面是前 2 条。只是预览、不是全文/);
  assert.match(s, /1\. \[B站·video\] 三招管好时间 https:\/\/example\.org\/v1\n {5}笔记：三招 先列清单｜原文：大家好今天讲/);
  assert.match(s, /2\. \[公众号\] 番茄钟怎么用$/);
  assert.match(ranaBrief("没有的词", { total: 0, items: [] }), /没搜到。照实说没搜到，别编/);
});

test("📚 大脑经桥接问 rana：按编号对上回复；云端没有 rana / 超时都回 ok:false 不抛", async () => {
  const sent: { t: string; id?: string }[] = [];
  const bridge = new PcEdgeBridge({ sendControl: (m: unknown) => { sent.push(m as { t: string; id?: string }); return true; }, collectLocalPush: () => ({}) as never } as never);
  assert.equal((await bridge.ranaGet("/api/digests", {})).ok, false, "还没连上云端");
  bridge.handleCloudMessage({ t: "cloud_hello", version: "x", capabilities: ["chat", "rana"], health: {} as never });
  assert.equal(bridge.ranaAvailable(), true);
  const p = bridge.ranaGet("/api/v1/library/search", { q: "a" });
  const req = sent.find((m) => m.t === "edge_rana_get")!;
  bridge.handleCloudMessage({ t: "cloud_rana_result", id: req.id!, ok: true, status: 200, body: { total: 0 } });
  assert.deepEqual(await p, { ok: true, status: 200, body: { total: 0 } });
  const slow = await bridge.ranaGet("/api/digests", {}, 30);
  assert.equal(slow.ok, false);
  assert.match(slow.error ?? "", /超时/);
});

test("🔖 最近收藏：只要这段时间收进来的、有标题的；收进来的时间优先，没有才用平台上的收藏时间", () => {
  const now = Date.parse("2026-12-07T12:00:00+08:00") / 1000;
  const body = { items: [
    { item: { title: "围棋定式入门讲解", platform: "bilibili", first_seen: now - 86400 } },
    { item: { title: "老照片修复教程", platform: "douyin", first_seen: now - 40 * 86400, fav_time: now - 2 * 86400 } },
    { item: { title: "旧的公众号收藏", platform: "wechat", fav_time: now - 3 * 86400 } },
    { item: { title: "短", platform: "bilibili", first_seen: now } },
    { item: { title: "太早的", platform: "bilibili", first_seen: now - 60 * 86400 } },
  ] };
  const got = recentFavLines(body, (now - 30 * 86400) * 1000);
  assert.deepEqual(got.map((l) => [l.text, l.group]), [["围棋定式入门讲解", "B站"], ["旧的公众号收藏", "公众号"]]);
  assert.deepEqual(recentFavLines("坏的", 0), []);
});

test("📚 无服务器本机直连 rana：支持自动读取 .rana/config.json、手填 Token 覆盖与自动云端回退", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-rana-test-"));
  const cfgFile = path.join(tmpDir, "rana-config.json");
  const fakeHome = path.join(tmpDir, "home");
  fs.mkdirSync(path.join(fakeHome, ".rana"), { recursive: true });
  fs.writeFileSync(
    path.join(fakeHome, ".rana", "config.json"),
    JSON.stringify({ port: 9876, token: "file-tok-123" }),
    "utf8",
  );
  _setRanaConfigFileForTest(cfgFile);
  try {
    const saved = saveRanaStoredConfig({ mode: "auto", autoReadFavsyncConfig: true });
    assert.equal(saved.ok, true);
    const epFile = resolveLocalRanaEndpoint(undefined, {}, fakeHome);
    assert.deepEqual(epFile, { baseUrl: "http://127.0.0.1:9876", token: "file-tok-123", source: "local_config_file" });
    assert.equal(activeRanaRoute(undefined, false, epFile), "local");
    assert.equal(activeRanaRoute(undefined, true, epFile), "cloud");

    const savedLocal = saveRanaStoredConfig({
      mode: "local",
      localUrl: "http://127.0.0.1:9123/",
      localToken: "manual-tok-999",
    });
    assert.equal(savedLocal.ok, true);
    const epManual = resolveLocalRanaEndpoint(undefined, {}, fakeHome);
    assert.deepEqual(epManual, { baseUrl: "http://127.0.0.1:9123", token: "manual-tok-999", source: "manual" });
    assert.equal(activeRanaRoute(undefined, true, epManual), "local");

    const bad = saveRanaStoredConfig({ localUrl: "ftp://127.0.0.1:8765" });
    assert.equal(bad.ok, false);

    const seen: { url: string; token: string }[] = [];
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      seen.push({ url, token: String((init?.headers as Record<string, string>)["X-Token"]) });
      return new Response(JSON.stringify({ ok: true, items: [] }), { status: 200 });
    }) as unknown as typeof fetch;
    const okRes = await ranaLocalGet("/api/v1/library/item", { id: "42", view: "both" }, epManual, fakeFetch);
    assert.equal(okRes.ok, true);
    assert.equal(seen[0].token, "manual-tok-999");
    assert.equal(seen[0].url, "http://127.0.0.1:9123/api/v1/library/item?id=42&view=both");

    const blocked = await ranaLocalGet("/api/admin/delete", {}, epManual, fakeFetch);
    assert.equal(blocked.ok, false);
  } finally {
    _setRanaConfigFileForTest(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("📚 专题日报与单条详情片段：清晰格式化且不会编造", () => {
  const digests = ranaDigestsBrief("最近收藏日报", {
    digests: [
      { date: "2026-12-21", title: "AI 工具与效率专题", summary: "整理了 5 条关于本地部署与工作流自动化的收藏。" },
    ],
  });
  assert.match(digests, /2026-12-21/);
  assert.match(digests, /AI 工具与效率专题/);

  const detail = ranaItemDetailSnippet({
    item: { title: "深度笔记示例" },
    notes: { markdown: "## 核心要点\n第一条：保持结构清晰。" },
    raw: { body: "原文正文内容节选。" },
  });
  assert.match(detail, /深度笔记示例/);
  assert.match(detail, /完整笔记摘录/);
  assert.match(detail, /原文摘录/);
});
