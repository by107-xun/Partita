import type Database from "better-sqlite3";
import {parsePost,interactionTallies,mergeTallies,noticeTallies,type MomentNotice,type MomentPost} from "./momentsModel";
import {ensureMomentSources,saveMomentSources} from "./momentsSources";

export interface MomentSnapshotRow {tid:string;user_name:string;content:string}
export interface IndexedMoments {parsed:MomentPost[];byPerson:Map<number,MomentPost[]>;tallies:number}
export function ensureMomentCards(db:Database.Database):void {
  db.exec("CREATE TABLE IF NOT EXISTS moments_cards (person_id INTEGER PRIMARY KEY REFERENCES people(id) ON DELETE CASCADE, body TEXT NOT NULL DEFAULT '', posts INTEGER NOT NULL DEFAULT 0, last_post_at TEXT, last_tid TEXT NOT NULL DEFAULT '', made_at TEXT)");
}
export function indexMomentSnapshot(db:Database.Database,account:string,rows:readonly MomentSnapshotRow[],owners:ReadonlySet<string>,now:number,notices:readonly MomentNotice[]=[]):IndexedMoments {
  const idOf=new Map((db.prepare("SELECT i.key,i.person_id FROM identities i JOIN people p ON p.id=i.person_id WHERE i.kind='wechat' AND p.is_owner=0").all() as {key:string;person_id:number}[]).map(r=>[r.key,r.person_id]));
  const parsed:MomentPost[]=[],byPerson=new Map<number,MomentPost[]>();
  for(const row of rows){
    const pid=idOf.get(row.user_name),ownerPost=owners.has(row.user_name);
    if(!pid && !ownerPost)continue;
    const post=parsePost(row.tid,row.user_name,row.content);
    if(!post || post.at<now-365*86400000)continue;
    parsed.push(post);
    if(pid && !ownerPost){if(!byPerson.has(pid))byPerson.set(pid,[]);byPerson.get(pid)!.push(post);}
  }
  const counted=new Set(parsed.filter(p=>owners.has(p.user)).map(p=>p.tid));
  const tally=mergeTallies(interactionTallies(parsed,idOf,owners),noticeTallies(notices.filter(n=>n.at>=now-365*86400000),idOf,owners,counted)),sourceIdentity=new Map(idOf);
  const owner=db.prepare("SELECT id FROM people WHERE is_owner=1 LIMIT 1").get() as {id:number}|undefined;
  if(owner)for(const wxid of owners)sourceIdentity.set(wxid,owner.id);
  db.transaction(()=>{
    ensureMomentCards(db);ensureMomentSources(db);
    saveMomentSources(db,account,parsed,sourceIdentity,now);
    db.prepare("DELETE FROM relations WHERE kind LIKE 'sns_%'").run();
    const rel=db.prepare("INSERT INTO relations(a_id,b_id,kind,scope,count,last_at) VALUES(?,0,?,'',?,?)");
    for(const r of tally)rel.run(r.personId,r.kind,r.count,r.lastAt ? new Date(r.lastAt).toISOString() : null);
    const stats=db.prepare("INSERT INTO moments_cards(person_id,posts,last_post_at,last_tid) VALUES(?,?,?,'') ON CONFLICT(person_id) DO UPDATE SET posts=excluded.posts,last_post_at=excluded.last_post_at");
    for(const [pid,posts] of byPerson)stats.run(pid,posts.length,new Date(Math.max(...posts.map(p=>p.at))).toISOString());
  })();
  return {parsed,byPerson,tallies:tally.length};
}
