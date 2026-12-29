import {listenStudy} from './expressionTracks.js';
export {listenStudy};
// Rest space is the J4 drawing, in pixels about (504,205), positive Y up.
// Column-major bind transforms keep all shells in a shared rest space.
const rad=Math.PI/180,{sin,cos,abs}=Math;
const clamp=(x,l=-1,h=1)=>Math.max(l,Math.min(h,x));
const plus=(a,b)=>a.map((v,i)=>v+b[i]);
const sub=(a,b)=>a.map((v,i)=>v-b[i]);
const rest={hip:[6,-427,-8],lumbar:[6,-318,-10],chest:[6,-202,-10],throat:[6,-118,-5],skull:[5,-49,4]};
export const transform=(m,[x,y,z])=>[0,1,2].map(i=>m[i]*x+m[4+i]*y+m[8+i]*z+m[12+i]);
function joint(pin,at,yaw,pitch,roll){
 const a=yaw*rad,b=pitch*rad,c=roll*rad;
 const column=([x,y,z])=>{
  const u=cos(a)*x+sin(a)*z,v=cos(a)*z-sin(a)*x;
  const w=cos(b)*y-sin(b)*v;
  return [cos(c)*u-sin(c)*w,sin(c)*u+cos(c)*w,sin(b)*y+cos(b)*v,0];
 };
 const m=new Float32Array([...column([1,0,0]),...column([0,1,0]),...column([0,0,1]),0,0,0,1]);
 m.set(sub(at,transform(m,pin)),12);
 return m;
}
export const rigNames=['pelvisBone','lumbarBone','ribBone','clavL','clavR','armL','armR','foreL','foreR','palmL','palmR','neckBone','thighL','thighR','shinL','shinR'];
export const rigUniforms=Object.fromEntries(rigNames.map(name=>[name,{value:joint(rest.hip,rest.hip,0,0,0)}]));
export const wool={value:[0,0,0]},drape={value:[0,0,0]},gesture={value:[0,0,0]};
export const skullOffset={value:[0,0,0]};
export function bindRig(rig){
 for(const name of rigNames)rigUniforms[name].value=rig.bones[name];
 skullOffset.value=rig.offset;drape.value=rig.drape;wool.value=rig.wool;gesture.value=rig.gesture;
}
// Delayed samples of one motion, including the previous cycle. Seeking to
// an arbitrary video frame produces the same pose as continuous playback.
export function history(track,time,period){
 return delayedHistory(s=>track((time-s+period)%period),period);
}
export function delayedHistory(read,period=18){
 const a=read(.09),b=read(.19),c=read(.34),d=read(.51);
 return {yaw:.14*a[0]+.56*b[0]+.30*c[0],pitch:.37*a[1]+.63*b[1],
  waist:.68*c[0]+.32*d[0],arm:c[0]-b[0],breath:a[11]||0,
  ...restDrive(read,period),
  support:.68*(a[14]||0)+.32*(b[14]||0),lag:(c[14]||0)-(a[14]||0)};
}
function restDrive(read,period){
 if(period!==27&&period!==18)return {restL:0,restR:0,tipL:0,tipR:0};
 // Load changes the support arm and the free arm differently. The fingers
 // finish closing just after the wrist settles, even through the loop seam.
 const drive=(pose,older,side)=>clamp(-side*1.42*pose[14]+.034*pose[0]
   +.19*pose[11]+.06*(older[0]-pose[0])-.73*side*(pose[14]-older[14]));
 const a=read(.32),b=read(.49),c=read(.67),d=read(.84),e=read(1.02);
 return {restL:drive(a,c,-1),restR:drive(b,d,1),tipL:drive(b,d,-1),tipR:drive(c,e,1)};
}
const scale=(a,s)=>a.map(v=>s*v);
const dot=(a,b)=>a.reduce((r,v,i)=>r+v*b[i],0);
const cross=([x,y,z],[a,b,c])=>[y*c-z*b,z*a-x*c,x*b-y*a];
const length=a=>Math.hypot(...a);
const unit=a=>scale(a,1/length(a));
function align(start,end,a,b){
 const frame=d=>{
  const up=unit(d),right=unit(cross(up,[0,0,1]));
  return [right,up,cross(right,up)];
 };
 const from=frame(sub(start,end)),to=frame(sub(a,b));
 const m=joint(start,start,0,0,0);
 for(let i=0;i<3;i++)for(let j=0;j<3;j++)m[i*4+j]=from.reduce((v,f,k)=>v+f[i]*to[k][j],0);
 m.set(sub(a,transform(m,start)),12);
 return m;
}
// The ankle is a world-space anchor. Project the original forward bend
// onto the plane perpendicular to the new hip-ankle axis, then solve
// the intersection of the two constant-length limb spheres.
function supportLeg(side,tag,bones,landmarks){
 const root=[6+side*54,-457,-8],knee=[7+side*54,-796,49],boot=[9+side*57,-1160,0];
 const a=transform(bones.pelvisBone,root),dir=unit(sub(boot,a));
 const upper=length(sub(knee,root)),lower=length(sub(boot,knee)),span=length(sub(boot,a));
 const run=(upper*upper-lower*lower+span*span)/(2*span);
 const old=unit(sub(boot,root)),bend=sub(knee,root);
 const pole=sub(bend,scale(old,dot(old,bend)));
 const normal=unit(sub(pole,scale(dir,dot(dir,pole))));
 const b=plus(plus(a,scale(dir,run)),scale(normal,Math.sqrt(Math.max(0,upper*upper-run*run))));
 bones['thigh'+tag]=align(root,knee,a,b);
 bones['shin'+tag]=align(knee,boot,b,boot);
 landmarks['socket'+tag]=a;landmarks['knee'+tag]=b;landmarks['ankle'+tag]=boot;
}
// Drive an articulated chain from the supporting hip up. Bone orientations
// are absolute; each pivot is placed by transforming its parent's bind point.
export function poseRig(p,h={}){
 const [x=0,y=0,,,,,,,follow=1,lean=0,shrug=0,breath=0,,,weight=0,twist=0,bow=0,attend=0]=p;
 const {hem=0,belt=0,flutter=0,wrist=0,flex=0,front=0,rear=0,lift=0}=h.motion||{};
 const {restSwing=0}=h;
 const load=clamp(weight),shift=clamp(h.support??load),expansion=clamp(breath);
 const yaw=clamp((h.yaw??x)*.455*follow+twist,-18,18);
 const nod=clamp(-(h.pitch??y)*.183*follow,-5.6,5.6);
 const waist=clamp((h.waist??x)*.19*follow+twist*.48,-9,9);
 const roll=clamp(-lean-.077*yaw-2.1*shift-1.4*attend,-6.3,6.3);
 const inhale=clamp(h.breath??expansion),carry=clamp(h.lag||0);
 const hip=plus(rest.hip,[24*load,-3.1*load*load-1.4*abs(carry)-6.2*bow,-2.5*load*load-5*bow]);
 const pelvisBone=joint(rest.hip,hip,waist*.22-3.8*load,.08*nod,3.65*load);
 const lumbar=transform(pelvisBone,rest.lumbar);
 const lumbarBone=joint(rest.lumbar,lumbar,waist,.46*nod+10.2*bow+1.8*attend,1.14*shift-lean*.45);
 const sternum=plus(transform(lumbarBone,rest.chest),[0,1.7*expansion,1.16*expansion]);
 const ribBone=joint(rest.chest,sternum,yaw,nod+.66*expansion+14.5*bow+3.2*attend,roll);
 const throat=plus(transform(ribBone,rest.throat),[0,.65*inhale+1.05*shrug,.38*inhale]);
 const neckRoll=roll*.56-lean*.43+.92*shift-4.15*attend;
 const neckBone=joint(rest.throat,throat,yaw*.55+x*.36,nod*.72-y*follow*.077+14.8*bow+3*attend,neckRoll);
 const head=transform(neckBone,rest.skull);
 const bones={pelvisBone,lumbarBone,ribBone,neckBone};
 const landmarks={hip,lumbar,sternum,throat,head},relax={};
 for(const side of [-1,1]){
  const tag=side<0?'L':'R',root=[6+side*19,-145,-8],socket=[6+side*109,-171,-13];
  const near=clamp(-side*yaw/18,0,1),far=clamp(side*yaw/18,0,1);
  const curl=bow*(1+.05*side),alert=attend*(side>0?1:-.42);

  const rollHand=(h['rest'+tag]||0)*follow;
  relax[tag]=(h['tip'+tag]??h['rest'+tag]??0)*follow+.11*inhale-.14*side*shift;
  const elevation=shrug*(8.9+side*1.06)+1.95*inhale+side*(.066*yaw+.85*shift)+4.5*alert-1.1*curl;
  const clav=joint(root,transform(ribBone,root),yaw-side*(inhale*.78+curl*5.4+alert*1.4+near*2.2-far*1.5),
     nod+7.8*bow,roll+side*elevation*.615);
  const shoulder=transform(clav,socket);
  const lag=clamp((h.arm||0)*follow,-14,14);
  // A little more clearance on the loaded side keeps the relaxed hand
  // outside the coat. Both joints rotate around the existing bind points.
  const swing=restSwing*(side*restSwing>0 ? 1.22 : .84);
  const arm=joint(socket,shoulder,yaw*.57, .36*nod-side*.32*yaw+lag*.14-1.6*curl-2.8*alert,
     roll*.25+1.91*swing+side*(.98*expansion+.87*shrug)+carry*2.8+lag*.11+side*(1.7*alert-2.95*curl)-.065*yaw);
  bones['clav'+tag]=clav;bones['arm'+tag]=arm;
  landmarks['shoulder'+tag]=shoulder;
  const elbow=[6+side*145,-366,0];
  landmarks['elbow'+tag]=transform(arm,elbow);
  const fore=joint(elbow,landmarks['elbow'+tag],yaw*.41,
   nod*.25-side*.2*yaw+lag*.18-2.6*shrug-7.2*curl-6.3*alert+flex*.32-1.4*rollHand,
   roll*.11+2.7*swing+side*(1.4*shrug+.41*expansion)+carry*3.7+lag*.17+side*(3.6*alert-5.4*curl)+wrist*.28-.078*yaw+side*1.76*rollHand);
  bones['fore'+tag]=fore;
  supportLeg(side,tag,bones,landmarks);
  // Keep the hinge under the wool cuff. Let the fingers hang under
  // gravity as the sleeve turns, with a softer delayed return.
  const pivot=[4+side*214,-548,30],hand=transform(fore,pivot);
  const loosen=.45*shrug+.6*expansion+.8*Math.abs(shift)+.32*near;
  const palm=joint(pivot,hand,yaw*.26-side*(6.5*curl+3*alert+1.7*loosen+5.5*rollHand),
     -3.4*curl-1.2*alert+flex*.88-side*.12*yaw+3.8*rollHand,
     -.11*yaw+wrist*.98+carry*2.1-side*(2.1*loosen+7.5*curl+5.4*alert)+1.5*shift-side*4.35*rollHand);
  bones['palm'+tag]=palm;
  landmarks['wrist'+tag]=hand;
  landmarks['fingers'+tag]=transform(palm,[4+side*251,-631,26]);
  landmarks['hip'+tag]=transform(pelvisBone,[6+side*81,-427,-8]);
 }
 return {bones,landmarks,relax,wool:[front,rear,lift],drape:[hem,belt,flutter],gesture:[bow,attend,yaw*rad],offset:sub(head,rest.skull),yaw:yaw*rad,pitch:nod*rad,roll:roll*rad,neckRoll:neckRoll*rad};
}
function ease(t){return .5-.5*cos(Math.PI*clamp(t,0,1))}
function pulse(t,a,b,c,d){return ease((t-a)/(b-a))*(1-ease((t-c)/(d-c)))}
// The exhale is longer than the inhale, followed by a short quiet rest.
export function breathe(t){
 const u=t%9;
 return .9*pulse(u,.08,1.56,1.77,4.27)+.74*pulse(u,4.48,5.94,6.17,8.95);
}
function eyelids(t,list){
 return 1-Math.max(...list.map(a=>pulse(t,a,a+.078,a+.107,a+.268)));
}
export function stanceStudy(time){
 const t=time%9,move=(...args)=>pulse(t,...args);
 const left=move(.46,1.46,2.37,3.93),right=move(3.71,4.97,6.16,7.83);
 const balance=-.92*move(.97,2.21,2.69,4.29)+move(4.31,5.72,6.6,8.48);
 const look=-.69*move(.18,.36,1.05,1.78)+.78*move(3.46,3.67,4.44,5.37)-.33*move(6.0,6.21,6.66,7.43);
 const nod=move(5.63,6.05,6.09,6.65);
 const turn=right-left,smile=.51*move(2.03,2.72,3.24,4.22)+.65*move(5.46,6.17,7.17,8.41);
 return [24*turn,6.3*left+3.5*right-13*nod,eyelids(t,[.54,3.62,5.88,7.67]),0,look,.14*smile,smile,.12*smile,1,
   .73*turn-.57*nod,.28*move(1.68,2.06,2.12,2.77)+.43*nod,breathe(t),-.26*nod,smile*.7,balance,0];
}
export function restStudy(time){
 const t=time%9,air=breathe(t);
 return [1.7*sin(t*Math.PI/4.5),1.35*air,eyelids(t,[2.34,6.93]),0,.19*sin(t*Math.PI/4.5),0,.17*air,.06*air,1,0,0,air,0,.12*air,0,0];
}

// The spine relaxes before the skirt settles.
export function bowStudy(time){
 const t=time%9,P=(...v)=>pulse(t,...v);
 const orient=P(.23,1.34,1.83,3.07),bow=P(1.85,2.86,3.36,4.91);
 const nod=P(1.55,2.65,3.3,4.68),settle=P(4.48,5.46,5.74,7.18);
 const smile=.58*P(.86,1.82,4.89,6.93),soft=P(2.05,2.58,3.19,4.09);
 const lid=eyelids(t,[.76,5.71,7.8])*(1-soft);
 return [-11*orient+3.6*settle,1.7*orient-19.2*nod+2.1*settle,lid,0,
  -.56*P(.06,.28,.67,1.45)+.2*orient,.08*smile,smile,.09*smile,1,
  -.92*orient+.46*settle,.11*P(.78,1.31,1.54,2.23),.62*breathe(t),
  -.47*P(1.42,1.95,3.46,4.32),smile*.85,-.49*P(.62,1.55,1.87,3.25)+.27*settle,
  -3.6*orient,bow,0];
}
