import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { applyFollowups, isOwnerPhoneMaterial, openItemsFrom, parseFollowups } from "../goals/chatFollowup";
import { initMemory } from "../memory";
import { closeObservedForTest, initObserved, type ObservedItem } from "../observed/store";
import { setPrivacy } from "../privacy";
import { addTodo, closeTodo, initTodos, listTodos, reopenTodo } from "../todos";
import type { PhoneItem } from "./inbox";
import {
  collectNearbyPhotoContext,
  handlePhoneShot,
  phoneItemFromLabel,
  setPhoneOnHelp,
} from "./shots";

test("🎙️📷 collectNearbyPhotoContext：精准对齐拍摄前后 ±2 分钟语音与便签，跳过超窗/unknown/localOnly/隐私态", () => {
  const capturedAt = Date.parse("2026-12-08T10:10:00+08:00");
  const deps = {
    recordingsIn: () => [
      { id: "rec001", at: capturedAt - 60_000, state: "done" as const, audioGone: false, device: "phone" as const },
      { id: "rec002", at: capturedAt - 600_000, state: "done" as const, audioGone: false, device: "phone" as const },
    ],
    readTranscript: (id: string) =>
      id === "rec001"
        ? {
            id,
            speakersReliable: true,
            ownerLines: 1,
            durationSec: 120,
            lines: [
              { at: "10:09", from: 15, text: "这几张就是报销要交的发票", isOwner: true, speaker: "主人" },
              { at: "10:11", from: 110, text: "下周三之前提交就行", isOwner: false, speaker: "同学" },
            ],
          }
        : {
            id,
            speakersReliable: true,
            ownerLines: 1,
            durationSec: 30,
            lines: [{ at: "10:00", from: 5, text: "十分钟前的无关闲聊", isOwner: true, speaker: "主人" }],
          },
    observedReady: () => true,
    listObserved: () => [
      {
        id: "n1",
        channel: "note",
        statement: "记得把发票编号一起补进去",
        fromMs: capturedAt + 45_000,
        localOnly: false,
      } as ObservedItem,
      {
        id: "n2",
        channel: "note",
        statement: "门禁密码 998877",
        fromMs: capturedAt + 10_000,
        localOnly: true,
      } as ObservedItem,
    ],
  };

  const lines = collectNearbyPhotoContext(capturedAt, { timeBasis: "mediastore" }, deps);
  assert.ok(lines.some((l) => l.startsWith("我（主人自己）：这几张就是报销要交的发票")));
  assert.ok(lines.some((l) => l.includes("下周三之前提交就行")));
  assert.ok(lines.some((l) => l.includes("记得把发票编号一起补进去")));
  assert.ok(!lines.some((l) => l.includes("十分钟前")), "超出 ±2 分钟窗口的录音不应混入");
  assert.ok(!lines.some((l) => l.includes("998877")), "localOnly 敏感便签绝不可混入普通拍照语境");

  assert.deepEqual(collectNearbyPhotoContext(capturedAt, { timeBasis: "unknown" }, deps), []);

  setPrivacy(true);
  try {
    assert.deepEqual(collectNearbyPhotoContext(capturedAt, { timeBasis: "mediastore" }, deps), []);
  } finally {
    setPrivacy(false);
  }
});

test("📷➡️📦 handlePhoneShot：相册分享老照片用提交时刻进 Quest 补料，并携带 ±2 分钟语音与 groupId 进 onHelp", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-photo-loop-"));
  const imgFile = path.join(dir, "share.jpg");
  fs.writeFileSync(imgFile, "fake-jpg");
  initObserved(path.join(dir, "observed.db"));
  const questCalls: { at: number; source: string; text: string }[] = [];
  const helpCalls: { groupId: string; from: string; points: string[]; before?: string[]; atMs: number }[] = [];
  setPhoneOnHelp((seg) => helpCalls.push(seg));
  try {
    const oldCapturedAt = Date.parse("2026-12-02T14:00:00+08:00");
    const submittedAt = Date.parse("2026-12-08T10:30:00+08:00");
    const item: PhoneItem = {
      phoneId: "p1",
      via: "lan",
      kind: "photo",
      origin: "share",
      capturedAt: oldCapturedAt,
      timeBasis: "exif",
      groupId: "batch_abc123",
      name: "IMG_old.jpg",
      mime: "image/jpeg",
      size: 128,
      at: submittedAt,
      file: imgFile,
    };
    assert.equal(phoneItemFromLabel(item), "手机相册分享");

    await handlePhoneShot(item, {
      see: async () => ({ desc: "一摞整理好的活动报销票据", text: "" }),
      read: async () => "",
      nearby: {
        recordingsIn: () => [
          { id: "r_old", at: oldCapturedAt - 10_000, state: "done", audioGone: false, device: "phone" },
        ],
        readTranscript: () => ({
          id: "r_old",
          speakersReliable: true,
          ownerLines: 1,
          durationSec: 40,
          lines: [{ at: "14:00", from: 15, text: "这三张就是春季活动报销票据", isOwner: true, speaker: "主人" }],
        }),
        observedReady: () => false,
        listObserved: () => [],
      },
      questMaterial: async (at, source, _kind, text) => {
        questCalls.push({ at, source, text });
      },
    });

    assert.equal(questCalls.length, 1);
    assert.equal(questCalls[0].at, submittedAt, "Quest 补料必须用提交时刻，确保老照片也能补今天的新任务");
    assert.ok(questCalls[0].text.includes("春季活动报销票据"), "补料文本应附带 ±2 分钟对齐的语音语境");

    assert.equal(helpCalls.length, 1, "即使图片无 OCR 文字，只要有画面描述与对齐语音也应触发跨渠道更新判断");
    assert.equal(helpCalls[0].from, "手机相册分享");
    assert.equal(helpCalls[0].groupId, "phone:p1:batch_abc123");
    assert.equal(helpCalls[0].atMs, submittedAt);
    assert.ok(helpCalls[0].before?.some((l) => l.includes("春季活动报销票据")));
  } finally {
    setPhoneOnHelp(null);
    closeObservedForTest();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("🔁📷 手机拍照跨渠道匹配已有待办改期 + applyFollowups 写入前复核防覆盖手动恢复", () => {
  initMemory();
  initTodos();
  assert.equal(isOwnerPhoneMaterial("手机拍的照片"), true);
  assert.equal(isOwnerPhoneMaterial("手机相册分享"), true);
  assert.equal(isOwnerPhoneMaterial("微信·小林"), false);

  const now = Date.now() + 2000;
  const origDue = new Date(now + 2 * 86_400_000).toISOString();
  let id1 = 0;
  let id2 = 0;
  try {
    id1 = addTodo({
      what: "提交春季实验汇总报告",
      dueAt: origDue,
      origin: "extracted",
      discharge: "on_say_done",
      originNote: "来自微信群「实验课程群」：「后天提交春季实验汇总报告」",
    });
    id2 = addTodo({
      what: "归还体育馆借用羽毛球拍",
      origin: "told",
      discharge: "on_say_done",
      originNote: "口头记录",
    });

    const targetDay = new Date(now + 4 * 86_400_000);
    const whenStr = `${targetDay.getMonth() + 1}月${targetDay.getDate()}日下午3点`;
    const pts = [`通知：春季实验汇总报告改到${whenStr}提交`];
    const items = openItemsFrom("手机拍的照片", now, pts.join("\n"), pts);
    const target = items.find((x) => x.kind === "todo" && x.id === id1);
    assert.ok(target, "手机拍到的改期通知应跨渠道匹配到微信建的已有待办");
    const parsed = parseFollowups(
      JSON.stringify({ followups: [{ ref: target.ref, state: "time", when: whenStr, quote: pts[0] }] }),
      pts,
      items,
      now,
      now,
      "手机拍的照片",
    );
    assert.equal(parsed.length, 1, "手机材料对唯一命中主题的已有待办改期应被放行");
    assert.equal(parsed[0].state, "time");

    const receiptPts = ["回执：春季实验汇总报告已提交成功"];
    const parsedDone = parseFollowups(
      JSON.stringify({ followups: [{ ref: target.ref, state: "done", quote: receiptPts[0] }] }),
      receiptPts,
      items,
      now,
      now,
      "手机拍的照片",
    );
    assert.equal(parsedDone.length, 1, "手机拍到的明确提交回执应通过跨渠道完成核验");
    assert.equal(parsedDone[0].state, "done");

    closeTodo(id2, "done", "先前误关");
    assert.equal(reopenTodo(id2, now + 5000), true);
    const staleFollowup = [{
      item: { ref: 1, kind: "todo" as const, id: id2, what: "归还体育馆借用羽毛球拍", quote: "", hasDue: false, dueAt: "" },
      state: "done" as const,
      quote: "羽毛球拍还好了",
      dueAt: "",
    }];
    applyFollowups(staleFollowup, "手机拍的照片");
    assert.equal(listTodos(50).find((t) => t.id === id2)?.state, "open", "主人刚手动恢复的待办绝不可被异步结果再次关闭");
  } finally {
    if (id1 > 0) closeTodo(id1, "dropped", "单测清理");
    if (id2 > 0) closeTodo(id2, "dropped", "单测清理");
  }
});
