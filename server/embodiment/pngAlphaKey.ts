import zlib from "node:zlib";

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crcBuf]);
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

interface DecodedPng {
  width: number;
  height: number;
  rgba: Uint8Array;
}

function decodeStandardPng(buf: Buffer): DecodedPng | null {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) return null;
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idats: Buffer[] = [];

  while (offset + 12 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.toString("ascii", offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > buf.length) return null;
    if (type === "IHDR") {
      width = buf.readUInt32BE(dataStart);
      height = buf.readUInt32BE(dataStart + 4);
      bitDepth = buf[dataStart + 8];
      colorType = buf[dataStart + 9];
      interlace = buf[dataStart + 12];
    } else if (type === "IDAT") {
      idats.push(buf.subarray(dataStart, dataEnd));
    } else if (type === "IEND") {
      break;
    }
    offset = dataEnd + 4;
  }

  if (!width || !height || width > 2048 || height > 2048) return null;
  if (bitDepth !== 8 || interlace !== 0 || (colorType !== 2 && colorType !== 6)) return null;
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;

  let raw: Buffer;
  try {
    raw = zlib.inflateSync(Buffer.concat(idats));
  } catch {
    return null;
  }
  if (raw.length < height * (stride + 1)) return null;

  const recon = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const srcOff = y * (stride + 1) + 1;
    const dstOff = y * stride;
    for (let x = 0; x < stride; x++) {
      const byte = raw[srcOff + x];
      const left = x >= bpp ? recon[dstOff + x - bpp] : 0;
      const up = y > 0 ? recon[dstOff - stride + x] : 0;
      const upLeft = y > 0 && x >= bpp ? recon[dstOff - stride + x - bpp] : 0;
      let val = byte;
      if (filter === 1) val = (byte + left) & 0xff;
      else if (filter === 2) val = (byte + up) & 0xff;
      else if (filter === 3) val = (byte + ((left + up) >>> 1)) & 0xff;
      else if (filter === 4) val = (byte + paeth(left, up, upLeft)) & 0xff;
      recon[dstOff + x] = val;
    }
  }

  const rgba = new Uint8Array(width * height * 4);
  if (bpp === 4) {
    rgba.set(recon);
  } else {
    for (let i = 0, j = 0; i < recon.length; i += 3, j += 4) {
      rgba[j] = recon[i];
      rgba[j + 1] = recon[i + 1];
      rgba[j + 2] = recon[i + 2];
      rgba[j + 3] = 255;
    }
  }
  return { width, height, rgba };
}

function encodeRgbaPng(width: number, height: number, rgba: Uint8Array): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const compressed = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    PNG_SIG,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", compressed),
    makeChunk("IEND", Buffer.alloc(0)),
  ]);
}

function colorDist(r1: number, g1: number, b1: number, r2: number, g2: number, b2: number): number {
  return Math.max(Math.abs(r1 - r2), Math.abs(g1 - g2), Math.abs(b1 - b2));
}

export function stripSolidBackgroundPng(buf: Buffer): Buffer {
  const img = decodeStandardPng(buf);
  if (!img) return buf;
  const { width, height, rgba } = img;
  if (width < 16 || height < 16) return buf;

  let borderTotal = 0;
  let borderTrans = 0;
  const checkAlpha = (x: number, y: number) => {
    borderTotal++;
    if (rgba[(y * width + x) * 4 + 3] < 24) borderTrans++;
  };
  for (let x = 0; x < width; x++) { checkAlpha(x, 0); checkAlpha(x, height - 1); }
  for (let y = 1; y < height - 1; y++) { checkAlpha(0, y); checkAlpha(width - 1, y); }
  if (borderTrans / Math.max(1, borderTotal) >= 0.12) return buf;

  const corners: Array<[number, number]> = [
    [0, 0],
    [width - 1, 0],
    [0, height - 1],
    [width - 1, height - 1],
  ];
  const samples = corners.map(([x, y]) => {
    const o = (y * width + x) * 4;
    return [rgba[o], rgba[o + 1], rgba[o + 2]] as [number, number, number];
  });
  let bg: [number, number, number] | null = null;
  for (const s of samples) {
    const matchCount = samples.filter((o) => colorDist(s[0], s[1], s[2], o[0], o[1], o[2]) <= 16).length;
    if (matchCount >= 3) { bg = s; break; }
  }
  if (!bg) return buf;

  const [br, bgG, bb] = bg;
  const HARD_TOL = 24;
  const SOFT_TOL = 46;
  const total = width * height;
  const visited = new Uint8Array(total);
  const removed = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const tryPush = (idx: number) => {
    if (visited[idx]) return;
    const o = idx * 4;
    if (colorDist(rgba[o], rgba[o + 1], rgba[o + 2], br, bgG, bb) <= HARD_TOL) {
      visited[idx] = 1;
      removed[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < width; x++) { tryPush(x); tryPush((height - 1) * width + x); }
  for (let y = 1; y < height - 1; y++) { tryPush(y * width); tryPush(y * width + (width - 1)); }

  while (head < tail) {
    const cur = queue[head++];
    const x = cur % width;
    const y = (cur - x) / width;
    if (x > 0) tryPush(cur - 1);
    if (x + 1 < width) tryPush(cur + 1);
    if (y > 0) tryPush(cur - width);
    if (y + 1 < height) tryPush(cur + width);
  }

  const ratio = tail / total;
  if (ratio < 0.03 || ratio > 0.92) return buf;

  for (let i = 0; i < total; i++) {
    if (removed[i]) {
      rgba[i * 4 + 3] = 0;
    }
  }

  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = y * width + x;
      if (removed[idx]) continue;
      if (!removed[idx - 1] && !removed[idx + 1] && !removed[idx - width] && !removed[idx + width]) continue;
      const o = idx * 4;
      const dist = colorDist(rgba[o], rgba[o + 1], rgba[o + 2], br, bgG, bb);
      if (dist <= SOFT_TOL) {
        const t = Math.max(0, Math.min(1, (dist - HARD_TOL) / (SOFT_TOL - HARD_TOL)));
        rgba[o + 3] = Math.round(rgba[o + 3] * t * 0.85);
      }
    }
  }

  return encodeRgbaPng(width, height, rgba);
}
