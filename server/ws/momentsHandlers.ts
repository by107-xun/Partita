import type { WebSocket } from "ws";
import { momentSourcesStatus,syncMomentSources,loadMomentPreviews } from "../wechat/moments";
import type {LoadMomentPreviewsMsg} from "../../shared/protocol";
import { broadcast,send } from "./hub";
export async function onGetMomentSources(socket:WebSocket):Promise<void>{
  send(socket,{type:"moment_sources_status",payload:momentSourcesStatus()});
}
export async function onSyncMomentSources(socket:WebSocket):Promise<void>{
  const work=syncMomentSources({force:true,manual:true});
  send(socket,{type:"moment_sources_status",payload:momentSourcesStatus()});
  try {const result=await work;broadcast({type:"moment_sources_status",payload:result.status});}
  catch {send(socket,{type:"moment_sources_status",payload:{...momentSourcesStatus(),phase:"error",running:false,note:"来源同步未完成，可稍后重试"}});}
}
export async function onLoadMomentPreviews(socket:WebSocket,msg:LoadMomentPreviewsMsg):Promise<void>{
  const p=msg.payload;
  if(!p || !Number.isSafeInteger(p.personId) || p.personId<=0 || typeof p.sourceKey!=="string" || p.sourceKey.length>512)return;
  send(socket,{type:"moment_preview_status",payload:{...p,phase:"loading",attempted:0,cached:0,failed:0,skipped:0,note:"正在加载本条图片预览；不调用AI"}});
  const result=await loadMomentPreviews(p.personId,p.sourceKey);
  send(socket,{type:"moment_preview_status",payload:result});
}
