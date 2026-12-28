import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import type { MomentPersonLabel, MomentRegion } from "../../shared/protocol";
import { importOptionalPackage } from "../system/optionalModules";

const hasTable=(db: Database.Database) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='moments_person_labels'").get();
export function ensureMomentLabels(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS moments_person_labels(
    id TEXT PRIMARY KEY, person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    account TEXT NOT NULL,post_id TEXT NOT NULL,slot INTEGER NOT NULL,image_key TEXT NOT NULL,image_sha256 TEXT NOT NULL,
    region TEXT NOT NULL,crop BLOB NOT NULL,post_at INTEGER NOT NULL,note TEXT NOT NULL,confirmed_at TEXT NOT NULL
  ); CREATE INDEX IF NOT EXISTS idx_moment_labels_person ON moments_person_labels(person_id);
  CREATE INDEX IF NOT EXISTS idx_moment_labels_image ON moments_person_labels(image_key);`);
}
export function validMomentRegion(input: unknown): MomentRegion | null {
  if (!input || typeof input!=="object") return null;
  const r=input as MomentRegion;
  if (![r.x,r.y,r.w,r.h].every(n=>typeof n==="number" && Number.isFinite(n))
    || r.x<0 || r.y<0 || r.w<0.02 || r.h<0.02 || r.x+r.w>1.000001 || r.y+r.h>1.000001) return null;
  return {x:r.x,y:r.y,w:r.w,h:r.h};
}
export async function cropMomentRegion(bytes: Buffer,region: MomentRegion): Promise<Buffer> {
  const r=validMomentRegion(region);if(!r) throw new Error("bad_region");
  const sharpMod=await importOptionalPackage<any>("sharp","local-connectors");
  const sharp=sharpMod?.default??sharpMod;
  if(!sharp) throw new Error("sharp_missing");
  const {data,info}=await sharp(bytes,{failOn:"warning",limitInputPixels:40_000_000}).rotate().raw().toBuffer({resolveWithObject:true});
  const left=Math.min(info.width-1,Math.floor(r.x*info.width)), top=Math.min(info.height-1,Math.floor(r.y*info.height));
  const width=Math.min(info.width-left,Math.max(1,Math.round(r.w*info.width)));
  const height=Math.min(info.height-top,Math.max(1,Math.round(r.h*info.height)));
  return sharp(data,{raw:info}).extract({left,top,width,height}).resize(512,512,{fit:"inside",withoutEnlargement:true}).jpeg({quality:85}).toBuffer();
}
type ImageSource={account:string;post_id:string;slot:number;image_key:string;thumbnail:Buffer;at:number;sha256:string};
export function momentLabelSource(db: Database.Database,key: string): ImageSource | null {
  if (!/^[a-f0-9]{64}$/.test(key) || !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='moments_images'").get()) return null;
  return db.prepare("SELECT m.account,m.post_id,m.slot,m.image_key,m.thumbnail,m.sha256,p.at FROM moments_images m JOIN moments_posts p USING(account,post_id) WHERE m.image_key=? AND m.thumbnail IS NOT NULL").get(key) as ImageSource|undefined ?? null;
}
const personExists=(db: Database.Database,id: number)=>Number.isSafeInteger(id) && id>0 && !!db.prepare("SELECT id FROM people WHERE id=?").get(id);
export async function saveMomentLabel(db: Database.Database,input:{imageKey:string;imageSha256:string;personId:number;region:unknown;note:string},active:()=>boolean=()=>true): Promise<MomentPersonLabel> {
  const region=validMomentRegion(input.region), source=momentLabelSource(db,input.imageKey);
  if(!region || !source || !personExists(db,input.personId)) throw new Error("invalid_label");
  if(input.imageSha256!==source.sha256) throw new Error("source_changed");
  const crop=await cropMomentRegion(source.thumbnail,region);
  if(!active()) throw new Error("source_changed");
  const fresh=momentLabelSource(db,input.imageKey);
  if(!fresh || fresh.sha256!==source.sha256 || !personExists(db,input.personId)) throw new Error("source_changed");
  ensureMomentLabels(db);
  const box=JSON.stringify(region);
  const prev=db.prepare("SELECT id FROM moments_person_labels WHERE image_key=? AND person_id=? AND region=?").get(input.imageKey,input.personId,box) as {id:string}|undefined;
  const id=prev?.id ?? randomUUID(), now=new Date().toISOString(),note=input.note.trim().slice(0,200);
  db.prepare(`INSERT INTO moments_person_labels(id,person_id,account,post_id,slot,image_key,image_sha256,region,crop,post_at,note,confirmed_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET note=excluded.note,confirmed_at=excluded.confirmed_at`)
    .run(id,input.personId,source.account,source.post_id,source.slot,input.imageKey,source.sha256,box,crop,source.at,note,now);
  return momentLabels(db,{imageKey:input.imageKey}).find(r=>r.id===id)!;
}
export function momentLabels(db: Database.Database,filter:{personId?:number;imageKey?:string}): MomentPersonLabel[] {
  if(!hasTable(db)) return [];
  const field=filter.personId!==undefined ? "l.person_id" : "l.image_key", value=filter.personId ?? filter.imageKey;
  if(value===undefined) return [];
  const rows=db.prepare(`SELECT l.id,l.person_id,p.label,l.image_key,l.image_sha256,l.region,l.post_id,l.slot,l.post_at,l.note,l.confirmed_at
    FROM moments_person_labels l JOIN people p ON p.id=l.person_id WHERE ${field}=? ORDER BY l.confirmed_at DESC LIMIT 100`).all(value) as
    {id:string;person_id:number;label:string;image_key:string;image_sha256:string;region:string;post_id:string;slot:number;post_at:number;note:string;confirmed_at:string}[];
  return rows.map(r=>({id:r.id,personId:r.person_id,label:r.label,imageKey:r.image_key,imageSha256:r.image_sha256,region:JSON.parse(r.region) as MomentRegion,
    postId:r.post_id,slot:r.slot,postAt:new Date(r.post_at).toISOString(),note:r.note,confirmedAt:r.confirmed_at}));
}
export function momentLabelPhoto(db: Database.Database,id: string): Buffer | null {
  if(!/^[a-f0-9-]{36}$/.test(id) || !hasTable(db)) return null;
  return (db.prepare("SELECT crop FROM moments_person_labels WHERE id=?").get(id) as {crop:Buffer}|undefined)?.crop ?? null;
}
export function removeMomentLabel(db: Database.Database,id: string): boolean {
  return hasTable(db) && db.prepare("DELETE FROM moments_person_labels WHERE id=?").run(id).changes>0;
}
export function mergeMomentLabels(db: Database.Database,keep: number,drop: number): void {
  if(hasTable(db)) db.prepare("UPDATE moments_person_labels SET person_id=? WHERE person_id=?").run(keep,drop);
}
