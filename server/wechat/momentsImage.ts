import { createHash } from "node:crypto";
import type { MomentAsset, MomentMedia } from "./momentsModel";
import { importOptionalPackage } from "../system/optionalModules";

const MASK = (1n << 64n) - 1n;
const u64 = (x: bigint) => x & MASK;
function mix(v: bigint[]): bigint[] {
  let [a,b,c,d,e,f,g,h] = v;
  a=u64(a-e); f^=h>>9n; h=u64(h+a);
  b=u64(b-f); g^=u64(a<<9n); a=u64(a+b);
  c=u64(c-g); h^=b>>23n; b=u64(b+c);
  d=u64(d-h); a^=u64(c<<15n); c=u64(c+d);
  e=u64(e-a); b^=d>>14n; d=u64(d+e);
  f=u64(f-b); c^=u64(e<<20n); e=u64(e+f);
  g=u64(g-c); d^=f>>17n; f=u64(f+g);
  h=u64(h-d); e^=u64(g<<14n); g=u64(g+h);
  return [a,b,c,d,e,f,g,h];
}

export function decodeSnsImage(bytes: Buffer, seed: string): Buffer {
  if (!/^[0-9]{1,20}$/.test(seed) || BigInt(seed) > MASK) throw new Error("invalid_media_key");
  const memory = Array<bigint>(256).fill(0n), seeds = [...memory]; seeds[0] = BigInt(seed);
  let v = Array<bigint>(8).fill(0x9e3779b97f4a7c13n);
  for (let i=0;i<4;i++) v=mix(v);
  for (const input of [seeds,memory]) for (let i=0;i<256;i+=8) {
    v=mix(v.map((x,j)=>u64(x+input[i+j])));
    for (let j=0;j<8;j++) memory[i+j]=v[j];
  }
  let a=0n,b=0n,c=0n,offset=0;
  const out=Buffer.alloc(bytes.length), stream=Buffer.alloc(2048);
  while (offset<bytes.length) {
    c=u64(c+1n); b=u64(b+c);
    for (let i=0;i<256;i++) {
      const x=memory[i];
      switch (i&3) {
        case 0: a=u64(~(a^(a<<21n))); break;
        case 1: a^=a>>5n; break;
        case 2: a^=u64(a<<12n); break;
        case 3: a^=a>>33n; break;
      }
      a=u64(a+memory[(i+128)&255]);
      const y=u64(memory[Number((x>>3n)&255n)]+a+b); memory[i]=y;
      b=u64(memory[Number((y>>11n)&255n)]+x);
      stream.writeBigUInt64BE(b,(255-i)*8);
    }
    const n=Math.min(2048,bytes.length-offset);
    for (let i=0;i<n;i++) out[offset+i]=bytes[offset+i]^stream[i];
    offset+=n;
  }
  return out;
}

export function snsImageEndpoint(asset: MomentAsset): string {
  let url: URL;
  try { url=new URL(asset.url); } catch { throw new Error("invalid_media_endpoint"); }
  if (!["http:","https:"].includes(url.protocol) || !["mmsns.qpic.cn","shmmsns.qpic.cn"].includes(url.hostname)
    || url.username || url.password || (url.port && !["80","443"].includes(url.port))) throw new Error("invalid_media_endpoint");
  for (const [name,value] of [["token",asset.token],["idx",asset.encIdx]]) {
    const vals=url.searchParams.getAll(name);
    let decoded=value;
    try { decoded=decodeURIComponent(value); } catch { throw new Error("invalid_media_endpoint"); }
    if (vals.length>1 || (vals.length && value && vals[0]!==decoded)) throw new Error("ambiguous_media_parameter");
    if (!vals.length && value) {
      const encoded=encodeURIComponent(value).replace(/%25([0-9a-f]{2})/gi,"%$1");
      url.search += (url.search ? "&" : "?")+name+"="+encoded;
    }
  }
  url.protocol="https:"; url.port=""; url.hash="";
  return url.toString();
}

export function imageRevision(media: MomentMedia): string {
  const a=media.original ?? media.thumbnail;
  let identity="";
  if (a) {
    try { const u=new URL(snsImageEndpoint(a)); u.searchParams.delete("token"); identity=u.toString(); }
    catch { identity="invalid"; }
  }
  return createHash("sha256").update(JSON.stringify([media.id,media.slot,media.type,identity,a?.key,a?.md5])).digest("hex");
}

export const MAX_SNS_IMAGE_BYTES=12*1024*1024;
export async function fetchSnsImage(asset: MomentAsset, get: typeof fetch=fetch): Promise<Buffer> {
  const url=snsImageEndpoint(asset);
  try {
    const response=await get(url,{redirect:"error",signal:AbortSignal.timeout(20_000),headers:{"Accept-Encoding":"identity","User-Agent":"Mozilla/5.0"}});
    if (!response.ok) { await response.body?.cancel(); throw new Error(`media_http_${response.status}`); }
    if (Number(response.headers.get("content-length"))>MAX_SNS_IMAGE_BYTES) { await response.body?.cancel(); throw new Error("media_too_large"); }
    if (!response.body) throw new Error("media_empty");
    const reader=response.body.getReader(), chunks: Buffer[]=[]; let size=0;
    try {
      for (;;) { const {value,done}=await reader.read(); if (done) break;
        size+=value.length; if(size>MAX_SNS_IMAGE_BYTES) throw new Error("media_too_large"); chunks.push(Buffer.from(value));
      }
    } finally { await reader.cancel().catch(()=>{}); reader.releaseLock(); }
    return Buffer.concat(chunks);
  } catch (e) {
    const code=e instanceof Error && /^(media_http_\d{3}|media_too_large|media_empty)$/.test(e.message) ? e.message : "media_network";
    throw new Error(code);
  }
}

export async function prepareSnsImage(raw: Buffer, key: string): Promise<{ thumbnail: Buffer; imageDataUrl: string; sha256: string }> {
  if (!raw.length || raw.length>MAX_SNS_IMAGE_BYTES) throw new Error("media_too_large");
  const sharpMod=await importOptionalPackage<any>("sharp","local-connectors");
  const sharp=sharpMod?.default??sharpMod;
  if(!sharp) throw new Error("media_decode");
  const convert=async (bytes: Buffer) => {
    const jpeg=await sharp(bytes,{failOn:"warning",limitInputPixels:40_000_000}).rotate()
      .resize(1600,1600,{fit:"inside",withoutEnlargement:true}).jpeg({quality:85}).toBuffer();
    const thumbnail=await sharp(jpeg).resize(512,512,{fit:"inside",withoutEnlargement:true}).jpeg({quality:75}).toBuffer();
    return {thumbnail,imageDataUrl:`data:image/jpeg;base64,${jpeg.toString("base64")}`,sha256:createHash("sha256").update(bytes).digest("hex")};
  };
  try { return await convert(raw); } catch {  }
  try { return await convert(decodeSnsImage(raw,key)); } catch { throw new Error("media_decode"); }
}
