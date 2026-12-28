import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { WebSocket } from "ws";
import { CloudCoreServer } from "./cloud/index";
import { EdgeCluster } from "./cloud/edgeCluster";
import { applyCloudTodosToLocal, collectLocalEdgePush } from "./edge/startEdge";
import { initMemory } from "./memory";
import {
  localDataPath,
  NON_SYNCABLE_SQLITE_PATTERNS,
  pcInstanceId,
  sharedDataPath,
} from "./paths";
import { addTodo, closeTodo, initTodos, todoBySyncUuid } from "./todos";

function waitFor(fn: () => boolean, timeoutMs = 4000): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      if (fn()) return resolve();
      if (Date.now() - start > timeoutMs) return reject(new Error("waitFor timeout"));
      setTimeout(tick, 15);
    };
    tick();
  });
}

test("💻💻 EdgeCluster：高优先级选主 + 同优先级粘性防抖 + 主节点掉线毫秒级自动升主", () => {
  const cluster = new EdgeCluster<string>();
  const r1 = cluster.attach({ pcId: "pc-laptop", pcName: "轻薄本", priority: 50, capabilities: [], socket: "s1" }, 1000);
  assert.equal(r1.primaryId, "pc-laptop");
  assert.equal(cluster.roleOf("pc-laptop"), "primary");

  const r2 = cluster.attach({ pcId: "pc-home", pcName: "主力机", priority: 100, capabilities: [], socket: "s2" }, 2000);
  assert.equal(r2.primaryId, "pc-home");
  assert.equal(r2.primaryChanged, true);
  assert.equal(cluster.roleOf("pc-home"), "primary");
  assert.equal(cluster.roleOf("pc-laptop"), "standby");

  const r3 = cluster.attach({ pcId: "pc-lab", pcName: "实验室", priority: 100, capabilities: [], socket: "s3" }, 3000);
  assert.equal(r3.primaryId, "pc-home");
  assert.equal(r3.primaryChanged, false);

  const det = cluster.detach("pc-home", "s2");
  assert.equal(det.primaryChanged, true);
  assert.equal(det.primaryId, "pc-lab");
  assert.equal(cluster.roleOf("pc-lab"), "primary");
  assert.equal(cluster.roleOf("pc-laptop"), "standby");
});

test("📁 shared/local 存储边界 + 跨 PC Todo 全局 UUID 幂等同步（绝不因 AUTOINCREMENT 撞号重复）", () => {
  assert.ok(NON_SYNCABLE_SQLITE_PATTERNS.includes("*.db-wal"), "Syncthing 忽略规则必须硬禁 SQLite WAL");
  assert.ok(NON_SYNCABLE_SQLITE_PATTERNS.includes("pc-instance.json"), "本机身份文件严禁跨机同步");
  assert.ok(sharedDataPath("demo.txt").includes(`${path.sep}shared${path.sep}`));
  assert.ok(localDataPath("demo.txt").includes(`${path.sep}local${path.sep}`));
  assert.match(pcInstanceId(), /^[A-Za-z0-9_-]{1,48}$/);

  initMemory();
  initTodos();
  const created: number[] = [];
  try {
    const idA = addTodo({ what: `双机测试待办A_${Date.now()}`, origin: "told", discharge: "on_say_done" });
    assert.ok(idA > 0);
    created.push(idA);
    const snap = collectLocalEdgePush();
    const pushed = (snap.todos ?? []).find((t) => t.what.startsWith("双机测试待办A_"));
    assert.ok(pushed?.externalKey?.startsWith("uuid:"), "推送到云端的待办必须带跨 PC 全局 uuid 外部键");

    const remoteUuid = crypto.randomUUID();
    const remoteWhat = `另一台电脑创建的待办_${Date.now()}`;
    const r1 = applyCloudTodosToLocal([{
      id: `todo_u_${remoteUuid}`,
      externalKey: `uuid:${remoteUuid}`,
      origin: "pc",
      what: remoteWhat,
      dueAt: "",
      state: "open",
      discharge: "anytime",
      leadMin: 15,
      source: "pc-laptop",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }]);
    assert.equal(r1.added, 1);
    const synced = todoBySyncUuid(remoteUuid);
    assert.ok(synced);
    assert.equal(synced.what, remoteWhat);
    created.push(synced.id);

    const r2 = applyCloudTodosToLocal([{
      id: `todo_u_${remoteUuid}`,
      externalKey: `uuid:${remoteUuid}`,
      origin: "pc",
      what: remoteWhat,
      dueAt: "",
      state: "done",
      discharge: "anytime",
      leadMin: 15,
      source: "pc-laptop",
      createdAt: Date.now() - 1000,
      updatedAt: Date.now() + 1000,
    }]);
    assert.equal(r2.added, 0);
    assert.equal(r2.closed, 1);
    assert.equal(todoBySyncUuid(remoteUuid)?.state, "done");
  } finally {
    for (const id of created) {
      try { closeTodo(id, "dropped", "双机单测清理"); } catch {  }
    }
  }
});

test("🌐 端到端热双活：两台 PC 同时挂 /brain → 实时待办双向广播 → 主机断开热备自动升主零离线", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-dual-pc-"));
  const brainToken = "dual-pc-test-token-1234";
  const brainSha = crypto.createHash("sha256").update(brainToken).digest("hex");
  const cloud = new CloudCoreServer({
    dataDir: dir,
    config: {
      host: "127.0.0.1",
      port: 0,
      healthPort: -1,
      allowPlainWsForTest: true,
      brainTokenSha256: brainSha,
      phones: [],
      cloudVoiceEnabled: false,
      cloudImageEnabled: false,
      cloudGmailEnabled: false,
      cloudPublicWatchEnabled: false,
      publicNoticeUrls: [],
    },
    disableTimers: true,
  });

  const msgsA: Record<string, unknown>[] = [];
  const msgsB: Record<string, unknown>[] = [];
  let wsA: WebSocket | null = null;
  let wsB: WebSocket | null = null;

  try {
    const { wsPort } = await cloud.start();
    const url = `ws://127.0.0.1:${wsPort}/brain`;

    wsA = new WebSocket(url);
    wsA.on("message", (d) => { try { msgsA.push(JSON.parse(String(d))); } catch {  } });
    await new Promise<void>((r) => wsA!.once("open", r));
    wsA.send(JSON.stringify({ t: "hello", token: brainToken, pcId: "pc-home", pcName: "主力机", priority: 100 }));
    await waitFor(() => msgsA.some((m) => m.t === "ok" && m.edgeRole === "primary"));
    wsA.send(JSON.stringify({ t: "edge_hello", version: "0.1.0", pcId: "pc-home", pcName: "主力机", priority: 100, capabilities: ["wechat_read"], at: Date.now() }));
    await waitFor(() => msgsA.some((m) => m.t === "cloud_hello"));

    wsB = new WebSocket(url);
    wsB.on("message", (d) => { try { msgsB.push(JSON.parse(String(d))); } catch {  } });
    await new Promise<void>((r) => wsB!.once("open", r));
    wsB.send(JSON.stringify({ t: "hello", token: brainToken, pcId: "pc-laptop", pcName: "轻薄本", priority: 50 }));
    await waitFor(() => msgsB.some((m) => m.t === "ok" && m.edgeRole === "standby"));
    wsB.send(JSON.stringify({ t: "edge_hello", version: "0.1.0", pcId: "pc-laptop", pcName: "轻薄本", priority: 50, capabilities: ["desktop_body"], at: Date.now() }));
    await waitFor(() => msgsB.some((m) => m.t === "cloud_hello" && m.edgeRole === "standby"));

    const mBoth = cloud.healthMetrics();
    assert.equal(mBoth.edgeOnline, true);
    assert.equal(mBoth.edgeOnlineCount, 2);
    assert.equal(mBoth.primaryPcId, "pc-home");

    const uuid = crypto.randomUUID();
    wsA.send(JSON.stringify({
      t: "edge_sync_push",
      at: Date.now(),
      payload: {
        todos: [{
          id: `todo_u_${uuid}`,
          externalKey: `uuid:${uuid}`,
          what: "双机实时热同步验收任务",
          dueAt: "",
          discharge: "anytime",
          leadMin: 15,
          state: "open",
          source: "pc-home",
          createdAt: Date.now(),
          updatedAt: Date.now(),
        }],
      },
    }));
    await waitFor(() =>
      msgsB.some((m) => m.t === "cloud_sync_state" && Array.isArray((m.payload as { todos?: unknown[] })?.todos) &&
        ((m.payload as { todos: { externalKey?: string }[] }).todos).some((t) => t.externalKey === `uuid:${uuid}`)),
    );

    wsA.close();
    await waitFor(() => msgsB.some((m) => m.t === "cloud_edge_role" && m.role === "primary" && m.primaryPcId === "pc-laptop"));
    const mAfter = cloud.healthMetrics();
    assert.equal(mAfter.edgeOnline, true, "主机断开时热备立刻接管，edgeOnline 保持在线");
    assert.equal(mAfter.edgeOnlineCount, 1);
    assert.equal(mAfter.primaryPcId, "pc-laptop");
  } finally {
    try { wsA?.close(); } catch {  }
    try { wsB?.close(); } catch {  }
    await cloud.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
