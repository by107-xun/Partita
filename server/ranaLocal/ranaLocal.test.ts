import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { _setRanaConfigFileForTest, activeRanaRoute, ranaConfigView, ranaRequest, saveRanaStoredConfig } from "../rana";
import {
  _setRanaAuthDirForTest,
  clearPlatformAuth,
  getPlatformAuthView,
  getPlatformCookieHeader,
  parseCookieInput,
  savePlatformAuth,
  validatePlatformCookies,
} from "./authStore";
import { importRanaPlatformCookie, pollBilibiliQrLogin, startBilibiliQrLogin } from "./loginFlow";
import {
  _setBuiltinRanaDbForTest,
  builtinRanaStats,
  closeBuiltinRanaStore,
  handleBuiltinRanaGet,
  initBuiltinRanaStore,
  upsertBuiltinRanaItem,
} from "./store";
import { generateBuiltinRanaDailyDigest, generatePendingBuiltinNotes, syncBilibiliFavorites, syncDouyinFavorites } from "./syncEngine";

let tmpDir = "";

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-rana-local-test-"));
  _setRanaAuthDirForTest(tmpDir);
  _setBuiltinRanaDbForTest(path.join(tmpDir, "rana-local.db"));
  _setRanaConfigFileForTest(path.join(tmpDir, "rana-config.json"));
  initBuiltinRanaStore({ dbPath: path.join(tmpDir, "rana-local.db") });
});

afterEach(() => {
  closeBuiltinRanaStore();
  _setBuiltinRanaDbForTest(null);
  _setRanaAuthDirForTest(null);
  _setRanaConfigFileForTest(null);
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {  }
});

test("authStore: B站与抖音 Cookie 使用 AES-256-GCM 静态加密，落盘文件与前端视图绝不泄露明文", () => {
  const rawSecret = "SESSDATA=fake_sess_token_9988776655; bili_jct=fake_csrf_112233; DedeUserID=12345678";
  const parsed = parseCookieInput(`Cookie: ${rawSecret}`);
  assert.equal(parsed.SESSDATA, "fake_sess_token_9988776655");
  assert.equal(parsed.DedeUserID, "12345678");

  const saved = savePlatformAuth("bilibili", parsed, {
    accountName: "测试阿婆主",
    accountId: "12345678",
    loginMethod: "qrcode",
  });
  assert.equal(saved.ok, true);
  assert.equal(saved.view.loggedIn, true);
  assert.equal(saved.view.accountName, "测试阿婆主");

  const onDisk = fs.readFileSync(path.join(tmpDir, "rana-auth.json"), "utf8");
  assert.equal(onDisk.includes("fake_sess_token_9988776655"), false);
  assert.equal(onDisk.includes("fake_csrf_112233"), false);

  const viewJson = JSON.stringify(getPlatformAuthView("bilibili"));
  assert.equal(viewJson.includes("fake_sess_token"), false);

  const header = getPlatformCookieHeader("bilibili");
  assert.match(header, /SESSDATA=fake_sess_token_9988776655/);

  const cleared = clearPlatformAuth("bilibili");
  assert.equal(cleared.loggedIn, false);
  assert.equal(getPlatformCookieHeader("bilibili"), "");
});

test("authStore: 拒绝仅游客 Cookie 的抖音登录态与缺 SESSDATA 的 B站导入，支持 JSON 数组解析", () => {
  const guestDy = parseCookieInput("ttwid=guest_only_value_1234567890; msToken=abc");
  assert.equal(validatePlatformCookies("douyin", guestDy).ok, false);

  const realDy = parseCookieInput(JSON.stringify([
    { name: "sessionid_ss", value: "dy_sess_abcdef123456" },
    { name: "ttwid", value: "dy_ttwid_123456" },
  ]));
  assert.equal(validatePlatformCookies("douyin", realDy).ok, true);

  const badBili = parseCookieInput("buvid3=only_guest");
  assert.equal(validatePlatformCookies("bilibili", badBili).ok, false);
});

test("loginFlow: B站官方扫码二维码生成与轮询登录成功自动加密保存", async () => {
  let pollStep = 0;
  const mockFetch = (async (url: string | URL) => {
    const u = String(url);
    if (u.includes("qrcode/generate")) {
      return new Response(JSON.stringify({
        code: 0,
        data: { url: "https://passport.bilibili.com/h5-app/passport/login/scan?navhide=1&qrcode_key=qk_demo_001", qrcode_key: "qk_demo_001" },
      }), { status: 200 });
    }
    if (u.includes("qrcode/poll")) {
      pollStep++;
      if (pollStep === 1) {
        return new Response(JSON.stringify({ code: 0, data: { code: 86101, message: "未扫码" } }), { status: 200 });
      }
      if (pollStep === 2) {
        return new Response(JSON.stringify({ code: 0, data: { code: 86090, message: "二维码已扫码未确认" } }), { status: 200 });
      }
      return new Response(JSON.stringify({
        code: 0,
        data: {
          code: 0,
          url: "https://passport.biligame.com/x/passport-login/web/crossDomain?DedeUserID=424242&SESSDATA=qr_sess_token_889900&bili_jct=qr_jct_123",
        },
      }), { status: 200 });
    }
    if (u.includes("/x/web-interface/nav")) {
      return new Response(JSON.stringify({
        code: 0,
        data: { isLogin: true, uname: "星光漫游者", mid: 424242 },
      }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;

  const started = await startBilibiliQrLogin(mockFetch);
  assert.equal(started.ok, true);
  assert.equal(started.status, "waiting");
  assert.ok(started.qrDataUrl?.startsWith("data:image/png;base64,"));

  const p1 = await pollBilibiliQrLogin(started.qrcodeKey, mockFetch);
  assert.equal(p1.status, "waiting");

  const p2 = await pollBilibiliQrLogin(started.qrcodeKey, mockFetch);
  assert.equal(p2.status, "scanned");

  const p3 = await pollBilibiliQrLogin(started.qrcodeKey, mockFetch);
  assert.equal(p3.ok, true);
  assert.equal(p3.status, "confirmed");
  assert.equal(p3.auth?.accountName, "星光漫游者");
  assert.equal(p3.auth?.accountId, "424242");
  assert.match(getPlatformCookieHeader("bilibili"), /SESSDATA=qr_sess_token_889900/);
});

test("syncEngine + store + ranaRequest: B站/抖音同步、笔记与日报生成，进程内零延迟满足 Rana Read API v1", async () => {
  const mockFetch = (async (url: string | URL) => {
    const u = String(url);
    if (u.includes("/x/web-interface/nav")) {
      return new Response(JSON.stringify({ code: 0, data: { isLogin: true, uname: "收藏家", mid: 777 } }), { status: 200 });
    }
    if (u.includes("/x/v3/fav/folder/created/list-all")) {
      return new Response(JSON.stringify({
        code: 0,
        data: { list: [{ id: 101, title: "AI与编程", media_count: 2 }] },
      }), { status: 200 });
    }
    if (u.includes("/x/v3/fav/resource/list")) {
      return new Response(JSON.stringify({
        code: 0,
        data: {
          medias: [
            {
              bvid: "BV1demo001",
              title: "30分钟彻底讲懂 SQLite FTS5 检索引擎",
              intro: "从倒排索引到 BM25 排序实战讲解",
              fav_time: 1760000000,
              duration: 1800,
              upper: { name: "代码工坊" },
            },
            {
              bvid: "BV1demo002",
              title: "手把手做一套桌宠骨骼绑定工作流",
              intro: "包含分层蒙皮与眨眼曲线调参",
              fav_time: 1760003600,
              duration: 900,
              upper: { name: "二维工坊" },
            },
          ],
        },
      }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;

  await importRanaPlatformCookie("bilibili", "SESSDATA=bili_valid_sess_123456; DedeUserID=777", mockFetch);
  await importRanaPlatformCookie("douyin", "sessionid_ss=dy_valid_sess_abcdef; ttwid=dy_t_123", mockFetch);

  const bSync = await syncBilibiliFavorites({ fetchImpl: mockFetch, delayMs: 0 });
  assert.equal(bSync.ok, true);
  assert.equal(bSync.upserted, 2);

  const dSync = await syncDouyinFavorites({
    extractFromCdp: async () => ({
      ok: true,
      note: "ok",
      items: [
        {
          id: "dy:9988776655",
          externalId: "9988776655",
          url: "https://www.douyin.com/video/9988776655",
          title: "极简桌面收纳与灯光氛围布置灵感",
          author: "桌搭日记",
          rawText: "极简桌面收纳与暖白灯带布置技巧",
        },
      ],
    }),
  });
  assert.equal(dSync.ok, true);
  assert.equal(dSync.upserted, 1);

  const noted = await generatePendingBuiltinNotes({ enableAi: false });
  assert.equal(noted, 3);

  const dg = await generateBuiltinRanaDailyDigest({ enableAi: false });
  assert.equal(dg.ok, true);
  assert.equal(dg.itemCount, 3);

  const st = builtinRanaStats();
  assert.equal(st.totalItems, 3);
  assert.equal(st.bilibiliCount, 2);
  assert.equal(st.douyinCount, 1);
  assert.equal(st.digestCount, 1);

  upsertBuiltinRanaItem({
    id: "bili:BV1otp",
    platform: "bilibili",
    title: "账号安全演示",
    rawText: "验证码 849201 请勿泄露",
  });
  const itemRes = handleBuiltinRanaGet("/api/v1/library/item", { id: "bili:BV1otp", view: "raw" });
  assert.equal(itemRes.ok, true);
  assert.equal(JSON.stringify(itemRes.body).includes("849201"), false);

  saveRanaStoredConfig({ mode: "builtin", builtinEnabled: true });
  assert.equal(activeRanaRoute(), "builtin");
  const cfgView = ranaConfigView();
  assert.equal(cfgView.activeRoute, "builtin");
  assert.equal(cfgView.ready, true);
  assert.equal(cfgView.accounts.bilibili.loggedIn, true);
  assert.equal(cfgView.accounts.douyin.loggedIn, true);

  const searchRes = await ranaRequest("/api/v1/library/search", { q: "FTS5", view: "both", limit: "5" });
  assert.equal(searchRes.ok, true);
  const items = (searchRes.body as { items: Array<{ item: { title: string } }> }).items;
  assert.ok(items.some((x) => x.item.title.includes("FTS5")));

  const digestsRes = await ranaRequest("/api/digests", { limit: "3" });
  assert.equal(digestsRes.ok, true);
  assert.ok(((digestsRes.body as { digests: unknown[] }).digests).length >= 1);
});
