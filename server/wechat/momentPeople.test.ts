import assert from "node:assert/strict";
import { test } from "node:test";
import http from "node:http";
import Database from "better-sqlite3";
import { saveMomentSources,mergeMomentSources } from "./momentsSources";
import { collectMomentImages,momentImageBytes } from "./momentsImages";
import { cropMomentRegion,validMomentRegion,saveMomentLabel,momentLabels,momentLabelPhoto,removeMomentLabel } from "./momentPeople";
import { parseFaceRectangles,detectMomentFaces } from "./momentFaceDetector";
import { handleMomentPeople } from "./momentPeopleHttp";
import type { MomentPost } from "./momentsModel";
const now=1790000000000,region={x:0,y:0,w:.5,h:1};
async function fixture() {
  const db=new Database(":memory:");db.pragma("foreign_keys=ON");
  db.exec("CREATE TABLE people(id INTEGER PRIMARY KEY,label TEXT);INSERT INTO people VALUES(1,'合成发布者'),(2,'合成被标注人'),(3,'另一个合成人');CREATE TABLE identities(person_id INTEGER,kind TEXT,key TEXT);");
  const sharp=(await import("sharp")).default;
  const red=await sharp({create:{width:50,height:100,channels:3,background:"#f00000"}}).png().toBuffer();
  const image=await sharp({create:{width:100,height:100,channels:3,background:"#0000f0"}}).composite([{input:red,left:0,top:0}]).jpeg().toBuffer();
  const post:MomentPost={tid:"9223372036854775809",user:"a",at:now-1000,text:"合成正文",place:"",media:1,likes:[],comments:[],
    mediaItems:[{id:"18446744073709551614",slot:1,type:"2",thumbnail:null,original:{url:"https://mmsns.qpic.cn/synthetic/0",key:"123",token:"synthetic-secret",encIdx:"1",md5:""}}]};
  saveMomentSources(db,"account",[post],new Map([["a",1]]),now);
  await collectMomentImages(db,"account",[post],{active:()=>true,fetch:async()=>Buffer.alloc(1),prepare:async()=>({thumbnail:image,imageDataUrl:"",sha256:"content-sha"}),see:async()=>({summary:"合成色块",text:"",sensitive:false,via:"local"})},now);
  const key=(db.prepare("SELECT image_key FROM moments_images").get() as {image_key:string}).image_key;
  return {db,key,image,save:(personId=2,box:unknown=region)=>saveMomentLabel(db,{imageKey:key,imageSha256:"content-sha",personId,region:box,note:"人工确认的合成备注"})};
}
test("人工照片：区域数值和边界严格校验，不接受NaN/字符串/越界",()=>{
  for(const v of [null,{}, {x:"0",y:0,w:.5,h:.5},{x:NaN,y:0,w:.5,h:.5},{x:-.1,y:0,w:.5,h:.5},{x:.9,y:0,w:.2,h:.5},{x:0,y:0,w:0,h:.5}])assert.equal(validMomentRegion(v),null);
  assert.deepEqual(validMomentRegion({x:0,y:0,w:1,h:1}),{x:0,y:0,w:1,h:1});
});
test("人工照片：真实像素裁图不是整张缩小，不输出特征向量",async()=>{
  const f=await fixture(),crop=await cropMomentRegion(f.image,region),sharp=(await import("sharp")).default;
  const {data,info}=await sharp(crop).raw().toBuffer({resolveWithObject:true});
  assert.equal(info.width,50);assert.equal(info.height,100);assert.ok(data[0]>200 && data[2]<20);f.db.close();
});
test("人工照片：只按明确人物标注，不默认给发布者，来源ID精确",async()=>{
  const f=await fixture(),r=await f.save();
  assert.equal(r.personId,2);assert.equal(r.postId,"9223372036854775809");assert.equal(r.slot,1);
  assert.equal(momentLabels(f.db,{personId:1}).length,0);assert.equal(momentLabels(f.db,{personId:2}).length,1);
  const raw=JSON.stringify(f.db.prepare("SELECT * FROM moments_person_labels").all());
  assert.equal(raw.includes("synthetic-secret"),false);assert.equal(raw.includes("embedding"),false);assert.ok(momentLabelPhoto(f.db,r.id));f.db.close();
});
test("人工照片：拒绝无人物/无图/非法区域；读取空库不建表",async()=>{
  const f=await fixture();await assert.rejects(f.save(99),/invalid_label/);await assert.rejects(f.save(0),/invalid_label/);
  await assert.rejects(f.save(2,{x:0,y:0,w:2,h:1}),/invalid_label/);
  assert.deepEqual(momentLabels(f.db,{personId:2}),[]);assert.equal(f.db.prepare("SELECT 1 FROM sqlite_master WHERE name='moments_person_labels'").get(),undefined);
  await assert.rejects(saveMomentLabel(f.db,{imageKey:"../secret",imageSha256:"content-sha",personId:2,region,note:""}),/invalid_label/);f.db.close();
});
test("人工照片：重复保存幂等，同图可明确标注两个人",async()=>{
  const f=await fixture(),a=await f.save(),b=await f.save();assert.equal(a.id,b.id);
  await f.save(3,{x:.5,y:0,w:.5,h:1});assert.equal(momentLabels(f.db,{imageKey:f.key}).length,2);f.db.close();
});
test("人工照片：源图缓存淘汰后人工标注仍在，但不会贴给新图",async()=>{
  const f=await fixture(),r=await f.save();f.db.prepare("DELETE FROM moments_images").run();
  assert.equal(momentImageBytes(f.db,f.key),null);assert.ok(momentLabelPhoto(f.db,r.id));
  assert.equal(momentLabels(f.db,{imageKey:"b".repeat(64)}).length,0);f.db.close();
});
test("人工照片：合并重挂、删人级联、撤回精确目标",async()=>{
  const f=await fixture(),a=await f.save(),b=await f.save(3);
  mergeMomentSources(f.db,3,2);assert.equal(momentLabels(f.db,{personId:3}).length,2);
  f.db.prepare("DELETE FROM people WHERE id=2").run();assert.ok(momentLabelPhoto(f.db,a.id));
  assert.equal(removeMomentLabel(f.db,a.id),true);assert.equal(momentLabelPhoto(f.db,a.id),null);assert.ok(momentLabelPhoto(f.db,b.id));
  f.db.prepare("DELETE FROM people WHERE id=3").run();assert.equal(momentLabelPhoto(f.db,b.id),null);f.db.close();
});
test("人工照片：裁图期间删除人物或换图，不保存迟到结果",async()=>{
  for(const change of ["delete","replace","wipe"]){
    const f=await fixture();
    await assert.rejects(saveMomentLabel(f.db,{imageKey:f.key,imageSha256:"content-sha",personId:2,region,note:""},()=>{
      if(change==="delete")f.db.prepare("DELETE FROM people WHERE id=2").run();
      if(change==="replace")f.db.prepare("UPDATE moments_images SET sha256='new'").run();
      return change!=="wipe";
    }),/source_changed/);
    assert.deepEqual(momentLabels(f.db,{personId:2}),[]);f.db.close();
  }
});
test("人工照片：页面旧内容哈希不允许标注到已替换图上",async()=>{
  const f=await fixture();f.db.prepare("UPDATE moments_images SET sha256='new'").run();
  await assert.rejects(f.save(),/source_changed/);assert.deepEqual(momentLabels(f.db,{personId:2}),[]);f.db.close();
});
test("候选矩形：仅接收合法框，限制数量；没有身份推测字段",()=>{
  const r=parseFaceRectangles(JSON.stringify({detector:"ready",candidates:[region,{x:2,y:0,w:1,h:1}],identity:"假的",embedding:[1,2]}));
  assert.deepEqual(r,{detector:"ready",candidates:[region]});
  assert.equal(parseFaceRectangles("bad").detector,"unavailable");
  assert.equal(parseFaceRectangles(JSON.stringify({detector:"ready",candidates:Array(40).fill(region)})).candidates.length,30);
});
test("候选检测：缺环境诚实降级，不安装依赖或发网络请求",async()=>{
  const before=process.env.PARTITA_OPENCV_PYTHON;process.env.PARTITA_OPENCV_PYTHON="Z:/nonexistent-synthetic/python.exe";
  try{assert.deepEqual(await detectMomentFaces(Buffer.alloc(1)),{detector:"unavailable",candidates:[]});}
  finally{if(before===undefined)delete process.env.PARTITA_OPENCV_PYTHON;else process.env.PARTITA_OPENCV_PYTHON=before;}
});
test("人工照片HTTP：候选、手动确认、JPEG、撤回和坏请求全链路",async()=>{
  const f=await fixture();let calls=0;
  const server=http.createServer((req,res)=>{void handleMomentPeople(req,res,{db:()=>f.db,detect:async()=>{calls++;return {detector:"ready",candidates:[region]};}});});
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const base=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
  const edit=(body:unknown,headers:Record<string,string>={})=>fetch(base+"/__moment_people",{method:"POST",headers:{"Content-Type":"application/json",...headers},body:JSON.stringify(body)});
  try {
    const get=await fetch(base+"/__moment_people?key="+f.key),v=await get.json();assert.equal(v.labels.length,0);assert.equal(v.candidates.length,1);
    const saved=await edit({action:"save",imageKey:f.key,imageSha256:v.imageSha256,personId:2,region,note:"合成备注"}),j=await saved.json();assert.equal(saved.status,200);
    const photo=await fetch(base+"/__moment_people_photo?id="+j.saved.id);assert.equal(photo.headers.get("content-type"),"image/jpeg");assert.equal(photo.headers.get("cache-control"),"no-store");
    assert.ok((await photo.arrayBuffer()).byteLength>100);
    assert.equal((await edit({action:"save",imageKey:f.key,imageSha256:v.imageSha256,personId:2,region,note:""},{Origin:"https://outside.invalid"})).status,403);
    assert.equal((await edit(null)).status,400);assert.equal((await edit({action:"save",imageKey:f.key,imageSha256:v.imageSha256,personId:2,region,note:"x".repeat(9000)})).status,413);
    assert.equal((await fetch(base+"/__moment_people?key=bad")).status,404);
    assert.equal((await edit({action:"remove",id:j.saved.id})).status,200);
    assert.equal((await fetch(base+"/__moment_people_photo?id="+j.saved.id)).status,404);assert.equal(calls,1);
  } finally {await new Promise<void>(resolve=>server.close(()=>resolve()));f.db.close();}
});
