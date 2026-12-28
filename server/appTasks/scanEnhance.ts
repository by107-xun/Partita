import { loadOptionalPackage } from "../system/optionalModules";

function requireSharp(): any {
  const s = loadOptionalPackage<any>("sharp", "local-connectors");
  if (!s) throw new Error("未安装本地图像处理模块（sharp / local-connectors），请在控制台「设置 → 模块与模型」一键安装。");
  return s;
}

export interface NormPoint {
  x: number;
  y: number;
}

export type ClippedEdge = "top" | "right" | "bottom" | "left";

export interface ScanEnhanceOptions {
  corners?: NormPoint[];
  mode?: "enhance" | "color";
  maxLongSide?: number;
}

export interface ScanEnhanceResult {
  enhancedJpeg: Buffer;
  previewJpeg: Buffer;
  width: number;
  height: number;
  blurScore: number;
  clippedEdges: ClippedEdge[];
  warped: boolean;
  status: "ok" | "warn" | "retake";
  issue: string;
}

const MAX_LONG_SIDE_DEFAULT = 1600;
const BLUR_RETAKE_THRESHOLD = 14;
const BLUR_WARN_THRESHOLD = 26;

export function solveHomography(
  dst: readonly [NormPoint, NormPoint, NormPoint, NormPoint],
  src: readonly [NormPoint, NormPoint, NormPoint, NormPoint],
): number[] | null {
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const x = dst[i].x;
    const y = dst[i].y;
    const u = src[i].x;
    const v = src[i].y;
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  const n = 8;
  const M = A.map((row, idx) => [...row, b[idx]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
    }
    if (Math.abs(M[pivot][col]) < 1e-10) return null;
    if (pivot !== col) {
      const tmp = M[col];
      M[col] = M[pivot];
      M[pivot] = tmp;
    }
    const div = M[col][col];
    for (let j = col; j <= n; j++) M[col][j] /= div;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      if (factor === 0) continue;
      for (let j = col; j <= n; j++) M[r][j] -= factor * M[col][j];
    }
  }
  return [M[0][n], M[1][n], M[2][n], M[3][n], M[4][n], M[5][n], M[6][n], M[7][n], 1];
}

export function isValidQuad(pts: readonly NormPoint[] | undefined): pts is [NormPoint, NormPoint, NormPoint, NormPoint] {
  if (!pts || pts.length !== 4) return false;
  for (const p of pts) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || p.x < -0.02 || p.x > 1.02 || p.y < -0.02 || p.y > 1.02) {
      return false;
    }
  }
  let sign = 0;
  let area2 = 0;
  for (let i = 0; i < 4; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % 4];
    const c = pts[(i + 2) % 4];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) < 1e-6) return false;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (sign !== s) return false;
    area2 += a.x * b.y - b.x * a.y;
  }
  const area = Math.abs(area2) * 0.5;
  return area >= 0.12 && area <= 0.99;
}

export function computeSharpnessScore(rgb: Uint8Array, w: number, h: number): number {
  if (w < 8 || h < 8) return 0;
  const x0 = Math.floor(w * 0.08);
  const x1 = Math.ceil(w * 0.92);
  const y0 = Math.floor(h * 0.08);
  const y1 = Math.ceil(h * 0.92);
  const step = Math.max(1, Math.floor(Math.max(w, h) / 240));

  const lum = (x: number, y: number): number => {
    const idx = (y * w + x) * 3;
    return rgb[idx] * 0.299 + rgb[idx + 1] * 0.587 + rgb[idx + 2] * 0.114;
  };

  let sum = 0;
  let sumSq = 0;
  let count = 0;
  for (let y = Math.max(1, y0); y < Math.min(h - 1, y1); y += step) {
    for (let x = Math.max(1, x0); x < Math.min(w - 1, x1); x += step) {
      const lap = 4 * lum(x, y) - lum(x - 1, y) - lum(x + 1, y) - lum(x, y - 1) - lum(x, y + 1);
      sum += lap;
      sumSq += lap * lap;
      count++;
    }
  }
  if (count < 16) return 0;
  const mean = sum / count;
  const variance = Math.max(0, sumSq / count - mean * mean);
  return Math.round(Math.min(100, Math.sqrt(variance) * 3.2));
}

export function detectPaperQuad(
  rgb: Uint8Array,
  w: number,
  h: number,
): { quad: [NormPoint, NormPoint, NormPoint, NormPoint] | null; clippedEdges: ClippedEdge[] } {
  if (w < 24 || h < 24) return { quad: null, clippedEdges: [] };
  const gw = Math.min(160, w);
  const gh = Math.max(24, Math.round((h * gw) / w));
  const gray = new Float32Array(gw * gh);
  const sat = new Float32Array(gw * gh);

  for (let gy = 0; gy < gh; gy++) {
    const sy = Math.min(h - 1, Math.floor((gy * h) / gh));
    for (let gx = 0; gx < gw; gx++) {
      const sx = Math.min(w - 1, Math.floor((gx * w) / gw));
      const idx = (sy * w + sx) * 3;
      const r = rgb[idx];
      const g = rgb[idx + 1];
      const b = rgb[idx + 2];
      gray[gy * gw + gx] = r * 0.299 + g * 0.587 + b * 0.114;
      sat[gy * gw + gx] = Math.max(r, g, b) - Math.min(r, g, b);
    }
  }

  const borderLums: number[] = [];
  for (let x = 0; x < gw; x++) {
    borderLums.push(gray[x], gray[(gh - 1) * gw + x]);
  }
  for (let y = 1; y < gh - 1; y++) {
    borderLums.push(gray[y * gw], gray[y * gw + (gw - 1)]);
  }
  borderLums.sort((a, b) => a - b);
  const borderMed = borderLums[Math.floor(borderLums.length * 0.35)] ?? 0;

  const centerLums: number[] = [];
  for (let y = Math.floor(gh * 0.3); y < Math.ceil(gh * 0.7); y++) {
    for (let x = Math.floor(gw * 0.3); x < Math.ceil(gw * 0.7); x++) {
      centerLums.push(gray[y * gw + x]);
    }
  }
  centerLums.sort((a, b) => a - b);
  const paperHigh = centerLums[Math.floor(centerLums.length * 0.75)] ?? 200;

  if (paperHigh - borderMed < 24 || paperHigh < 115) {
    return { quad: null, clippedEdges: [] };
  }

  const thr = borderMed + (paperHigh - borderMed) * 0.48;
  let minSum = Infinity;
  let maxSum = -Infinity;
  let minDiff = Infinity;
  let maxDiff = -Infinity;
  let tl: NormPoint | null = null;
  let tr: NormPoint | null = null;
  let br: NormPoint | null = null;
  let bl: NormPoint | null = null;
  let paperCount = 0;
  let touchTop = 0;
  let touchBottom = 0;
  let touchLeft = 0;
  let touchRight = 0;

  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      const i = y * gw + x;
      if (gray[i] >= thr && sat[i] <= 55) {
        paperCount++;
        if (y <= 1) touchTop++;
        if (y >= gh - 2) touchBottom++;
        if (x <= 1) touchLeft++;
        if (x >= gw - 2) touchRight++;
        const s = x + y;
        const d = x - y;
        if (s < minSum) { minSum = s; tl = { x: x / (gw - 1), y: y / (gh - 1) }; }
        if (s > maxSum) { maxSum = s; br = { x: x / (gw - 1), y: y / (gh - 1) }; }
        if (d > maxDiff) { maxDiff = d; tr = { x: x / (gw - 1), y: y / (gh - 1) }; }
        if (d < minDiff) { minDiff = d; bl = { x: x / (gw - 1), y: y / (gh - 1) }; }
      }
    }
  }

  const ratio = paperCount / (gw * gh);
  if (ratio < 0.14 || ratio > 0.96 || !tl || !tr || !br || !bl) {
    return { quad: null, clippedEdges: [] };
  }

  const clippedEdges: ClippedEdge[] = [];
  if (touchTop / gw >= 0.15) clippedEdges.push("top");
  if (touchRight / gh >= 0.15) clippedEdges.push("right");
  if (touchBottom / gw >= 0.15) clippedEdges.push("bottom");
  if (touchLeft / gh >= 0.15) clippedEdges.push("left");

  if (clippedEdges.length === 4) {
    return { quad: null, clippedEdges: [] };
  }

  const candidate: [NormPoint, NormPoint, NormPoint, NormPoint] = [tl, tr, br, bl];
  if (!isValidQuad(candidate)) return { quad: null, clippedEdges };
  return { quad: candidate, clippedEdges };
}

function perspectiveWarpRgb(
  srcRgb: Uint8Array,
  srcW: number,
  srcH: number,
  quad: readonly [NormPoint, NormPoint, NormPoint, NormPoint],
  maxLongSide: number,
): { rgb: Uint8Array; width: number; height: number } | null {
  const pxQuad: [NormPoint, NormPoint, NormPoint, NormPoint] = [
    { x: quad[0].x * (srcW - 1), y: quad[0].y * (srcH - 1) },
    { x: quad[1].x * (srcW - 1), y: quad[1].y * (srcH - 1) },
    { x: quad[2].x * (srcW - 1), y: quad[2].y * (srcH - 1) },
    { x: quad[3].x * (srcW - 1), y: quad[3].y * (srcH - 1) },
  ];
  const dist = (a: NormPoint, b: NormPoint) => Math.hypot(a.x - b.x, a.y - b.y);
  const estW = (dist(pxQuad[0], pxQuad[1]) + dist(pxQuad[3], pxQuad[2])) * 0.5;
  const estH = (dist(pxQuad[0], pxQuad[3]) + dist(pxQuad[1], pxQuad[2])) * 0.5;
  if (estW < 40 || estH < 40) return null;

  const scale = Math.min(1, maxLongSide / Math.max(estW, estH));
  const outW = Math.max(40, Math.round(estW * scale));
  const outH = Math.max(40, Math.round(estH * scale));

  const dstRect: [NormPoint, NormPoint, NormPoint, NormPoint] = [
    { x: 0, y: 0 },
    { x: outW - 1, y: 0 },
    { x: outW - 1, y: outH - 1 },
    { x: 0, y: outH - 1 },
  ];
  const H = solveHomography(dstRect, pxQuad);
  if (!H) return null;

  const out = new Uint8Array(outW * outH * 3);
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const denom = H[6] * x + H[7] * y + H[8];
      const sx = (H[0] * x + H[1] * y + H[2]) / denom;
      const sy = (H[3] * x + H[4] * y + H[5]) / denom;
      const ix = Math.max(0, Math.min(srcW - 2, Math.floor(sx)));
      const iy = Math.max(0, Math.min(srcH - 2, Math.floor(sy)));
      const fx = Math.max(0, Math.min(1, sx - ix));
      const fy = Math.max(0, Math.min(1, sy - iy));
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const i00 = (iy * srcW + ix) * 3;
      const i10 = i00 + 3;
      const i01 = i00 + srcW * 3;
      const i11 = i01 + 3;
      const oi = (y * outW + x) * 3;
      out[oi] = Math.round(srcRgb[i00] * w00 + srcRgb[i10] * w10 + srcRgb[i01] * w01 + srcRgb[i11] * w11);
      out[oi + 1] = Math.round(srcRgb[i00 + 1] * w00 + srcRgb[i10 + 1] * w10 + srcRgb[i01 + 1] * w01 + srcRgb[i11 + 1] * w11);
      out[oi + 2] = Math.round(srcRgb[i00 + 2] * w00 + srcRgb[i10 + 2] * w10 + srcRgb[i01 + 2] * w01 + srcRgb[i11 + 2] * w11);
    }
  }
  return { rgb: out, width: outW, height: outH };
}

async function enhanceDocumentLighting(
  rgb: Uint8Array,
  w: number,
  h: number,
  mode: "enhance" | "color",
): Promise<Uint8Array> {
  const sharp = requireSharp();
  const bgSmallW = Math.max(12, Math.min(64, Math.round(w / 24)));
  const bgSmallH = Math.max(12, Math.min(64, Math.round(h / 24)));
  const bgSmall = await sharp(Buffer.from(rgb.buffer, rgb.byteOffset, rgb.byteLength), {
    raw: { width: w, height: h, channels: 3 },
  })
    .resize(bgSmallW, bgSmallH, { fit: "fill" })
    .blur(2.5)
    .raw()
    .toBuffer();

  const bgFull = await sharp(bgSmall, {
    raw: { width: bgSmallW, height: bgSmallH, channels: 3 },
  })
    .resize(w, h, { fit: "fill" })
    .raw()
    .toBuffer();

  const out = new Uint8Array(rgb.length);
  const clamp = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));

  for (let i = 0; i < rgb.length; i += 3) {
    const r = rgb[i];
    const g = rgb[i + 1];
    const b = rgb[i + 2];
    const br = Math.max(45, bgFull[i]);
    const bg = Math.max(45, bgFull[i + 1]);
    const bb = Math.max(45, bgFull[i + 2]);

    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const sat = maxC - minC;
    const bgLum = Math.max(50, br * 0.299 + bg * 0.587 + bb * 0.114);

    if (mode === "color" || sat >= 36) {
      const gain = Math.min(2.0, 240 / bgLum);
      const nr = clamp(r * gain);
      const ng = clamp(g * gain);
      const nb = clamp(b * gain);
      if (mode === "enhance" && sat >= 36) {
        const avg = (nr + ng + nb) / 3;
        out[i] = clamp(avg + (nr - avg) * 1.15);
        out[i + 1] = clamp(avg + (ng - avg) * 1.15);
        out[i + 2] = clamp(avg + (nb - avg) * 1.15);
      } else {
        out[i] = nr;
        out[i + 1] = ng;
        out[i + 2] = nb;
      }
      continue;
    }

    const nr = (r / br) * 248;
    const ng = (g / bg) * 248;
    const nb = (b / bb) * 248;
    const lum = nr * 0.299 + ng * 0.587 + nb * 0.114;

    if (lum >= 212) {
      out[i] = 255;
      out[i + 1] = 255;
      out[i + 2] = 255;
    } else if (lum <= 165) {
      out[i] = clamp((nr - 14) * 0.9);
      out[i + 1] = clamp((ng - 14) * 0.9);
      out[i + 2] = clamp((nb - 14) * 0.9);
    } else {
      const t = (lum - 165) / (212 - 165);
      const boost = t * 43;
      out[i] = clamp(nr + boost);
      out[i + 1] = clamp(ng + boost);
      out[i + 2] = clamp(nb + boost);
    }
  }
  return out;
}

const EDGE_LABEL: Record<ClippedEdge, string> = {
  top: "上边缘",
  right: "右边缘",
  bottom: "下边缘",
  left: "左边缘",
};

export async function enhanceScannedPage(
  inputBuffer: Buffer,
  opts: ScanEnhanceOptions = {},
): Promise<ScanEnhanceResult> {
  const sharp = requireSharp();
  const maxLongSide = Math.max(640, Math.min(2400, opts.maxLongSide ?? MAX_LONG_SIDE_DEFAULT));
  const mode = opts.mode === "color" ? "color" : "enhance";

  const { data: rawBuf, info } = await sharp(inputBuffer, { failOn: "none" })
    .rotate()
    .resize(maxLongSide, maxLongSide, { fit: "inside", withoutEnlargement: true })
    .removeAlpha()
    .toColorspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });

  const srcRgb = new Uint8Array(rawBuf.buffer, rawBuf.byteOffset, rawBuf.byteLength);
  const srcW = info.width;
  const srcH = info.height;

  const blurScore = computeSharpnessScore(srcRgb, srcW, srcH);
  const detected = detectPaperQuad(srcRgb, srcW, srcH);

  let clippedEdges: ClippedEdge[] = [...detected.clippedEdges];
  let activeQuad: [NormPoint, NormPoint, NormPoint, NormPoint] | null = null;
  if (isValidQuad(opts.corners)) {
    activeQuad = opts.corners;
    const cornerClips = new Set<ClippedEdge>(clippedEdges);
    for (const p of opts.corners) {
      if (p.y <= 0.015) cornerClips.add("top");
      if (p.y >= 0.985) cornerClips.add("bottom");
      if (p.x <= 0.015) cornerClips.add("left");
      if (p.x >= 0.985) cornerClips.add("right");
    }
    clippedEdges = cornerClips.size < 4 ? [...cornerClips] : [];
  } else if (detected.quad) {
    activeQuad = detected.quad;
  }

  let workRgb: Uint8Array = srcRgb;
  let workW = srcW;
  let workH = srcH;
  let warped = false;

  if (activeQuad) {
    const warpRes = perspectiveWarpRgb(srcRgb, srcW, srcH, activeQuad, maxLongSide);
    if (warpRes) {
      workRgb = warpRes.rgb;
      workW = warpRes.width;
      workH = warpRes.height;
      warped = true;
    }
  }

  const enhancedRgb = await enhanceDocumentLighting(workRgb, workW, workH, mode);
  const enhancedRawBuf = Buffer.from(enhancedRgb.buffer, enhancedRgb.byteOffset, enhancedRgb.byteLength);

  const enhancedJpeg = await sharp(enhancedRawBuf, { raw: { width: workW, height: workH, channels: 3 } })
    .jpeg({ quality: 88, mozjpeg: false })
    .toBuffer();

  const previewJpeg = await sharp(enhancedRawBuf, { raw: { width: workW, height: workH, channels: 3 } })
    .resize(360, 360, { fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 72 })
    .toBuffer();

  const issues: string[] = [];
  let status: "ok" | "warn" | "retake" = "ok";
  if (blurScore < BLUR_RETAKE_THRESHOLD) {
    status = "retake";
    issues.push("画面偏糊，建议稳住重拍");
  } else if (blurScore < BLUR_WARN_THRESHOLD) {
    status = "warn";
    issues.push("清晰度一般，建议核对小字");
  }
  if (clippedEdges.length > 0) {
    status = "retake";
    issues.push(`${clippedEdges.map((e) => EDGE_LABEL[e]).join("、")}可能切角，建议抬高重拍`);
  }

  return {
    enhancedJpeg,
    previewJpeg,
    width: workW,
    height: workH,
    blurScore,
    clippedEdges,
    warped,
    status,
    issue: issues.join("；") || "清晰完整",
  };
}

export function buildPdfFromJpegs(pages: readonly { jpeg: Buffer; width: number; height: number }[]): Buffer {
  if (!pages.length) throw new Error("至少需要 1 页才能生成 PDF");

  const chunks: Buffer[] = [];
  const offsets: number[] = [0];
  let bytePos = 0;

  const pushStr = (s: string) => {
    const b = Buffer.from(s, "ascii");
    chunks.push(b);
    bytePos += b.length;
  };
  const pushBuf = (b: Buffer) => {
    chunks.push(b);
    bytePos += b.length;
  };
  const startObj = (id: number) => {
    offsets[id] = bytePos;
    pushStr(`${id} 0 obj\n`);
  };
  const endObj = () => pushStr("\nendobj\n");

  pushStr("%PDF-1.4\n%\xFF\xFF\xFF\xFF\n");

  const pageIds: number[] = [];
  for (let i = 0; i < pages.length; i++) {
    pageIds.push(3 + i * 3);
  }

  startObj(1);
  pushStr("<< /Type /Catalog /Pages 2 0 R >>");
  endObj();

  startObj(2);
  pushStr(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`);
  endObj();

  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    const pageId = 3 + i * 3;
    const contentId = pageId + 1;
    const imageId = pageId + 2;

    const w = Math.max(1, Math.round(p.width));
    const h = Math.max(1, Math.round(p.height));
    const landscape = w > h;
    const targetLong = 841.89;
    const targetShort = 595.28;
    const scale = landscape
      ? Math.min(targetLong / w, targetShort / h)
      : Math.min(targetShort / w, targetLong / h);
    const pw = (w * scale).toFixed(2);
    const ph = (h * scale).toFixed(2);

    const contentStr = `q\n${pw} 0 0 ${ph} 0 0 cm\n/Im0 Do\nQ\n`;
    const contentBuf = Buffer.from(contentStr, "ascii");

    startObj(pageId);
    pushStr(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im0 ${imageId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    endObj();

    startObj(contentId);
    pushStr(`<< /Length ${contentBuf.length} >>\nstream\n`);
    pushBuf(contentBuf);
    pushStr("endstream");
    endObj();

    startObj(imageId);
    pushStr(
      `<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>\nstream\n`,
    );
    pushBuf(p.jpeg);
    pushStr("\nendstream");
    endObj();
  }

  const totalObjs = 3 + pages.length * 3;
  const xrefPos = bytePos;
  pushStr(`xref\n0 ${totalObjs}\n`);
  pushStr("0000000000 65535 f \n");
  for (let id = 1; id < totalObjs; id++) {
    const off = String(offsets[id] ?? 0).padStart(10, "0");
    pushStr(`${off} 00000 n \n`);
  }
  pushStr(`trailer\n<< /Size ${totalObjs} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);
  return Buffer.concat(chunks);
}
