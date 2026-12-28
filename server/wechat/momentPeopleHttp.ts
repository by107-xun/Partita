import type http from "node:http";
import type Database from "better-sqlite3";
import type { MomentPeopleView, MomentPeopleEdit } from "../../shared/protocol";
import { allowedOrigin,isLoopback } from "../access";
import { momentLabelSource,momentLabels,momentLabelPhoto,saveMomentLabel,removeMomentLabel } from "./momentPeople";

export interface MomentPeopleHttpDeps {
  db(): Database.Database | null;
  detect(bytes:Buffer):Promise<Pick<MomentPeopleView,"candidates"|"detector">>;
}
export async function handleMomentPeople(req:http.IncomingMessage,res:http.ServerResponse,deps:MomentPeopleHttpDeps):Promise<void> {
  const reply=(status:number,body:unknown)=>{res.statusCode=status;res.setHeader("Content-Type","application/json; charset=utf-8");res.end(JSON.stringify(body));};
  res.setHeader("Cache-Control","no-store");res.setHeader("X-Content-Type-Options","nosniff");
  const url=new URL(req.url ?? "/","http://x"), db=deps.db();
  if(!db){reply(503,{error:"人物库未开启"});return;}
  if(req.method==="GET" && url.pathname==="/__moment_people_photo") {
    const crop=momentLabelPhoto(db,url.searchParams.get("id") ?? "");
    if(!crop){reply(404,{error:"标注照片已不存在"});return;}
    res.setHeader("Content-Type","image/jpeg");res.end(crop);return;
  }
  if(req.method==="GET") {
    const key=url.searchParams.get("key") ?? "",source=momentLabelSource(db,key);
    if(!source){reply(404,{error:"图片尚未缓存或已更新，请刷新动态出处"});return;}
    let detected:Pick<MomentPeopleView,"candidates"|"detector">={detector:"unavailable",candidates:[]};
    try {detected=await deps.detect(source.thumbnail);} catch {  }
    if(deps.db()!==db || momentLabelSource(db,key)?.sha256!==source.sha256){reply(409,{error:"图片或人物库已改变，请重新打开"});return;}
    const view:MomentPeopleView={imageKey:key,imageSha256:source.sha256,...detected,labels:momentLabels(db,{imageKey:key})};
    reply(200,view);return;
  }
  if(req.method!=="POST"){reply(405,{error:"不支持的操作"});return;}
  if(!isLoopback(req.socket.remoteAddress) || !allowedOrigin(req.headers.origin)){reply(403,{error:"请在本机人物页操作"});return;}
  let input:MomentPeopleEdit;
  try {
    const parts:Buffer[]=[];let size=0;
    for await(const part of req){const b=Buffer.from(part);size+=b.length;if(size>8192){reply(413,{error:"标注内容过长"});return;}parts.push(b);}
    input=JSON.parse(Buffer.concat(parts).toString("utf8"));
    if(!input || !["save","remove"].includes(input.action)) throw new Error();
  } catch {reply(400,{error:"标注格式不正确"});return;}
  if(deps.db()!==db){reply(409,{error:"人物库已改变，请重新打开"});return;}
  if(input.action==="remove") {
    if(typeof input.id!=="string" || !/^[a-f0-9-]{36}$/.test(input.id)){reply(400,{error:"标注编号不正确"});return;}
    reply(200,{removed:removeMomentLabel(db,input.id)});return;
  }
  if(typeof input.imageKey!=="string" || typeof input.imageSha256!=="string" || !Number.isSafeInteger(input.personId) || typeof input.note!=="string"){
    reply(400,{error:"请选择人物和本张图的区域"});return;
  }
  try {
    const saved=await saveMomentLabel(db,input,()=>deps.db()===db);
    reply(200,{saved});
  } catch(e) {
    reply(e instanceof Error && e.message==="source_changed" ? 409 : 400,{error:"图片、区域或人物已改变，请重新选择"});
  }
}
