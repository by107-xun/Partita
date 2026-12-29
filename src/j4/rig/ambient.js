// Time here is *visible, unpaused idle time*. No wall-clock callbacks:
// returning from the background must not replay missed gestures.
const gaps={low:[30,65],quiet:[55,105],preview:[3,5]};
const groups=[['scarf','glasses','warm','ear','cuff'],['distance','chill','doze']];
export const titles={ear:'拨弄耳发',cuff:'低头看袖口',scarf:'整理围巾',glasses:'扶眼镜',warm:'双手取暖',distance:'抬眼望远',chill:'缩肩避风',doze:'困倦点头'};
export function makeIdlePlan(random=Math.random){
 let mode='low',remaining,active=null,next=0;
 const bags=[[],[]],last=[null,null];
 function rest(){
  const [lo,hi]=gaps[mode]||[Infinity,Infinity];
  remaining=mode==='off'?Infinity:lo+random()*(hi-lo);
 }
 function reset(){active=null;rest()}
 function remember(id){
  const g=groups.findIndex(row=>row.includes(id));
  if(g===-1)return;
  last[g]=id;bags[g]=bags[g].filter(x=>x!==id);next=1-g;
 }
 function take(){
  const k=next;
  if(!bags[k].length)bags[k]=groups[k].slice();
  let choices=bags[k].filter(id=>id!==last[k]);
  if(!choices.length)choices=groups[k].filter(id=>id!==last[k]);
  const id=choices[Math.floor(random()*choices.length)];
  remember(id);
  return {id,age:0,speed:.92+.13*random(),amount:.87+.12*random()};
 }
 reset();
 return {
  reset,remember,
  setMode(value){
   if(value!=='off'&&!Object.hasOwn(gaps,value))throw Error(value);
   mode=value;rest();
   // Let a gesture that is already on screen settle when switched off.
  },
  tick(dt,mayStart=true){
   if(active){
    active.age+=dt*active.speed;
    if(active.age>=9)reset();
   }else if(mayStart&&mode!=='off'){
    remaining-=dt;
    if(remaining<=0)active=take();
   }
   return active;
  },
  get current(){return active}
 };
}
const smooth=v=>{v=Math.min(1,Math.max(0,v));return v*v*(3-2*v)};
export function envelope(t){return smooth(t/.78)*smooth((9-t)/1.46)}
// Carry the ongoing breath under the acting, fading back into the *current*
// phase of the long idle cycle. Eyelids and hand contacts must still close fully.
export function overlay(idle,clip,age,amount){
 const u=envelope(age),out=idle.slice();
 for(let i=0;i<clip.length;i++){
  const base=idle[i]??0;
  const factor=i===11?.17:i===2||i>=18?1:amount;
  out[i]=base+u*factor*(clip[i]-base);
 }
 return out;
}
