import type Database from "better-sqlite3";
import {parsePost,canonicalMomentId} from "./momentsModel";
import {cacheMomentPreviews,type MomentImageDeps} from "./momentsImages";
import type {MomentSnapshotRow} from "./momentsIndex";
import type {MomentPreviewStatus} from "../../shared/protocol";
interface PreviewDeps extends Pick<MomentImageDeps,"fetch"|"prepare">{
  db():Database.Database|null;
  enabled():boolean;
  snapshot():Promise<{account:string;rows:MomentSnapshotRow[];error:string}>;
}
export function makeMomentPreviewLoader(deps:PreviewDeps){
  const jobs=new Map<string,Promise<MomentPreviewStatus>>();
  return function load(personId:number,sourceKey:string):Promise<MomentPreviewStatus>{
    const key=JSON.stringify([personId,sourceKey]);
    const existing=jobs.get(key);if(existing)return existing;
    const work=(async():Promise<MomentPreviewStatus>=>{
      const base={personId,sourceKey,attempted:0,cached:0,failed:0,skipped:0};
      const stopped=(note:string):MomentPreviewStatus=>({...base,phase:"error",note});
      if(!Number.isSafeInteger(personId) || personId<=0 || typeof sourceKey!=="string" || sourceKey.length>512)return stopped("动态来源无效，请重新打开人物详情");
      const db=deps.db();if(!db || !deps.enabled())return stopped("朋友圈来源未开启");
      if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='moments_posts'").get())return stopped("请先同步朋友圈来源");
      const get=()=>db.prepare("SELECT account,post_id,person_id FROM moments_posts WHERE person_id=? AND account || ':' || post_id=?").get(personId,sourceKey) as {account:string;post_id:string;person_id:number}|undefined;
      const source=get();if(!source)return stopped("这条来源已改变或不属于当前人物，请刷新详情");
      const active=()=>deps.db()===db && deps.enabled() && !!get();
      try{
        const snapshot=await deps.snapshot();
        if(!active())return stopped("人物或来源已改变，本次未继续加载");
        if(snapshot.error)return stopped(snapshot.error);
        if(snapshot.account!==source.account)return stopped("当前微信账号与这条来源不一致，请先同步来源");
        const row=snapshot.rows.find(r=>canonicalMomentId(r.tid)===source.post_id);
        const post=row && parsePost(row.tid,row.user_name,row.content);
        if(!post)return stopped("当前微信缓存中找不到这条动态；已保留原有来源");
        const result=await cacheMomentPreviews(db,source.account,post,{active,fetch:deps.fetch,prepare:deps.prepare});
        if(!active())return stopped("人物或来源已改变，本次未继续加载");
        return {...base,...result,phase:result.failed || result.skipped ? "partial" : "ready",
          note:`可用预览 ${result.cached} 张${result.failed ? `，${result.failed} 张暂未取到，可重试` : ""}${result.skipped ? "；部分来源已改变或缓存已满，请刷新来源后重试" : ""}；未调用AI，可直接查看和标注`};
      }catch{return stopped("图片预览未加载完成；已有预览保留，可重试");}
    })();
    jobs.set(key,work);void work.finally(()=>{if(jobs.get(key)===work)jobs.delete(key);}).catch(()=>{});return work;
  };
}
