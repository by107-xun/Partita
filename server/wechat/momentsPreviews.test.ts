import assert from "node:assert/strict";
import {test} from "node:test";
import fs from "node:fs";
import Database from "better-sqlite3";
import {parsePost,type MomentPost} from "./momentsModel";
import {saveMomentSources,sourceView,mergeMomentSources} from "./momentsSources";
import {cacheMomentPreviews,collectMomentImages,imagesOfPost,type MomentImageDeps} from "./momentsImages";
import {makeMomentPreviewLoader} from "./momentsPreviews";
import {momentLabelSource} from "./momentPeople";
const now=1790000000000,tid="9223372036854775809";
function fixture(){
  const db=new Database(":memory:");db.pragma("foreign_keys=ON");
  db.exec("CREATE TABLE people(id INTEGER PRIMARY KEY,label TEXT);INSERT INTO people VALUES(1,'样例甲'),(2,'样例乙');CREATE TABLE identities(person_id INTEGER,kind TEXT,key TEXT);");
  const content=`<SnsDataItem><TimelineObject><id>${tid}</id><username>synthetic</username><createTime>${now/1000}</createTime><contentDesc>合成预览测试</contentDesc><ContentObject><type>1</type><mediaList><media><id>7</id><type>2</type><url key="123" token="synthetic-token" enc_idx="1">https://mmsns.qpic.cn/synthetic/0</url></media></mediaList></ContentObject></TimelineObject></SnsDataItem>`;
  const row={tid:"-9223372036854775807",user_name:"synthetic",content};
  const post=parsePost(row.tid,row.user_name,content)!;assert.ok(post);
  const save=()=>saveMomentSources(db,"account",[post],new Map([["synthetic",1]]),now);save();
  let gets=0,looks=0;
  const deps:MomentImageDeps={active:()=>true,fetch:async()=>{gets++;return Buffer.from("raw");},
    prepare:async()=>({thumbnail:Buffer.from("preview-jpeg"),imageDataUrl:"data:image/jpeg;base64,AA==",sha256:"synthetic-sha"}),
    see:async()=>{looks++;return {summary:"合成图形",text:"样例",sensitive:false,via:"local"};}};
  const preview=()=>cacheMomentPreviews(db,"account",post,deps);
  const analyze=()=>collectMomentImages(db,"account",[post],deps,now);
  const loaderDeps={db:()=>db as Database.Database|null,enabled:()=>true,fetch:(a:Parameters<typeof deps.fetch>[0])=>deps.fetch(a),prepare:(b:Buffer,k:string)=>deps.prepare(b,k),snapshot:async()=>({account:"account",rows:[row],error:""})};
  return {db,row,post,save,deps,preview,analyze,loaderDeps,load:makeMomentPreviewLoader(loaderDeps),calls:()=>({gets,looks})};
}
test("手动预览：只下载解码，立即可展示/标注，不调用模型且不消耗分析次数",async()=>{
  const f=fixture();assert.deepEqual(await f.preview(),{attempted:1,cached:1,failed:0,skipped:0});
  assert.deepEqual(f.calls(),{gets:1,looks:0});const row=imagesOfPost(f.db,"account",tid)[0];
  assert.equal(row.state,"previewed");assert.equal(row.attempts,0);assert.equal(row.summary,"");
  const v=sourceView(f.db,1)!;assert.equal(v.coverage.cachedImages,1);assert.equal(v.coverage.analyzedImages,0);
  assert.equal(v.timeline[0].media[0].state,"previewed");assert.ok(momentLabelSource(f.db,row.image_key));
  assert.equal(JSON.stringify(row).includes("synthetic-token"),false);f.db.close();
});
test("手动预览：重复点击使用缓存，不重新下载也不调用模型",async()=>{
  const f=fixture();await f.preview();assert.equal((await f.preview()).cached,1);assert.deepEqual(f.calls(),{gets:1,looks:0});f.db.close();
});
test("手动预览后自动分析：直接复用预览，分析失败重试仍不下载",async()=>{
  const f=fixture();await f.preview();let looks=0;
  f.deps.see=async data=>{looks++;assert.ok(data.endsWith(Buffer.from("preview-jpeg").toString("base64")));throw new Error("offline");};
  await f.analyze();await collectMomentImages(f.db,"account",[f.post],f.deps,now+6*3600000);
  assert.equal(f.calls().gets,1);assert.equal(looks,2);assert.ok(imagesOfPost(f.db,"account",tid)[0].thumbnail);f.db.close();
});
test("手动预览：不会覆盖已有AI观察或人工标注所需的内容哈希",async()=>{
  const f=fixture();await f.analyze();const before=imagesOfPost(f.db,"account",tid)[0];await f.preview();
  assert.deepEqual(imagesOfPost(f.db,"account",tid)[0],before);assert.deepEqual(f.calls(),{gets:1,looks:1});f.db.close();
});
test("手动预览：网络失败可明确重试，错误脱敏，不触发AI",async()=>{
  const f=fixture();const fetch=f.deps.fetch;f.deps.fetch=async()=>{throw new Error("secret endpoint synthetic-token");};
  assert.equal((await f.preview()).failed,1);assert.equal(imagesOfPost(f.db,"account",tid)[0].error,"media_network");
  f.deps.fetch=fetch;assert.equal((await f.preview()).cached,1);assert.equal(f.calls().looks,0);f.db.close();
});
test("手动预览：超大/解码失败不假报可用；失败不影响同帖其他图片",async()=>{
  const f=fixture();f.post.mediaItems!.push({...f.post.mediaItems![0],slot:2,id:"8"});f.save();let n=0;
  const prepare=f.deps.prepare;f.deps.prepare=async(...args)=>++n===1 ? {thumbnail:Buffer.alloc(256*1024+1),imageDataUrl:"",sha256:""} : prepare(...args);
  const r=await f.preview();assert.equal(r.failed,1);assert.equal(r.cached,1);
  assert.equal(imagesOfPost(f.db,"account",tid)[0].error,"media_too_large");assert.equal(f.calls().looks,0);f.db.close();
});
test("手动预览：旧动态可主动加载，视频不冒充图片，每次最多12张",async()=>{
  const f=fixture();f.post.at=now-90*86400000;
  const media=f.post.mediaItems![0];f.post.mediaItems=[{...media,type:"6",slot:1},...Array.from({length:20},(_,i)=>({...media,slot:i+2,id:String(i+10)}))];f.save();
  assert.equal((await f.preview()).attempted,12);assert.equal(f.calls().looks,0);f.db.close();
});
test("手动预览：等待期间关闭功能/删除/换图不写迟到预览",async()=>{
  for(const kind of ["stop","delete","edit"]){
    const f=fixture();let active=true;f.deps.active=()=>active;
    const prepare=f.deps.prepare;f.deps.prepare=async(...args)=>{if(kind==="stop")active=false;else if(kind==="delete")f.db.prepare("DELETE FROM people WHERE id=1").run();else {f.post.mediaItems![0].original!.encIdx="2";f.save();}return prepare(...args);};
    await f.preview();assert.equal(imagesOfPost(f.db,"account",tid).length,0);f.db.close();
  }
});
test("手动与自动并发：同库串行，预览不重新下载且不会覆盖分析",async()=>{
  for(const order of ["preview-first","analysis-first"]){
    const f=fixture();await Promise.all(order==="preview-first" ? [f.preview(),f.analyze()] : [f.analyze(),f.preview()]);
    assert.deepEqual(f.calls(),{gets:1,looks:1});assert.equal(imagesOfPost(f.db,"account",tid)[0].state,"analyzed");f.db.close();
  }
});
test("手动预览：仍遵守缓存600张上限，已有预览可复用",async()=>{
  const f=fixture();await f.preview();const first=imagesOfPost(f.db,"account",tid)[0];
  const put=f.db.prepare("INSERT INTO moments_images SELECT account,post_id,?,media_id,revision,?,sha256,thumbnail,summary,ocr,state,via,error,attempts,retry_at FROM moments_images WHERE image_key=?");
  for(let i=2;i<=600;i++)put.run(i,i.toString(16).padStart(64,"0"),first.image_key);
  const older:MomentPost={...f.post,tid:"2",at:now-1000};saveMomentSources(f.db,"account",[older],new Map([["synthetic",1]]),now);
  assert.equal((await cacheMomentPreviews(f.db,"account",older,f.deps)).skipped,1);assert.equal(f.calls().gets,1);f.db.close();
});
test("预览入口：64位负数存储匹配无符号出处，保留原AI卡",async()=>{
  const f=fixture();f.db.exec("CREATE TABLE moments_cards(person_id INTEGER,body TEXT);INSERT INTO moments_cards VALUES(1,'旧合成卡');");
  const r=await f.load(1,`account:${tid}`);assert.equal(r.phase,"ready");assert.equal(r.cached,1);
  assert.equal((f.db.prepare("SELECT body FROM moments_cards").get() as {body:string}).body,"旧合成卡");assert.equal(f.calls().looks,0);f.db.close();
});
test("预览入口：无效ID/不存在来源/其他人物不能触发快照或网络",async()=>{
  const f=fixture();let snapshots=0;f.loaderDeps.snapshot=async()=>{snapshots++;return {account:"account",rows:[f.row],error:""};};
  for(const [pid,key] of [[0,`account:${tid}`],[2,`account:${tid}`],[1,"wrong:1"],[1,"x".repeat(513)]] as const)assert.equal((await f.load(pid,key)).phase,"error");
  assert.equal(snapshots,0);assert.equal(f.calls().gets,0);f.db.close();
});
test("预览入口：账号不符/帖子不在快照/解密失败不猜图",async()=>{
  for(const kind of ["account","missing","snapshot"]){
    const f=fixture();f.loaderDeps.snapshot=async()=>({account:kind==="account" ? "different" : "account",rows:kind==="missing" ? [] : [f.row],error:kind==="snapshot" ? "快照暂不可用" : ""});
    assert.equal((await f.load(1,`account:${tid}`)).phase,"error");assert.equal(f.calls().gets,0);f.db.close();
  }
});
test("预览入口：快照期间换库/停用/人物合并，不写错归属",async()=>{
  for(const kind of ["db","off","merge"]){
    const f=fixture();f.loaderDeps.snapshot=async()=>{
      if(kind==="db")f.loaderDeps.db=()=>null;else if(kind==="off")f.loaderDeps.enabled=()=>false;else mergeMomentSources(f.db,2,1);
      return {account:"account",rows:[f.row],error:""};};
    assert.equal((await f.load(1,`account:${tid}`)).phase,"error");assert.equal(f.calls().gets,0);f.db.close();
  }
});
test("预览入口：同一人物/动态并发请求复用同一工作",async()=>{
  const f=fixture();let snapshots=0,finish!:()=>void;
  f.loaderDeps.snapshot=async()=>{snapshots++;await new Promise<void>(r=>finish=r);return {account:"account",rows:[f.row],error:""};};
  const a=f.load(1,`account:${tid}`),b=f.load(1,`account:${tid}`);assert.equal(a,b);finish();await Promise.all([a,b]);assert.equal(snapshots,1);assert.equal(f.calls().gets,1);f.db.close();
});
test("预览入口：静态契约单独路由、按钮和断线恢复，不接模型/全量刷新",()=>{
  const core=fs.readFileSync(new URL("./momentsPreviews.ts",import.meta.url),"utf8");
  assert.equal(/(?:llm|vision|refreshMoments|dchat)/.test(core),false);
  const ui=fs.readFileSync(new URL("../../src/admin/PeoplePanel.vue",import.meta.url),"utf8");
  assert.ok(ui.includes("加载图片预览"));assert.ok(ui.includes("不调用AI"));assert.ok(ui.includes("连接中断，重连后可再加载"));
  assert.match(ui,/r\.personId,\s*r\.sourceKey/);assert.match(ui,/peopleOpen\.value\s*===\s*r\.personId/);
});
