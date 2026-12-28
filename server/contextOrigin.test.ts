import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (f: string) => fs.readFileSync(path.join(HERE, f), "utf8");

test("★ 往事的两条路（老路径 / 装配器）共用同一个写法，别再各写一份", () => {
  const src = read("conn/chat.ts");
  assert.match(src, /legacyEpisodeCandidates\(recalls, recalledLine\)/, "装配器那份必须用 recalledLine");
  assert.match(src, /recalls\.map\(\(e\) => `· \$\{recalledLine\(e\)\}`\)/, "老路径也用 recalledLine");
  const line = src.slice(src.indexOf("const recalledLine"), src.indexOf("\n", src.indexOf("const recalledLine")));
  assert.match(line, /episodeSourceMark\(e\)/, "出身标记不许丢");
});

test("★ 装配器的往事块头要讲出身：独处的事不是共同经历、听来的不是他说的、说过不等于做过", async () => {
  const { formatConversationContext } = await import("./runtime/context/ContextFormatter");
  const src = read("runtime/context/ContextFormatter.ts");
  const at = src.indexOf('case "memory_episode"');
  const head = src.slice(at, src.indexOf("case \"memory_rule\"", at));
  assert.match(head, /独处/);
  assert.match(head, /电脑里听来/);
  assert.match(head, /不等于做过/);
  assert.equal(typeof formatConversationContext, "function");
});
