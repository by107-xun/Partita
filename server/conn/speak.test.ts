import assert from "node:assert/strict";
import { test } from "node:test";
import { WebSocket } from "ws";
import { makeChatBox, makeVoiceBox } from "./boxes";
import { makeSpeak } from "./speak";

test("💬 makeSpeak.quickReply：主回复流式输出期间自动排队，结束后按 replace=true 播报并写入对话历史", () => {
  const sent: Array<{ type: string; payload?: Record<string, unknown> }> = [];
  const fakeSocket = {
    readyState: WebSocket.OPEN,
    send: (raw: string) => {
      sent.push(JSON.parse(raw));
    },
  } as unknown as WebSocket;

  const voice = makeVoiceBox();
  const chat = makeChatBox();
  const history: Array<{ role: string; content: string }> = [{ role: "system", content: "sys" }];
  const thread = {
    conversationRuntime: {
      conversationId: "test-speak",
      history,
      memSummary: "",
    },
  } as any;

  const ttsCalls: Array<{ line: string; emotion?: string }> = [];
  let persistCalls = 0;
  const { quickReply, flushPendingQuickReplies } = makeSpeak({
    socket: fakeSocket,
    voice,
    chat,
    thread,
    ttsOverride: (line, _allowInterjection, emotion) => {
      ttsCalls.push({ line, emotion });
      return true;
    },
    persistOverride: () => {
      persistCalls++;
    },
  });

  chat.replying = true;
  quickReply("刚才的操作停下了：需要你亲自扫码登录。", { emotion: "neutral", replace: true });
  assert.equal(sent.length, 0, "主回复进行中绝不能插队发 assistant_chunk");
  assert.equal(ttsCalls.length, 0, "主回复进行中绝不能提前播报语音");
  assert.equal(chat.pendingQuickReplies.length, 1);

  chat.replying = false;
  flushPendingQuickReplies();

  const chunks = sent.filter((m) => m.type === "assistant_chunk");
  assert.equal(chunks.length, 2);
  assert.equal(chunks[0].payload?.text, "刚才的操作停下了：需要你亲自扫码登录。");
  assert.equal(chunks[0].payload?.replace, true);
  assert.equal(chunks[0].payload?.done, false);
  assert.equal(chunks[1].payload?.done, true);

  const emo = sent.find((m) => m.type === "emotion");
  assert.equal(emo?.payload?.emotion, "neutral");
  assert.deepEqual(ttsCalls, [{ line: "刚才的操作停下了：需要你亲自扫码登录。", emotion: "neutral" }]);
  assert.equal(persistCalls, 1);

  assert.equal(history.length, 2);
  assert.deepEqual(history[1], {
    role: "assistant",
    content: "刚才的操作停下了：需要你亲自扫码登录。",
  });
  assert.equal(voice.recentTurns[voice.recentTurns.length - 1]?.text, "刚才的操作停下了：需要你亲自扫码登录。");
});
