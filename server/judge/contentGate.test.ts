import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { preScreenChatter, shouldRunStrongExtract } from "./contentGate";
import { allowsCloudCall, budgetLevelOf, estimateCostCny, rateForModel } from "../budgetGuard";
import { ownLineNotTodo } from "../goals/ownLine";
import { critiquesAssistantOutput } from "../observed/outputFeedback";

describe("contentGate L0/L1 high-recall filter", () => {
  it("L0 skips pure trivial acks, stickers, and short banter with 0 tokens", () => {
    assert.equal(preScreenChatter(["小王：好的", "我（主人自己）：收到"]), "skip");
    assert.equal(preScreenChatter(["[动画表情]", "哈哈哈哈"]), "skip");
    assert.equal(preScreenChatter(["嗯", "ok", "👍"]), "skip");
  });

  it("L0 fast-tracks any line with time, deadline, task, file, question, or completion cues", () => {
    assert.equal(preScreenChatter(["小王：明天下午三点开组会"]), "pass");
    assert.equal(preScreenChatter(["老师：把表格发我一下"]), "pass");
    assert.equal(preScreenChatter(["同事：在吗？"]), "pass");
    assert.equal(preScreenChatter(["我（主人自己）：已经交了"]), "pass");
    assert.equal(preScreenChatter(["同学：周四取消了不用去了"]), "pass");
    assert.equal(preScreenChatter(["好友：晚饭吃"]), "pass");
    assert.equal(preScreenChatter(["好友：五点后再说"]), "pass");
    assert.equal(preScreenChatter(["组长：麻烦大家把上次的任务完成后发在群里 @所有人"]), "pass");
    assert.equal(preScreenChatter(["我（主人自己）：下节课小测"]), "pass");
    assert.equal(preScreenChatter(["我（主人自己）：下次课点名"]), "pass");
  });

  it("L0 passes short Chinese schedule confirmations when thread context exists, while skipping them without context", () => {
    assert.equal(preScreenChatter(["队友甲：都行"], { hasContext: true }), "pass");
    assert.equal(preScreenChatter(["队友甲：我都行"], { hasContext: true }), "pass");
    assert.equal(preScreenChatter(["队友甲：可以啊"], { hasContext: true }), "pass");
    assert.equal(preScreenChatter(["队友甲：就这么定了"], { hasContext: true }), "pass");
    assert.equal(preScreenChatter(["队友甲：都行"], { hasContext: false }), "skip");
  });

  it("blocks owner rhetorical workload doubt and todo-system feedback from turning into todos", () => {
    assert.equal(ownLineNotTodo("我（主人自己）：一周能做完吗"), true);
    assert.equal(ownLineNotTodo("我（主人自己）：这怎么调啊"), true);
    assert.equal(ownLineNotTodo("我（主人自己）：明天把表格发你"), false);
    assert.equal(ownLineNotTodo("我（主人自己）：我来写报告"), false);
    assert.equal(critiquesAssistantOutput("待办有问题，那个应该是上课状态消除，不应该因为这个被消除"), true);
    assert.equal(critiquesAssistantOutput("帮我确认一下待办有问题的地方并安排核实"), false);
  });

  it("L0 sends ambiguous long chatter to L1 binary gate", () => {
    assert.equal(preScreenChatter(["朋友：今天食堂那个糖醋里脊感觉比上周咸了一点"]), "check");
  });

  it("L1 skips when binary gate returns clean NO and fails open on errors or YES", async () => {
    const noRes = await shouldRunStrongExtract(["朋友：今天食堂那个糖醋里脊感觉比上周咸了一点"], {
      l1Runner: async () => "NO",
    });
    assert.equal(noRes, false);

    const yesRes = await shouldRunStrongExtract(["朋友：听说教务处那边好像要统一弄一下毕业材料"], {
      l1Runner: async () => "YES",
    });
    assert.equal(yesRes, true);

    const errRes = await shouldRunStrongExtract(["朋友：听说教务处那边好像要统一弄一下毕业材料"], {
      l1Runner: async () => { throw new Error("timeout"); },
    });
    assert.equal(errRes, true);
  });
});

describe("budgetGuard & cache-aware cost model", () => {
  it("applies 50x prefix cache discount for DeepSeek and ¥0 for SiliconFlow free 4B", () => {
    const missCost = estimateCostCny(1_000_000, 0, 0, "deepseek-flash");
    const hitCost = estimateCostCny(1_000_000, 0, 1_000_000, "deepseek-flash");
    assert.equal(missCost, 2.0);
    assert.equal(hitCost, 0.04);
    assert.equal(estimateCostCny(500_000, 50_000, 0, "siliconflow:Qwen/Qwen3.5-4B"), 0);
    assert.ok(rateForModel("siliconflow:Qwen/Qwen3.5-35B-A3B").inputMiss < 0.5);
  });

  it("protects interactive chat even past hard cap while gating background calls", () => {
    const cfg = { enabled: true, softCapCny: 1.5, hardCapCny: 3.0 };
    assert.equal(budgetLevelOf(0.8, cfg), "ok");
    assert.equal(budgetLevelOf(1.6, cfg), "soft");
    assert.equal(budgetLevelOf(3.2, cfg), "hard");

    assert.equal(allowsCloudCall("background_low", 1.8, cfg), false);
    assert.equal(allowsCloudCall("background_core", 1.8, cfg), true);
    assert.equal(allowsCloudCall("interactive", 1.8, cfg), true);

    assert.equal(allowsCloudCall("background_core", 3.5, cfg), false);
    assert.equal(allowsCloudCall("background_low", 3.5, cfg), false);
    assert.equal(allowsCloudCall("interactive", 3.5, cfg), true);
  });

  it("respects custom per-module budget policies (always / hard / soft) and full disable", () => {
    const cfg = {
      enabled: true,
      softCapCny: 2.0,
      hardCapCny: 5.0,
      modules: {
        todo_extract: "always" as const,
        event_timeline: "hard" as const,
        ambient_life: "soft" as const,
        people_and_reply: "soft" as const,
        vision_ambient: "always" as const,
      },
    };
    assert.equal(allowsCloudCall("background_core", 3.0, cfg, "event_offers"), true);
    assert.equal(allowsCloudCall("background_core", 3.0, cfg, "event_todos"), true);
    assert.equal(allowsCloudCall("background_low", 3.0, cfg, "idle_thought"), false);
    assert.equal(allowsCloudCall("background_low", 3.0, cfg, "people_guess"), false);

    assert.equal(allowsCloudCall("background_core", 6.0, cfg, "event_offers"), true);
    assert.equal(allowsCloudCall("background_core", 6.0, cfg, "camera_ambient"), true);
    assert.equal(allowsCloudCall("background_core", 6.0, cfg, "event_todos"), false);

    const off = { ...cfg, enabled: false };
    assert.equal(allowsCloudCall("background_low", 99.0, off, "idle_thought"), true);
    assert.equal(allowsCloudCall("background_core", 99.0, off, "event_todos"), true);
  });
});
