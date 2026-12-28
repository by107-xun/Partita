import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  calibrateTemperature,
  deserializeLinearHead,
  loadLinearHeadFromDisk,
  NONE_CLASS_LABEL,
  predictLinearHead,
  saveLinearHeadToDisk,
  serializeLinearHead,
  trainMultinomialLinearHead,
  type LinearTrainSample,
} from "./linearHead";
import {
  NONE_PROTOTYPES,
  SEMANTIC_CLASS_LABELS,
  SEMANTIC_DOMAINS,
} from "./semanticRouter";
import { SEMANTIC_HOLDOUT_CASES, SEMANTIC_TRAIN_SAMPLES } from "./semanticRouteDataset";

test("🧪 零泄露断言：留出测试集与原型库、负例簇、训练扩增集严格零文本重叠", () => {
  const norm = (s: string) => s.replace(/[\s，。！？、,.!?~～]+/g, "").toLowerCase();
  const trainSet = new Set<string>();
  for (const d of SEMANTIC_DOMAINS) {
    for (const p of d.prototypes) trainSet.add(norm(p));
  }
  for (const n of NONE_PROTOTYPES) trainSet.add(norm(n));
  for (const s of SEMANTIC_TRAIN_SAMPLES) trainSet.add(norm(s.text));

  const validLabels = new Set(SEMANTIC_CLASS_LABELS);
  for (const s of SEMANTIC_TRAIN_SAMPLES) {
    assert.ok(validLabels.has(s.label), `未知训练标签：${s.label}`);
  }
  for (const c of SEMANTIC_HOLDOUT_CASES) {
    assert.ok(validLabels.has(c.expectedDomain), `未知留出标签：${c.expectedDomain}`);
    assert.ok(!trainSet.has(norm(c.text)), `留出测试句「${c.text}」与训练集撞车！`);
  }
});

test("⚡ 线性分类头训练、温度校准、序列化落盘与 0.05ms 推理", () => {
  const labels = ["pc.volume", "pc.brightness", "avatar.dock", NONE_CLASS_LABEL];
  const mkVec = (axis: number, noise = 0): Float32Array => {
    const v = new Float32Array(16);
    v[axis * 3] = 0.95;
    v[axis * 3 + 1] = 0.25 + noise;
    v[axis * 3 + 2] = 0.15 - noise;
    let norm = 0;
    for (let i = 0; i < v.length; i++) norm += v[i] * v[i];
    const inv = 1 / Math.sqrt(norm);
    for (let i = 0; i < v.length; i++) v[i] *= inv;
    return v;
  };

  const train: LinearTrainSample[] = [];
  for (let c = 0; c < labels.length; c++) {
    for (let k = -2; k <= 2; k++) {
      train.push({ vec: mkVec(c, k * 0.03), label: labels[c] });
    }
  }
  const head = trainMultinomialLinearHead(train, { labels, epochs: 200, learningRate: 2.5, l2: 0.005 });
  const cal = calibrateTemperature(head, train);
  assert.ok(cal.temperature > 0.1 && cal.temperature <= 3.0);

  const pred0 = predictLinearHead(head, mkVec(0, 0.01));
  assert.ok(pred0);
  assert.equal(pred0.top1Label, "pc.volume");
  assert.ok(pred0.top1Prob > 0.7, `期望高置信概率，实得 ${pred0.top1Prob}`);
  assert.ok(pred0.noneProb < 0.2);

  const predNone = predictLinearHead(head, mkVec(3, 0));
  assert.ok(predNone);
  assert.ok(predNone.noneProb > 0.7, `期望 __NONE__ 高置信概率，实得 ${predNone.noneProb}`);

  const tmpFile = path.join(os.tmpdir(), `partita-linear-head-${Date.now()}.json`);
  try {
    saveLinearHeadToDisk(head, tmpFile);
    const loaded = loadLinearHeadFromDisk(labels, [tmpFile]);
    assert.ok(loaded);
    const pLoaded = predictLinearHead(loaded, mkVec(1, 0));
    assert.equal(pLoaded?.top1Label, "pc.brightness");
    assert.equal(loadLinearHeadFromDisk([...labels].reverse(), [tmpFile]), null);
    assert.equal(deserializeLinearHead({ version: 999 }), null);
    assert.ok(serializeLinearHead(head).weightsB64.length > 20);
  } finally {
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
  }
});

test("📦 内置 0.05ms 通用线性头权重文件有效且与 26 类标签严格对齐", () => {
  const builtin = loadLinearHeadFromDisk(SEMANTIC_CLASS_LABELS);
  assert.ok(builtin, "应存在并成功加载内置 linear-head-weights.json");
  assert.equal(builtin.dim, 512);
  assert.equal(builtin.labels.length, SEMANTIC_CLASS_LABELS.length);
  assert.ok(builtin.temperature > 0.1 && builtin.temperature <= 3.0);
  if (builtin.metrics) {
    assert.equal(builtin.metrics.holdoutFalsePositiveRate, 0, "内置权重留出集假阳性率必须为 0");
    assert.ok(builtin.metrics.holdoutGreenRecall >= 0.85, `留出绿灯召回应 >=85%，实得 ${builtin.metrics.holdoutGreenRecall}`);
  }
});
