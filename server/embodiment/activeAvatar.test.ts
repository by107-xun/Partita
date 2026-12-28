import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  detectAvatarKind,
  listVr3dAvatars,
  readActiveAvatarImage,
  resolveActiveAvatar,
  saveCapturedAvatarPortrait,
} from "./activeAvatar";
import { handlePhoneArAvatarSyncRequest } from "../phone/arSync";
import type { PhoneSession } from "../phone/session";
import { stripSolidBackgroundPng } from "./pngAlphaKey";

test("detectAvatarKind: 精确区分 live2d / sprite / vrm / pmx", () => {
  assert.equal(detectAvatarKind("/models/sample/sample.model3.json"), "live2d");
  assert.equal(detectAvatarKind("http://127.0.0.1:18766/avatars/demo/sprite.json"), "sprite");
  assert.equal(detectAvatarKind("http://127.0.0.1:18766/avatars/a/char.vrm"), "vrm");
  assert.equal(detectAvatarKind("http://127.0.0.1:18766/avatars/b/model.Pmx"), "pmx");
});

test("resolveActiveAvatar: Live2D 自动提取 ico 透明肖像并生成稳定 versionHash", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-av-"));
  try {
    const modelDir = path.join(tmp, "demo_l2d");
    fs.mkdirSync(modelDir, { recursive: true });
    fs.writeFileSync(path.join(modelDir, "demo.model3.json"), "{}");
    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);
    fs.writeFileSync(path.join(modelDir, "ico_demo.png"), fakePng);

    const info = resolveActiveAvatar({
      currentUrl: "/models/demo_l2d/demo.model3.json",
      imported: [],
      publicModelsDir: tmp,
    });
    assert.equal(info.kind, "live2d");
    assert.equal(info.label, "demo_l2d");
    assert.ok(info.portraitPath?.endsWith("ico_demo.png"));
    assert.deepEqual(info.states, ["idle"]);

    const img = readActiveAvatarImage("happy", {
      currentUrl: "/models/demo_l2d/demo.model3.json",
      imported: [],
      publicModelsDir: tmp,
    });
    assert.ok(img);
    assert.equal(img.state, "idle");
    assert.equal(img.mime, "image/png");
    assert.equal(img.buf.length, fakePng.length);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("resolveActiveAvatar: 2D Sprite 解析多情绪差分并支持按情绪读取", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-sp-"));
  try {
    const spDir = path.join(tmp, "cute2d");
    fs.mkdirSync(spDir, { recursive: true });
    fs.writeFileSync(path.join(spDir, "idle.png"), Buffer.from("IDLE_PNG"));
    fs.writeFileSync(path.join(spDir, "happy.png"), Buffer.from("HAPPY_PNG"));
    fs.writeFileSync(
      path.join(spDir, "sprite.json"),
      JSON.stringify({ states: { idle: "idle.png", happy: "happy.png" } }),
    );

    const info = resolveActiveAvatar({
      currentUrl: "http://127.0.0.1:18766/avatars/cute2d/sprite.json",
      imported: [{ label: "小团子", rel: "cute2d/sprite.json" }],
      importedAvatarDir: tmp,
    });
    assert.equal(info.kind, "sprite");
    assert.equal(info.label, "小团子");
    assert.ok(info.states.includes("idle") && info.states.includes("happy"));

    const happy = readActiveAvatarImage("happy", {
      currentUrl: "http://127.0.0.1:18766/avatars/cute2d/sprite.json",
      imported: [{ label: "小团子", rel: "cute2d/sprite.json" }],
      importedAvatarDir: tmp,
    });
    assert.ok(happy);
    assert.equal(happy.buf.toString(), "HAPPY_PNG");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("listVr3dAvatars: 仅返回 3D VRM/PMX，严格过滤 Live2D 与 2D Sprite", () => {
  const list = listVr3dAvatars({
    imported: [
      { label: "Live2D形象", rel: "l2d/char.model3.json" },
      { label: "2D差分", rel: "sp/sprite.json" },
      { label: "3D VRM", rel: "vrm/hero.vrm" },
      { label: "3D MMD", rel: "mmd/girl.Pmx" },
    ],
  });
  assert.equal(list.length, 2);
  assert.deepEqual(list.map((x) => x.kind), ["vrm", "pmx"]);
});

test("stripSolidBackgroundPng: 自动把实心灰底 PNG（ico_sample.png）抠成 RGBA 透明背景", () => {
  const by107Ico = path.resolve(process.cwd(), "public", "models", "by107", "ico_by107.webp");
  if (!fs.existsSync(by107Ico)) return;
  const orig = fs.readFileSync(by107Ico);
  const out = stripSolidBackgroundPng(orig);
  assert.equal(orig[25], 2);
  assert.equal(out[25], 6);
  assert.notEqual(out.length, orig.length);
});

test("handlePhoneArAvatarSyncRequest: pushingAssets=true 防风暴 + 12s 去重 + haveStates 仅补发缺失 Pose", async () => {
  const sent: Array<{ head: Record<string, unknown>; bodyLen: number }> = [];
  const fakeSession = {
    sid: `test-ar-sync-${Date.now()}`,
    deviceKind: "phone",
    via: "relay",
    closed: false,
    send: (head: Record<string, unknown>, body?: Buffer) => {
      sent.push({ head, bodyLen: body?.length ?? 0 });
    },
  } as unknown as PhoneSession;

  handlePhoneArAvatarSyncRequest(fakeSession, "", []);
  for (let i = 0; i < 40 && sent.length < 2; i++) {
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.ok(sent.length >= 2);
  assert.equal(sent[0].head.type, "ar_avatar_meta");
  assert.equal(sent[0].head.pushingAssets, true);
  assert.equal(sent[1].head.type, "ar_avatar_asset");
  assert.ok(sent[1].bodyLen > 32);

  const countBeforeDup = sent.length;
  handlePhoneArAvatarSyncRequest(fakeSession, "", []);
  assert.equal(sent.length, countBeforeDup);

  const hash = String(sent[0].head.versionHash || "");
  const states = Array.isArray(sent[0].head.states) ? (sent[0].head.states as string[]) : ["idle"];
  const beforeUpToDate = sent.length;
  handlePhoneArAvatarSyncRequest(fakeSession, hash, states);
  assert.equal(sent.length, beforeUpToDate + 1);
  assert.equal(sent[sent.length - 1].head.upToDate, true);
  assert.equal(sent[sent.length - 1].head.pushingAssets, undefined);
});
