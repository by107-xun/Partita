import assert from "node:assert/strict";
import { test } from "node:test";
import { mapDashMsg } from "./dashClient";
import { WX_TYPE, type WxMessage } from "./pullClient";
import { pointOf } from "./source";
import { _setVoiceCache, readableWxContent, spokenOrTextContent, transcribeVoices, voiceLine, voicePreviewContent, type VoiceDeps } from "./voiceText";
import { chatLines, chatRhythm, mixedLines, peerAskedSinceOwner } from "../chatCard";
import { extractHistoryClues } from "./replySuggest";

const voiceMsg = (path: string, ms = 5000, o: Partial<WxMessage> = {}): WxMessage =>
  ({ id: path, sender: "s", name: "甲", ts: 100, type: WX_TYPE.VOICE, content: "[语音]", self: false, voice: { path, localId: 7, ms }, ...o });

test("🎙 mapDashMsg：语音消息带上 voice_path / 编号 / 时长", () => {
  const w = mapDashMsg({ id: 42, create_time: 100, msg_type: 34, sender_name: "甲", xml_parsed: { voice_path: "vp1", duration_ms: 9736, text: "[语音]" } })!;
  assert.equal(w.type, WX_TYPE.VOICE);
  assert.deepEqual(w.voice, { path: "vp1", localId: 42, ms: 9736 });
});

test("🎙 语音那句：转过的写说了什么，没转的照实说，转不出 / 没听出字的也说清", () => {
  const look = (m: Pick<WxMessage, "voice">) => (m.voice?.path === "a" ? { text: "周三下午到305「交表」", at: 0, sec: 5 } : m.voice?.path === "b" ? { text: "", at: 0, sec: 3 } : m.voice?.path === "c" ? { text: "", at: 0, sec: 70, skipped: "太长" } : undefined);
  assert.equal(voiceLine(voiceMsg("a"), look), "[语音 5 秒] 说的是：「周三下午到305『交表』」");
  assert.equal(voiceLine(voiceMsg("b", 3000), look), "[语音 3 秒·没听出字]");
  assert.equal(voiceLine(voiceMsg("c", 70000), look), "[语音 70 秒·没转成：太长]");
  assert.equal(voiceLine(voiceMsg("z"), look), "[语音 5 秒·还没转成文字]");
});

test("🎙 一批里先转语音（有总时限），转好的进要点；识别没准备好就整批先不转，取不到的记下不再重试", async () => {
  _setVoiceCache({});
  const calls: string[] = [];
  const deps: VoiceDeps = {
    async fetchAudio(m) { calls.push(m.voice!.path); if (m.voice!.path === "bad") throw new Error("404"); return Buffer.from([1, 2, 3, 4]); },
    async decode() { return new Float32Array(16000); },
    async recognize() { return "明天把报名表交了"; },
  };
  assert.equal(await transcribeVoices([voiceMsg("v1"), voiceMsg("bad"), voiceMsg("long", 90_000)], "chat", deps), 1);
  assert.deepEqual(calls, ["v1", "bad"], "太长的不去取");
  assert.equal(pointOf(voiceMsg("v1")), "甲 发了语音：[语音 5 秒] 说的是：「明天把报名表交了」");
  assert.equal(pointOf(voiceMsg("bad")), "甲 发了语音：[语音 5 秒·没转成：取不到音频]");
  calls.length = 0;
  assert.equal(await transcribeVoices([voiceMsg("v1")], "chat", deps), 0);
  assert.deepEqual(calls, []);
  const notReady: VoiceDeps = { ...deps, async recognize() { return null; } };
  assert.equal(await transcribeVoices([voiceMsg("v2")], "chat", notReady), 0);
  assert.equal(pointOf(voiceMsg("v2")), "甲 发了语音：[语音 5 秒·还没转成文字]");
  let t = 0;
  const slow: VoiceDeps = { ...deps, now: () => (t += 15_000) };
  assert.equal(await transcribeVoices([voiceMsg("s1"), voiceMsg("s2"), voiceMsg("s3")], "chat", slow, 20_000), 1);
  _setVoiceCache(null);
});

test("🎙 推荐回复 / 气泡 / 要点卡共用语音转写结果，不再把已转写语音当成占位符「[语音]」（2026-12-07 回归）", () => {
  _setVoiceCache({
    vp_q: { text: "明天下午三点开会吗", at: 1000, sec: 4 },
    vp_info: { text: "文档放共享目录里了", at: 1000, sec: 3 },
  });
  try {
    const vq = voiceMsg("vp_q", 4000, { ts: 1700000100 });
    const vi = voiceMsg("vp_info", 3000, { ts: 1700000050, self: true });
    const vRaw = voiceMsg("vp_untranscribed", 5000, { ts: 1700000120 });

    assert.equal(readableWxContent(vq), "[语音 4 秒] 说的是：「明天下午三点开会吗」");
    assert.equal(voicePreviewContent(vq), "[语音] 明天下午三点开会吗");
    assert.equal(spokenOrTextContent(vq), "明天下午三点开会吗");
    assert.equal(spokenOrTextContent(vRaw), "", "未转写语音不拿占位符污染关键词提取");

    const lines = chatLines([vi, vq]);
    assert.ok(lines[0].includes("文档放共享目录里了"), "chatLines 带出主人语音转写");
    assert.ok(lines[1].includes("明天下午三点开会吗"), "chatLines 带出对方语音转写");
    assert.ok(mixedLines([vq], [])[0].includes("明天下午三点开会吗"), "mixedLines 带出语音转写");
    assert.equal(peerAskedSinceOwner([vi, vq]), true, "语音问句也能触发 peerAskedSinceOwner");
    const r = chatRhythm([vi, vq], 1700000200);
    assert.equal(r?.youOwe?.text, "明天下午三点开会吗", "chatRhythm 认出对方语音提问");

    const clues = extractHistoryClues([vi], ["共享目录在哪里"], "小林", "Asia/Shanghai", 4, [vi, vq]);
    assert.ok(clues.lines.some((l) => l.includes("文档放共享目录里了")), "历史线索检索也能命中已转写语音");
  } finally {
    _setVoiceCache(null);
  }
});
