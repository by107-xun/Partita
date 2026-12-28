export function cropTransparentCanvasToPngDataUrl(
  src: HTMLCanvasElement | null,
  maxSide = 900,
): string | null {
  if (!src || src.width < 16 || src.height < 16) return null;
  try {
    const sw = src.width;
    const sh = src.height;
    const probe = document.createElement("canvas");
    probe.width = sw;
    probe.height = sh;
    const pctx = probe.getContext("2d", { willReadFrequently: true });
    if (!pctx) return null;
    pctx.drawImage(src, 0, 0);
    const data = pctx.getImageData(0, 0, sw, sh).data;

    let minX = sw;
    let minY = sh;
    let maxX = -1;
    let maxY = -1;
    let opaqueCount = 0;
    const step = sw * sh > 600_000 ? 2 : 1;

    for (let y = 0; y < sh; y += step) {
      for (let x = 0; x < sw; x += step) {
        const a = data[(y * sw + x) * 4 + 3];
        if (a > 18) {
          opaqueCount++;
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
    }

    const sampledTotal = Math.max(1, Math.ceil(sw / step) * Math.ceil(sh / step));
    if (maxX <= minX || maxY <= minY || opaqueCount / sampledTotal < 0.012) return null;

    const bw = maxX - minX + 1;
    const bh = maxY - minY + 1;
    const padX = Math.round(bw * 0.04);
    const padY = Math.round(bh * 0.04);
    const sx = Math.max(0, minX - padX);
    const sy = Math.max(0, minY - padY);
    const ex = Math.min(sw, maxX + padX + 1);
    const ey = Math.min(sh, maxY + padY + 1);
    const cw = Math.max(1, ex - sx);
    const ch = Math.max(1, ey - sy);

    const scale = Math.min(1, maxSide / Math.max(cw, ch));
    const out = document.createElement("canvas");
    out.width = Math.max(1, Math.round(cw * scale));
    out.height = Math.max(1, Math.round(ch * scale));
    const octx = out.getContext("2d");
    if (!octx) return null;
    octx.clearRect(0, 0, out.width, out.height);
    octx.drawImage(probe, sx, sy, cw, ch, 0, 0, out.width, out.height);
    const webpUrl = out.toDataURL("image/webp", 0.90);
    if (webpUrl.startsWith("data:image/webp;base64,")) return webpUrl;
    const url = out.toDataURL("image/png");
    return url.startsWith("data:image/png;base64,") ? url : null;
  } catch {
    return null;
  }
}
