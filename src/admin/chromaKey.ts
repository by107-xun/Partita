export interface Rgb { r: number; g: number; b: number }

export const DEFAULT_TOLERANCE = 72;
const FEATHER = 28;

function dist(r: number, g: number, b: number, c: Rgb): number {
  const dr = r - c.r, dg = g - c.g, db = b - c.b;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

export function looksChromaKeyed(data: Uint8ClampedArray, w: number, h: number, key: Rgb, tol = DEFAULT_TOLERANCE): boolean {
  const at = (x: number, y: number) => {
    const i = (y * w + x) * 4;
    return dist(data[i], data[i + 1], data[i + 2], key) <= tol;
  };
  const corners = [at(0, 0), at(w - 1, 0), at(0, h - 1), at(w - 1, h - 1)];
  return corners.filter(Boolean).length >= 3;
}

export function keyOut(data: Uint8ClampedArray, key: Rgb, tol = DEFAULT_TOLERANCE): number {
  let hit = 0;
  for (let i = 0; i < data.length; i += 4) {
    const d = dist(data[i], data[i + 1], data[i + 2], key);
    if (d <= tol) { data[i + 3] = 0; hit++; continue; }
    if (d <= tol + FEATHER) {
      const a = (d - tol) / FEATHER;
      data[i + 3] = Math.round(data[i + 3] * a);
      hit++;
    }
  }
  return hit;
}

export interface ChromaResult {
  file: File;
  keyed: boolean;
  note: string;
}

export async function removeChromaBackground(file: File, key: Rgb, tol = DEFAULT_TOLERANCE): Promise<ChromaResult> {
  if (/gif|webp/i.test(file.type)) return { file, keyed: false, note: "动图不处理" };
  try {
    const bmp = await createImageBitmap(file);
    const cv = document.createElement("canvas");
    cv.width = bmp.width; cv.height = bmp.height;
    const ctx = cv.getContext("2d", { willReadFrequently: true });
    if (!ctx) return { file, keyed: false, note: "画布不可用" };
    ctx.drawImage(bmp, 0, 0);
    bmp.close?.();

    const img = ctx.getImageData(0, 0, cv.width, cv.height);
    if (!looksChromaKeyed(img.data, cv.width, cv.height, key, tol)) {
      return { file, keyed: false, note: "不是纯色底，原样保留" };
    }
    const hit = keyOut(img.data, key, tol);
    if (!hit) return { file, keyed: false, note: "没找到要去掉的背景" };
    ctx.putImageData(img, 0, 0);

    const blob = await new Promise<Blob | null>((res) => cv.toBlob(res, "image/png"));
    if (!blob) return { file, keyed: false, note: "导出失败，原样保留" };
    const name = file.name.replace(/\.[^.]+$/, "") + ".png";
    return { file: new File([blob], name, { type: "image/png" }), keyed: true, note: "已自动去背" };
  } catch {
    return { file, keyed: false, note: "处理失败，原样保留" };
  }
}
