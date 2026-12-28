export interface TavernParsed {
  name: string;
  personality: string;
  background: string;
  greeting: string;
  examples: string;
}

function extractPngCardJson(bytes: Uint8Array): string | null {
  if (bytes.length < 8 || bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) return null;
  let off = 8;
  let charaB64: string | null = null;
  let ccv3B64: string | null = null;
  while (off + 12 <= bytes.length) {
    const len = ((bytes[off] << 24) | (bytes[off + 1] << 16) | (bytes[off + 2] << 8) | bytes[off + 3]) >>> 0;
    const type = String.fromCharCode(bytes[off + 4], bytes[off + 5], bytes[off + 6], bytes[off + 7]);
    const dataStart = off + 8;
    if (dataStart + len > bytes.length) break;
    if (type === "IEND") break;
    if (type === "tEXt" && len > 6) {
      const data = bytes.subarray(dataStart, dataStart + len);
      const z = data.indexOf(0);
      if (z > 0) {
        let key = "";
        for (let i = 0; i < z; i++) key += String.fromCharCode(data[i]);
        let val = "";
        for (let i = z + 1; i < data.length; i++) val += String.fromCharCode(data[i]);
        if (key === "chara") charaB64 = val;
        else if (key === "ccv3") ccv3B64 = val;
      }
    }
    off = dataStart + len + 4;
  }
  const b64 = ccv3B64 ?? charaB64;
  if (!b64) return null;
  try {
    const bin = atob(b64.replace(/\s+/g, ""));
    const raw = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) raw[i] = bin.charCodeAt(i);
    return new TextDecoder("utf-8").decode(raw);
  } catch {
    return null;
  }
}

function mapCardJson(jsonText: string): TavernParsed | null {
  let j: any;
  try { j = JSON.parse(jsonText); } catch { return null; }
  const d = j?.data ?? j;
  if (!d || typeof d !== "object") return null;
  const name = typeof d.name === "string" ? d.name.trim() : "";
  if (!name) return null;
  const fill = (s: unknown): string =>
    (typeof s === "string" ? s : "").replace(/\{\{char\}\}/gi, name).replace(/\{\{user\}\}/gi, "用户").trim();
  return {
    name,
    personality: [fill(d.description), fill(d.personality)].filter(Boolean).join("\n\n"),
    background: fill(d.scenario),
    greeting: fill(d.first_mes),
    examples: fill(d.mes_example),
  };
}

export function parseTavernCard(fileName: string, bytes: Uint8Array): TavernParsed | null {
  if (/\.png$/i.test(fileName)) {
    const jsonText = extractPngCardJson(bytes);
    return jsonText ? mapCardJson(jsonText) : null;
  }
  if (/\.json$/i.test(fileName)) {
    return mapCardJson(new TextDecoder("utf-8").decode(bytes));
  }
  return null;
}
