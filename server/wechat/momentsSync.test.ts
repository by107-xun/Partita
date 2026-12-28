import assert from "node:assert/strict";
import {test} from "node:test";
import fs from "node:fs";
import Database from "better-sqlite3";
import {makeMomentSourceSync,MOMENT_SOURCE_PERIOD} from "./momentsSync";
import {ensureMomentCards} from "./momentsIndex";
const now=Date.parse("2026-10-26T01:00:00Z");
function fixture(){
  const db=new Database(":memory:");db.pragma("foreign_keys=ON");
  db.exec("CREATE TABLE people(id INTEGER PRIMARY KEY,label TEXT,is_owner INTEGER);INSERT INTO people VALUES(1,'合成联系人',0),(2,'合成主人',1);CREATE TABLE identities(person_id INTEGER,kind TEXT,key TEXT);INSERT INTO identities VALUES(1,'wechat','synthetic_a');CREATE TABLE relations(a_id INTEGER,b_id INTEGER,kind TEXT,scope TEXT,count INTEGER,last_at TEXT);INSERT INTO relations VALUES(1,0,'other','',5,NULL);");
  const rows=[{tid:"9223372036854775809",user_name:"synthetic_a",content:`<SnsDataItem><TimelineObject><id>9223372036854775809</id><username>synthetic_a</username><createTime>${now/1000-60}</createTime><contentDesc>合成来源正文</contentDesc><ContentObject><mediaList><media><id>18446744073709551614</id><type>2</type><url key="123" token="synthetic-secret" enc_idx="1">https://mmsns.qpic.cn/synthetic/0</url></media></mediaList></ContentObject></TimelineObject><LocalExtraInfo><comment_user_list><user_comment><username>synthetic_self</username><content>合成评论</content><create_time>${now/1000-30}</create_time></user_comment></comment_user_list></LocalExtraInfo></SnsDataItem>`}];
  let calls=0,privacy=false,enabled=true;
  const deps={db:()=>db,enabled:()=>enabled,privacy:()=>privacy,owners:()=>new Set(["synthetic_self"]),
    snapshot:async()=>{calls++;return {account:"synthetic-account",rows,error:""};}};
  return {db,rows,deps,core:makeMomentSourceSync(deps),calls:()=>calls,privacy:(v:boolean)=>{privacy=v;},enabled:(v:boolean)=>{enabled=v;}};
}
test("来源同步：空库状态可见，查看状态不建表/调用快照",()=>{
  const f=fixture(),s=f.core.status();assert.equal(s.phase,"idle");assert.equal(s.posts,0);assert.equal(s.lastSyncedAt,null);
  assert.equal(f.calls(),0);assert.equal(f.db.prepare("SELECT 1 FROM sqlite_master WHERE name='moments_posts'").get(),undefined);f.db.close();
});
test("来源同步：真实索引/统计/互动写入，不调用图片/要点模型，不改旧卡",async()=>{
  const f=fixture();ensureMomentCards(f.db);
  f.db.prepare("INSERT INTO moments_cards VALUES(1,'old-card',99,NULL,'old-revision','old-date')").run();
  const r=await f.core.sync({manual:true,force:true,now});
  assert.equal(r.status.phase,"ready");assert.equal(r.status.running,false);assert.equal(r.status.posts,1);assert.equal(r.status.people,1);
  assert.equal(r.indexed?.parsed[0].tid,"9223372036854775809");assert.equal(f.calls(),1);
  const card=f.db.prepare("SELECT * FROM moments_cards").get() as any;
  assert.equal(card.body,"old-card");assert.equal(card.last_tid,"old-revision");assert.equal(card.made_at,"old-date");assert.equal(card.posts,1);
  assert.equal(f.db.prepare("SELECT 1 FROM sqlite_master WHERE name='moments_images'").get(),undefined);
  assert.equal((f.db.prepare("SELECT count FROM relations WHERE kind='other'").get() as any).count,5);
  assert.equal((f.db.prepare("SELECT count FROM relations WHERE kind='sns_commented_by_owner'").get() as any).count,1);
  assert.equal(JSON.stringify(f.db.prepare("SELECT * FROM moments_posts").all()).includes("synthetic-secret"),false);f.db.close();
});
test("来源同步：自动成功间隔持久化，热重启不重算/等待聊天六小时",async()=>{
  const f=fixture();await f.core.sync({now});
  const fresh=makeMomentSourceSync(f.deps);
  await fresh.sync({now:now+60000});assert.equal(f.calls(),1);
  await fresh.sync({now:now+MOMENT_SOURCE_PERIOD});assert.equal(f.calls(),2);f.db.close();
});
test("来源同步：手动强制刷新不受周期限制，未更新旧摘要",async()=>{
  const f=fixture();await f.core.sync({now});await f.core.sync({manual:true,force:true,now:now+1000});assert.equal(f.calls(),2);f.db.close();
});
test("来源同步：失败保留已有索引和成功时间，自动退避/手动可重试",async()=>{
  const f=fixture();await f.core.sync({now});f.deps.snapshot=async()=>{throw new Error("private-diagnostic-path");};
  const failed=await f.core.sync({force:true,now:now+MOMENT_SOURCE_PERIOD});
  assert.equal(failed.status.phase,"error");assert.equal(failed.status.posts,1);assert.equal(failed.status.lastSyncedAt,new Date(now).toISOString());
  assert.equal(failed.status.note.includes("private-diagnostic-path"),false);
  let n=0;f.deps.snapshot=async()=>{n++;return {account:"",rows:[],error:"合成失败提示"};};
  await f.core.sync({now:now+MOMENT_SOURCE_PERIOD+60000});assert.equal(n,0);
  await f.core.sync({force:true,manual:true,now:now+MOMENT_SOURCE_PERIOD+60000});assert.equal(n,1);f.db.close();
});
test("来源同步：自动遵守隐私，明确手动本机同步不改隐私开关",async()=>{
  const f=fixture();f.privacy(true);
  assert.equal((await f.core.sync({now})).status.phase,"blocked");assert.equal(f.calls(),0);
  const r=await f.core.sync({manual:true,force:true,now});assert.equal(r.status.phase,"ready");assert.equal(f.deps.privacy(),true);f.db.close();
});
test("来源同步：功能关闭不读源库，错误明确可见",async()=>{
  const f=fixture();f.enabled(false);const r=await f.core.sync({manual:true,force:true,now});
  assert.equal(r.status.phase,"blocked");assert.equal(f.calls(),0);f.db.close();
});
test("来源同步：等待快照时关闭功能，不写入已返回的数据",async()=>{
  const f=fixture();f.deps.snapshot=async()=>{f.enabled(false);return {account:"synthetic-account",rows:f.rows,error:""};};
  const r=await f.core.sync({manual:true,force:true,now});assert.equal(r.status.phase,"blocked");
  assert.equal(f.db.prepare("SELECT 1 FROM sqlite_master WHERE name='moments_posts'").get(),undefined);f.db.close();
});
test("来源同步：并发点击不另起快照，完成后状态恢复",async()=>{
  const f=fixture();let finish!:(r:{account:string;rows:typeof f.rows;error:string})=>void,calls=0;
  f.deps.snapshot=()=>{calls++;return new Promise(r=>{finish=r;});};
  const work=f.core.sync({now});assert.equal(f.core.status().running,true);
  const other=await f.core.sync({manual:true,force:true,now});assert.equal(other.status.running,true);assert.equal(calls,1);
  finish({account:"synthetic-account",rows:f.rows,error:""});await work;assert.equal(f.core.status().running,false);f.db.close();
});
test("来源同步：快照期间切换人物库/开启隐私，自动结果不落旧库",async()=>{
  for(const kind of ["database","privacy"]){
    const f=fixture();f.deps.snapshot=async()=>{if(kind==="database")f.deps.db=()=>null as any;else f.privacy(true);return {account:"synthetic-account",rows:f.rows,error:""};};
    const r=await f.core.sync({now});assert.equal(r.status.phase,"blocked");
    assert.equal(f.db.prepare("SELECT 1 FROM sqlite_master WHERE name='moments_posts'").get(),undefined);f.db.close();
  }
});
test("来源同步：零匹配也记录成功，不把缓存不可见说成对方没发动态",async()=>{
  const f=fixture();f.deps.snapshot=async()=>({account:"synthetic-account",rows:[],error:""});
  const r=await f.core.sync({now});assert.equal(r.status.phase,"ready");assert.equal(r.status.posts,0);
  assert.ok(r.status.lastSyncedAt);f.db.close();
});
test("入口回归：空数据也有来源入口和按钮，手动入口不走旧全文AI刷新",()=>{
  const ui=fs.readFileSync(new URL("../../src/admin/PeoplePanel.vue",import.meta.url),"utf8");
  assert.ok(ui.includes("peopleDossierTab === 'moments'") && ui.includes("朋友圈与照片"));
  assert.ok(ui.includes("syncMomentSourceIndex") && ui.includes("同步朋友圈"));
  assert.ok(ui.includes("暂未索引到 TA 的朋友圈记录"));
  assert.equal(ui.includes('v-if="peopleDetail.moments.sources" class="people-moments"'),false);
  const handlers=fs.readFileSync(new URL("../ws/momentsHandlers.ts",import.meta.url),"utf8");
  assert.ok(handlers.includes("force:true,manual:true"));assert.equal(handlers.includes("refreshMoments("),false);
  const core=fs.readFileSync(new URL("./momentsSync.ts",import.meta.url),"utf8");
  assert.equal(/from ["'].*(?:llm|vision|momentsImages)["']/.test(core),false);
});
