import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  _setVrchatOscConfigFileForTest,
  buildOscQueryHostInfo,
  buildOscQueryTree,
  decodeOscMessage,
  discoverVrchatOscQuery,
  encodeOscMessage,
  getVrchatOscConfig,
  getVrchatOscStatus,
  handleIncomingOscPacket,
  isVrEyeGazeSuppressed,
  setVrchatOscConfig,
} from "./vrchatOsc";

test("🥽📡 VRChat OSC 1.0 二进制编解码：精确 4 字节对齐支持 int/float/string/bool 与安全主机校验", () => {
  const pkt1 = encodeOscMessage("/avatar/parameters/SL_Expression", [{ type: "i", value: 2 }]);
  assert.equal(pkt1.length % 4, 0);
  const dec1 = decodeOscMessage(pkt1);
  assert.deepEqual(dec1, { address: "/avatar/parameters/SL_Expression", args: [{ type: "i", value: 2 }] });

  const pkt2 = encodeOscMessage("/chatbox/input", [
    { type: "s", value: "你好 VRChat" },
    { type: "b", value: true },
    { type: "b", value: false },
  ]);
  assert.equal(pkt2.length % 4, 0);
  const dec2 = decodeOscMessage(pkt2);
  assert.deepEqual(dec2, {
    address: "/chatbox/input",
    args: [
      { type: "s", value: "你好 VRChat" },
      { type: "b", value: true },
      { type: "b", value: false },
    ],
  });

  const pkt3 = encodeOscMessage("/avatar/parameters/SL_ExpressionWeight", [{ type: "f", value: 0.75 }]);
  const dec3 = decodeOscMessage(pkt3);
  assert.equal(dec3?.args[0]?.type, "f");
  assert.ok(Math.abs((dec3?.args[0]?.value as number) - 0.75) < 1e-5);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-osc-"));
  _setVrchatOscConfigFileForTest(path.join(tmp, "vrchat-osc.json"));
  try {
    setVrchatOscConfig({ enabled: true, host: "8.8.8.8", sendPort: 9000 });
    assert.equal(getVrchatOscConfig().host, "127.0.0.1", "绝不允许把 OSC 指向公网 IP");
    setVrchatOscConfig({ host: "192.168.1.25", sendPort: 9000, vrAvatarUrl: "http://127.0.0.1:18766/avatars/demo/hero.vrm" });
    assert.equal(getVrchatOscConfig().host, "192.168.1.25");
    assert.equal(getVrchatOscConfig().vrAvatarUrl, "http://127.0.0.1:18766/avatars/demo/hero.vrm");
  } finally {
    _setVrchatOscConfigFileForTest(null);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("🥽📡 VRChat 双向 OSCQuery：监听 /avatar/change 与原生头显眼动防冲突 + 自动发现端口", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-osc-bi-"));
  _setVrchatOscConfigFileForTest(path.join(tmp, "vrchat-osc.json"));
  try {
    const info = buildOscQueryHostInfo(9001);
    assert.equal(info.OSC_PORT, 9001);
    assert.equal(info.OSC_TRANSPORT, "UDP");
    const tree = buildOscQueryTree();
    assert.equal(tree.FULL_PATH, "/");

    const t0 = 1_700_000_000_000;
    assert.equal(isVrEyeGazeSuppressed(t0), false);

    const chgPkt = encodeOscMessage("/avatar/change", [{ type: "s", value: "avtr_demo_001" }]);
    const r1 = handleIncomingOscPacket(chgPkt, t0);
    assert.equal(r1?.avatarChanged, "avtr_demo_001");
    assert.equal(isVrEyeGazeSuppressed(t0 + 1000), true);
    assert.equal(isVrEyeGazeSuppressed(t0 + 3000), false);

    const eyePkt = encodeOscMessage("/avatar/parameters/v2/EyeLookRightX", [{ type: "f", value: 0.42 }]);
    const r2 = handleIncomingOscPacket(eyePkt, t0 + 4000);
    assert.equal(r2?.nativeEye, true);
    assert.equal(isVrEyeGazeSuppressed(t0 + 9000), true);
    assert.equal(getVrchatOscStatus().incoming.currentAvatarId, "avtr_demo_001");

    const mockFetch: typeof fetch = (async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes(":56900/?HOST_INFO")) {
        return new Response(JSON.stringify({ NAME: "VRChat-Client-Demo", OSC_PORT: 9012 }), { status: 200 });
      }
      if (u.includes(":56900/avatar/parameters")) {
        return new Response(JSON.stringify({ CONTENTS: { "v2/EyeLookLeftX": { TYPE: "f" } } }), { status: 200 });
      }
      throw new Error("conn refused");
    }) as typeof fetch;

    const disc = await discoverVrchatOscQuery({ host: "127.0.0.1", ports: [56900], fetchFn: mockFetch });
    assert.equal(disc.found, true);
    assert.equal(disc.oscPort, 9012);
    assert.equal(disc.hasNativeEyeParams, true);
    assert.equal(getVrchatOscConfig().sendPort, 9012);
  } finally {
    _setVrchatOscConfigFileForTest(null);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
