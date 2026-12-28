import test from "node:test";
import assert from "node:assert/strict";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { dotUnit } from "./vecMath";
import { embedReady, embedText, embedWorkerStatus, initEmbed, shutdownEmbedWorker, VEC_DIM } from "./embed";

test("🧠📦 向量嵌入独立子进程：开机零主线程阻塞、512 维语义准确、闲置卸载与按需秒拉", async () => {
  const h = monitorEventLoopDelay({ resolution: 10 });
  h.enable();
  try {
    await initEmbed();
    assert.equal(embedReady(), true, "子进程初始化后应就绪");
    assert.equal(embedWorkerStatus().resident, true, "子进程应常驻待命");

    const v1 = await embedText("明天上午九点在教学楼参加英语期末考试");
    const v2 = await embedText("英语期末考时间定在明早九点教室");
    const v3 = await embedText("晚饭吃红烧肉配米饭真香");
    assert.ok(v1 && v2 && v3);
    assert.equal(v1.length, VEC_DIM);
    assert.ok(dotUnit(v1, v2) > dotUnit(v1, v3) + 0.15, "语义相近句余弦相似度应明显高于无关句");

    const maxBlockMs = h.max / 1e6;
    assert.ok(maxBlockMs < 200, `独立子进程加载与推理绝不应阻塞主线程（实测 ${maxBlockMs.toFixed(1)} ms）`);

    shutdownEmbedWorker();
    assert.equal(embedWorkerStatus().resident, false);
    assert.equal(embedReady(), true);

    const v4 = await embedText("按需重新拉起测试");
    assert.ok(v4 && v4.length === VEC_DIM);
    assert.equal(embedWorkerStatus().resident, true);
  } finally {
    h.disable();
    shutdownEmbedWorker();
  }
});
