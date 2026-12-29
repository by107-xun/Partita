// Pose envelopes control the handover, never an arm trajectory.
export const hands=[18,19,20,23,24],slots=hands;
const limit=t=>Math.max(0,Math.min(1,t));
const ease=t=>.5-.5*Math.cos(Math.PI*limit(t));
const phase=v=>Math.acos(1-2*limit(v))/Math.PI;
// Separate the motion envelope from the opacity curve. This keeps the
// handover about one second long in either direction.
export function exposure(v){return limit((phase(v)-.495)/.422)}
export function activePose(p){
 let slot=-1,peak=0;
 for(const i of hands){
  const u=exposure(p[i]||0);
  if(u>peak){peak=u;slot=i}
 }
 return slot;
}
export function drawing(p){
 const i=activePose(p),out=p.slice(0,18);
 while(out.length<25)out.push(0);
 if(i!==-1){
  out[i]=p[i];out[21]=p[21]||0;out[22]=p[22]||0;
 }
 return out;
}
export function handoff(prev,target,next,t,blink){
 const a=activePose(prev),b=activePose(target);
 if(a===b)return;
 // When a user interrupts a partial change, begin at its exact exposure.
 // A request to swap sides always passes through the relaxed drawing.
 const swap=a!==-1&&b!==-1;
 const from=swap?t<.5:a!==-1;
 const u=swap?(from?2*t:2*t-1):t;
 const src=from?prev:target,index=from?a:b;
 for(const i of hands)next[i]=0;
 const amount=exposure(src[index])*(from?1-ease((u-.14)/.72):ease((u-.14)/.72));
 next[index]=amount<=0?0:ease(.495+.422*amount)+Math.max(0,src[index]-ease(.917))*amount;
 const pressure=from?1-ease(u/.6):ease((u-.4)/.6);
 for(const i of [21,22])next[i]=(src[i]||0)*pressure;
 next[2]*=blink;
}
