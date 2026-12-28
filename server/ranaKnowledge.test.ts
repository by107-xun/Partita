import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { closeMemeStoreForTest, initMemeStore, listActiveMemes, memeStoreStats } from "./meme/store";
import { setMemeLearnerDepsForTest } from "./meme/learn";
import {
  buildRanaKnowledgeContext,
  buildRanaMemeUtterances,
  closeRanaKnowledgeForTest,
  extractRanaKnowledgeRecords,
  initRanaKnowledgeStore,
  listRanaKnowledge,
  ranaKnowledgeStats,
  searchRanaKnowledge,
  syncRanaKnowledgeAndMemes,
} from "./ranaKnowledge";

test("🧠📚 Rana 长期知识沉淀：解析视频/文章/专题日报、幂等增量入库、被动语义召回与联动学习视频热梗", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "partita-rana-kb-"));
  const kbPath = path.join(tmp, "rana-knowledge.db");
  const memePath = path.join(tmp, "memes.db");

  initRanaKnowledgeStore({ dbPath: kbPath });
  initMemeStore({ dbPath: memePath, seed: false, scanPacks: false });

  const mockSearchBody = {
    total: 2,
    items: [
      {
        item: {
          id: "bv1001",
          platform: "bilibili",
          kind: "video",
          title: "【深度拆解】为什么今年大家都爱用「草台班子」调侃项目翻车 #互联网热梗",
          author: "科普UP甲",
          url: "https://example.invalid/v1",
          first_seen: 1798200000,
        },
        notes: {
          available: true,
          preview: "核心要点：草台班子用来调侃看起来很正规的团队其实临时拼凑、到处出岔子。常见用法是遇到离谱流程时顺手自嘲一句世界就是个巨大的草台班子。",
        },
        raw: {
          body_available: true,
          preview: "这期聊聊最近弹幕刷屏的草台班子和电子榨菜这两个词的由来。",
        },
      },
      {
        item: {
          id: "wx2002",
          platform: "wechat",
          kind: "article",
          title: "本地 RAG 与混合检索架构实践：BM25 加向量重排怎么调参",
          author: "工程专栏乙",
          url: "https://example.invalid/a2",
          first_seen: 1798203600,
        },
        notes: {
          available: true,
          preview: "1. 先用 BM25 保证专有名词精确命中。2. 再用轻量向量模型做语义重排，阈值卡在 0.58 左右可以显著减少无关召回。",
        },
      },
    ],
  };

  const mockDigestsBody = {
    digests: [
      {
        id: "dg-2026-12-26",
        date: "2026-12-26",
        title: "AI 工程与效率工具专题日报",
        summary: "本周收藏集中在端侧小模型路由、混合检索 BM25 重排和低成本自动化工作流。",
        topics: ["端侧模型", "RAG"],
      },
    ],
  };

  const parsed = extractRanaKnowledgeRecords(mockSearchBody, mockDigestsBody, 1798280000000);
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].kind, "video");
  assert.equal(parsed[1].kind, "article");
  assert.equal(parsed[2].kind, "digest");
  assert.ok(parsed[1].topics.some((t) => /RAG|BM25/i.test(t)));

  setMemeLearnerDepsForTest({
    chat: async () =>
      JSON.stringify({
        web_candidates: [],
        circle_jargon: [],
        circle_candidates: [],
        expressions: [],
        video_memes: [
          {
            term: "草台班子",
            aliases: ["巨大草台班子"],
            meaning: "调侃看似正规的团队或流程其实临时凑合、容易翻车",
            usage: "吐槽离谱流程或临时出岔子时顺手自嘲",
            origin: "B站收藏视频拆解",
            situations: "吐槽 翻车 离谱 流程混乱",
          },
        ],
      }),
    search: async () => [],
    searchAvailable: () => false,
  });

  try {
    const sync1 = await syncRanaKnowledgeAndMemes({
      isReady: () => true,
      request: async (p) => {
        if (p === "/api/v1/library/search") return { ok: true, status: 200, body: mockSearchBody };
        if (p === "/api/digests") return { ok: true, status: 200, body: mockDigestsBody };
        return { ok: false, status: 404 };
      },
      now: 1798280000000,
    });

    assert.equal(sync1.ok, true);
    assert.equal(sync1.upserted, 3);
    assert.equal(sync1.memeScannedVideos, 1);
    assert.deepEqual(sync1.learnedVideoMemes, ["草台班子"]);

    const learnedMeme = listActiveMemes().find((m) => m.term === "草台班子");
    assert.ok(learnedMeme, "应把 Rana 视频热梗写入 memes.db");
    assert.equal(learnedMeme?.source, "rana_video");
    assert.equal(memeStoreStats().bySource.rana_video, 1);

    const sync2 = await syncRanaKnowledgeAndMemes({
      isReady: () => true,
      request: async (p) => {
        if (p === "/api/v1/library/search") return { ok: true, status: 200, body: mockSearchBody };
        if (p === "/api/digests") return { ok: true, status: 200, body: mockDigestsBody };
        return { ok: false, status: 404 };
      },
      now: 1798283600000,
    });
    assert.equal(sync2.upserted, 0);
    assert.equal(sync2.skippedUnchanged, 3);
    assert.equal(sync2.memeScannedVideos, 0, "已扫过的视频不应重复扫描");

    const hits = searchRanaKnowledge("我今天想调一下本地 RAG 和 BM25 重排参数", null);
    assert.ok(hits.length >= 1);
    assert.match(hits[0].record.title, /RAG/);

    const ctx = buildRanaKnowledgeContext("我今天想调一下本地 RAG 和 BM25 重排参数", null);
    assert.ok(ctx.hitCount >= 1);
    assert.match(ctx.text, /BM25/);

    const miss = buildRanaKnowledgeContext("晚上想吃番茄炒蛋配米饭", null);
    assert.equal(miss.hitCount, 0);
    assert.equal(miss.text, "");

    const st = ranaKnowledgeStats();
    assert.equal(st.total, 3);
    assert.equal(st.videoCount, 1);
    assert.equal(st.articleCount, 1);
    assert.equal(st.digestCount, 1);
    assert.equal(st.memeScannedCount, 1);
    assert.equal(st.videoMemesLearned, 1);
    const lowerTopics = st.topTopics.map((x) => x.topic.toLowerCase());
    assert.equal(new Set(lowerTopics).size, lowerTopics.length, "topTopics 应大小写去重合并");
    assert.ok(listRanaKnowledge().length === 3);
    assert.equal(buildRanaMemeUtterances(listRanaKnowledge().filter((x) => x.kind === "video")).length, 1);
  } finally {
    setMemeLearnerDepsForTest(undefined);
    closeRanaKnowledgeForTest();
    closeMemeStoreForTest();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
