// Time here is *visible, unpaused idle time*. No wall-clock callbacks:
// returning from the background must not replay missed gestures.
const gaps={low:[30,58],quiet:[55,105],preview:[3,5]};
// Leave up to seven seconds for a current movement to finish naturally.
const gestures=['scarf','distance','glasses','chill','warm','doze','ear','cuff'];
const painted=new Set(['scarf','glasses','warm','ear','cuff']);

// Draw without replacement. Keep the recent history over refills, including
// a manually requested gesture. Never retry a random pick in a loop.
export function makeDeck(ids,random){
 const recent=[];
 let remaining=ids.slice();
 function remember(id){
  if(!ids.includes(id))return;
  remaining=remaining.filter(x=>x!==id);
  recent.unshift(id);
  // Four dialogue choices need two available candidates across refills;
  // banning the last three would lock the next round to the same order.
  recent.length=Math.min(recent.length,3,Math.max(1,ids.length-2));
 }
 function draw(group){
  if(!remaining.length)remaining=ids.slice();
  let options=remaining.filter(x=>!recent.includes(x));
  if(!options.length)options=remaining.slice();
  if(group&&recent.length>=2&&group(recent[0])===group(recent[1])){
   const other=options.filter(x=>group(x)!==group(recent[0]));
   if(other.length)options=other;
  }
  const id=options[Math.floor(random()*options.length)];
  remember(id);
  return id;
 }
 return {draw,remember};
}
export const titles={ear:'拨弄耳发',cuff:'低头看袖口',scarf:'整理围巾',glasses:'扶眼镜',warm:'双手取暖',distance:'抬眼望远',chill:'缩肩避风',doze:'困倦点头'};
export function makeIdlePlan(random=Math.random){
 let mode='low',remaining,active=null;
 const {draw,remember}=makeDeck(gestures,random);
 function rest(){
  const [lo,hi]=gaps[mode]||[Infinity,Infinity];
  remaining=mode==='off'?Infinity:lo+random()*(hi-lo);
 }
 function reset(){active=null;rest()}
 function take(){
  const id=draw(key=>painted.has(key));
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
  tick(dt,mayStart=true,settled=true){
   if(active){
    active.age+=dt*active.speed;
    if(active.age>=9)reset();
   }else if(mayStart&&mode!=='off'){
    remaining-=dt;
    if(remaining<=0&&settled)active=take();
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
