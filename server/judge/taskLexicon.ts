export const TASK_VERBS: readonly string[] = [
  "去", "来", "把", "办", "弄", "交", "发", "送", "写", "填", "改", "拿", "报", "传", "签", "盯", "催",
  "通知", "安排", "准备", "联系", "跟进",
  "盖", "核", "补", "推荐", "统计", "登记", "确认", "重弄", "重开", "重写", "打印",
  "帮", "寄", "做", "买", "取", "还", "订", "印", "收", "跟", "处理", "负责",
];

export const GATE_ONLY_VERBS: readonly string[] = ["给", "找", "问", "叫", "放", "拍"];

export function verbGroup(verbs: readonly string[]): string {
  return `(?:${[...verbs].sort((a, b) => b.length - a.length).join("|")})`;
}
