import assert from "node:assert/strict";
import { test } from "node:test";
import { parseNvidiaSmi, parseVideoControllers, recommend, type Hardware } from "./hardware";

const HW = (o: Partial<Hardware> = {}): Hardware => ({ gpus: [], ramMB: 32000, cores: 16, modelDir: "C:/Users/x/.ollama/models", diskFreeMB: 50000, ollamaInstalled: true, ...o });
const NV = (vramMB: number | null) => ({ name: "NVIDIA 某显卡", vendor: "nvidia" as const, vramMB });

test("🧰 显卡：nvidia-smi 的显存照收；WMI 的显存一律不信、虚拟显示器不要", () => {
  assert.deepEqual(parseNvidiaSmi("NVIDIA GeForce RTX 3070 Laptop GPU, 8192\r\n"), [{ name: "NVIDIA GeForce RTX 3070 Laptop GPU", vendor: "nvidia", vramMB: 8192 }]);
  const w = parseVideoControllers(JSON.stringify([
    { Name: "某某 Virtual Display Adapter", AdapterCompatibility: "某某" },
    { Name: "AMD Radeon RX 6600", AdapterCompatibility: "Advanced Micro Devices, Inc." },
    { Name: "Intel(R) UHD Graphics", AdapterCompatibility: "Intel Corporation" },
  ]));
  assert.deepEqual(w.map((g) => `${g.vendor}:${g.vramMB}`), ["amd:null", "intel:null"]);
  assert.deepEqual(parseVideoControllers("坏 JSON"), []);
});

test("🧰 推荐：显存 ≥6GB → 本机 4b；3.5~6GB → 本机 2b；没装 ollama 要先装", () => {
  const a = recommend(HW({ gpus: [NV(8192)] }));
  assert.equal(a.recommended, "local");
  assert.equal(a.local.model, "qwen3.5:4b");
  assert.equal(a.local.slow, false);
  const b = recommend(HW({ gpus: [NV(4096)], ollamaInstalled: false }));
  assert.equal(b.recommended, "local");
  assert.equal(b.local.model, "qwen3.5:2b");
  assert.equal(b.local.needInstall, true);
  assert.match(b.summary, /先装 ollama/);
});

test("🧰 推荐：没有能用的显卡 → 云端；内存够也给本机（慢）选项；内存太小 / 硬盘不够 → 本机不行", () => {
  const cpu = recommend(HW({ gpus: [{ name: "Intel UHD", vendor: "intel", vramMB: null }] }));
  assert.equal(cpu.recommended, "cloud");
  assert.equal(cpu.local.ok, true);
  assert.equal(cpu.local.slow, true);
  assert.equal(recommend(HW({ ramMB: 12000 })).local.ok, false, "没显卡、内存不到 16GB");
  assert.equal(recommend(HW({ gpus: [NV(8192)], ramMB: 6000 })).local.ok, false, "内存不到 8GB 显卡再好也不行");
  const disk = recommend(HW({ gpus: [NV(8192)], diskFreeMB: 2000 }));
  assert.equal(disk.recommended, "cloud");
  assert.equal(disk.local.ok, false);
  assert.match(disk.summary, /腾出空间/);
  assert.equal(recommend(HW({ gpus: [NV(null)] })).recommended, "cloud", "问不出显存的 NVIDIA 不当它够");
});
