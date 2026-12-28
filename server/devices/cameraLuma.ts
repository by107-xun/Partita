import { loadOptionalPackage } from "../system/optionalModules";

export async function estimateCameraLumaFromBuffer(buf: Buffer): Promise<number | null> {
  if (!buf || buf.length < 32) return null;
  const sharp = loadOptionalPackage<any>("sharp", "local-connectors");
  if (!sharp) return null;
  try {
    const W = 32;
    const H = 18;
    const raw = await sharp(buf)
      .resize(W, H, { fit: "fill" })
      .greyscale()
      .raw()
      .toBuffer();
    if (raw.length < W * H) return null;
    let sum = 0;
    let count = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const isBg = y < 6 || x < 8 || x >= W - 8;
        if (!isBg) continue;
        sum += raw[y * W + x]!;
        count++;
      }
    }
    if (!count) return null;
    return Math.round(sum / count);
  } catch {
    return null;
  }
}
