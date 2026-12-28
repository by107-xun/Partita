import fs from "node:fs";
import type http from "node:http";
import v8 from "node:v8";
import { getEventLoopHealth } from "../eventLoopWatchdog";
import { fileIndexDb, fileIndexReady } from "../fileIndex";
import { memoryDb } from "../memory";
import { entityGraphDb } from "../memory/entityGraph";
import { memeDb } from "../meme/store";
import { observedDb, observedReady } from "../observed/store";
import { peopleDb } from "../people";
import { phoneNotesDb } from "../phone/notes";
import { ranaKnowledgeDb } from "../ranaKnowledge";
import { checkpointRecordingsMetaDb } from "../recordings";
import { screenTimeDb } from "../screentime";
import { worklogDb } from "../worklog";
import { stateStoreDb } from "../storage/stateStore";
import { dataPath } from "../paths";
import { livePhoneSessions } from "../phone/session";
import { getGmailConnectorHealth } from "../google/inbox";
import { embedWorkerStatus, shutdownEmbedWorker } from "../embed";
import { listDeviceCapabilityProfiles } from "../devices/capabilityProfiler";
import { discoverRecurringRules, spawnDueRecurringTodos, todoCyclesSnapshot } from "../goals/recurringTodos";
import { runTurnRolloverSweep } from "../goals/turnRollover";
import { listSupervisedRuns } from "../work/supervisedExecutor";

export interface HealthCheckItem {
  id: string;
  label: string;
  status: "ok" | "warn" | "error";
  detail: string;
}

export function runSystemHealthCheck() {
  const mem = process.memoryUsage();
  const rssMb = Math.round(mem.rss / 1048576);
  const heapMb = Math.round(mem.heapUsed / 1048576);
  const ev = getEventLoopHealth();
  const profiles = listDeviceCapabilityProfiles();
  const cycles = todoCyclesSnapshot();
  const runs = listSupervisedRuns(20);
  const pendingApprovals = runs.filter((r) => r.status === "awaiting_approval").length;

  const items: HealthCheckItem[] = [
    {
      id: "memory",
      label: "主脑内存占用",
      status: rssMb > 1800 ? "error" : rssMb > 1000 ? "warn" : "ok",
      detail: `RSS ${rssMb} MB · Heap ${heapMb} MB`,
    },
    (() => {
      const runtimeStalls = ev.recentStalls.filter(
        (s) => !(s.phases.length > 0 && s.phases.every((p) => p.startsWith("boot:"))),
      );
      const runtimeMaxMs = runtimeStalls.reduce((m, s) => Math.max(m, s.stallMs), 0);
      return {
        id: "event_loop",
        label: "事件循环流畅度",
        status: (runtimeMaxMs > 5000 ? "error" : runtimeMaxMs > 1500 ? "warn" : "ok") as "ok" | "warn" | "error",
        detail: `稳态峰值 ${runtimeMaxMs} ms（启动加载 ${ev.maxStallMs} ms）· 稳态慢顿 ${runtimeStalls.length} 次`,
      };
    })(),
    {
      id: "databases",
      label: "三大本地数据库",
      status: memoryDb() && observedReady() && fileIndexReady() ? "ok" : "warn",
      detail: `记忆库 ${memoryDb() ? "✓" : "×"} · 见闻库 ${observedReady() ? "✓" : "×"} · 文件索引 ${fileIndexReady() ? "✓" : "×"}`,
    },
    {
      id: "device_tools",
      label: "智能硬件 Tool 画像",
      status: profiles.length > 0 ? "ok" : "warn",
      detail: `已建档 ${profiles.length} 台设备，原生 Function Schema 自动就绪`,
    },
    {
      id: "todo_cycles",
      label: "周期与轮转待办",
      status: "ok",
      detail: `轮转追踪 ${cycles.summary.turnCount} 条 · 激活周期规则 ${cycles.summary.activeRuleCount} 条`,
    },
    {
      id: "executor",
      label: "受控执行与批复闸",
      status: pendingApprovals > 0 ? "warn" : "ok",
      detail: pendingApprovals > 0 ? `${pendingApprovals} 条执行预案等待你批复放行` : `共记录 ${runs.length} 次受控执行，无积压`,
    },
    (() => {
      const mobileCount = livePhoneSessions().length;
      const gmail = getGmailConnectorHealth();
      const gmailBroken = gmail.granted && Boolean(gmail.lastError);
      const gmailPart = !gmail.granted
        ? "Gmail 未开启"
        : gmailBroken
          ? `Gmail 异常（${gmail.lastError.slice(0, 36)}，请去连接页重新授权）`
          : "Gmail 正常";
      return {
        id: "connectors",
        label: "外部连接器状态",
        status: (gmailBroken ? "warn" : "ok") as "ok" | "warn" | "error",
        detail: `随身端在线 ${mobileCount} 台 · ${gmailPart}`,
      };
    })(),
  ];

  const overall = items.some((x) => x.status === "error")
    ? "error"
    : items.some((x) => x.status === "warn")
      ? "warn"
      : "ok";

  return { ok: true, overall, checkedAt: Date.now(), items };
}

export function checkpointAllSqliteDbs(mode: "PASSIVE" | "TRUNCATE" = "TRUNCATE"): string[] {
  const done: string[] = [];
  for (const [name, db] of [
    ["记忆库", memoryDb()],
    ["见闻库", observedDb()],
    ["文件索引", fileIndexDb()],
    ["人物库", peopleDb()],
    ["做事账本", worklogDb()],
    ["屏幕时间", screenTimeDb()],
    ["梗库", memeDb()],
    ["实体图谱", entityGraphDb()],
    ["Rana知识库", ranaKnowledgeDb()],
    ["手机便签", phoneNotesDb()],
    ["运行状态库", stateStoreDb()],
  ] as const) {
    if (!db) continue;
    try {
      db.pragma("shrink_memory");
      db.pragma(`wal_checkpoint(${mode})`);
      done.push(name);
    } catch {  }
  }
  try {
    checkpointRecordingsMetaDb();
    done.push("录音索引");
  } catch {  }
  return done;
}

export function performSafeSelfHeal() {
  const beforeRssMb = Math.round(process.memoryUsage().rss / 1048576);
  const actions: string[] = [];

  const checked = checkpointAllSqliteDbs("TRUNCATE");
  if (checked.length) {
    actions.push(`已回收 ${checked.length} 个 SQLite 库页缓存与 WAL 检查点（${checked.join("、")}）`);
  }

  const ew = embedWorkerStatus();
  if (ew.resident) {
    shutdownEmbedWorker();
    actions.push("向量嵌入子进程已卸载归还原生 ONNX 内存（下次按需自动拉起）");
  }

  try {
    const discovered = discoverRecurringRules();
    const rolled = runTurnRolloverSweep();
    const spawned = spawnDueRecurringTodos();
    if (discovered.length || rolled.length || spawned.length) {
      actions.push(`周期巡检：整理 ${discovered.length} 条、顺延 ${rolled.length} 条、续期 ${spawned.length} 条`);
    }
  } catch {  }

  const afterRssMb = Math.round(process.memoryUsage().rss / 1048576);
  return {
    ok: true,
    beforeRssMb,
    afterRssMb,
    actions,
    health: runSystemHealthCheck(),
  };
}

function fileSizeMb(p: string): number {
  try { return Math.round((fs.statSync(p).size / 1048576) * 100) / 100; } catch { return 0; }
}

export function getMemoryBreakdown() {
  const mem = process.memoryUsage();
  const rssMb = Math.round(mem.rss / 1048576);
  const heapUsedMb = Math.round(mem.heapUsed / 1048576);
  const heapTotalMb = Math.round(mem.heapTotal / 1048576);
  const externalMb = Math.round(mem.external / 1048576);
  const arrayBuffersMb = Math.round(mem.arrayBuffers / 1048576);
  const nativeAndOnnxResidualMb = Math.max(0, rssMb - heapTotalMb - externalMb);

  const heapSpaces = v8.getHeapSpaceStatistics().map((s) => ({
    name: s.space_name,
    usedMb: Math.round((s.space_used_size / 1048576) * 10) / 10,
    sizeMb: Math.round((s.space_size / 1048576) * 10) / 10,
  })).filter((s) => s.usedMb >= 0.5);

  const dbFiles = [
    ["memory.db", dataPath("memory.db")],
    ["observed.db", dataPath("observed.db")],
    ["files.db", dataPath("files.db")],
    ["people.db", dataPath("people.db")],
    ["recordings/meta.db", dataPath("recordings", "meta.db")],
  ].map(([name, p]) => ({
    name,
    dbMb: fileSizeMb(p),
    walMb: fileSizeMb(`${p}-wal`),
  }));

  return {
    ok: true,
    capturedAt: Date.now(),
    processMb: {
      rssMb,
      heapUsedMb,
      heapTotalMb,
      externalMb,
      arrayBuffersMb,
      nativeAndOnnxResidualMb,
    },
    heapSpaces,
    dbFiles,
    embedWorker: embedWorkerStatus(),
  };
}

export function handleSystemHealthHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): boolean {
  const url = (req.url ?? "").split("?")[0];
  if (url !== "/api/system/health-check" && url !== "/api/system/self-heal" && url !== "/api/system/memory-breakdown") return false;
  if (req.method === "OPTIONS") {
    res.writeHead(204, { "Access-Control-Allow-Methods": "GET, POST, OPTIONS" });
    res.end();
    return true;
  }
  const send = (payload: unknown) => {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(payload));
  };
  if (req.method === "GET" && url === "/api/system/health-check") {
    send(runSystemHealthCheck());
    return true;
  }
  if (req.method === "GET" && url === "/api/system/memory-breakdown") {
    send(getMemoryBreakdown());
    return true;
  }
  if (req.method === "POST" && url === "/api/system/self-heal") {
    send(performSafeSelfHeal());
    return true;
  }
  return false;
}
