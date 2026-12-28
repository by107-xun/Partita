import test from "node:test";
import assert from "node:assert/strict";
import {
  SILICON_FAILS_TO_REST,
  SILICON_JUDGE_TIMEOUT_MS,
  SILICON_REST_MS,
  noteSiliconResult,
  resetSiliconRest,
  siliconResting,
} from "../llm";
import { CLOUD_REST_MS, cloudResting, noteCloudResult, resetCloudRest } from "../ttsCloud";
import { offerSafe } from "./workOffer";
import { filterAmbientPetDialogueEchoes } from "./eventOffers";

test("⚡ 硅基判断器快切与熔断冷却：2.2s 超时 + 连败 2 次自动熔断 5 分钟直走 DeepSeek", () => {
  assert.equal(SILICON_JUDGE_TIMEOUT_MS, 2200);
  assert.equal(SILICON_FAILS_TO_REST, 2);
  assert.equal(SILICON_REST_MS, 5 * 60_000);

  resetSiliconRest();
  const t0 = 1_000_000;
  assert.equal(siliconResting(t0), false);
  assert.equal(noteSiliconResult(false, t0), false, "第 1 次失败不熔断");
  assert.equal(siliconResting(t0 + 100), false);
  assert.equal(noteSiliconResult(false, t0 + 200), true, "第 2 次连败触发熔断");
  assert.equal(siliconResting(t0 + 10_000), true, "冷却期内直接跳过硅基");
  assert.equal(siliconResting(t0 + 200 + SILICON_REST_MS + 1), false, "到期后自动恢复试探");
  resetSiliconRest();
});

test("🔊 云端克隆 TTS 熔断休息拉长到 10 分钟，避免每轮都白等超时", () => {
  assert.equal(CLOUD_REST_MS, 10 * 60_000);
  resetCloudRest();
  const t0 = 2_000_000;
  assert.equal(noteCloudResult(false, t0), false);
  assert.equal(noteCloudResult(false, t0 + 500), true);
  assert.equal(cloudResting(t0 + 5 * 60_000), true);
  assert.equal(cloudResting(t0 + 500 + CLOUD_REST_MS + 1), false);
  resetCloudRest();
});

test("🛡 offerSafe 拦截即时桌面标注/打开系统工具，放行正当查资料与整理文档帮办", () => {
  assert.equal(
    offerSafe({
      ask: "要我帮你标注设备管理器里的设备吗？",
      task: "打开设备管理器，识别并标注当前连接的设备，截图后整理成文档",
    }),
    false,
  );
  assert.equal(
    offerSafe({
      ask: "要我帮你打开蓝牙设置看看吗？",
      task: "打开电脑蓝牙设置查看已连接设备列表",
    }),
    false,
  );
  assert.equal(
    offerSafe({
      ask: "要我先帮你查一下论文参考文献格式吗？",
      task: "检索 GB/T 7714 参考文献格式并整理成新模板文档",
    }),
    true,
  );
});

test("🎙 手机随身实时麦回声剔除：刚跟电脑桌宠直说的话不再重复进 eventOffers", () => {
  const t0 = 3_000_000;
  const petLines = [
    { atMs: t0 - 15_000, text: "嗯我想找一下设备管理器可以帮我标注一下吗" },
  ];
  const points = [
    "我（主人自己）：我想找一下设备管理器可以帮我标注一下吗",
    "我（主人自己）：周五下午三点记得把周报发给组长",
  ];
  const kept = filterAmbientPetDialogueEchoes(points, petLines, t0);
  assert.deepEqual(kept, ["我（主人自己）：周五下午三点记得把周报发给组长"]);

  assert.deepEqual(
    filterAmbientPetDialogueEchoes(["主人：我想找一下设备管理器，帮我标注一下"], petLines, t0),
    [],
  );

  assert.deepEqual(
    filterAmbientPetDialogueEchoes(points, petLines, t0 + 5 * 60_000),
    points,
  );
});
