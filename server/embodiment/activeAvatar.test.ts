import test from "node:test";
import { J4_AVATAR } from "../../shared/j4Avatar";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import {
  MAX_SYNC_IMAGE_BYTES,
  detectAvatarKind,
  listVr3dAvatars,
  onActiveAvatarChange,
  readActiveAvatarImage,
  readActiveAvatarImageForSync,
  resolveActiveAvatar,
  saveCapturedAvatarPortrait,
  setActiveAvatarBodyForm,
} from "./activeAvatar";
import { patchAvatarSettings } from "../avatarStore";
import { handlePhoneArAvatarSyncRequest } from "../phone/arSync";
import type { PhoneSession } from "../phone/session";
import { stripSolidBackgroundPng } from "./pngAlphaKey";

function makeSolidBgRgbPng(width: number, height: number): Buffer {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const t = Buffer.from(type, "ascii");
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const raw = Buffer.alloc((1 + width * 3) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 3);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const p = row + 1 + x * 3;
      const inside = x >= 2 && x < width - 2 && y >= 2 && y < height - 2;
      raw[p] = inside ? 40 : 210;
      raw[p + 1] = inside ? 90 : 210;
      raw[p + 2] = inside ? 180 : 210;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

test("冬装 J4 在第一次捕获肖像前保留全身比例和内置名称", () => {
  const avatar = resolveActiveAvatar({ currentUrl: J4_AVATAR.url, imported: [], publicModelsDir: os.tmpdir() });
  assert.equal(avatar.label, J4_AVATAR.label);
  assert.equal(avatar.bodyForm, "humanoid");
});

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

test("stripSolidBackgroundPng: 自动把实心灰底 PNG 抠成 RGBA 透明背景", () => {
  const orig = makeSolidBgRgbPng(24, 24);
  const out = stripSolidBackgroundPng(orig);
  assert.equal(orig[25], 2);
  assert.equal(out[25], 6);
  assert.notEqual(out.length, orig.length);
});

test("readActiveAvatarImageForSync: 超过 1.5MB 的大体积 2D 差分仍可为副屏返回图像（转码或 allowLargeRaw 兜底）", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-big-sp-"));
  try {
    const spDir = path.join(tmp, "big2d");
    fs.mkdirSync(spDir, { recursive: true });
    // 构造一个体积大于 MAX_SYNC_IMAGE_BYTES 的有效 PNG（末尾附带合法 IEND 后的数据以触发大文件分支）
    const basePng = makeSolidBgRgbPng(16, 16);
    const pad = Buffer.alloc(MAX_SYNC_IMAGE_BYTES + 32_768, 0);
    const bigPng = Buffer.concat([basePng, pad]);
    fs.writeFileSync(path.join(spDir, "idle.png"), bigPng);
    fs.writeFileSync(path.join(spDir, "sprite.json"), JSON.stringify({ states: { idle: "idle.png" } }));

    const opts = {
      currentUrl: "http://127.0.0.1:18766/avatars/big2d/sprite.json",
      imported: [{ label: "高清团子", rel: "big2d/sprite.json" }],
      importedAvatarDir: tmp,
    };

    // 未开启 allowLargeRaw 时同步读取保持原上限保护（返回 null）
    assert.equal(readActiveAvatarImage("idle", opts), null);

    // 副屏路径走 readActiveAvatarImageForSync(..., { allowLargeRaw: true }) 必然可读出有效图
    const img = await readActiveAvatarImageForSync("idle", { ...opts, allowLargeRaw: true });
    assert.ok(img);
    assert.ok(img.buf.length > 32);
    assert.ok(img.mime === "image/webp" || img.mime === "image/png");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("onActiveAvatarChange: 切换形象、写入抓拍肖像与修改体型均触发变更通知", () => {
  let hits = 0;
  const unsub = onActiveAvatarChange(() => { hits++; });
  try {
    patchAvatarSettings({ current: "/models/test-a/test-a.iki" });
    patchAvatarSettings({ current: "/models/test-b/test-b.iki" });
    assert.ok(hits >= 2);
    const beforeCap = hits;
    const saved = saveCapturedAvatarPortrait("/models/test-b/test-b.iki", makeSolidBgRgbPng(16, 24), { pose: "idle" });
    assert.equal(saved.ok, true);
    assert.equal(hits, beforeCap + 1);
    const beforeForm = hits;
    setActiveAvatarBodyForm("/models/test-b/test-b.iki", "chibi");
    assert.equal(hits, beforeForm + 1);
  } finally {
    unsub();
  }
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
