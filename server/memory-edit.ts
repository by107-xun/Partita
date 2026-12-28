import { initMemory, listFacts, addFact, removeFact, clearFacts, countFacts } from "./memory";

function show() {
  const facts = listFacts();
  if (facts.length === 0) { console.log("（画像库是空的，还没记任何事）"); return; }
  console.log(`共 ${facts.length} 条画像：`);
  for (const f of facts) console.log(`  #${f.id}  [${f.category}]  ${f.content}`);
}

initMemory();
const [cmd, a, b] = process.argv.slice(2);

switch (cmd) {
  case undefined:
  case "list":
    show();
    break;

  case "add": {
    if (!a || !b) { console.log('用法：npx tsx server/memory-edit.ts add <分类> "<内容>"\n例：  npx tsx server/memory-edit.ts add 喜好 "喜欢喝美式咖啡"'); break; }
    const f = addFact(b, a);
    console.log(f ? `✅ 已加：#${f.id} [${f.category}] ${f.content}` : "❌ 加失败（内容为空？）");
    show();
    break;
  }

  case "del": {
    const id = Number(a);
    if (!Number.isInteger(id)) { console.log("用法：npx tsx server/memory-edit.ts del <编号>\n（编号就是 list 里 # 后面的数字）"); break; }
    removeFact(id);
    console.log(`✅ 已删 #${id}`);
    show();
    break;
  }

  case "clear":
    if (a === "yes") { clearFacts(); console.log("✅ 已清空全部画像。"); }
    else console.log(`当前有 ${countFacts()} 条。确认清空请加 yes：\n  npx tsx server/memory-edit.ts clear yes`);
    break;

  default:
    console.log(`不认识的命令「${cmd}」。可用：list / add / del / clear`);
}
