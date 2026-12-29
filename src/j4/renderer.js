import * as T from 'three';
import {makeHead} from './rig/model.js';
import {makeSway} from './rig/motion.js';
import {makeGestures} from './rig/gestureLayers.js';
import {makeSleeveBlend} from './rig/sleeveBlend.js';
import {drawing,activePose,exposure} from './rig/poseCut.js';
import {poseRig,bindRig} from './rig/skeleton.js';
import {restingArms,bindReach,reachUniforms} from './rig/reach.js';
import {study,fringeFlex,flutter,swing,leftHair,rightHair,silverEnds,tuck,torso,cloth} from './rig/material.js';
import {makeCompanion} from './companion.js';
import art from './art/J4.png';
import paint from './art/J4-Volume15-paint.png';
import scarf from './art/J4-scarf28.png';
import glasses from './art/J4-glasses29.png';
import warm from './art/J4-warm29.png';
import ear from './art/J4-ear31.png';
import cuff from './art/J4-cuff31.png';

export const fallback=art;
export function loadArt(){
 return Promise.all([art,paint,scarf,glasses,warm,ear,cuff].map(async url=>{
  const img=new Image();img.src=url;await img.decode();return img;
 }));
}

export function createStage(canvas,[img,atlas,...layers]){
 const renderer=new T.WebGLRenderer({canvas,antialias:true,alpha:true,preserveDrawingBuffer:true});
 const scene=new T.Scene(),camera=new T.OrthographicCamera(-1,1,1,-1,1,1400);
 const sway=makeSway(flutter,swing,leftHair,rightHair,silverEnds,fringeFlex);
 const companion=makeCompanion();
 const blend=makeSleeveBlend(renderer,scene);
 function dispose(release=true){
  const textures=new Set();
  scene.traverse(obj=>{
   if(!obj.isMesh)return;
   obj.geometry.dispose();
   for(const material of [].concat(obj.material)){
    for(const u of Object.values(material.uniforms??{}))if(u.value?.isTexture)textures.add(u.value);
    material.dispose();
   }
  });
  for(const texture of textures)texture.dispose();
  scene.clear();blend.dispose();renderer.dispose();if(release)renderer.forceContextLoss();
 }
 let head,change;
 try{
  head=makeHead(scene,img,atlas);
  change=makeGestures(scene,layers,study);
 }catch(error){dispose();throw error}
 sway.reset();
 function view(w,h,dpr,x,y,units){
  const width=Math.round(w*dpr),height=Math.round(h*dpr);
  if(width!==canvas.width||height!==canvas.height)renderer.setSize(width,height,false);
  camera.position.set(x,y,600);
  camera.left=-w*units/2;camera.right=-camera.left;
  camera.top=h*units/2;camera.bottom=-camera.top;camera.updateProjectionMatrix();
 }
 function render(dt,input){
  const {values:p,trace,phase,gesture}=companion.advance(dt,input,sway);
  const [x,y,lid,mouth,gaze,form,smile,brow,follow,,shrug,breath,up,soft]=p;
  head.animate(lid,mouth,gaze,form,smile,brow,up,soft,p[25],p[26],p[27]);
  tuck.value=Math.min(1,Math.max(0,-y/18))*(1.6+mouth*5.9);
  const frame=drawing(p),rig=poseRig(frame,trace);
  const arms=restingArms(rig);
  bindReach(arms);head.moveHands(arms);
  reachUniforms.brushHair.value=frame[23]*frame[22];
  const slot=activePose(frame),amount=slot===-1?0:exposure(frame[slot]);
  bindRig(rig);
  torso.value.set(rig.yaw,rig.roll,breath);
  cloth.value.set(rig.pitch,shrug*7.5,(trace.arm*.69+trace.lag*8)*follow);
  head.orient(-y*Math.PI/180,x*Math.PI/180,rig.neckRoll,'YXZ');
  const neutral={...rig.landmarks};
  blend(camera,amount,slot,raised=>{
   rig.landmarks={...neutral};bindReach(arms);change(rig,frame,raised);
  });
  return {phase,gesture,blending:amount>0&&amount<1};
 }
 return {view,render,dispose,playAction:companion.playAction};
}
