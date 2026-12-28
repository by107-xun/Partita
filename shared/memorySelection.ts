export function operationalMemory(content: string): boolean {
  if (/(?:更喜欢|偏好|习惯用|优先用|默认用|希望以后|今后都用|每次都用)/.test(content)) return false;
  const action = /(?:创建|新建|复制|另存为|安装|写入|删除|重试|运行命令|下载|重命名|移动文件)/.test(content);
  const object = /(?:文件|文件夹|目录|依赖|测试包|脚本|安装包|命令行|\.(?:md|docx?|xlsx?|txt|py|json)\b)/i.test(content);
  return action && object && /(?:助手|桌宠|智能体|帮我|帮忙|让它|请它|要求|桌面|测试文件|另存为对话框)/.test(content)
    && !/(?:正式发布|通过验收|交付给|提交给|第一次独立|庆祝)/.test(content);
}

export function hiddenStarReason(content: string): string | undefined {
  if (operationalMemory(content)) return "文件或工具操作过程";
  const game = /(?:游戏|开黑|队友|无畏契约|VALORANT|排位|这局|局内)/i.test(content);
  if (game && /(?:报点|盯住那边|被.{0,8}偷袭|拆包|爆点闪|抢[A-C]|[A-C](?:场|点|门)|残血|压枪|封烟|游戏又掉了)/i.test(content)
      && !/(?:夺冠|庆祝|第一次获胜|约好|结识|交到朋友|终于上分)/.test(content)) return "局内语音或即时操作";
}
