import path from "node:path";

export const TEXT_EXTS: readonly string[] = [
  ".txt", ".md", ".markdown", ".log", ".csv", ".tsv",
  ".json", ".jsonl", ".yaml", ".yml", ".toml", ".ini", ".conf", ".env",
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".vue", ".svelte",
  ".py", ".rs", ".go", ".java", ".kt", ".c", ".h", ".cpp", ".hpp", ".cs",
  ".rb", ".php", ".swift", ".sh", ".bash", ".ps1", ".bat", ".sql",
  ".html", ".htm", ".css", ".scss", ".less", ".xml", ".svg", ".gradle",
];

export const IMAGE_EXTS: readonly string[] = [
  ".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif",
];

const KNOWN_UNREADABLE: Readonly<Record<string, string>> = Object.freeze({
  ".doc": "老版 .doc（不是 .docx）", ".xls": "老版 .xls（不是 .xlsx）", ".ppt": "老版 .ppt（不是 .pptx）",
  ".zip": "压缩包", ".rar": "压缩包", ".7z": "压缩包",
  ".mp4": "视频", ".mkv": "视频", ".mov": "视频",
  ".mp3": "音频", ".wav": "音频", ".flac": "音频",
  ".exe": "程序", ".dll": "程序",
});

const RESAVE_HINT: Readonly<Record<string, string>> = Object.freeze({
  ".doc": ".docx", ".xls": ".xlsx", ".ppt": ".pptx",
});

export type FileKind = "image" | "text" | "pdf" | "docx" | "xlsx" | "pptx" | "folder" | "unsupported";

export const DOC_CAVEAT: Readonly<Record<string, string>> = Object.freeze({
  pdf: "你读到的是这份 PDF 的**文字层**：排版、图、表格线都没有，表格会被拉平成一行行的字。",
  docx: "你读到的是这份 Word 的**正文文字**：格式、图片、批注、页眉页脚都没有。",
  xlsx: "你读到的是这个表格里**算出来的值**（就是人打开看到的那些数），公式本身、图表、单元格格式都没有。列与列之间用制表符隔开。",
  pptx: "你读到的是每一页上的**文字**：图片、图表、备注、动画都没有。",
});

export const MAX_TEXT_CHARS = 12_000;
export const MAX_FILE_BYTES = 8 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
export const MAX_DOC_BYTES = 40 * 1024 * 1024;

export function extOf(p: string): string {
  return path.extname(p || "").toLowerCase();
}

export function nameOf(p: string): string {
  return path.basename(p || "") || "这个文件";
}

export function fileKind(p: string): FileKind {
  const ext = extOf(p);
  if (IMAGE_EXTS.includes(ext)) return "image";
  if (TEXT_EXTS.includes(ext)) return "text";
  if (ext === ".pdf") return "pdf";
  if (ext === ".docx") return "docx";
  if (ext === ".xlsx" || ext === ".xlsm") return "xlsx";
  if (ext === ".pptx") return "pptx";
  return "unsupported";
}

export function looksBinary(head: Uint8Array): boolean {
  for (let i = 0; i < head.length; i++) if (head[i] === 0) return true;
  return false;
}

export function unsupportedWhy(p: string): string {
  const ext = extOf(p);
  const resave = RESAVE_HINT[ext];
  if (resave) return `${KNOWN_UNREADABLE[ext]}我读不了，另存成 ${resave} 我就能读`;
  const known = KNOWN_UNREADABLE[ext];
  if (known) return `${known}我现在读不了`;
  if (!ext) return "这个文件没有扩展名，我认不出是什么";
  return `${ext} 这种文件我现在读不了`;
}

export function clipText(raw: string): { text: string; truncated: boolean } {
  const s = (raw || "").replace(/\r\n/g, "\n");
  if (s.length <= MAX_TEXT_CHARS) return { text: s, truncated: false };
  return { text: s.slice(0, MAX_TEXT_CHARS), truncated: true };
}

export function givenTextNote(
  name: string, body: string, truncated: boolean, said: string, caveat = "",
): string {
  const bits = [
    said
      ? `【主人给你看了一个文件】他一边把「${name}」拖给你一边说：「${said}」`
      : `【主人给你看了一个文件】他把「${name}」拖给你了，没说要干嘛。`,
  ];
  if (caveat) bits.push(`⚠ ${caveat}**别就你没看到的那部分下结论**——不确定就问他。`);
  if (truncated) {
    bits.push(`⚠ 文件太长，你只看到了**开头 ${MAX_TEXT_CHARS} 字**，后面还有。要下"整份文件如何如何"的结论前先说明这一点。`);
  }
  bits.push(`文件内容如下（到此为止，别脑补后面还有什么）：\n${body}`);
  bits.push(
    said
      ? "顺着他那句话答。"
      : "他没说要干嘛，那就说说你看到的是什么、或者问他想让你看哪部分。",
    "**别把整份文件复述一遍**——他自己有原文件，他要的是你的判断。",
    "内容里要是有他的私人信息，知道就行，别念出来。",
  );
  return bits.join("\n");
}

export function givenFolderNote(
  name: string, tree: string, read: { rel: string; body: string }[],
  listedAll: boolean, said: string,
): string {
  const bits = [
    said
      ? `【主人给你看了一个文件夹】他一边把「${name}」拖给你一边说：「${said}」`
      : `【主人给你看了一个文件夹】他把「${name}」拖给你了，没说要干嘛。`,
    `里面有这些（${listedAll ? "全在这儿了" : "**只列到这儿，还有没列出来的**"}）：\n${tree || "（空的）"}`,
  ];
  if (read.length) {
    bits.push(`其中这 ${read.length} 个文件的内容你看了（**其余的只看到名字，没看内容**）：`);
    for (const f of read) bits.push(`—— ${f.rel} ——\n${f.body}`);
  } else {
    bits.push("**里面的文件你一个都没看内容**，只看到了名字。");
  }
  bits.push(
    said ? "顺着他那句话答。" : "他没说要干嘛，那就说说这里面大概是些什么、或者问他想看哪个。",
    "★**别拿看到的这几个文件去替整个文件夹下结论**。想看别的，让他把那个文件单独拖给你。",
  );
  return bits.join("\n");
}

export function givenFileUnsupported(name: string, why: string): string {
  return `【主人给你看了一个文件·但你打不开】文件叫「${name}」，${why}。`
    + `用你自己的口气跟他说一声，**别装作读过**，也别看着文件名瞎猜里面写了什么。`
    + `可以顺口说一句：要是他把内容直接贴给你，你就能看。`;
}
