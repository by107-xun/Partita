import { spawn } from "node:child_process";
import path from "node:path";
import fs from "node:fs";
import { enginesDir } from "../paths";
const root=path.join(enginesDir(),"moments-opencv");
const run=(cmd:string,args:string[])=>new Promise<void>((resolve,reject)=>{
  const c=spawn(cmd,args,{windowsHide:true,stdio:"inherit"});
  c.on("error",reject);c.on("close",code=>code===0 ? resolve() : reject(new Error("检测环境安装未完成")));
});
async function main() {
  const python=path.join(root,process.platform==="win32" ? "Scripts/python.exe" : "bin/python");
  if(!fs.existsSync(python)) await run(process.env.PARTITA_SETUP_PYTHON || "python",["-m","venv",root]);
  await run(python,["-m","pip","install","--only-binary=:all:","--disable-pip-version-check","opencv-python-headless==4.12.0.88","numpy==2.2.6"]);
  await run(python,["-B","-c","import cv2; assert not cv2.CascadeClassifier(cv2.data.haarcascades+'haarcascade_frontalface_default.xml').empty(); print('本地候选检测可用；没有安装身份识别模块')"]);
}
void main().catch(e=>{console.error(e instanceof Error ? e.message : "安装失败");process.exitCode=1;});
