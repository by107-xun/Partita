import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { OWNER_THRESHOLD } from "../conn/voiceIn";
import { _setWatchProfilePath, clearOwnerWatch, cosine, hasOwnerWatch, loadOwnerWatch, updateOwnerWatch } from "../speaker";
import { clients } from "../state/clients";
import { phoneTalk } from "../state/phoneTalk";
import { handlePhoneTalk, isBye, phoneTalkClosed } from "./talk";

test("📱🗣 说话模式：短句以「先这样 / 拜拜」结尾才结束；光一个「好 / 行」不算（它问要不要记时他回的是这个）", () => {
  for (const t of ["先这样吧", "拜拜", "那先这样", "没事了", "好了先这样", "晚安～", "再见！", "好就先这样", "那就先这样吧。"]) assert.ok(isBye(t), t);
  for (const t of ["好", "好的", "行", "好了", "先这样做吧，帮我记一下", "拜拜是什么意思", "你刚才说的那个就先这样"]) assert.ok(!isBye(t), t);
});

test("⌚ 声纹：手表独立声纹柔和收敛、仅存本机独立文件，且绝不改动 OWNER_THRESHOLD=0.30", () => {
  assert.equal(OWNER_THRESHOLD, 0.30);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-watch-vp-"));
  const fp = path.join(dir, "owner-voiceprint-watch.json");
  _setWatchProfilePath(fp);
  try {
    assert.equal(loadOwnerWatch(), null);
    const first = updateOwnerWatch([3, 4, 0, 0]);
    assert.ok(Math.abs(first[0] - 0.6) < 1e-5 && Math.abs(first[1] - 0.8) < 1e-5);
    const blended = updateOwnerWatch([0, 1, 0, 0]);
    assert.ok(cosine(blended, first) > 0.98);
    assert.ok(blended[1] > first[1]);
    assert.ok(loadOwnerWatch() !== null);
    assert.equal(hasOwnerWatch(), true);
    assert.equal(clearOwnerWatch(), true);
    assert.equal(hasOwnerWatch(), false);
    assert.equal(loadOwnerWatch(), null);
    assert.equal(clearOwnerWatch(), false);
  } finally {
    _setWatchProfilePath(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("⌚🗣 手表主动抬腕说话：传递 silent 静音文字并启用佩戴者直说，结束/断线立即复位", () => {
  const prevPet = clients.petSocket;
  const fakePet = {} as any;
  const sources: { deviceKind: "phone" | "watch"; manualPush: boolean }[] = [];
  const sent: any[] = [];
  clients.petSocket = fakePet;
  phoneTalk.ears.set(fakePet, {
    feed: () => {},
    verifyNext: () => {},
    setSource: (opts) => { sources.push(opts); },
    barge: () => {},
    ownerVoice: () => ({ ok: true, sim: 0.5 }),
  });
  const fakeWatchSession = {
    sid: "wsid-1",
    via: "lan",
    deviceKind: "watch",
    send: (m: any) => { sent.push(m); },
  } as any;
  try {
    handlePhoneTalk(fakeWatchSession, { type: "talk", on: true, wake: false, silent: true }, Buffer.alloc(0));
    assert.equal(phoneTalk.silent, true);
    assert.deepEqual(sources.at(-1), { deviceKind: "watch", manualPush: true });
    assert.equal(sent.at(-1)?.state, "listening");

    phoneTalkClosed(fakeWatchSession);
    assert.equal(phoneTalk.silent, false);
    assert.deepEqual(sources.at(-1), { deviceKind: "phone", manualPush: false });
  } finally {
    phoneTalk.ears.delete(fakePet);
    clients.petSocket = prevPet;
    phoneTalk.out = null;
    phoneTalk.sid = "";
    phoneTalk.until = 0;
    phoneTalk.silent = false;
  }
});
