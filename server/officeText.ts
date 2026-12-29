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

export interface SpreadsheetSheetRows {
  name: string;
  rows: readonly string[];
}

export interface OwnerSpreadsheetHit {
  sheet: string;
  event: string;
  time: string;
  venues: string[];
  matchedAssignments: string[];
  rawRow: string;
}

const SHEET_HEADER_CUE_RE = /(?:课程|科目|名称|时间|日期|考场|教室|地点|班级|年级|学院|姓名|人员|负责|值班|宿管|宿舍|组长|组别|岗位|备注|属性|编号)/;
const TIME_COL_HEADER_RE = /(?:考试时间|值班时间|时间|日期|场次|时段|date|time)/i;
const EVENT_COL_PRIORITY_RE = /(?:课程名称|科目名称|活动名称|事项名称|项目名称|会议名称|考试科目|科目|事项|任务|主题)/i;
const EVENT_COL_HEADER_RE = /(?:课程|活动|项目|内容|名称)/i;
const NON_EVENT_COL_RE = /(?:编号|代码|序号|属性|学号|班级|年级|层次|学院|部门|\bid\b)/i;
const VENUE_COL_HEADER_RE = /(?:考场|教室|地点|房间|楼栋|位置|场地|会议室|考点)/i;
const ROSTER_COL_HEADER_RE = /(?:宿舍|值班|巡考|监考|人员|名单|组员|负责|助理|姓名|老师|同学|女生|男生|组长|A|B|C|D|E|F|G|H)$/i;
const CELL_DATE_OR_TIME_RE = /(?:\d{1,2}\s*月\s*\d{1,2}\s*[日号]|\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}\s*[:：]\s*\d{2})/;

function cleanOwnerAliasesForTable(aliases: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of aliases) {
    const a = String(raw || "").trim();
    if (a.length < 2) continue;
    if (/^\d+$/.test(a)) continue;
    if (/^[a-zA-Z0-9_-]+$/.test(a) && a.length < 3) continue;
    const key = a.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(a);
  }
  return out.sort((a, b) => b.length - a.length);
}

function cellHasOwnerAlias(cell: string, aliases: readonly string[]): boolean {
  const text = String(cell || "").trim();
  if (!text) return false;
  const low = text.toLowerCase();
  for (const alias of aliases) {
    if (/^[\x00-\x7f]+$/.test(alias)) {
      const esc = alias.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (new RegExp(`(?<![a-z0-9])${esc}(?![a-z0-9])`, "i").test(low)) return true;
    } else if (text.includes(alias)) {
      return true;
    }
  }
  return false;
}

function detectHeaderRowIndex(grid: readonly (readonly string[])[]): number {
  const limit = Math.min(5, grid.length);
  let bestIdx = 0;
  let bestScore = -1;
  for (let i = 0; i < limit; i++) {
    const cells = grid[i].map((c) => c.trim()).filter(Boolean);
    if (cells.length < 2) continue;
    let score = cells.length;
    for (const c of cells) {
      if (SHEET_HEADER_CUE_RE.test(c)) score += 3;
      if (c.length > 24) score -= 2;
      if (/^\d{6,}$/.test(c)) score -= 3;
    }
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function findColumnIndex(
  headers: readonly string[],
  re: RegExp,
  exclude = new Set<number>(),
  rejectRe?: RegExp,
): number {
  for (let i = 0; i < headers.length; i++) {
    if (exclude.has(i)) continue;
    const h = headers[i].trim();
    if (!h) continue;
    if (rejectRe && rejectRe.test(h)) continue;
    if (re.test(h)) return i;
  }
  return -1;
}

/**
 * 扫描所有工作表并抽出与主人姓名/称呼相关的排班/考务/日程命中行：
 * - 自动识别表头、匹配列（例如「男生宿舍H」），剔除同表无关人员的旁列名单；
 * - 自动向下汇总同一场次/合并单元格块的全部考场/地点；
 * - 去重同场次记录，输出紧致摘要置于正文最前，防止大表截断丢掉后续工作表。
 */
export function extractOwnerSpreadsheetDigest(
  sheets: readonly SpreadsheetSheetRows[],
  opts: { ownerAliases?: readonly string[]; maxItems?: number } = {},
): { digest: string; hits: OwnerSpreadsheetHit[]; matchedSheets: string[] } {
  const aliases = cleanOwnerAliasesForTable(opts.ownerAliases ?? []);
  if (!aliases.length || !sheets.length) {
    return { digest: "", hits: [], matchedSheets: [] };
  }
  const maxItems = opts.maxItems ?? 24;
  const hits: OwnerSpreadsheetHit[] = [];
  const matchedSheets: string[] = [];
  const dedupMap = new Map<string, OwnerSpreadsheetHit>();

  for (const sheet of sheets) {
    if (!sheet.rows.length) continue;
    const grid = sheet.rows.map((r) => r.split("\t").map((c) => c.trim()));
    const headerIdx = detectHeaderRowIndex(grid);
    const headers = grid[headerIdx] ?? [];

    const eventCol =
      findColumnIndex(headers, EVENT_COL_PRIORITY_RE, new Set(), NON_EVENT_COL_RE)
      >= 0
        ? findColumnIndex(headers, EVENT_COL_PRIORITY_RE, new Set(), NON_EVENT_COL_RE)
        : findColumnIndex(headers, EVENT_COL_HEADER_RE, new Set(), NON_EVENT_COL_RE);
    const timeCol = findColumnIndex(headers, TIME_COL_HEADER_RE, new Set(eventCol >= 0 ? [eventCol] : []));
    const venueCol = findColumnIndex(headers, VENUE_COL_HEADER_RE, new Set([eventCol, timeCol].filter((x) => x >= 0)));

    for (let r = headerIdx + 1; r < grid.length; r++) {
      const cells = grid[r];
      const hitCols: number[] = [];
      for (let c = 0; c < cells.length; c++) {
        if (cellHasOwnerAlias(cells[c], aliases)) hitCols.push(c);
      }
      if (!hitCols.length) continue;

      if (!matchedSheets.includes(sheet.name)) matchedSheets.push(sheet.name);

      let eventVal = eventCol >= 0 ? (cells[eventCol] ?? "") : "";
      let timeVal = timeCol >= 0 ? (cells[timeCol] ?? "") : "";
      if (!timeVal) {
        const inferredTime = cells.find((c, ci) => !hitCols.includes(ci) && CELL_DATE_OR_TIME_RE.test(c));
        if (inferredTime) timeVal = inferredTime;
      }

      const venues: string[] = [];
      const pushVenue = (v: string) => {
        const clean = v.trim();
        if (clean && !venues.includes(clean)) venues.push(clean);
      };
      if (venueCol >= 0 && cells[venueCol]) pushVenue(cells[venueCol]);

      // 向下合并同一场次/纵向合并单元格块中的同场地点/考场
      if (venueCol >= 0 && (eventVal || timeVal)) {
        for (let nr = r + 1; nr < Math.min(grid.length, r + 40); nr++) {
          const nextCells = grid[nr];
          const nextHasOwnColVal = hitCols.some((c) => Boolean(nextCells[c]));
          if (nextHasOwnColVal) break;
          const nextEvent = eventCol >= 0 ? (nextCells[eventCol] ?? "") : "";
          const nextTime = timeCol >= 0 ? (nextCells[timeCol] ?? "") : "";
          const sameEvent = !eventVal || !nextEvent || nextEvent === eventVal;
          const sameTime = !timeVal || !nextTime || nextTime === timeVal;
          if (!sameEvent || !sameTime) break;
          if (nextCells[venueCol]) pushVenue(nextCells[venueCol]);
        }
      }

      const matchedAssignments = hitCols.map((c) => {
        const colName = headers[c]?.trim();
        const val = cells[c].replace(/\s+/g, " ").trim().slice(0, 80);
        return colName ? `${colName}：${val}` : val;
      });

      // 若未识别出标准事件/时间列，则附上同行的非旁人名单字段
      const extraBits: string[] = [];
      if (!eventVal && !timeVal) {
        for (let c = 0; c < cells.length; c++) {
          if (hitCols.includes(c) || !cells[c]) continue;
          const h = headers[c]?.trim() ?? "";
          if (h && ROSTER_COL_HEADER_RE.test(h)) continue;
          extraBits.push(h ? `${h}：${cells[c]}` : cells[c]);
        }
      }

      const dedupKey = `${sheet.name}|${eventVal}|${timeVal}|${hitCols.join(",")}`;
      const existing = dedupMap.get(dedupKey);
      if (existing) {
        for (const v of venues) {
          if (!existing.venues.includes(v)) existing.venues.push(v);
        }
        continue;
      }

      const hit: OwnerSpreadsheetHit = {
        sheet: sheet.name,
        event: eventVal || extraBits.slice(0, 3).join(" / "),
        time: timeVal,
        venues,
        matchedAssignments,
        rawRow: cells.filter(Boolean).join(" ").slice(0, 180),
      };
      dedupMap.set(dedupKey, hit);
      hits.push(hit);
      if (hits.length >= maxItems) break;
    }
    if (hits.length >= maxItems) break;
  }

  if (!hits.length) {
    return { digest: "", hits: [], matchedSheets: [] };
  }

  const sheetList = sheets.map((s) => s.name).join("、");
  const lines: string[] = [
    `[表格摘要] 共 ${sheets.length} 个工作表：${sheetList}`,
    `[与主人相关的排班/日程命中（共 ${hits.length} 条，来自工作表「${matchedSheets.join("、")}」）]`,
  ];
  hits.forEach((h, idx) => {
    const venueStr = h.venues.length
      ? `${h.venues.slice(0, 8).join("、")}${h.venues.length > 8 ? `等${h.venues.length}处` : ""}`
      : "";
    const parts = [
      `[${h.sheet}]`,
      h.event || "",
      h.time ? `时间：${h.time}` : "",
      venueStr ? `地点/考场：${venueStr}` : "",
      h.matchedAssignments.join("；"),
    ].filter(Boolean);
    lines.push(`${idx + 1}. ${parts.join(" | ")}`);
  });

  return { digest: lines.join("\n"), hits, matchedSheets };
}
