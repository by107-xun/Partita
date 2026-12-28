import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { Segment } from "./observed/segments";
import {
  _resetOwnerDayStateForTest,
  addOwnerDayNote,
  buildFallbackDayState,
  clearOwnerDayNotes,
  digestFingerprint,
  formatDayDigestPrompt,
  formatOwnerDayBanterCue,
  formatOwnerDayChatContext,
  formatOwnerDayProactiveGuard,
  formatStayLines,
  ownerDayBanterCue,
  ownerDayChatContext,
  ownerDayContextMatch,
  ownerDayProactiveGuard,
  ownerDayStateView,
  parseOwnerDayStateJson,
  refreshOwnerDayState,
  selectInformativeSegments,
  type DayDigestInput,
} from "./ownerDayState";
import { privacyOn, setPrivacy } from "./privacy";

function makeTempStore(): { dir: string; file: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "partita-day-state-"));
  const file = path.join(dir, "owner-day-state.json");
  _resetOwnerDayStateForTest(file);
  return {
    dir,
    file,
    cleanup: () => {
      _resetOwnerDayStateForTest(null);
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function sampleDigest(overrides: Partial<DayDigestInput> = {}): DayDigestInput {
  return {
    day: "2026-04-12",
    yesterday: "2026-04-11",
    nowHm: "16:10",
    timelineLines: [
      "12:30–12:55 骑行出门",
      "12:58–13:40 停留 商业街附近（约42分）",
      "14:30–15:30 停留 眼科门诊（约60分）",
    ],
    stayLines: [
      "12:58–13:40 商业街附近（约42分）",
      "14:30–15:30 眼科门诊（约60分）",
    ],
    bodyLines: [
      "今日步数约 6500 步（昨日约 720 步）",
      "前一日睡眠 00:30–09:15（约 8.8 小时）",
    ],
    yesterdayEveLines: [
      "22:50 [微信·老周] 我（主人自己）：最近事情太碎，感觉有点烦闷，明天自己出门吃点东西",
    ],
    todayObservedLines: [
      "12:35 [照片/手机] 湖边草地上的黑天鹅",
      "13:10 [随身听] 主人说：微辣多放点豆皮",
      "14:45 [随身听] 主人说：想验个光拿报告准备线上配眼镜",
    ],
    openTodoLines: ["周一课程考试复习", "检索某新药临床三期疗效数据"],
    ownerNotes: [],
    ...overrides,
  };
}

test("🧠 selectInformativeSegments：过滤广告与单字应答并去重", () => {
  const baseAt = Date.parse("2026-04-12T12:00:00+08:00");
  const seg = (id: string, atOffsetMin: number, channel: Segment["channel"], gist: string, label = ""): Segment => ({
    id, at: baseAt + atOffsetMin * 60_000, endAt: baseAt + atOffsetMin * 60_000,
    channel, label, doing: "", gist, people: [], ref: "",
  });
  const lines = selectInformativeSegments([
    seg("1", 0, "chat", "某品牌分享了：[小程序·优惠下单] 福利领券", "推广号"),
    seg("2", 1, "chat", "我（主人自己）：收到", "老周"),
    seg("3", 2, "chat", "我（主人自己）：哦", "老周"),
    seg("4", 5, "recording", "主人说：想验个光拿报告配眼镜", "随身麦"),
    seg("5", 6, "recording", "主人说：想验个光拿报告配眼镜", "随身麦"),
    seg("6", 10, "phone", "照片：湖边黑天鹅", "照片"),
  ], 10);
  assert.equal(lines.length, 2);
  assert.match(lines[0], /随身听.*验个光/);
  assert.match(lines[1], /照片\/手机.*黑天鹅/);
});

test("🧠 formatStayLines：滤掉短途过路点，保留真停留与最新位置", () => {
  const t0 = Date.parse("2026-04-12T12:00:00+08:00");
  const now = t0 + 180 * 60_000;
  const lines = formatStayLines([
    { lat: 31.1, lon: 118.1, place: "过路大道", from: t0, last: t0 + 120_000, left: t0 + 180_000 },
    { lat: 31.2, lon: 118.2, poi: "商业广场", from: t0 + 180_000, last: t0 + 45 * 60_000, left: t0 + 48 * 60_000 },
    { lat: 31.3, lon: 118.3, place: "宿舍楼下", from: now - 3 * 60_000, last: now },
  ], now);
  assert.equal(lines.length, 2);
  assert.match(lines[0], /商业广场/);
  assert.match(lines[1], /现在.*宿舍楼下/);
});

test("🧠 parseOwnerDayStateJson 与 buildFallbackDayState：稳健解析与离线兜底", () => {
  const parsed = parseOwnerDayStateJson(
    '```json\n{"summary":"中午骑车出门吃饭，下午去眼科验光，刚回到住处。","moodTone":"mixed","moodRead":"昨晚有些烦闷，今天出门逛吃并办完验光后略微回暖。","personalThreads":["验光准备配智能眼镜"],"sceneGuard":"中午起出门骑车吃饭和验光，不是一整天都在电脑前。"}\n```',
  );
  assert.ok(parsed);
  assert.equal(parsed.moodTone, "mixed");
  assert.equal(parsed.personalThreads[0], "验光准备配智能眼镜");

  const badTone = parseOwnerDayStateJson('{"summary":"出门走了走","moodTone":"weird","moodRead":"平稳"}');
  assert.equal(badTone?.moodTone, "unknown");
  assert.equal(parseOwnerDayStateJson("not json"), null);

  const fb = buildFallbackDayState(sampleDigest({ ownerNotes: [{ at: 1, text: "验光准备配智能眼镜" }] }));
  assert.equal(fb.moodTone, "unknown");
  assert.match(fb.summary, /商业街附近|眼科门诊/);
  assert.match(fb.sceneGuard, /别默认一整天都在电脑前/);
  assert.deepEqual(fb.personalThreads, ["验光准备配智能眼镜"]);
});

test("🧠 refreshOwnerDayState：支持综合落盘、指纹去重节流、主人补充与离线回退", async () => {
  const tmp = makeTempStore();
  const prevPrivacy = privacyOn();
  setPrivacy(false);
  try {
    const now = Date.parse("2026-04-12T16:10:00+08:00");
    let calls = 0;
    const digest = sampleDigest();
    const first = await refreshOwnerDayState(now, {
      digest,
      judge: async (req) => {
        calls++;
        assert.match(req.user, /商业街附近/);
        assert.match(req.user, /黑天鹅/);
        return JSON.stringify({
          summary: "中午骑车去商业街吃了午饭，下午到眼科门诊验光，刚回来。",
          moodTone: "frustrated",
          moodRead: "昨晚对琐事有些烦闷，今天出门逛吃和验光算是在给自己散心回血。",
          personalThreads: ["眼科验光准备线上配镜"],
          sceneGuard: "中午起出门骑车、吃饭和去眼科验光，绝别说成一整天都在电脑前打游戏。",
        });
      },
    });
    assert.ok(first);
    assert.equal(calls, 1);
    assert.equal(first.moodTone, "frustrated");
    assert.ok(fs.existsSync(tmp.file));

    const second = await refreshOwnerDayState(now + 10 * 60_000, {
      digest,
      judge: async () => { calls++; return "{}"; },
    });
    assert.equal(calls, 1);
    assert.equal(second?.summary, first.summary);

    const digest2 = sampleDigest({
      ownerNotes: [{ at: now + 60_000, text: "这次验光是为了买智能眼镜" }],
    });
    assert.notEqual(digestFingerprint(digest), digestFingerprint(digest2));
    await refreshOwnerDayState(now + 10 * 60_000, {
      digest: digest2,
      judge: async () => { calls++; return "{}"; },
    });
    assert.equal(calls, 1);

    const third = await refreshOwnerDayState(now + 10 * 60_000, {
      force: true,
      digest: digest2,
      judge: async (req) => {
        calls++;
        assert.match(req.user, /这次验光是为了买智能眼镜/);
        return JSON.stringify({
          summary: "中午出门逛吃，下午验光，准备配智能眼镜。",
          moodTone: "steady",
          moodRead: "出门散心并办完小事后状态比昨晚平稳。",
          personalThreads: ["验光准备买智能眼镜"],
          sceneGuard: "今天中午到下午都在外骑车办事，刚回来。",
        });
      },
    });
    assert.equal(calls, 2);
    assert.equal(third?.moodTone, "steady");

    assert.equal(ownerDayContextMatch("我今天心情有点闷"), 1);
    assert.equal(ownerDayContextMatch("帮我写个正则表达式"), 0.55);
    assert.match(ownerDayChatContext(now + 10 * 60_000), /验光准备买智能眼镜/);
    assert.match(ownerDayProactiveGuard(now + 10 * 60_000), /绝别说出和今日真实动向矛盾的话/);
    assert.match(ownerDayBanterCue(now + 10 * 60_000), /平稳正常/);

    const frustratedGuard = formatOwnerDayProactiveGuard({
      summary: "出门散心",
      moodTone: "frustrated",
      moodRead: "今天有点烦闷",
      sceneGuard: "下午刚逛完街回来",
    });
    assert.match(frustratedGuard, /温和轻一点/);
    assert.match(formatOwnerDayChatContext({
      summary: "出门逛了逛",
      moodTone: "tired",
      moodRead: "走了一天有点累",
      personalThreads: ["买智能眼镜"],
      ownerNotes: [{ at: now, text: "验光为了买智能眼镜" }],
    }), /绝不主动背流水账/);
    assert.match(formatOwnerDayBanterCue({
      moodTone: "tired",
      moodRead: "偏疲惫",
      sceneGuard: "刚出门回来",
    }), /偏疲惫/);

    const v1 = addOwnerDayNote("今晚想早点休息", now + 12 * 60_000);
    assert.equal(v1.ownerNotes.some((n) => n.text === "今晚想早点休息"), true);
    const v2 = clearOwnerDayNotes(now + 13 * 60_000);
    assert.equal(v2.ownerNotes.length, 0);

    const fallbackRes = await refreshOwnerDayState(now + 60 * 60_000, {
      force: true,
      digest: sampleDigest(),
      judge: async () => { throw new Error("offline"); },
    });
    assert.equal(fallbackRes?.via, "fallback");
    assert.match(fallbackRes?.sceneGuard ?? "", /别默认一整天都在电脑前/);

    setPrivacy(true);
    assert.equal(ownerDayStateView(now + 60 * 60_000).privacyOn, true);
    assert.equal(ownerDayChatContext(now + 60 * 60_000), "");
    assert.equal(ownerDayProactiveGuard(now + 60 * 60_000), "");
    assert.equal(ownerDayBanterCue(now + 60 * 60_000), "");
  } finally {
    setPrivacy(prevPrivacy);
    tmp.cleanup();
  }
});

test("🧠 formatDayDigestPrompt：包含所有非空板块与电脑活动锚点，室内GPS漂移不误判出门", () => {
  const prompt = formatDayDigestPrompt(sampleDigest({
    ownerNotes: [{ at: 1, text: "想买智能眼镜" }],
    pcLines: ["今天电脑前：打游戏累计约 2.5 小时"],
  }));
  assert.match(prompt, /主人亲口补充/);
  assert.match(prompt, /体征与活动量/);
  assert.match(prompt, /今日电脑使用与活动/);
  assert.match(prompt, /今日主要停留点/);
  assert.match(prompt, /昨晚前情/);
  assert.match(prompt, /今日跨渠道见闻/);
  assert.match(prompt, /手头挂着的待办/);

  const indoorFb = buildFallbackDayState(sampleDigest({
    timelineLines: ["18:20–19:10 停留 宿舍路附近", "20:00–21:30 停留 宿舍路附近"],
    stayLines: ["18:20–19:10 宿舍路附近（约50分）", "20:00–21:30 宿舍路附近（约90分）"],
    bodyLines: ["今日步数约 350 步"],
    pcLines: ["今天电脑前：打游戏累计约 2.8 小时"],
    ownerNotes: [],
  }));
  assert.doesNotMatch(indoorFb.sceneGuard, /别默认一整天都在电脑前/);
  assert.match(indoorFb.sceneGuard, /室内信号漂移/);
});
