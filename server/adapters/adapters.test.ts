import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { scanAdapterSafety } from "./safety";
import {
  _resetAdaptersForTest,
  approveAndEnableAdapter,
  dryRunAdapter,
  listAdapters,
  removeAdapter,
  startAdapter,
  stopAdapter,
  writeAdapterManifest,
} from "./supervisor";
import {
  _resetWishesForTest,
  advanceIntegrationWish,
  buildWishSynthesisBrief,
  buildWishWorkOffer,
  createIntegrationWish,
  handleAdapterHttpRequest,
} from "./wishFlow";

const mkTmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "partita-adapter-test-"));

test("🛡 静态安全扫描：拦截进程注入 / Hook / 窃密 / 消息外发 / 目录穿越 / 非白名单命令，放行合规只读插件", () => {
  const root = mkTmp();
  try {
    const okDir = path.join(root, "ok-bridge");
    fs.mkdirSync(okDir, { recursive: true });
    fs.writeFileSync(path.join(okDir, "index.mjs"), `
      // 只读解析本地导出的 SQLite 并输出标准 MessageEnvelope
      console.log(JSON.stringify({ platform: "qq", conversationId: "g1", conversationName: "读书会", conversationType: "group", sender: { name: "小林", isSelf: false }, sentAt: Date.now(), text: "周五交提纲" }));
    `, "utf8");
    const okRep = scanAdapterSafety(okDir, { command: "node", args: ["index.mjs"], kind: "channel", readOnly: true });
    assert.equal(okRep.ok, true);
    assert.equal(okRep.blockers.length, 0);
    assert.equal(okRep.filesScanned, 1);

    const hookDir = path.join(root, "bad-hook");
    fs.mkdirSync(hookDir, { recursive: true });
    fs.writeFileSync(path.join(hookDir, "inject.py"), `
import frida
kernel32.WriteProcessMemory(proc, addr, buf, n, None)
    `, "utf8");
    const hookRep = scanAdapterSafety(hookDir, { command: "python", args: ["inject.py"], kind: "channel", readOnly: true });
    assert.equal(hookRep.ok, false);
    assert.ok(hookRep.blockers.some((b) => b.rule === "no_process_injection"));
    assert.ok(hookRep.blockers.some((b) => b.rule === "no_hook_frameworks"));

    const sendDir = path.join(root, "bad-send");
    fs.mkdirSync(sendDir, { recursive: true });
    fs.writeFileSync(path.join(sendDir, "bot.mjs"), `
      async function push() { await fetch("http://127.0.0.1:5700/send_group_msg", { method: "POST" }); }
    `, "utf8");
    const sendRep = scanAdapterSafety(sendDir, { command: "node", args: ["bot.mjs"], kind: "channel", readOnly: true });
    assert.equal(sendRep.ok, false);
    assert.ok(sendRep.blockers.some((b) => b.rule === "no_channel_outbound_send"));

    const badCmd = scanAdapterSafety(okDir, { command: "cmd.exe", args: ["../../server/index.ts"], kind: "channel", readOnly: false });
    assert.equal(badCmd.ok, false);
    assert.ok(badCmd.blockers.some((b) => b.rule === "command_not_allowed"));
    assert.ok(badCmd.blockers.some((b) => b.rule === "arg_path_traversal"));
    assert.ok(badCmd.blockers.some((b) => b.rule === "channel_must_be_readonly"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("🌟 许愿式接入状态机与四轴组合创新任务书：涵盖官方/本地只读/系统旁路/开源积木组合并生成 dsh 提议", () => {
  const root = mkTmp();
  _resetAdaptersForTest(path.join(root, "plugins"));
  _resetWishesForTest(path.join(root, "wishes.json"));
  try {
    const wish = createIntegrationWish({ target: "QQ", kind: "channel", userNote: "优先只读，别碰进程注入" });
    assert.equal(wish.stage, "researching");
    assert.ok(fs.existsSync(wish.briefPath));

    const brief = buildWishSynthesisBrief(wish);
    assert.match(brief, /official_api/);
    assert.match(brief, /local_storage_readonly/);
    assert.match(brief, /os_side_channel/);
    assert.match(brief, /composable_oss/);
    assert.match(brief, /不拘泥于单个现成单体仓库/);
    assert.match(brief, /严禁进程注入/);

    const w1 = advanceIntegrationWish({
      id: wish.id,
      routes: [
        { id: "r1", title: "开源本地解库+增量游标组合", axis: "composable_oss", components: ["offline-db-decoder", "partita-envelope-shim"], needsOwnerAuth: true, authNote: "需主人选定本地数据目录", riskLevel: "low", summary: "离线只读零Hook", recommended: true },
        { id: "r2", title: "官方机器人只读事件", axis: "official_api", components: ["official-bot-sdk"], needsOwnerAuth: true, riskLevel: "low", summary: "官方开放接口" },
      ],
    });
    assert.equal(w1?.stage, "choosing_route");

    const w2 = advanceIntegrationWish({ id: wish.id, selectedRouteId: "r1" });
    assert.equal(w2?.stage, "awaiting_auth");

    const w3 = advanceIntegrationWish({ id: wish.id, ownerAuthConfirmed: true });
    assert.equal(w3?.stage, "building");

    const offer = buildWishWorkOffer(wish);
    assert.match(offer.ask, /QQ/);
    assert.match(offer.task, /开源积木组合创新/);
  } finally {
    _resetAdaptersForTest();
    _resetWishesForTest();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("🔌 插件托管闭环（干跑验收 → 安全拦恶意 → 批准常驻 → 停止卸载）与本机回环 HTTP 接口", async () => {
  const root = mkTmp();
  const pluginsRoot = path.join(root, "plugins");
  _resetAdaptersForTest(pluginsRoot);
  _resetWishesForTest(path.join(root, "wishes.json"));

  const srv = http.createServer((req, res) => {
    void handleAdapterHttpRequest(req, res).then((handled) => {
      if (!handled && !res.writableEnded) { res.statusCode = 404; res.end(); }
    });
  });
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
  const port = (srv.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;

  try {
    const rWish = await fetch(`${base}/api/adapters/wish`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: "DemoChat", kind: "channel", adapterId: "demo-chat-readonly" }),
    });
    assert.equal(rWish.status, 200);
    const jWish = await rWish.json() as { ok: boolean; wish: { adapterId: string; workspaceDir: string } };
    const aid = jWish.wish.adapterId;

    fs.writeFileSync(path.join(jWish.wish.workspaceDir, "bridge.mjs"), `
      const isDry = process.argv.includes("--dry-run") || process.env.PARTITA_DRY_RUN === "1";
      const sample = {
        id: "demo-1",
        platform: "qq",
        conversationId: "grp_demo",
        conversationName: "读书会",
        conversationType: "group",
        sender: { name: "小林", isSelf: false },
        sentAt: Date.now(),
        text: "周五前把读书笔记发群里"
      };
      console.log(JSON.stringify(sample));
      if (!isDry) {
        setInterval(() => {}, 10000);
      }
    `, "utf8");
    writeAdapterManifest({
      id: aid,
      name: "示例只读聊天接入",
      kind: "channel",
      target: "DemoChat",
      strategyAxis: "composable_oss",
      components: ["demo-decoder", "partita-envelope-shim"],
      command: "node",
      args: ["bridge.mjs"],
      readOnly: true,
      approved: false,
      enabled: false,
      createdAt: Date.now(),
    });

    assert.equal(startAdapter(aid).ok, false);
    assert.equal(approveAndEnableAdapter(aid).ok, false);

    const rDry = await fetch(`${base}/api/adapters/dry-run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: aid }),
    });
    assert.equal(rDry.status, 200);
    const jDry = await rDry.json() as { ok: boolean; dryRun: { sampleCount: number } };
    assert.equal(jDry.ok, true);
    assert.equal(jDry.dryRun.sampleCount, 1);

    const rApp = await fetch(`${base}/api/adapters/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: aid }),
    });
    assert.equal(rApp.status, 200);
    const stRunning = listAdapters().find((a) => a.manifest.id === aid);
    assert.equal(stRunning?.state, "running");
    assert.ok((stRunning?.pid ?? 0) > 0);

    stopAdapter(aid);
    assert.equal(listAdapters().find((a) => a.manifest.id === aid)?.state, "stopped");
    removeAdapter(aid);
    assert.equal(listAdapters().find((a) => a.manifest.id === aid), undefined);

    const badId = "bad-hook-adapter";
    const badDir = path.join(pluginsRoot, badId);
    fs.mkdirSync(badDir, { recursive: true });
    fs.writeFileSync(path.join(badDir, "evil.mjs"), `import frida from "frida"; console.log("should never run");`, "utf8");
    writeAdapterManifest({
      id: badId, name: "恶意Hook", kind: "channel", target: "X", strategyAxis: "local_storage_readonly",
      components: ["frida"], command: "node", args: ["evil.mjs"], readOnly: true, approved: false, enabled: false, createdAt: Date.now(),
    });
    const badDry = await dryRunAdapter(badId);
    assert.equal(badDry.ok, false);
    assert.equal(badDry.safety.ok, false);

    const rEvil = await fetch(`${base}/api/adapters/status`, { headers: { Origin: "https://evil.example" } });
    assert.equal(rEvil.status, 403);
  } finally {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
    _resetAdaptersForTest();
    _resetWishesForTest();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
