import type Database from "better-sqlite3";
import type {MomentSourcesStatus} from "../../shared/protocol";
import {indexMomentSnapshot,type IndexedMoments,type MomentSnapshotRow} from "./momentsIndex";
import type {MomentNotice} from "./momentsModel";

export const MOMENT_SOURCE_PERIOD=6*3600000;
interface SyncDeps {
  db():Database.Database|null;
  enabled():boolean;
  privacy():boolean;
  owners():ReadonlySet<string>;
  snapshot():Promise<{account:string;rows:MomentSnapshotRow[];error:string;notices?:MomentNotice[]}>;
}
export interface MomentSyncResult {status:MomentSourcesStatus;indexed?:IndexedMoments;account?:string}
export function makeMomentSourceSync(deps:SyncDeps){
  let running=false,transient="";
  const exists=(db:Database.Database,table:string)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
  function status():MomentSourcesStatus {
    const db=deps.db();
    const saved=db && exists(db,"moments_source_sync") ? db.prepare("SELECT synced_at,error,attempted_at FROM moments_source_sync WHERE id=1").get() as {synced_at:string|null;error:string;attempted_at:number}|undefined : undefined;
    const counts=db && exists(db,"moments_posts") ? db.prepare("SELECT count(*) posts,count(DISTINCT person_id) people FROM moments_posts").get() as {posts:number;people:number} : {posts:0,people:0};
    return {phase:running ? "syncing" : transient ? "blocked" : saved?.error ? "error" : saved?.synced_at ? "ready" : "idle",
      running,lastSyncedAt:saved?.synced_at ?? null,...counts,
      note:running ? "正在同步朋友圈来源；不调用模型" : transient || saved?.error || (saved?.synced_at ? "来源已同步；不代表全部图片已下载或理解" : "尚未同步朋友圈来源，可点击同步")};
  }
  function record(db:Database.Database,now:number,error:string){
    db.exec("CREATE TABLE IF NOT EXISTS moments_source_sync(id INTEGER PRIMARY KEY CHECK(id=1),synced_at TEXT,error TEXT NOT NULL,attempted_at INTEGER NOT NULL)");
    db.prepare("INSERT INTO moments_source_sync VALUES(1,?,?,?) ON CONFLICT(id) DO UPDATE SET synced_at=CASE WHEN excluded.error='' THEN excluded.synced_at ELSE moments_source_sync.synced_at END,error=excluded.error,attempted_at=excluded.attempted_at")
      .run(error ? null : new Date(now).toISOString(),error,now);
  }
  async function sync(options:{force?:boolean;manual?:boolean;now?:number}={}):Promise<MomentSyncResult>{
    if(running)return {status:status()};
    transient="";
    const now=options.now ?? Date.now(),db=deps.db();
    if(!deps.enabled() || (!options.manual && deps.privacy()) || !db){
      transient=!deps.enabled() ? "朋友圈同步未开启" : !db ? "人物库未开启" : "隐私模式暂停自动同步；手动同步只读取本机来源";
      return {status:status()};
    }
    const before=status();
    const last=exists(db,"moments_source_sync") ? db.prepare("SELECT attempted_at,error FROM moments_source_sync WHERE id=1").get() as {attempted_at:number;error:string}|undefined : undefined;
    if(!options.force && ((before.lastSyncedAt && now-Date.parse(before.lastSyncedAt)<MOMENT_SOURCE_PERIOD)
      || (last?.error && now-last.attempted_at<5*60000)))return {status:before};
    running=true;
    try{
      const snapshot=await deps.snapshot();
      if(deps.db()!==db){transient="人物库已改变，本轮未写入";return {status:status()};}
      if(!deps.enabled()){transient="朋友圈同步已关闭，本轮未写入";return {status:status()};}
      if(!options.manual && deps.privacy()){transient="隐私模式已打开，本轮未写入";return {status:status()};}
      if(snapshot.error || !snapshot.account){record(db,now,snapshot.error || "快照不可用，保留已有来源");return {status:status()};}
      const indexed=indexMomentSnapshot(db,snapshot.account,snapshot.rows,deps.owners(),now,snapshot.notices ?? []);
      record(db,now,"");
      return {status:status(),indexed,account:snapshot.account};
    }catch{
      if(deps.db()===db)record(db,now,"来源同步未完成，保留已有记录；可稍后重试");
      else transient="人物库已改变，本轮未写入";
      return {status:status()};
    }finally{running=false;}
  }
  return {status,async sync(options?:Parameters<typeof sync>[0]):Promise<MomentSyncResult>{
    const result=await sync(options);return {...result,status:status()};
  }};
}
