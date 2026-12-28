import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { enginesDir,resPath } from "../paths";
import type { MomentPeopleView } from "../../shared/protocol";
import { validMomentRegion } from "./momentPeople";
type Result=Pick<MomentPeopleView,"candidates"|"detector">;
const unavailable=():Result=>({detector:"unavailable",candidates:[]});
export function momentDetectorPython(): string {
  return process.env.PARTITA_OPENCV_PYTHON || path.join(enginesDir(),"moments-opencv",process.platform==="win32" ? "Scripts/python.exe" : "bin/python");
}
export function parseFaceRectangles(raw: string): Result {
  try {
    const r=JSON.parse(raw);
    if(r.detector!=="ready" || !Array.isArray(r.candidates)) return unavailable();
    return {detector:"ready",candidates:r.candidates.slice(0,30).flatMap((v:unknown)=>{const box=validMomentRegion(v);return box ? [box] : [];})};
  } catch { return unavailable(); }
}
let busy=false;
export async function detectMomentFaces(bytes: Buffer): Promise<Result> {
  const python=momentDetectorPython();
  if(busy || !fs.existsSync(python) || bytes.length>256*1024) return unavailable();
  busy=true;
  try {
    return await new Promise<Result>(resolve=>{
      const child=spawn(python,["-B",resPath("wechat","detectMomentFaces.py")],{windowsHide:true,env:{...process.env,PYTHONDONTWRITEBYTECODE:"1",PYTHONIOENCODING:"utf-8"}});
      let out="", settled=false;
      const end=(r:Result)=>{if(settled)return;settled=true;clearTimeout(timer);resolve(r);};
      const timer=setTimeout(()=>{child.kill();end(unavailable());},12_000);
      child.stdout.setEncoding("utf8");child.stdout.on("data",(v:string)=>{out+=v;if(out.length>16000){child.kill();end(unavailable());}});
      child.stderr.resume();child.stdin.on("error",()=>{});child.stdin.end(bytes);
      child.on("error",()=>end(unavailable()));child.on("close",()=>end(parseFaceRectangles(out)));
    });
  } finally {busy=false;}
}
