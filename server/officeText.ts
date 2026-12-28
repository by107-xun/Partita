export function unxml(s: string): string {
  return s
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, "&");
}

function tidy(s: string): string {
  return s.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function docxText(xml: string): string {
  const out: string[] = [];
  for (const para of xml.split(/<w:p[ >]/)) {
    let line = "";
    for (const m of para.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)) line += unxml(m[1] ?? "");
    if (/<w:tab\b/.test(para) && line) line = line.replace(/^/, "");
    out.push(line);
  }
  return tidy(out.join("\n"));
}

export function pptxSlideText(xml: string): string {
  const out: string[] = [];
  for (const m of xml.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)) {
    const t = unxml(m[1] ?? "").trim();
    if (t) out.push(t);
  }
  return out.join("\n");
}

export function xlsxSharedStrings(xml: string): string[] {
  const out: string[] = [];
  for (const si of xml.split(/<si[ >]/).slice(1)) {
    let s = "";
    for (const m of si.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) s += unxml(m[1] ?? "");
    out.push(s);
  }
  return out;
}

export function colIndex(ref: string): number {
  const letters = (ref.match(/^[A-Z]+/i)?.[0] || "").toUpperCase();
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return Math.max(0, n - 1);
}

export interface SheetLimits { maxRows: number; maxCols: number }
export const SHEET_LIMITS: SheetLimits = { maxRows: 200, maxCols: 40 };

export function xlsxSheetRows(xml: string, shared: string[], lim: SheetLimits = SHEET_LIMITS): { rows: string[]; truncated: boolean } {
  const rows: string[] = [];
  const all = xml.split(/<row[ >]/).slice(1);
  const truncated = all.length > lim.maxRows;
  for (const row of all.slice(0, lim.maxRows)) {
    const cells: string[] = [];
    for (const m of row.matchAll(/<c\s([^>]*)>([\s\S]*?)<\/c>/g)) {
      const attrs = m[1] ?? "", body = m[2] ?? "";
      const ref = /r="([A-Z]+\d+)"/i.exec(attrs)?.[1] ?? "";
      const type = /t="([^"]+)"/.exec(attrs)?.[1] ?? "";
      let val = "";
      if (type === "s") {
        const idx = Number(/<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? "-1");
        val = shared[idx] ?? "";
      } else if (type === "inlineStr") {
        for (const t of body.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) val += unxml(t[1] ?? "");
      } else {
        val = unxml(/<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? "");
      }
      const at = ref ? colIndex(ref) : cells.length;
      if (at >= lim.maxCols) continue;
      while (cells.length < at) cells.push("");
      cells[at] = val.replace(/[\t\n]+/g, " ");
    }
    if (cells.some((c) => c !== "")) rows.push(cells.join("\t"));
  }
  return { rows, truncated };
}

export function xlsxSheetNames(workbookXml: string): string[] {
  const out: string[] = [];
  for (const m of workbookXml.matchAll(/<sheet\s[^>]*name="([^"]*)"/g)) out.push(unxml(m[1] ?? ""));
  return out;
}

export function slideNo(fileName: string): number {
  return Number(/(\d+)/.exec(fileName)?.[1] ?? 0);
}
