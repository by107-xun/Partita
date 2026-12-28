import {
  facadeCommand,
  finalizeFacadePlan,
  idleContinuityCommands,
  type RendererBehaviorFacade,
  type RendererBehaviorFacadeInput,
} from "./RendererBehaviorFacade";

function motionOperation(operation: string): string {
  if (operation === "animation_clip" || operation === "authored_performance") return "mmd.motion.play";
  return "mmd.motion.noop";
}

export const MmdBehaviorAdapter: RendererBehaviorFacade = {
  kind: "mmd",
  adapt(input: RendererBehaviorFacadeInput) {
    const gesture = facadeCommand(
      input,
      "gesture",
      motionOperation(input.plan.channels.gesture.operation),
      "replace",
    );

    const unsupported = (channel: "expression" | "gaze", operation: string, why: string) => {
      const command = facadeCommand(input, channel, operation, "noop");
      command.status = "unsupported";
      command.reason = [why, ...command.reason];
      return command;
    };

    const commands = [
      facadeCommand(input, "attention", "mmd.attention.retain", "observe"),
      ...idleContinuityCommands(input, {
        baseline: "mmd.idle.baseline.apply",
        micro: "mmd.idle.micro.apply",
        eye: "mmd.eye.noop",
        eyeSupported: false,
      }),
      gesture,
      unsupported("expression", "mmd.expression.local_morphs",
        "MMD 表情由渲染器本地 morph 合成（眨眼=反射、情绪=大脑情绪轴），不从行为链下发，避免两个 writer 抢同一批 morph"),
      unsupported("gaze", "mmd.gaze.unsupported", "MMD 侧尚无注视实现"),
      facadeCommand(input, "speech", "mmd.viseme.local_morphs", "procedural"),
      facadeCommand(input, "spatial", "desktop.window.keep_anchor", "observe"),
    ];

    return finalizeFacadePlan(input, "mmd", commands, [
      "gesture 是 MMD 唯一由行为链驱动的通道：把语义动作解析成动作素材库里的 VMD 片段",
      "表情/口型/眨眼留在渲染器本地（模型自带 morph），行为链不重复下发",
      "姿态来自动作与模型自带刚体物理，没有独立的程序化姿态层",
    ]);
  },
};
