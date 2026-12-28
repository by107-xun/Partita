export function critiquesAssistantOutput(text: string): boolean {
  const report = /(?:主动回复|回复推荐|推荐回复|智能体(?:的)?回复|桌宠(?:的)?回复|系统(?:的)?(?:回复|推荐|提醒)|你(?:刚才|刚刚)(?:提到|推荐|说)).{0,100}(?:时间错|有问题|不对|说错|记错|过期|幻觉|不准确|搞错)/s;
  const todoFeedback = /(?:待办|抽取(?:规则)?|抽成|消账|消除|声纹|提醒).{0,60}(?:有问题|没消|没删|抽错|误抽|乱抽|不该(?:抽|消)|应该(?:能)?消|不应该(?:因为这个)?被消)/s;
  return (report.test(text) || todoFeedback.test(text)) && !/(?:请|帮我|麻烦|需要你)(?:再|重新|去)?(?:核实|确认|查一下|查询|联系|安排)/.test(text);
}
