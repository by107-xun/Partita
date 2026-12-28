import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { build } from "esbuild";
import { WebSocket } from "ws";
import type { BrainToPhone, PhoneToBrain } from "../../shared/protocol";
import type { CloudToEdgeMsg } from "../../shared/cloudProtocol";
import { _resetBluetoothForTest } from "../devices/bluetooth";
import { _resetHealthForTest, _setHealthFileForTest } from "../devices/health";
import { open, seal, splitPhoneId, withPhoneId } from "../phone/envelope";
import { _setInboxDir, handlePhoneMessage, setPhoneSinks } from "../phone/inbox";
import { PhoneSession } from "../phone/session";
import { setPrivacy } from "../privacy";
import { judgeRest } from "../restWindow";
import { PcEdgeBridge } from "../edge/bridge";
import { isOffPeakMaintenanceWindow } from "./config";
import { CloudCoreServer } from "./index";

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "sl-cloud-"));
const sha256 = (s: string) => crypto.createHash("sha256").update(s, "utf8").digest("hex");

function waitFor<T>(predicate: () => T | null | undefined | false, timeoutMs = 4000): Promise<T> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      const v = predicate();
      if (v) return resolve(v);
      if (Date.now() - start > timeoutMs) return reject(new Error("waitFor timeout"));
      setTimeout(tick, 15);
    };
    tick();
  });
}

test("云端部署包连同间接引用都能打包，且不需要桌面原生模块", async () => {
  const { outputFiles, metafile } = await build({
    entryPoints: ["server/cloud/index.ts"], bundle: true, platform: "node", format: "esm",
    target: "node22", external: ["better-sqlite3", "ws"], write: false, metafile: true,
  });
  for (const file of Object.keys(metafile.inputs)) {
    assert.doesNotMatch(file, /(?:^|[/\\])node_modules[/\\](?:sharp|@xenova[/\\]transformers|sherpa-onnx)(?:[/\\]|$)/);
  }
  assert.doesNotMatch(outputFiles[0].text, /__require\d*\("/);
});

test("🛡 云端核心静态零重依赖守卫 + 01:50–02:40 维护错峰窗口校验", () => {
  const cloudDir = path.resolve("server", "cloud");
  const files = fs.readdirSync(cloudDir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
  assert.ok(files.length >= 6);
  const forbiddenRe = /(?:from\s+|import\s*\(|require\s*\()\s*["'][^"']*(?:@xenova\/transformers|sherpa-onnx|^sharp$|\/sharp$|\.\.\/memory(?:\.ts)?$|\.\.\/observed\/store(?:\.ts)?$|\.\.\/speaker(?:\.ts)?$|\.\.\/embed(?:\.ts)?$|\.\.\/phone\/timed(?:\.ts)?$|\.\.\/devices\/outbox(?:\.ts)?$)["']/m;
  for (const f of files) {
    const src = fs.readFileSync(path.join(cloudDir, f), "utf8");
    const m = forbiddenRe.exec(src);
    assert.equal(m, null, `server/cloud/${f} 禁止引入重型或本地声纹依赖: ${m?.[0] ?? ""}`);
  }

  assert.equal(isOffPeakMaintenanceWindow(Date.UTC(2026, 10, 22, 17, 49, 0)), false);
  assert.equal(isOffPeakMaintenanceWindow(Date.UTC(2026, 10, 22, 17, 50, 0)), true);
  assert.equal(isOffPeakMaintenanceWindow(Date.UTC(2026, 10, 22, 18, 15, 0)), true);
  assert.equal(isOffPeakMaintenanceWindow(Date.UTC(2026, 10, 22, 18, 40, 0)), true);
  assert.equal(isOffPeakMaintenanceWindow(Date.UTC(2026, 10, 22, 18, 41, 0)), false);
});

test("☁️💻 端到端闭环：电脑离线全能力（聊天/手动语音/声纹硬降级/大文件不落云盘/待办时钟/健康/Gmail/公开通知）+ 电脑上线协同接力", async () => {
  const dir = tmpDir();
  _resetBluetoothForTest();
  _resetHealthForTest();
  _setHealthFileForTest(path.join(dir, "device-health.json"));
  setPrivacy(false);

  const brainToken = "brain-secret-token-for-test-only";
  const phoneToken = "phone-secret-token-for-test-only";
  const phoneKey = crypto.randomBytes(32);
  const phoneId = "p_demo_01";

  let gmailBatch: { id: string; at: number; unread: boolean; subject: string; from: string; preview: string }[] = [
    { id: "m0", at: Date.now() - 3_600_000, unread: false, subject: "旧通知", from: "系统", preview: "基线邮件" },
  ];
  let noticeHtml = `<html><body><a href="/1">2026-11-20 读书会场地安排通知</a></body></html>`;

  const srv = new CloudCoreServer({
    dataDir: dir,
    disableTimers: true,
    config: {
      host: "127.0.0.1",
      port: 0,
      healthPort: 0,
      allowPlainWsForTest: true,
      brainTokenSha256: sha256(brainToken),
      phones: [{ id: phoneId, name: "测试手机", tokenSha256: sha256(phoneToken), key: phoneKey.toString("base64") }],
      cloudVoiceEnabled: true,
      cloudImageEnabled: false,
      cloudGmailEnabled: true,
      cloudPublicWatchEnabled: true,
      publicNoticeUrls: [{ name: "示例学院", url: "https://example.edu/notices", keywords: ["通知", "报名"] }],
    },
    llmDeps: {
      chat: async (msgs) => {
        const last = msgs[msgs.length - 1]?.content || "";
        const sys = msgs[0]?.content || "";
        return `云端回复:${last}|含画像=${sys.includes("喜欢天文")}|含位置=${sys.includes("南门广场")}`;
      },
      asr: async () => "今天下午几点开读书会",
      tts: async () => ({ format: "audio/mpeg", data: Buffer.from("FAKE_MP3_BYTES") }),
    },
    sourceHooks: {
      fetchGmail: async () => gmailBatch,
      fetchHtml: async () => noticeHtml,
      visionAnalyze: async () => ({ summary: "周五下午两点在 302 教室交实验报告", todoCandidate: "周五下午两点交实验报告" }),
    },
  });

  let phoneWs: WebSocket | null = null;
  let edgeWs: WebSocket | null = null;

  try {
    const { wsPort, healthPort } = await srv.start();
    assert.ok(wsPort > 0 && healthPort > 0);

    srv.store.upsertMemory({ id: "profile:1", kind: "profile", title: "喜好", content: "主人喜欢天文观测", importance: 0.9, atMs: Date.now(), source: "pc_profile" });

    const phoneRecv: { head: BrainToPhone; body: Buffer }[] = [];
    let phoneSeq = 0;
    let phoneSid = "";

    phoneWs = new WebSocket(`ws://127.0.0.1:${wsPort}/phone`);
    await new Promise<void>((resolve, reject) => {
      phoneWs!.once("open", () => {
        phoneWs!.send(JSON.stringify({ t: "hello", id: phoneId, token: phoneToken, timed: true }));
      });
      phoneWs!.on("message", (data, isBinary) => {
        if (!isBinary) {
          const j = JSON.parse(String(data)) as { t?: string };
          if (j.t === "ok") {
            const f = seal(phoneKey, phoneId, "u", { type: "hello", at: Date.now(), app: "0.4.1", calendar: true, caps: ["bluetooth", "health", "chat_text"], seq: ++phoneSeq });
            phoneWs!.send(f);
          }
          return;
        }
        const o = open(phoneKey, phoneId, "d", data as Buffer);
        if (!o) return;
        const head = o.head as unknown as BrainToPhone;
        if (head.type === "welcome") { phoneSid = head.sid; resolve(); }
        phoneRecv.push({ head, body: o.body });
      });
      phoneWs!.once("error", reject);
    });

    const phoneSend = (m: PhoneToBrain, body?: Buffer) => {
      phoneWs!.send(seal(phoneKey, phoneId, "u", { ...m, seq: ++phoneSeq, sid: phoneSid }, body));
    };

    const pcState0 = await waitFor(() => phoneRecv.find((x) => x.head.type === "pc_state")?.head as Extract<BrainToPhone, { type: "pc_state" }> | undefined);
    assert.equal(pcState0.online, false);
    assert.equal(pcState0.cloudCore, true);

    const now = Date.now();
    const sleepEnd = now - 2 * 3_600_000;
    const sleepStart = sleepEnd - 7.5 * 3_600_000;
    phoneSend({ type: "where", lat: 31.23, lon: 121.47, place: "南门广场", atMs: Date.now() });
    phoneSend({ type: "bluetooth", connected: [{ kind: "audio_headset", label: "示例耳机 AA:BB:CC:11:22:33" }], audioPrivate: true, at: Date.now() });
    phoneSend({ type: "health", sleep: [{ startMs: sleepStart, endMs: sleepEnd }], heartRate: { bpm: 62, atMs: Date.now() }, source: "HealthConnect", at: Date.now() });
    phoneSend({ type: "notification", pkg: "com.demo.sms", app: "短信", title: "验证码", text: "您的验证码是 123456", at: Date.now() });
    phoneSend({ type: "notification", pkg: "com.demo.campus", app: "校园通知", title: "实验楼停电", text: "周四下午维护两小时", at: Date.now() });

    await waitFor(() => srv.store.listMemoriesByKind("notification", 5).length === 1);
    assert.equal(srv.store.listMemoriesByKind("notification", 5)[0].title, "校园通知", "验证码必须被滤掉");
    assert.equal(judgeRest(sleepStart + 30 * 60_000, sleepEnd - 30 * 60_000).verdict, "rest", "云端健康睡眠接通 restWindow");

    phoneRecv.length = 0;
    phoneSend({ type: "chat_text", text: "提醒我明天上午十点交实验报告", at: Date.now() });
    const addReply = await waitFor(() => phoneRecv.find((x) => x.head.type === "talk_text")?.head as Extract<BrainToPhone, { type: "talk_text" }> | undefined);
    assert.match(addReply.text, /记下了.*交实验报告/);
    assert.equal(srv.store.openTodos().length, 1);

    phoneRecv.length = 0;
    phoneSend({ type: "chat_text", text: "我今天和明天有什么待办", at: Date.now() });
    const listReply = await waitFor(() => phoneRecv.find((x) => x.head.type === "talk_text")?.head as Extract<BrainToPhone, { type: "talk_text" }> | undefined);
    assert.match(listReply.text, /交实验报告/);

    phoneRecv.length = 0;
    phoneSend({ type: "chat_text", text: "聊聊今晚看星星", at: Date.now() });
    const chatReply = await waitFor(() => phoneRecv.find((x) => x.head.type === "talk_text")?.head as Extract<BrainToPhone, { type: "talk_text" }> | undefined);
    assert.match(chatReply.text, /含画像=true/);
    assert.match(chatReply.text, /含位置=true/);

    phoneRecv.length = 0;
    phoneSend({ type: "talk", on: true, wake: true });
    const wakeDenied = await waitFor(() => phoneRecv.find((x) => x.head.type === "talk_state")?.head as Extract<BrainToPhone, { type: "talk_state" }> | undefined);
    assert.equal(wakeDenied.state, "off");
    assert.match(wakeDenied.why ?? "", /声纹核人/);

    phoneRecv.length = 0;
    phoneSend({ type: "talk_barge" }, Buffer.alloc(16000));
    const bargeDenied = await waitFor(() => phoneRecv.find((x) => x.head.type === "talk_barge_result")?.head as Extract<BrainToPhone, { type: "talk_barge_result" }> | undefined);
    assert.equal(bargeDenied.ok, false);

    phoneRecv.length = 0;
    phoneSend({ type: "talk", on: true, wake: false });
    await waitFor(() => phoneRecv.some((x) => x.head.type === "talk_state" && x.head.state === "listening"));
    phoneSend({ type: "talk_audio" }, Buffer.alloc(16000));
    phoneSend({ type: "talk", on: false });
    const heardMsg = await waitFor(() => phoneRecv.find((x) => x.head.type === "talk_heard")?.head as Extract<BrainToPhone, { type: "talk_heard" }> | undefined);
    assert.equal(heardMsg.text, "今天下午几点开读书会");
    const voiceAudio = await waitFor(() => phoneRecv.find((x) => x.head.type === "talk_audio"));
    assert.equal(voiceAudio.body.toString("utf8"), "FAKE_MP3_BYTES");

    phoneRecv.length = 0;
    phoneSend({ type: "item_begin", itemId: "aud_demo01", kind: "audio", name: "a.m4a", mime: "audio/mp4", size: 1024, sha256: "a".repeat(64), at: Date.now() });
    const audAck = await waitFor(() => phoneRecv.find((x) => x.head.type === "ack" && x.head.itemId === "aud_demo01")?.head as Extract<BrainToPhone, { type: "ack" }> | undefined);
    assert.equal(audAck.ok, false);
    assert.equal(audAck.retry, true);

    const dueMs = now + 10 * 60_000;
    const dueTodo = srv.store.upsertTodo({ what: "参加天文社线上例会", dueAt: new Date(dueMs).toISOString(), discharge: "at_time", leadMin: 15, createdAt: now, updatedAt: now });
    phoneRecv.length = 0;
    const ticked = srv.clock.tick(now);
    assert.equal(ticked.todoSent, 1);
    const timedMsg = await waitFor(() => phoneRecv.find((x) => x.head.type === "timed_notice" && x.head.id.includes(dueTodo.id))?.head as Extract<BrainToPhone, { type: "timed_notice" }> | undefined);
    phoneSend({ type: "notice_shown", id: timedMsg.id, at: now + 1000, seen: "会弹横幅" });
    await waitFor(() => srv.store.deliverySummary().acked >= 1);

    const peakSkip = await srv.sources.pollGmailOnce(Date.UTC(2026, 10, 22, 18, 15, 0));
    assert.equal(peakSkip.skippedReason, "maintenance_window");
    await srv.sources.pollGmailOnce(now);
    gmailBatch = [
      ...gmailBatch,
      { id: "m1", at: now, unread: true, subject: "登录验证码", from: "安全中心", preview: "验证码 889900" },
      { id: "m2", at: now, unread: true, subject: "请于周五前提交中期考核表", from: "教务办", preview: "请按时提交材料" },
    ];
    const gRes = await srv.sources.pollGmailOnce(now + 60_000);
    assert.equal(gRes.offered, 1);

    await srv.sources.pollPublicNoticesOnce(now);
    noticeHtml = `<html><body><a href="/1">2026-11-20 读书会场地安排通知</a><a href="/2">2026-11-23 秋季天文社报名通知</a></body></html>`;
    const nRes = await srv.sources.pollPublicNoticesOnce(now + 60_000);
    assert.equal(nRes.fresh, 1);

    phoneRecv.length = 0;
    phoneSend({ type: "chat_text", text: "帮我整理电脑桌面上的读书会表格", at: Date.now() });
    const qReply = await waitFor(() => phoneRecv.find((x) => x.head.type === "talk_text")?.head as Extract<BrainToPhone, { type: "talk_text" }> | undefined);
    assert.match(qReply.text, /本机任务队列/);
    assert.equal(srv.store.queuedWorkJobs().length, 1);

    phoneRecv.length = 0;
    phoneSend({ type: "camera_look", mime: "image/jpeg", prompt: "这是什么", at: Date.now() }, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    const offlineCamReply = await waitFor(() => phoneRecv.find((x) => x.head.type === "talk_text")?.head as Extract<BrainToPhone, { type: "talk_text" }> | undefined);
    assert.match(offlineCamReply.text, /离线/);

    phoneRecv.length = 0;
    let executedTitle = "";
    const edgeMirroredEvents: Record<string, unknown>[] = [];
    edgeWs = new WebSocket(`ws://127.0.0.1:${wsPort}/brain`);
    const bridge = new PcEdgeBridge({
      sendControl: (m) => { if (edgeWs?.readyState === WebSocket.OPEN) { edgeWs.send(JSON.stringify(m)); return true; } return false; },
      collectLocalPush: () => ({
        todos: [{ id: "pc_todo_99", externalKey: "pc:todo:99", what: "微信同步来的演示稿", dueAt: "", discharge: "anytime", leadMin: 15, state: "open", source: "wechat", createdAt: now, updatedAt: now }],
        cloudImageEnabled: true,
      }),
      executeWorkJob: async (job) => {
        executedTitle = job.title;
        return { ok: true, summary: "已整理并产出到桌宠任务文件夹" };
      },
      onCloudPhoneEvent: (pid, _pname, ev) => {
        edgeMirroredEvents.push(ev);
        if (ev.type === "camera_look") {
          bridge.sendPhoneReply(pid, `电脑看清了：${String(ev.prompt || "")}→一本天文学笔记`);
        }
      },
      cloudUrl: () => `ws://127.0.0.1:${wsPort}`,
    });

    await new Promise<void>((resolve, reject) => {
      edgeWs!.once("open", () => { edgeWs!.send(JSON.stringify({ t: "hello", token: brainToken })); });
      edgeWs!.on("message", (data, isBinary) => {
        if (isBinary) return;
        const j = JSON.parse(String(data)) as { t?: string };
        if (j.t === "ok") { bridge.onTransportUp(); resolve(); }
        else if (typeof j.t === "string" && j.t.startsWith("cloud_")) bridge.handleCloudMessage(j as unknown as CloudToEdgeMsg);
      });
      edgeWs!.once("error", reject);
    });

    await waitFor(() => phoneRecv.some((x) => x.head.type === "pc_state" && x.head.online === true));
    await waitFor(() => executedTitle.includes("读书会表格"));
    const doneNotice = await waitFor(() => phoneRecv.find((x) => x.head.type === "notice" && x.head.title === "电脑活办完了")?.head as Extract<BrainToPhone, { type: "notice" }> | undefined);
    assert.match(doneNotice.text, /已整理并产出/);
    await waitFor(() => srv.store.openTodos().some((t) => t.externalKey === "pc:todo:99"));

    await waitFor(() => bridge.cloudOnlinePhones().length === 1);
    await waitFor(() => edgeMirroredEvents.some((e) => e.type === "bluetooth") && edgeMirroredEvents.some((e) => e.type === "health"));

    phoneRecv.length = 0;
    phoneSend({ type: "camera_look", mime: "image/jpeg", prompt: "桌上这是什么书", at: Date.now() }, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    const onlineCamReply = await waitFor(() => phoneRecv.find((x) => x.head.type === "talk_text")?.head as Extract<BrainToPhone, { type: "talk_text" }> | undefined);
    assert.match(onlineCamReply.text, /电脑看清了.*天文学笔记/);

    phoneRecv.length = 0;
    phoneSend({ type: "chat_text", text: "再拍一眼手里这个包装写的啥", at: Date.now() });
    const camReq = await waitFor(() => phoneRecv.find((x) => x.head.type === "camera_request")?.head as Extract<BrainToPhone, { type: "camera_request" }> | undefined);
    assert.match(camReq.goal, /包装/);
    const camReqReply = await waitFor(() => phoneRecv.find((x) => x.head.type === "talk_text")?.head as Extract<BrainToPhone, { type: "talk_text" }> | undefined);
    assert.match(camReqReply.text, /拍一帧|镜头/);

    const hResp = await fetch(`http://127.0.0.1:${healthPort}/healthz`);
    assert.equal(hResp.status, 200);
    const hJson = await hResp.json() as { ok: boolean; edgeOnline: boolean; phoneOnlineCount: number; rssMb: number };
    assert.equal(hJson.ok, true);
    assert.equal(hJson.edgeOnline, true);
    assert.equal(hJson.phoneOnlineCount, 1);
    assert.ok(hJson.rssMb > 0);
  } finally {
    phoneWs?.close();
    edgeWs?.close();
    await srv.stop();
    setPrivacy(false);
    _resetBluetoothForTest();
    _resetHealthForTest();
    _setHealthFileForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("⌚☁️ 后配对手表：电脑同步端到端 key 后持久化到云端库，电脑离线+云端重启后手表仍能直连；无 key 降级设备电脑离线回 brain_offline", async () => {
  const dir = tmpDir();
  const brainToken = "brain-secret-token-watch-test";
  const phoneToken = "phone-secret-token-watch-test";
  const watchToken = "watch-secret-token-watch-test";
  const keylessToken = "keyless-secret-token-watch-test";
  const phoneKey = crypto.randomBytes(32);
  const watchKey = crypto.randomBytes(32);

  const makeServer = () => new CloudCoreServer({
    dataDir: dir,
    disableTimers: true,
    config: {
      host: "127.0.0.1",
      port: 0,
      healthPort: 0,
      allowPlainWsForTest: true,
      brainTokenSha256: sha256(brainToken),
      phones: [{ id: "p_old_01", name: "老手机", tokenSha256: sha256(phoneToken), key: phoneKey.toString("base64") }],
      cloudVoiceEnabled: true,
      cloudImageEnabled: false,
      cloudGmailEnabled: false,
      cloudPublicWatchEnabled: false,
      publicNoticeUrls: [],
    },
  });

  let srv1: CloudCoreServer | null = makeServer();
  let srv2: CloudCoreServer | null = null;
  let edgeWs: WebSocket | null = null;
  let watchWs: WebSocket | null = null;
  let keylessWs: WebSocket | null = null;

  try {
    const { wsPort: port1 } = await srv1.start();

    edgeWs = new WebSocket(`ws://127.0.0.1:${port1}/brain`);
    let phonesOk = false;
    await new Promise<void>((resolve, reject) => {
      edgeWs!.once("open", () => edgeWs!.send(JSON.stringify({ t: "hello", token: brainToken })));
      edgeWs!.on("message", (data, isBin) => {
        if (isBin) return;
        const m = JSON.parse(String(data)) as { t?: string; cloudCore?: boolean };
        if (m.t === "ok" && m.cloudCore === true) {
          edgeWs!.send(JSON.stringify({
            t: "phones",
            phones: [
              { id: "p_old_01", name: "老手机", sha256: sha256(phoneToken), key: phoneKey.toString("base64") },
              { id: "w_new_01", name: "测试手表", sha256: sha256(watchToken), key: watchKey.toString("base64") },
              { id: "p_nokey", name: "旧兼容端", sha256: sha256(keylessToken) },
            ],
          }));
        } else if (m.t === "phones_ok") {
          phonesOk = true;
          resolve();
        }
      });
      edgeWs!.once("error", reject);
    });
    assert.equal(phonesOk, true);
    edgeWs.close();
    edgeWs = null;

    await srv1.stop();
    srv1 = null;
    srv2 = makeServer();
    const { wsPort: port2 } = await srv2.start();

    watchWs = new WebSocket(`ws://127.0.0.1:${port2}/phone`);
    let gotOkCloud = false;
    let welcomeMsg: Extract<BrainToPhone, { type: "welcome" }> | null = null;
    watchWs.once("open", () => {
      watchWs!.send(JSON.stringify({ t: "hello", id: "w_new_01", token: watchToken, timed: true }));
    });
    watchWs.on("message", (data, isBin) => {
      if (!isBin) {
        const m = JSON.parse(String(data)) as { t?: string; cloudCore?: boolean };
        if (m.t === "ok" && m.cloudCore === true) {
          gotOkCloud = true;
          watchWs!.send(seal(watchKey, "w_new_01", "u", {
            type: "hello", at: Date.now(), app: "0.1.0", device: "OWW261", deviceKind: "watch", seq: 1,
          }));
        }
        return;
      }
      const opened = open(watchKey, "w_new_01", "d", data as Buffer);
      if (opened && opened.head.type === "welcome") {
        welcomeMsg = opened.head as unknown as Extract<BrainToPhone, { type: "welcome" }>;
      }
    });
    await waitFor(() => gotOkCloud && welcomeMsg);
    assert.equal(welcomeMsg!.cloudCore, true);
    assert.equal(welcomeMsg!.pcOnline, false);

    keylessWs = new WebSocket(`ws://127.0.0.1:${port2}/phone`);
    let keylessGot = "";
    keylessWs.once("open", () => {
      keylessWs!.send(JSON.stringify({ t: "hello", id: "p_nokey", token: keylessToken, timed: true }));
    });
    keylessWs.on("message", (data, isBin) => {
      if (!isBin) keylessGot = String((JSON.parse(String(data)) as { t?: string }).t ?? "");
    });
    await waitFor(() => keylessGot === "brain_offline");
  } finally {
    watchWs?.close();
    keylessWs?.close();
    edgeWs?.close();
    await srv1?.stop();
    await srv2?.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🎙☁️→💻 端到端闭环：手表连云端后电脑上线，随身听音频分块透传进本机 PhoneSession + 云端重封 ack 保持 sid/seq 严格单调", async () => {
  const dir = tmpDir();
  const inboxTmp = path.join(dir, "inbox");
  _setInboxDir(inboxTmp);
  setPrivacy(false);

  const brainToken = "brain-bridge-token-test";
  const watchToken = "watch-bridge-token-test";
  const watchKey = crypto.randomBytes(32);
  const watchId = "w_bridge_01";

  const receivedAudios: { name: string; bytes: Buffer }[] = [];
  setPhoneSinks({
    item: {
      audio: (it) => {
        receivedAudios.push({ name: it.name, bytes: fs.readFileSync(it.file) });
      },
    },
  });

  const srv = new CloudCoreServer({
    dataDir: dir,
    disableTimers: true,
    config: {
      host: "127.0.0.1",
      port: 0,
      healthPort: 0,
      allowPlainWsForTest: true,
      brainTokenSha256: sha256(brainToken),
      phones: [{ id: watchId, name: "测试手表", tokenSha256: sha256(watchToken), key: watchKey.toString("base64") }],
      cloudVoiceEnabled: true,
      cloudImageEnabled: false,
      cloudGmailEnabled: false,
      cloudPublicWatchEnabled: false,
      publicNoticeUrls: [],
    },
  });

  let watchWs: WebSocket | null = null;
  let edgeWs: WebSocket | null = null;

  try {
    const { wsPort } = await srv.start();

    let nonBridgedGot = 0;
    const strictSess = new PhoneSession(
      { id: watchId, name: "测试手表", kind: "watch", tokenSha256: sha256(watchToken), key: watchKey.toString("base64"), pairedAt: Date.now() },
      { via: "lan", send: () => {}, close: () => {} },
      { onMessage: () => { nonBridgedGot++; } },
      () => false,
    );
    strictSess.onFrame(seal(watchKey, watchId, "u", { type: "item_begin", itemId: "strict01", kind: "audio", name: "a.m4a", mime: "audio/mp4", size: 4, sha256: sha256("test"), at: Date.now(), seq: 1, sid: "fake" }));
    assert.equal(strictSess.closed, true);
    assert.equal(nonBridgedGot, 0);

    async function connectWatch() {
      let sid = "";
      let inSeq = 0;
      let outSeq = 0;
      const acks: Extract<BrainToPhone, { type: "ack" }>[] = [];
      let pcOnlineSeen = false;

      const ws = new WebSocket(`ws://127.0.0.1:${wsPort}/phone`);
      ws.once("open", () => ws.send(JSON.stringify({ t: "hello", id: watchId, token: watchToken, timed: true })));
      ws.on("message", (data, isBin) => {
        if (!isBin) {
          const m = JSON.parse(String(data)) as { t?: string };
          if (m.t === "ok") {
            ws.send(seal(watchKey, watchId, "u", { type: "hello", at: Date.now(), app: "0.1.0", device: "OWW261", deviceKind: "watch", seq: ++outSeq }));
          }
          return;
        }
        const o = open(watchKey, watchId, "d", data as Buffer);
        assert.ok(o, "手表必须能解开云端下行帧");
        const seq = Number(o.head.seq);
        assert.ok(seq > inSeq, `下行 seq 必须严格递增：got=${seq} <= inSeq=${inSeq} type=${String(o.head.type)}`);
        inSeq = seq;
        if (o.head.type === "welcome") {
          sid = String(o.head.sid ?? "");
          return;
        }
        assert.equal(o.head.sid, sid, `下行 sid 必须匹配云端会话 sid（防 PC Edge 错 sid 透传）`);
        if (o.head.type === "pc_state" && o.head.online === true) pcOnlineSeen = true;
        if (o.head.type === "ack") acks.push(o.head as unknown as Extract<BrainToPhone, { type: "ack" }>);
      });
      await waitFor(() => sid.length > 0 && inSeq >= 2);
      const sendEnc = (head: Record<string, unknown>, body?: Buffer) => {
        ws.send(seal(watchKey, watchId, "u", { ...head, seq: ++outSeq, sid }, body));
      };
      return { ws, getSid: () => sid, getInSeq: () => inSeq, acks, isPcOnline: () => pcOnlineSeen, sendEnc };
    }

    let w = await connectWatch();
    watchWs = w.ws;
    w.sendEnc({ type: "ping", at: Date.now() });
    await waitFor(() => w.getInSeq() >= 3);

    const edgeSessions = new Map<string, PhoneSession>();
    edgeWs = new WebSocket(`ws://127.0.0.1:${wsPort}/brain`);
    let edgeReady = false;
    edgeWs.once("open", () => edgeWs!.send(JSON.stringify({ t: "hello", token: brainToken })));
    edgeWs.on("message", (data, isBin) => {
      if (!isBin) {
        const m = JSON.parse(String(data)) as { t?: string; id?: string; cloudCore?: boolean };
        if (m.t === "ok" && m.cloudCore === true) edgeReady = true;
        if ((m.t === "phone_up" || m.t === "phone_down") && m.id) {
          edgeSessions.get(m.id)?.dropped();
          edgeSessions.delete(m.id);
        }
        return;
      }
      const parts = splitPhoneId(data as Buffer);
      if (!parts) return;
      let s = edgeSessions.get(parts.phoneId);
      if (!s || s.closed) {
        s = new PhoneSession(
          { id: watchId, name: "测试手表", kind: "watch", tokenSha256: sha256(watchToken), key: watchKey.toString("base64"), pairedAt: Date.now() },
          {
            via: "relay",
            send: (frame) => { if (edgeWs && edgeWs.readyState === WebSocket.OPEN) edgeWs.send(withPhoneId(watchId, frame)); },
            close: () => { edgeSessions.delete(watchId); },
          },
          { onMessage: handlePhoneMessage },
          () => false,
          { cloudBridged: true },
        );
        edgeSessions.set(watchId, s);
      }
      s.onFrame(parts.payload);
    });
    await waitFor(() => edgeReady && w.isPcOnline());

    const clip1 = Buffer.from("FAKE_M4A_CLIP_1_".repeat(200), "utf8");
    const clip1Sha = crypto.createHash("sha256").update(clip1).digest("hex");
    w.sendEnc({ type: "item_begin", itemId: "clip_0001", kind: "audio", name: "mic-1.m4a", mime: "audio/mp4", size: clip1.length, sha256: clip1Sha, at: Date.now() - 25_000, endAt: Date.now() });
    w.sendEnc({ type: "item_chunk", itemId: "clip_0001", offset: 0 }, clip1.subarray(0, 1000));
    w.sendEnc({ type: "item_chunk", itemId: "clip_0001", offset: 1000 }, clip1.subarray(1000));
    w.sendEnc({ type: "item_end", itemId: "clip_0001" });

    await waitFor(() => receivedAudios.length === 1 && w.acks.some((a) => a.itemId === "clip_0001" && a.ok === true));
    assert.deepEqual(receivedAudios[0].bytes, clip1);

    w.ws.close();
    w = await connectWatch();
    watchWs = w.ws;
    const clip2 = Buffer.from("FAKE_M4A_CLIP_2_".repeat(150), "utf8");
    const clip2Sha = crypto.createHash("sha256").update(clip2).digest("hex");
    w.sendEnc({ type: "item_begin", itemId: "clip_0002", kind: "audio", name: "mic-2.m4a", mime: "audio/mp4", size: clip2.length, sha256: clip2Sha, at: Date.now() - 25_000, endAt: Date.now() });
    w.sendEnc({ type: "item_chunk", itemId: "clip_0002", offset: 0 }, clip2);
    w.sendEnc({ type: "item_end", itemId: "clip_0002" });

    await waitFor(() => receivedAudios.length === 2 && w.acks.some((a) => a.itemId === "clip_0002" && a.ok === true));
    assert.deepEqual(receivedAudios[1].bytes, clip2);
  } finally {
    watchWs?.close();
    edgeWs?.close();
    _setInboxDir(null);
    await srv.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("⌚☁️ 云端感知缓存按健康来源分键：手表 Demo Watch 与手机 HealthConnect 互不覆盖", async () => {
  const { CloudPerceptionHub } = await import("./perception");
  const { CloudStore } = await import("./store");
  const dir = tmpDir();
  const store = new CloudStore(path.join(dir, "cloud.db"));
  const hub = new CloudPerceptionHub(store, () => false);
  const now = Date.now();
  const fakeClient = (id: string, kind: "phone" | "watch") => ({
    id,
    name: kind === "watch" ? "Demo Watch" : "测试手机",
    deviceKind: kind,
    calendarReadable: false,
    toLocalTime: (ms: number) => ms,
    send: () => true,
  });
  try {
    hub.ingest(fakeClient("w1", "watch") as never, {
      type: "health",
      source: "Demo Watch",
      onWrist: true,
      wristTempC: 34.3,
      hrv: { rmssdMs: 38.5, quality: 0.9, atMs: now },
      at: now,
    }, now);
    hub.ingest(fakeClient("p1", "phone") as never, {
      type: "health",
      source: "HealthConnect",
      heartRate: { bpm: 92, atMs: now + 1000 },
      at: now + 1000,
    }, now + 1000);

    const cached = hub.cachedEvents().filter((e) => e.type === "health");
    assert.equal(cached.length, 2, "两路健康来源应各自保留，互不覆盖");
    assert.ok(cached.some((e) => e.source === "Demo Watch" && e.onWrist === true));
    assert.ok(cached.some((e) => e.source === "HealthConnect"));
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("📱✅ 云端核心透传手机点头审批（meeting/pending/PC event）：电脑在线时直达本机，不再误报电脑离线；云端自有 ask 仍由云端落账", async () => {
  const dir = tmpDir();
  const brainToken = "brain-answer-token-test";
  const phoneToken = "phone-answer-token-test";
  const phoneKey = crypto.randomBytes(32);
  const phoneId = "p_ans_01";

  const srv = new CloudCoreServer({
    dataDir: dir,
    disableTimers: true,
    config: {
      host: "127.0.0.1",
      port: 0,
      healthPort: 0,
      allowPlainWsForTest: true,
      brainTokenSha256: sha256(brainToken),
      phones: [{ id: phoneId, name: "测试手机", tokenSha256: sha256(phoneToken), key: phoneKey.toString("base64") }],
      cloudVoiceEnabled: false,
      cloudImageEnabled: false,
      cloudGmailEnabled: false,
      cloudPublicWatchEnabled: false,
      publicNoticeUrls: [],
    },
  });

  let phoneWs: WebSocket | null = null;
  let edgeWs: WebSocket | null = null;

  try {
    const { wsPort } = await srv.start();
    srv.store.upsertAsk({
      id: "cloud_ask_01",
      kind: "gmail",
      title: "邮件待办：提交周报",
      source: "Gmail",
      detail: "周五前交",
      createdAt: Date.now(),
    });

    const results: { ok: boolean; text: string }[] = [];
    let phoneSid = "";
    let phoneSeq = 0;
    let pcOnline = false;

    phoneWs = new WebSocket(`ws://127.0.0.1:${wsPort}/phone`);
    await new Promise<void>((resolve, reject) => {
      phoneWs!.once("open", () => phoneWs!.send(JSON.stringify({ t: "hello", id: phoneId, token: phoneToken })));
      phoneWs!.on("message", (data, isBin) => {
        if (!isBin) {
          const m = JSON.parse(String(data)) as { t?: string };
          if (m.t === "ok") {
            phoneWs!.send(seal(phoneKey, phoneId, "u", { type: "hello", at: Date.now(), seq: ++phoneSeq }));
          }
          return;
        }
        const o = open(phoneKey, phoneId, "d", data as Buffer);
        if (!o) return;
        const h = o.head as unknown as BrainToPhone & { sid?: string };
        if (h.type === "welcome") { phoneSid = h.sid; resolve(); }
        else if (h.type === "pc_state") pcOnline = h.online;
        else if (h.type === "answer_result") results.push({ ok: h.ok, text: h.text });
      });
      phoneWs!.once("error", reject);
    });

    const sendAnswer = (payload: Record<string, unknown>) => {
      phoneWs!.send(seal(phoneKey, phoneId, "u", { type: "answer", ...payload, seq: ++phoneSeq, sid: phoneSid }));
    };

    sendAnswer({ kind: "meeting", id: 1795595339000, picks: [{ i: 0 }] });
    await waitFor(() => results.length === 1);
    assert.equal(results[0].ok, false);
    assert.ok(results[0].text.includes("电脑离线"));

    const edgeAnswers: unknown[] = [];
    let edgeSession: PhoneSession | null = null;
    edgeWs = new WebSocket(`ws://127.0.0.1:${wsPort}/brain`);
    let edgeReady = false;
    edgeWs.once("open", () => edgeWs!.send(JSON.stringify({ t: "hello", token: brainToken })));
    edgeWs.on("message", (data, isBin) => {
      if (!isBin) {
        const m = JSON.parse(String(data)) as { t?: string; cloudCore?: boolean };
        if (m.t === "ok" && m.cloudCore === true) edgeReady = true;
        return;
      }
      const parts = splitPhoneId(data as Buffer);
      if (!parts) return;
      if (!edgeSession || edgeSession.closed) {
        edgeSession = new PhoneSession(
          { id: phoneId, name: "测试手机", kind: "phone", tokenSha256: sha256(phoneToken), key: phoneKey.toString("base64"), pairedAt: Date.now() },
          {
            via: "relay",
            send: (frame) => { if (edgeWs && edgeWs.readyState === WebSocket.OPEN) edgeWs.send(withPhoneId(phoneId, frame)); },
            close: () => { edgeSession = null; },
          },
          {
            onMessage: (s, msg) => {
              if (msg.type === "answer") {
                edgeAnswers.push(msg);
                s.send({ type: "answer_result", ok: true, text: "记好了" });
              }
            },
          },
          () => false,
          { cloudBridged: true, preHello: true },
        );
      }
      edgeSession.onFrame(parts.payload);
    });
    await waitFor(() => edgeReady && pcOnline);

    sendAnswer({ kind: "meeting", id: 1795595339000, picks: [{ i: 0 }] });
    await waitFor(() => results.length === 2);
    assert.equal(edgeAnswers.length, 1);
    assert.equal(results[1].ok, true);
    assert.equal(results[1].text, "记好了");

    sendAnswer({ kind: "event", id: "pc_ev_999", ok: true });
    await waitFor(() => results.length === 3);
    assert.equal(edgeAnswers.length, 2);
    assert.equal(results[2].ok, true);

    sendAnswer({ kind: "event", id: "cloud_ask_01", ok: true });
    await waitFor(() => results.length === 4);
    assert.equal(edgeAnswers.length, 2, "云端自有 ask 不应错误转发给电脑");
    assert.equal(results[3].ok, true);
    assert.ok(results[3].text.includes("已记进待办"));
  } finally {
    phoneWs?.close();
    edgeWs?.close();
    await srv.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🔒☁️ Stage 2–3 云端中转：便签零落云盘透传 + 自动隐私离线联动手表 + 办公通知零入云并拦截离线截屏", async () => {
  const dir = tmpDir();
  setPrivacy(false);

  const brainToken = "brain-stage3-cloud-token";
  const phoneToken = "phone-stage3-cloud-token";
  const watchToken = "watch-stage3-cloud-token";
  const phoneKey = crypto.randomBytes(32);
  const watchKey = crypto.randomBytes(32);
  const phoneId = "p_s3_01";
  const watchId = "w_s3_01";

  let visionCalled = 0;
  const srv = new CloudCoreServer({
    dataDir: dir,
    disableTimers: true,
    config: {
      host: "127.0.0.1",
      port: 0,
      healthPort: 0,
      allowPlainWsForTest: true,
      brainTokenSha256: sha256(brainToken),
      phones: [
        { id: phoneId, name: "测试手机", tokenSha256: sha256(phoneToken), key: phoneKey.toString("base64") },
        { id: watchId, name: "测试手表", tokenSha256: sha256(watchToken), key: watchKey.toString("base64") },
      ],
      cloudVoiceEnabled: false,
      cloudImageEnabled: true,
      cloudGmailEnabled: false,
      cloudPublicWatchEnabled: false,
      publicNoticeUrls: [],
    },
    sourceHooks: {
      visionAnalyze: async () => {
        visionCalled++;
        return { summary: "一张风景照片" };
      },
    },
  });

  let phoneWs: WebSocket | null = null;
  let watchWs: WebSocket | null = null;
  let edgeWs: WebSocket | null = null;

  try {
    const { wsPort } = await srv.start();

    let phoneSid = "";
    let phoneSeq = 0;
    const phoneMsgs: BrainToPhone[] = [];
    let pcOnline = false;

    phoneWs = new WebSocket(`ws://127.0.0.1:${wsPort}/phone`);
    await new Promise<void>((resolve, reject) => {
      phoneWs!.once("open", () => phoneWs!.send(JSON.stringify({ t: "hello", id: phoneId, token: phoneToken })));
      phoneWs!.on("message", (data, isBin) => {
        if (!isBin) {
          const j = JSON.parse(String(data)) as { t?: string };
          if (j.t === "ok") {
            phoneWs!.send(seal(phoneKey, phoneId, "u", { type: "hello", deviceKind: "phone", at: Date.now(), seq: ++phoneSeq }));
          }
          return;
        }
        const o = open(phoneKey, phoneId, "d", data as Buffer);
        if (!o) return;
        const h = o.head as unknown as BrainToPhone & { sid?: string };
        phoneMsgs.push(h);
        if (h.type === "welcome") { phoneSid = h.sid; resolve(); }
        else if (h.type === "pc_state") pcOnline = h.online;
      });
      phoneWs!.once("error", reject);
    });

    let watchSid = "";
    let watchSeq = 0;
    const watchPrivacyEvents: boolean[] = [];

    watchWs = new WebSocket(`ws://127.0.0.1:${wsPort}/phone`);
    await new Promise<void>((resolve, reject) => {
      watchWs!.once("open", () => watchWs!.send(JSON.stringify({ t: "hello", id: watchId, token: watchToken })));
      watchWs!.on("message", (data, isBin) => {
        if (!isBin) {
          const j = JSON.parse(String(data)) as { t?: string };
          if (j.t === "ok") {
            watchWs!.send(seal(watchKey, watchId, "u", { type: "hello", deviceKind: "watch", at: Date.now(), seq: ++watchSeq }));
          }
          return;
        }
        const o = open(watchKey, watchId, "d", data as Buffer);
        if (!o) return;
        const h = o.head as unknown as BrainToPhone & { sid?: string };
        if (h.type === "welcome") {
          watchSid = h.sid;
          watchPrivacyEvents.push(h.privacy);
          resolve();
        } else if (h.type === "privacy") {
          watchPrivacyEvents.push(h.on);
        }
      });
      watchWs!.once("error", reject);
    });
    assert.equal(watchPrivacyEvents[0], false);

    const sendFromPhone = (m: Record<string, unknown>, body?: Buffer) => {
      phoneWs!.send(seal(phoneKey, phoneId, "u", { ...m, seq: ++phoneSeq, sid: phoneSid }, body));
    };

    sendFromPhone({ type: "zone_privacy_state", active: true, placeId: "ap_office", reason: "enter", at: Date.now() });
    await waitFor(() => watchPrivacyEvents.length >= 2);
    assert.equal(watchPrivacyEvents[1], true, "手机进自动隐私地点后手表应立即收到 privacy=true");

    sendFromPhone({ type: "zone_privacy_state", active: false, placeId: "ap_office", reason: "exit", at: Date.now() });
    await waitFor(() => watchPrivacyEvents.length >= 3);
    assert.equal(watchPrivacyEvents[2], false, "手机离开自动隐私地点后手表应立即恢复");

    const now = Date.now();
    sendFromPhone({
      type: "notification",
      pkg: "com.tencent.wework",
      app: "企业微信",
      title: "老周",
      text: "季度机密预算表发你了",
      at: now,
    });
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(srv.store.listMemoriesByKind("notification", 50).length, 0, "办公通知绝不能落入 cloud_memory");

    const shotBytes = Buffer.from("FAKE_WORK_SCREENSHOT_PNG");
    const shotSha = crypto.createHash("sha256").update(shotBytes).digest("hex");
    sendFromPhone({
      type: "item_begin",
      itemId: "shot_work_1",
      kind: "shot",
      name: "Screenshot_work.png",
      mime: "image/png",
      size: shotBytes.length,
      sha256: shotSha,
      at: now + 5_000,
    });
    const blockedAck = await waitFor(() =>
      phoneMsgs.find((x): x is Extract<BrainToPhone, { type: "ack" }> => x.type === "ack" && x.itemId === "shot_work_1"),
    );
    assert.equal(blockedAck.ok, false);
    assert.equal(blockedAck.retry, true);
    assert.match(blockedAck.why ?? "", /仅在本机/);
    assert.equal(visionCalled, 0, "办公保护截屏绝不能调用云端看图");

    const photoBytes = Buffer.from("FAKE_PHOTO_JPEG");
    const photoSha = crypto.createHash("sha256").update(photoBytes).digest("hex");
    sendFromPhone({
      type: "item_begin",
      itemId: "photo_life_1",
      kind: "photo",
      name: "IMG_life.jpg",
      mime: "image/jpeg",
      size: photoBytes.length,
      sha256: photoSha,
      at: now + 6_000,
    });
    sendFromPhone({ type: "item_chunk", itemId: "photo_life_1", offset: 0 }, photoBytes);
    sendFromPhone({ type: "item_end", itemId: "photo_life_1" });
    const photoAck = await waitFor(() =>
      phoneMsgs.find((x): x is Extract<BrainToPhone, { type: "ack" }> => x.type === "ack" && x.itemId === "photo_life_1"),
    );
    assert.equal(photoAck.ok, true);
    await waitFor(() => visionCalled === 1);

    sendFromPhone({
      type: "note_upsert",
      note: {
        id: "note_secret_1",
        title: "门禁",
        body: "门禁密码 884210",
        domain: "life",
        localOnly: true,
        source: "app",
        createdAt: now,
        updatedAt: now,
        rev: 1,
      },
    });
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(phoneMsgs.some((x) => x.type === "note_ack"), false, "电脑离线时不应伪造 note_ack");

    const edgeSeenTypes: string[] = [];
    const edgeMirroredNotifs: string[] = [];
    let edgeSession: PhoneSession | null = null;
    edgeWs = new WebSocket(`ws://127.0.0.1:${wsPort}/brain`);
    let edgeReady = false;
    edgeWs.once("open", () => edgeWs!.send(JSON.stringify({ t: "hello", token: brainToken })));
    edgeWs.on("message", (data, isBin) => {
      if (!isBin) {
        const m = JSON.parse(String(data)) as { t?: string; cloudCore?: boolean; msg?: { type?: string; pkg?: string } };
        if (m.t === "ok" && m.cloudCore === true) edgeReady = true;
        if (m.t === "cloud_phone_event" && m.msg?.type === "notification") {
          edgeMirroredNotifs.push(String(m.msg.pkg ?? ""));
        }
        return;
      }
      const parts = splitPhoneId(data as Buffer);
      if (!parts) return;
      if (!edgeSession || edgeSession.closed) {
        edgeSession = new PhoneSession(
          { id: phoneId, name: "测试手机", kind: "phone", tokenSha256: sha256(phoneToken), key: phoneKey.toString("base64"), pairedAt: Date.now() },
          {
            via: "relay",
            send: (frame) => { if (edgeWs && edgeWs.readyState === WebSocket.OPEN) edgeWs.send(withPhoneId(phoneId, frame)); },
            close: () => { edgeSession = null; },
          },
          {
            onMessage: (s, msg) => {
              edgeSeenTypes.push(msg.type);
              if (msg.type === "note_upsert") {
                s.send({ type: "note_ack", id: msg.note.id, rev: msg.note.rev, updatedAt: msg.note.updatedAt, ok: true, localOnly: true });
              }
            },
          },
          () => false,
          { cloudBridged: true, preHello: true },
        );
      }
      edgeSession.onFrame(parts.payload);
    });
    await waitFor(() => edgeReady && pcOnline);

    sendFromPhone({
      type: "note_upsert",
      note: {
        id: "note_secret_1",
        title: "门禁",
        body: "门禁密码 884210",
        domain: "life",
        localOnly: true,
        source: "app",
        createdAt: now,
        updatedAt: now,
        rev: 1,
      },
    });
    const noteAck = await waitFor(() =>
      phoneMsgs.find((x): x is Extract<BrainToPhone, { type: "note_ack" }> => x.type === "note_ack" && x.id === "note_secret_1"),
    );
    assert.equal(noteAck.ok, true);
    assert.equal(noteAck.localOnly, true);
    assert.ok(edgeSeenTypes.includes("note_upsert"));

    sendFromPhone({
      type: "notification",
      pkg: "com.ss.android.lark",
      app: "飞书",
      title: "小林",
      text: "接口方案发你了",
      at: Date.now(),
    });
    await waitFor(() => edgeMirroredNotifs.includes("com.ss.android.lark"));
    assert.equal(srv.store.listMemoriesByKind("notification", 50).length, 0);

    sendFromPhone({ type: "zone_privacy_state", active: true, placeId: "ap_office", reason: "enter", at: Date.now() });
    await waitFor(() => edgeSeenTypes.includes("zone_privacy_state") && watchPrivacyEvents.length >= 4);
    assert.equal(watchPrivacyEvents[3], true);

    edgeSession!.send({ type: "zone_privacy_override", placeId: "ap_office", at: Date.now() });
    await waitFor(() =>
      phoneMsgs.some((x) => x.type === "zone_privacy_override") && watchPrivacyEvents.length >= 5,
    );
    assert.equal(watchPrivacyEvents[4], false, "PC 控制台解除自动隐私后云端应同步恢复手表");
  } finally {
    phoneWs?.close();
    watchWs?.close();
    edgeWs?.close();
    await srv.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🔁☁️ 本机待办误关后点恢复：重连云端绝不被旧 done 反向覆盖，且新时间戳把云端翻回 open；手机稍后真关单仍正常同步（2026-12-07 回归）", async () => {
  const { initMemory } = await import("../memory");
  const { addTodo, closeTodo, initTodos, listTodos, reopenTodo } = await import("../todos");
  const { CloudStore } = await import("./store");
  const {
    _setEdgeStateFileForTest,
    applyCloudTodosToLocal,
    collectLocalEdgePush,
    recordLocalTodoReopened,
  } = await import("../edge/startEdge");
  const dir = tmpDir();
  const edgeStateFile = path.join(dir, "edge-state.json");
  _setEdgeStateFileForTest(edgeStateFile);
  initMemory();
  initTodos();
  const store = new CloudStore(path.join(dir, "cloud.db"));
  let todoId = 0;
  try {
    todoId = addTodo({
      what: "周三前交非锚定分析结果（测试编造）",
      origin: "extracted",
      discharge: "on_say_done",
      confidence: null,
      originNote: "测试",
    });
    assert.ok(todoId > 0);
    closeTodo(todoId, "done", "测试误关");
    const closedRow = listTodos(50).find((t) => t.id === todoId)!;
    const expectedKey = closedRow.syncUuid ? `uuid:${closedRow.syncUuid}` : `pc:todo:${todoId}`;
    const closedMs = Date.parse(closedRow.closedAt);
    const push1 = collectLocalEdgePush().todos!.find((t) => t.externalKey === expectedKey)!;
    assert.equal(push1.state, "done");
    store.upsertTodo({ ...push1, origin: "pc" });
    assert.equal(store.listTodos().find((t) => t.externalKey === expectedKey)?.state, "done");

    const reopenAt = closedMs + 10_000;
    assert.equal(reopenTodo(todoId, reopenAt), true);
    recordLocalTodoReopened(todoId, Math.max(reopenAt, closedMs + 1000));

    const staleCloud = store.listTodos();
    const rStale = applyCloudTodosToLocal(staleCloud);
    assert.equal(rStale.closed, 0, "云端旧 done 绝不能反向覆盖本机刚恢复的待办");
    assert.equal(listTodos(50).find((t) => t.id === todoId)?.state, "open");

    const push2 = collectLocalEdgePush().todos!.find((t) => t.externalKey === expectedKey)!;
    assert.equal(push2.state, "open");
    assert.ok(push2.updatedAt >= reopenAt, "恢复后的快照 updatedAt 必须不早于恢复时刻");
    store.upsertTodo({ ...push2, origin: "pc" });
    const cloudAfterReopen = store.listTodos().find((t) => t.externalKey === expectedKey)!;
    assert.equal(cloudAfterReopen.state, "open", "云端必须成功翻回 open");

    store.markTodoState(cloudAfterReopen.id, "done", reopenAt + 60_000);
    const rReal = applyCloudTodosToLocal(store.listTodos());
    assert.equal(rReal.closed, 1, "手机上后发生的新关单必须正常同步回本机");
    assert.equal(listTodos(50).find((t) => t.id === todoId)?.state, "done");
  } finally {
    if (todoId > 0) closeTodo(todoId, "dropped", "测试清理");
    store.close();
    _setEdgeStateFileForTest(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🔕 云端提前提醒绝不篡改 updated_at、兼容自愈旧污染行与清理同名 pc:todo 孤儿行，防已办待办变幽灵小结", async () => {
  const { CloudStore } = await import("./store");
  const dir = tmpDir();
  const store = new CloudStore(path.join(dir, "cloud.db"));
  try {
    const createdAt = Date.UTC(2026, 11, 8, 10, 43, 0);
    const closedAt = Date.UTC(2026, 11, 8, 15, 15, 0);
    const remindAt = Date.UTC(2026, 11, 8, 23, 15, 0);
    const dueAt = new Date(Date.UTC(2026, 11, 8, 23, 30, 0)).toISOString();

    const t1 = store.upsertTodo({
      externalKey: "uuid:11111111-1111-1111-1111-111111111111",
      what: "晚上约队组局活动",
      dueAt,
      discharge: "at_time",
      state: "open",
      createdAt,
      updatedAt: createdAt,
      origin: "pc",
    });
    store.markTodoReminded(t1.id, remindAt);
    const afterRemind = store.getTodo(t1.id)!;
    assert.equal(afterRemind.remindedAt, remindAt);
    assert.equal(afterRemind.updatedAt, createdAt, "markTodoReminded 绝不可覆盖 updated_at");

    store.upsertTodo({
      externalKey: "uuid:11111111-1111-1111-1111-111111111111",
      what: "晚上约队组局活动",
      dueAt,
      discharge: "at_time",
      state: "done",
      createdAt,
      updatedAt: closedAt,
      origin: "pc",
    });
    assert.equal(store.getTodo(t1.id)?.state, "done");

    const tLegacyOrphan = store.upsertTodo({
      externalKey: "pc:todo:999",
      what: "周二晚间联机聚会",
      dueAt,
      discharge: "at_time",
      state: "open",
      createdAt,
      updatedAt: createdAt,
      origin: "pc",
    });
    const tPolluted = store.upsertTodo({
      externalKey: "uuid:22222222-2222-2222-2222-222222222222",
      what: "周二晚间联机聚会",
      dueAt,
      discharge: "at_time",
      state: "open",
      remindedAt: remindAt,
      createdAt,
      updatedAt: remindAt,
      origin: "pc",
    });
    assert.equal(tPolluted.updatedAt, remindAt);
    store.upsertTodo({
      externalKey: "uuid:22222222-2222-2222-2222-222222222222",
      what: "周二晚间联机聚会",
      dueAt,
      discharge: "at_time",
      state: "done",
      createdAt,
      updatedAt: closedAt,
      origin: "pc",
    });
    assert.equal(store.getTodo(tPolluted.id)?.state, "done", "旧版被提醒污染的 open 行收到终态 done 应直接自愈关单");
    assert.equal(store.getTodo(tLegacyOrphan.id)?.state, "done", "残留的同名旧 pc:todo 孤儿行应被顺手一并关闭");
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("📦☁️ 云端核心同步快递取件码 + 手机问取件码直答 + 电脑离线经过已学驿站坐标自动推提醒", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-cloud-parcel-"));
  const phoneId = "p_pkg1";
  const phoneToken = "tok_pkg_demo";
  const phoneKey = crypto.randomBytes(32);
  const brainToken = "brain_pkg_demo";
  let lastSysPrompt = "";

  const srv = new CloudCoreServer({
    dataDir: dir,
    disableTimers: true,
    config: {
      host: "127.0.0.1",
      port: 0,
      healthPort: -1,
      allowPlainWsForTest: true,
      brainTokenSha256: sha256(brainToken),
      phones: [{ id: phoneId, name: "测试手机", tokenSha256: sha256(phoneToken), key: phoneKey.toString("base64") }],
      cloudImageEnabled: false,
      cloudVoiceEnabled: false,
      cloudGmailEnabled: false,
      cloudPublicWatchEnabled: false,
      publicNoticeUrls: [],
    },
    llmDeps: {
      chat: async (msgs) => {
        lastSysPrompt = msgs.find((m) => m.role === "system")?.content ?? "";
        return lastSysPrompt.includes("55-3-9012") ? "你的菜鸟取件码是 55-3-9012" : "不知道";
      },
    },
  });

  let phoneWs: WebSocket | null = null;
  let edgeWs: WebSocket | null = null;
  try {
    const { wsPort } = await srv.start();
    const now = Date.now();

    const phoneRecv: { head: BrainToPhone; body: Buffer }[] = [];
    let phoneSid = "";
    let phoneSeq = 0;
    phoneWs = new WebSocket(`ws://127.0.0.1:${wsPort}/phone`);
    await new Promise<void>((resolve, reject) => {
      phoneWs!.once("open", () => {
        phoneWs!.send(JSON.stringify({ t: "hello", id: phoneId, token: phoneToken }));
      });
      phoneWs!.on("message", (data, isBinary) => {
        if (!isBinary) {
          const j = JSON.parse(String(data)) as { t?: string };
          if (j.t === "ok") {
            const f = seal(phoneKey, phoneId, "u", { type: "hello", seq: ++phoneSeq, at: Date.now() });
            phoneWs!.send(f);
          }
          return;
        }
        const o = open(phoneKey, phoneId, "d", data as Buffer);
        if (!o) return;
        const head = o.head as unknown as BrainToPhone;
        if (head.type === "welcome") { phoneSid = head.sid; resolve(); }
        phoneRecv.push({ head, body: o.body });
      });
      phoneWs!.once("error", reject);
    });
    const phoneSend = (m: PhoneToBrain) => {
      phoneWs!.send(seal(phoneKey, phoneId, "u", { ...m, seq: ++phoneSeq, sid: phoneSid }));
    };

    edgeWs = new WebSocket(`ws://127.0.0.1:${wsPort}/brain`);
    await new Promise<void>((resolve, reject) => {
      edgeWs!.once("open", () => { edgeWs!.send(JSON.stringify({ t: "hello", token: brainToken })); });
      edgeWs!.on("message", (data, isBinary) => {
        if (isBinary) return;
        const j = JSON.parse(String(data)) as { t?: string };
        if (j.t === "ok") {
          edgeWs!.send(JSON.stringify({
            t: "edge_sync_push",
            at: now,
            payload: {
              parcels: [{
                id: "pkg_demo_1",
                pickupCode: "55-3-9012",
                station: "菜鸟驿站",
                itemSummary: "机械键盘",
                status: "ready_for_pickup",
                createdAt: now - 3_600_000,
                updatedAt: now - 3_600_000,
              }],
              parcelStations: [{
                station: "菜鸟驿站(青石北门)",
                lat: 30.5000,
                lon: 120.5000,
                radiusM: 160,
                learnedFrom: "pickup_notify",
                samples: 2,
                updatedAt: now,
              }],
            },
          }));
          resolve();
        }
      });
      edgeWs!.once("error", reject);
    });
    await waitFor(() => srv.store.getJsonKv<unknown[]>("parcels", []).length === 1);

    phoneRecv.length = 0;
    phoneSend({ type: "chat_text", text: "我的取件码呢", at: Date.now() });
    const askReply = await waitFor(
      () => phoneRecv.find((x) => x.head.type === "talk_text")?.head as Extract<BrainToPhone, { type: "talk_text" }> | undefined,
    );
    assert.match(lastSysPrompt, /55-3-9012/);
    assert.match(askReply.text, /55-3-9012/);

    edgeWs.close();
    await waitFor(() => !srv.gateway.pcOnline);
    phoneRecv.length = 0;
    phoneSend({ type: "where", lat: 30.5002, lon: 120.5001, accuracyM: 25, place: "青石路", atMs: Date.now() });
    const geoNotice = await waitFor(
      () => phoneRecv.find((x) => x.head.type === "notice" && x.head.title === "快递取件管家")?.head as Extract<BrainToPhone, { type: "notice" }> | undefined,
    );
    assert.match(geoNotice.text, /55-3-9012/);
  } finally {
    phoneWs?.close();
    edgeWs?.close();
    await srv.stop();
    setPrivacy(false);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
