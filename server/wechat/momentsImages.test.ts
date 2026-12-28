import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";
import { saveMomentSources, sourceView, mergeMomentSources } from "./momentsSources";
import { collectMomentImages, imagesOfPost, momentImageBytes, type MomentImageDeps } from "./momentsImages";
import type { MomentPost } from "./momentsModel";
import http from "node:http";
import { serveMomentImage } from "./momentsImageHttp";
const now=1790000000000;
function fixture() {
  const db=new Database(":memory:");db.pragma("foreign_keys=ON");
  db.exec("CREATE TABLE people(id INTEGER PRIMARY KEY,label TEXT);INSERT INTO people VALUES(1,'合成A'),(2,'合成B');CREATE TABLE identities(person_id INTEGER,kind TEXT,key TEXT);");
  const post: MomentPost={tid:"9223372036854775809",user:"a",at:now-1000,text:"",place:"",media:1,likes:[],comments:[],
    mediaItems:[{id:"18446744073709551614",slot:1,type:"2",original:{url:"https://mmsns.qpic.cn/synthetic/0",key:"123",token:"private-token",encIdx:"1",md5:""},thumbnail:null}]};
  const save=()=>saveMomentSources(db,"account",[post],new Map([["a",1]]),now);
  save();
  let gets=0,looks=0;
  const deps: MomentImageDeps={active:()=>true,fetch:async()=>{gets++;return Buffer.from("raw");},
    prepare:async()=>({thumbnail:Buffer.from("jpeg"),imageDataUrl:"data:image/jpeg;base64,AA==",sha256:"payload-hash"}),
    see:async()=>{looks++;return {summary:"合成橙色图案",text:"样例",sensitive:false,via:"local"};}};
  const run=()=>collectMomentImages(db,"account",[post],deps,now);
  return {db,post,save,deps,run,calls:()=>({gets,looks})};
}
test("朋友圈图片：精确帖子/槽位存图及摘要，二次不重排模型，公开结果无鉴权",async()=>{
  const f=fixture();assert.deepEqual(await f.run(),{attempted:1,analyzed:1});await f.run();
  assert.deepEqual(f.calls(),{gets:1,looks:1});
  const v=sourceView(f.db,1)!;assert.equal(v.coverage.analyzedImages,1);
  assert.equal(v.timeline[0].media[0].summary,"合成橙色图案");
  assert.equal(momentImageBytes(f.db,v.timeline[0].media[0].imageKey!)?.toString(),"jpeg");
  assert.equal(JSON.stringify(v).includes("private-token"),false);
  assert.equal(JSON.stringify(f.db.prepare("SELECT * FROM moments_images").all()).includes("private-token"),false); f.db.close();
});
test("朋友圈图片：token续期不失效，同槽换资源马上清旧图",async()=>{
  const f=fixture();await f.run();f.post.mediaItems![0].original!.token="renewed";f.save();await f.run();
  assert.equal(f.calls().looks,1);
  const key=sourceView(f.db,1)!.timeline[0].media[0].imageKey!;
  f.post.mediaItems![0].original!.encIdx="2";f.save();
  assert.equal(momentImageBytes(f.db,key),null);assert.equal(sourceView(f.db,1)!.coverage.analyzedImages,0);
  await f.run();assert.equal(f.calls().looks,2);f.db.close();
});
test("朋友圈图片：删媒体、删人级联；合并保留来源图片",async()=>{
  const f=fixture();await f.run();mergeMomentSources(f.db,2,1);
  assert.equal(sourceView(f.db,2)!.coverage.analyzedImages,1);
  f.db.prepare("DELETE FROM people WHERE id=2").run();
  assert.equal(imagesOfPost(f.db,"account",f.post.tid).length,0);f.db.close();
  const g=fixture();await g.run();g.post.mediaItems=[];g.save();
  assert.equal(imagesOfPost(g.db,"account",g.post.tid).length,0);g.db.close();
});
test("朋友圈图片：账号不混用，不取视频/过期历史/未来帖",async()=>{
  const f=fixture();
  assert.equal((await collectMomentImages(f.db,"another",[f.post],f.deps,now)).attempted,0);
  f.post.mediaItems![0].type="6";f.save();await f.run();assert.equal(f.calls().gets,0);
  f.post.mediaItems![0].type="2";f.post.at=now-31*86400000;f.save();await f.run();
  f.post.at=now+1000;f.save();await f.run();assert.equal(f.calls().gets,0);f.db.close();
});
test("朋友圈图片：失败与正文分开，六小时退避，最多三次，不存原始错误",async()=>{
  const f=fixture();f.deps.fetch=async()=>{throw new Error("private-token stack");};
  await f.run();assert.equal((await f.run()).attempted,0);
  for(const n of [1,2,3]) await collectMomentImages(f.db,"account",[f.post],f.deps,now+n*6*3600000);
  const r=imagesOfPost(f.db,"account",f.post.tid)[0];
  assert.equal(r.attempts,3);assert.equal(r.error,"media_network");assert.equal(r.state,"failed");
  assert.equal(sourceView(f.db,1)!.coverage.sourcePosts,1);f.db.close();
});
test("朋友圈图片：看图失败仍有预览，但不计已分析",async()=>{
  const f=fixture();f.deps.see=async()=>{throw new Error("offline");};await f.run();
  const v=sourceView(f.db,1)!;assert.equal(v.coverage.analyzedImages,0);assert.ok(v.timeline[0].media[0].imageKey);
  assert.equal(v.timeline[0].media[0].summary,"");f.db.close();
});
test("朋友圈图片：空理解不标成功，避免假覆盖",async()=>{
  const f=fixture();f.deps.see=async()=>({summary:"",text:"",sensitive:false,via:"local"});await f.run();
  assert.equal(imagesOfPost(f.db,"account",f.post.tid)[0].error,"media_empty_analysis");f.db.close();
});
test("朋友圈图片：异步期间隐私打开、人物删除、同槽改图均不写迟到结果",async()=>{
  for(const kind of ["privacy","delete","edit"]) {
    const f=fixture();let active=true;f.deps.active=()=>active;
    f.deps.see=async()=>{if(kind==="privacy") active=false;else if(kind==="delete") f.db.prepare("DELETE FROM people WHERE id=1").run();else {f.post.mediaItems![0].original!.encIdx="2";f.save();}
      return {summary:"不应写入",text:"",sensitive:false,via:"local"};};
    await f.run();assert.equal(imagesOfPost(f.db,"account",f.post.tid).length,0);f.db.close();
  }
});
test("朋友圈图片：停用后不碰网络/模型，非法图片键不读",async()=>{
  const f=fixture();f.deps.active=()=>false;await f.run();
  assert.deepEqual(f.calls(),{gets:0,looks:0});assert.equal(momentImageBytes(f.db,"../../secret"),null);f.db.close();
});
test("朋友圈图片：一轮硬上限12，不无限倒灌",async()=>{
  const f=fixture(), m=f.post.mediaItems![0];
  f.post.mediaItems=Array.from({length:20},(_,i)=>({...m,slot:i+1,id:String(i+1)}));f.save();
  assert.equal((await f.run()).attempted,12);assert.equal(f.calls().looks,12);
  await f.run();assert.equal(f.calls().looks,20);f.db.close();
});
test("朋友圈图片：已缓存预览HTTP只读，无路径参数、无微信网络/模型调用",async()=>{
  const f=fixture();await f.run();
  const key=sourceView(f.db,1)!.timeline[0].media[0].imageKey!;
  const server=http.createServer((req,res)=>serveMomentImage(f.db,req,res));
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  try {
    const port=(server.address() as {port:number}).port;
    const r=await fetch(`http://127.0.0.1:${port}/__moment_image?key=${key}`);
    assert.equal(r.status,200);assert.equal(r.headers.get("cache-control"),"no-store");
    assert.equal(r.headers.get("content-type"),"image/jpeg");assert.equal(await r.text(),"jpeg");
    assert.equal((await fetch(`http://127.0.0.1:${port}/__moment_image?key=../../private`)).status,404);
    f.db.prepare("DELETE FROM people WHERE id=1").run();
    assert.equal((await fetch(`http://127.0.0.1:${port}/__moment_image?key=${key}`)).status,404);
    assert.deepEqual(f.calls(),{gets:1,looks:1});
  } finally { await new Promise<void>(resolve=>server.close(()=>resolve()));f.db.close(); }
});
test("朋友圈图片：600张上限优先新动态，不永久堵塞也不来回取旧图",async()=>{
  const f=fixture();await f.run();
  const first=imagesOfPost(f.db,"account",f.post.tid)[0];
  const put=f.db.prepare("INSERT INTO moments_images SELECT account,post_id,?,media_id,revision,?,sha256,thumbnail,summary,ocr,state,via,error,attempts,retry_at FROM moments_images WHERE image_key=?");
  f.db.transaction(()=>{for(let n=2;n<=600;n++)put.run(n,n.toString(16).padStart(64,"0"),first.image_key);})();
  const oldPost=structuredClone(f.post);
  f.post.tid="9223372036854775810";f.post.at=now;f.save();await f.run();
  assert.equal((f.db.prepare("SELECT count(*) n FROM moments_images").get() as {n:number}).n,600);
  assert.equal(momentImageBytes(f.db,first.image_key),null);
  assert.equal((await collectMomentImages(f.db,"account",[oldPost],f.deps,now)).attempted,0);
  assert.equal(f.calls().looks,2);f.db.close();
});
