import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { decodeSnsImage,fetchSnsImage,snsImageEndpoint,imageRevision,prepareSnsImage,MAX_SNS_IMAGE_BYTES } from "./momentsImage";
import type { MomentAsset, MomentMedia } from "./momentsModel";
const asset=(patch: Partial<MomentAsset>={}):MomentAsset=>({url:"http://mmsns.qpic.cn/synthetic/0",key:"123",token:"tok%2Bvalue",encIdx:"1",md5:"",...patch});
const media=(a=asset()):MomentMedia=>({id:"9223372036854775809",slot:1,type:"2",original:a,thumbnail:null});
test("SNS ISAAC64：独立参考向量，跨块和末尾不足8字节",()=>{
  const got=decodeSnsImage(Buffer.alloc(4097),"123");
  assert.equal(createHash("sha256").update(got).digest("hex"),"c114038e566730d7fbb0cb400b9eabe25acf41c3024795798cdce81e47bfb7e6");
  assert.equal(decodeSnsImage(got,"123").equals(Buffer.alloc(4097)),true);
});
test("SNS ISAAC64：64位精确种子，拒绝符号/越界/非数字",()=>{
  for(const key of ["-1","1.0","18446744073709551616","secret"]) assert.throws(()=>decodeSnsImage(Buffer.alloc(1),key),/invalid_media_key/);
  assert.notDeepEqual(decodeSnsImage(Buffer.alloc(16),"18446744073709551615"),decodeSnsImage(Buffer.alloc(16),"18446744073709551614"));
});
test("SNS节点：保留路径和同节点百分号参数，升级HTTPS",()=>{
  const u=new URL(snsImageEndpoint(asset()));
  assert.equal(u.protocol,"https:"); assert.equal(u.pathname,"/synthetic/0");
  assert.equal(u.searchParams.get("token"),"tok+value");assert.equal(u.searchParams.get("idx"),"1");
});
test("SNS节点：重复/冲突参数拒绝；已有一致参数不重复追加",()=>{
  for(const url of ["https://mmsns.qpic.cn/a?idx=2","https://mmsns.qpic.cn/a?token=a&token=a"]) assert.throws(()=>snsImageEndpoint(asset({url})),/ambiguous_media_parameter/);
  assert.equal(new URL(snsImageEndpoint(asset({url:"https://mmsns.qpic.cn/a?token=tok%2Bvalue&idx=1"}))).searchParams.getAll("idx").length,1);
});
test("SNS节点：非白名单主机/认证/端口拒绝，异常不含私有地址",()=>{
  for(const url of ["file:///secret","https://mmsns.qpic.cn.evil.test/secret","https://x@mmsns.qpic.cn/a","http://mmsns.qpic.cn:8080/a","invalid"]) assert.throws(()=>snsImageEndpoint(asset({url})),/^Error: invalid_media_endpoint$/);
});
test("SNS修订：令牌更新复用，资源/idx/密钥变更不复用",()=>{
  const base=imageRevision(media());
  assert.equal(imageRevision(media(asset({token:"new"}))),base);
  for(const patch of [{url:"https://mmsns.qpic.cn/other/0"},{encIdx:"2"},{key:"124"}]) assert.notEqual(imageRevision(media(asset(patch))),base);
});
test("SNS网络：不跟重定向；关闭正文；不泄漏底层URL",async()=>{
  let opts: RequestInit|undefined;
  const ok=(async(_u: unknown,o: RequestInit)=>{opts=o;return new Response(Buffer.from("abc"));}) as typeof fetch;
  assert.equal((await fetchSnsImage(asset(),ok)).toString(),"abc"); assert.equal(opts?.redirect,"error");
  await assert.rejects(fetchSnsImage(asset(),(async()=>{throw new Error("https://secret?token=private");}) as typeof fetch),/^Error: media_network$/);
});
test("SNS网络：HTTP状态和长度上限，不把200当解码成功",async()=>{
  await assert.rejects(fetchSnsImage(asset(),(async()=>new Response("",{status:403})) as typeof fetch),/media_http_403/);
  await assert.rejects(fetchSnsImage(asset(),(async()=>new Response("a",{headers:{"content-length":String(MAX_SNS_IMAGE_BYTES+1)}})) as typeof fetch),/media_too_large/);
  await assert.rejects(fetchSnsImage(asset(),(async()=>new Response(Buffer.alloc(MAX_SNS_IMAGE_BYTES+1))) as typeof fetch),/media_too_large/);
  await assert.rejects(prepareSnsImage(Buffer.from("not an image"),"123"),/media_decode/);
});
test("SNS解码：合成完整JPEG/加密JPEG得到同一内容；支持尾部附加字节",async()=>{
  const sharp=(await import("sharp")).default;
  const jpeg=await sharp({create:{width:32,height:24,channels:3,background:"#ff8800"}}).jpeg().toBuffer();
  const raw=Buffer.concat([jpeg,Buffer.alloc(24,4)]);
  const plain=await prepareSnsImage(raw,"");
  const cipher=await prepareSnsImage(decodeSnsImage(raw,"123"),"123");
  assert.equal(cipher.sha256,plain.sha256);assert.equal(cipher.thumbnail.equals(plain.thumbnail),true);
  assert.match(cipher.imageDataUrl,/^data:image\/jpeg;base64,/);
});
