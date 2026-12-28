import { DOMParser, XMLSerializer, type Element, type Document } from "@xmldom/xmldom";
import { unzipSync, zipSync, strFromU8, strToU8 } from "fflate";
import path from "node:path";

type Section = { key: string; value: string; paragraph?: Element; slide?: string; replace: (s: string) => void };
export interface OutputPatch {
  key: string;
  before: string;
  after: string;
}
const office = new Set([".xlsx", ".docx", ".pptx"]);
const text = new Set([".txt", ".md", ".csv", ".tsv"]);
export function editableOutput(name: string) {
  const ext = path.extname(name).toLowerCase();
  return text.has(ext) || office.has(ext);
}
const elements = (root: Document | Element, tag: string) => Array.from(root.getElementsByTagNameNS("*", tag));
const xml = (bytes: Uint8Array) => {
  const s = strFromU8(bytes);
  if (/<!DOCTYPE/i.test(s)) throw new Error("文件包含不支持的文档声明");
  return new DOMParser({
    onError: (level, message) => {
      if (level !== "warning") throw new Error(message);
    },
  }).parseFromString(s, "application/xml");
};
const space = "http://www.w3.org/XML/1998/namespace";

export function revisionDocument(name: string, data: Buffer) {
  if (!editableOutput(name)) throw new Error("这个格式可在任务文件夹中打开");
  const ext = path.extname(name).toLowerCase();
  const sections: Section[] = [];
  let save: () => Buffer;
  if (text.has(ext)) {
    const bom = data.subarray(0, 3).equals(Buffer.from([239, 187, 191]));
    let value = new TextDecoder("utf-8", { fatal: true }).decode(data);
    sections.push({
      key: "正文",
      value,
      replace: (s) => {
        value = s;
      },
    });
    save = () => Buffer.from((bom ? "\uFEFF" : "") + value);
  } else {
    let total = 0,
      count = 0;
    const parts = unzipSync(data, {
      filter: (f) => {
        total += f.originalSize;
        if (++count > 5000 || total > 32 * 1024 * 1024)
          throw new Error("这个 Office 文件过大，请在任务文件夹中打开");
        return true;
      },
    });
    const dirty = new Map<string, Document>();
    const docAt = (file: string) => {
      if (!Object.hasOwn(parts, file)) throw new Error("文档缺少 " + file);
      return xml(parts[file]);
    };
    if (ext === ".xlsx") {
      const wb = docAt("xl/workbook.xml");
      const rel = elements(docAt("xl/_rels/workbook.xml.rels"), "Relationship");
      const shared = parts["xl/sharedStrings.xml"]
        ? elements(docAt("xl/sharedStrings.xml"), "si").map((si) =>
            elements(si, "t")
              .map((t) => t.textContent)
              .join(""),
          )
        : [];
      for (const sheet of elements(wb, "sheet")) {
        const rid = sheet.getAttributeNS(
          "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
          "id",
        );
        const target = rel.find((r) => r.getAttribute("Id") === rid)?.getAttribute("Target");
        if (!target) continue;
        const file = target.startsWith("/") ? target.slice(1) : path.posix.normalize("xl/" + target);
        if (!file.startsWith("xl/worksheets/")) continue;
        const doc = docAt(file);
        for (const c of elements(doc, "c")) {
          const addr = c.getAttribute("r"),
            type = c.getAttribute("t");
          if (!addr || elements(c, "f").length || (type && !["s", "inlineStr", "n", "str"].includes(type)))
            continue;
          const raw = elements(c, "v")[0]?.textContent || "";
          const number = !type || type === "n";
          const value =
            type === "s"
              ? shared[Number(raw)]
              : type === "inlineStr"
                ? elements(c, "t")
                    .map((t) => t.textContent)
                    .join("")
                : raw;
          if (!value) continue;
          sections.push({
            key: sheet.getAttribute("name") + "!" + addr,
            value,
            replace: (s) => {
              if (number && (!s.trim() || !Number.isFinite(Number(s)))) throw new Error(addr + " 需要有效数值");
              for (const n of Array.from(c.childNodes))
                if ("localName" in n && ["v", "is"].includes(String(n.localName))) c.removeChild(n);
              if (number) {
                const v = doc.createElementNS(c.namespaceURI, "v");
                v.textContent = String(Number(s));
                c.insertBefore(v, c.firstChild);
              } else {
                c.setAttribute("t", "inlineStr");
                const inline = doc.createElementNS(c.namespaceURI, "is"),
                  t = doc.createElementNS(c.namespaceURI, "t");
                t.setAttributeNS(space, "xml:space", "preserve");
                t.textContent = s;
                inline.appendChild(t);
                c.insertBefore(inline, c.firstChild);
              }
              dirty.set(file, doc);
              const calc = elements(wb, "calcPr")[0];
              if (calc) {
                calc.setAttribute("fullCalcOnLoad", "1");
                dirty.set("xl/workbook.xml", wb);
              }
            },
          });
        }
      }
    } else {
      const files =
        ext === ".docx"
          ? ["word/document.xml"]
          : Object.keys(parts)
              .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
              .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      for (const file of files) {
        const doc = docAt(file);
        for (const [i, t] of elements(doc, "t").entries()) {
          const value = t.textContent || "";
          let paragraph = t.parentNode;
          while (paragraph && !("localName" in paragraph && paragraph.localName === "p"))
            paragraph = paragraph.parentNode;
          if (value)
            sections.push({
              key: path.posix.basename(file, ".xml") + "#" + (i + 1),
              value,
              paragraph: (paragraph as Element) || t,
              slide: ext === ".pptx" ? file.match(/slide(\d+)\.xml$/)?.[1] : undefined,
              replace: (s) => {
                t.setAttributeNS(space, "xml:space", "preserve");
                t.textContent = s;
                dirty.set(file, doc);
              },
            });
        }
      }
    }
    save = () => {
      for (const [file, doc] of dirty) parts[file] = strToU8(new XMLSerializer().serializeToString(doc));
      return Buffer.from(zipSync(parts));
    };
  }
  const context: { key: string; value: string }[] = [];
  let remaining = 20000;
  for (const s of sections) {
    if (remaining <= 0 || context.length >= 400) break;
    const value = s.value.slice(0, remaining);
    context.push({ key: s.key, value });
    remaining -= value.length;
  }
  let lastParagraph: Element | undefined, lastSlide: string | undefined;
  const preview = context
    .map((s, i) => {
      const unit = sections[i];
      if (ext === ".xlsx") return s.key + "  " + s.value + "\n";
      const slide = unit.slide && unit.slide !== lastSlide ? "第 " + unit.slide + " 页\n" : "";
      const newParagraph = i > 0 && lastParagraph !== unit.paragraph;
      lastParagraph = unit.paragraph;
      lastSlide = unit.slide;
      return (newParagraph ? "\n" : "") + slide + s.value;
    })
    .join("");
  return {
    context,
    preview,
    truncated:
      context.length < sections.length || context.some((s, i) => s.value.length < sections[i].value.length),
    apply(patches: OutputPatch[]) {
      if (!Array.isArray(patches) || !patches.length || patches.length > 100)
        throw new Error("模型没有返回可应用的修改");
      const next = new Map<Section, string>();
      for (const p of patches) {
        if (!p || typeof p.before !== "string" || !p.before || typeof p.after !== "string" || p.after === p.before)
          throw new Error("修改缺少有效的原文定位");
        const section = sections.find((s) => s.key === p.key);
        const visible = context.find((s) => s.key === p.key);
        if (!section || !visible?.value.includes(p.before)) throw new Error("修改位置不在当前稿可核对的正文中");
        const old = next.get(section) ?? section.value;
        if (old.indexOf(p.before) < 0 || old.indexOf(p.before) !== old.lastIndexOf(p.before))
          throw new Error("原文定位不唯一或已经改变");
        next.set(
          section,
          old.replace(p.before, () => p.after),
        );
      }
      for (const [s, value] of next) {
        if (office.has(ext) && /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value))
          throw new Error("修改包含不支持的文档控制符");
        s.replace(value);
      }
      return save();
    },
  };
}
