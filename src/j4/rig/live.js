import {idleStudy} from './everyday.js';
import {delayedHistory} from './skeleton.js';
import {interactive} from './drape.js';
import {activePose,handoff} from './poseCut.js';

const sat=x=>Math.max(0,Math.min(1,x));
const ease=x=>.5-.5*Math.cos(Math.PI*sat(x));
const wave=(t,a,b,c,d)=>ease((t-a)/(b-a))*(1-ease((t-c)/(d-c)));
const safe=(x,min=0,max=1)=>Number.isFinite(x)?Math.max(min,Math.min(max,x)):0;
const empty=()=>Array(28).fill(0);
export const states=['listen','think','reply','rest'];
export const liveTrack=()=>{};
export function signal(sample){
 if(sample.listening)return 'listen';
 if(sample.speaking)return 'reply';
 if(sample.thinking)return 'think';
 return 'rest';
}
// A continuous gaze and breathing clock survives short turns and interruptions.
// Attack/release are in seconds. Lips settle before the eyes and shoulders.
export function makeLive(start){
 let t=0,age=0,phase=null,initial=start.slice(),wasTalking=false,answered=false;
 while(initial.length<28)initial.push(0);
 const out=initial.slice(),velocity=empty(),cloth=interactive(),trail=[[0,initial]];
 cloth.reset(initial,0);
 let motion=cloth.step(initial,0);
 const gesture=activePose(initial)!==-1;
 function set(next){
  if(!states.includes(next))throw Error('unknown conversation state');
  if(next===phase)return;
  wasTalking=phase==='reply';answered=wasTalking&&age>.6;
  phase=next;age=0;
 }
 function pose(sample){
  const p=(...args)=>wave(age,...args),air=idleStudy(t)[11];
  const quiet=phase==='rest',hear=phase==='listen',think=phase==='think',speak=phase==='reply';
  const nod=speak?p(.18,.49,.55,.99):0;
  const ack=hear?p(2.24,2.59,2.65,3.16)+.62*wave(age%11.4,8.21,8.54,8.63,9.25):0;
  const interrupt=hear&&wasTalking?p(0,.18,.42,1.01):0;
  const glance=think?p(0,.14,.71,1.79):0;
  const ponder=think?wave(age%7.1,1.45,2.13,3.23,4.47):0;
  const resolve=speak?p(.01,.4,.75,1.77):0;
  const soften=quiet&&answered?p(0,.31,.65,1.76):0;
  const attentive=hear?.125*wave(age%8.3,1.6,2.35,3.19,4.92):0;
  const vocal=speak?safe(sample.open):0;
  const stress=speak?safe(sample.cadence):0;
  const drift=Math.sin(t*1.42),roam=Math.sin(t*.76);
  const lookAside=wave(t%6.5,3.26,3.5,3.79,4.05);
  const naturalBlink=Math.max(...[1.83,5.13,9.21,12.72,16.49,20.71].map(a=>wave(t%22.6,a,a+.089,a+.124,a+.335)));
  const nodBlink=speak?p(.36,.46,.51,.727):0;
  const reflect=think?p(.17,.273,.311,.544):0;
  const lid=1-Math.max(naturalBlink,nodBlink,reflect);
  const v=empty();
  v[0]=(think?-3.72-1.25*ponder:hear?8.35:5.95)+.68*roam-.93*nod-1.02*ack;
  v[1]=(think?1.66*glance-1.65*ponder:hear?.91+.86*interrupt:.52)-4.61*nod-2.15*ack-.89*stress+.44*drift;
  v[2]=(1-(think?.095:.033)-.037*ack+.032*interrupt)*lid;
  v[3]=.575*vocal;
  v[4]=(think?-.26-.32*glance+.14*ponder:.157+.318*p(0,.13,.33,.86))-.077*lookAside;
  v[5]=speak?safe(sample.formOffset,-.4,.4)*2.1:think?-.108:0;
  v[6]=think?-.087:hear?.05+attentive+.064*ack:.135+.144*resolve+.066*stress;
  v[7]=think?.12*glance-.102*ponder:hear?.086+.178*interrupt+.046*drift:.073+.085*stress;
  v[8]=1;v[9]=(hear?.51:think?-.59:.26)+.11*roam;
  v[10]=.046*ack+.052*nod+.04*stress;
  v[11]=air+.19*resolve;
  v[12]=think?.258*glance-.18*ponder:.05+.18*nod+.08*ack-.06*lookAside;
  v[13]=Math.max(0,v[6])*.78;v[14]=(hear?.20:think?.076:.145)+.052*roam;
  v[15]=hear?1.58:think?-.41:.88;v[16]=.038*nod;v[17]=hear?.235+.06*interrupt:.064*nod;
  v[25]=think?.54+.12*ponder:0;v[26]=think?-.276:.09*resolve+.051*ack;
  v[27]=think?.143+.05*ponder:.049;
  if(quiet){
   const idle=sample.idle??idleStudy(t);
   for(let j=0;j<18;j++)v[j]=idle[j];
   v[2]=sample.idle?idle[2]:lid;v[6]+=.196*soften;v[13]+=.151*soften;v[27]=0;
  }
  return v;
 }
 function advance(dt,sample={},sway){
  const elapsed=Math.max(0,Math.min(.25,dt)),n=Math.ceil(elapsed*120);
  for(let i=0;i<n;i++){
   const h=elapsed/n,old=out.slice();t+=h;age+=h;
   const goal=pose(sample);
   for(let j=0;j<out.length;j++){
    if(j>=18&&j<25)continue;
    // Critical damping retains velocity across commands without a pose reset.
    const speed=j===3?66:j===5?42:j===2?57:j===4||j===12?26:
     j===0||j===9?6.4:j===1?13:j===13?8:j>=14&&j<18?5.3:10;
    const dx=out[j]-goal[j],v=velocity[j],k=Math.exp(-speed*h),q=v+speed*dx;
    out[j]=goal[j]+(dx+q*h)*k;velocity[j]=(v-speed*q*h)*k;
   }
   if(gesture&&t<1.76)handoff(initial,goal,out,t/1.76,1);
   else if(gesture)out.fill(0,18,25);
   sway?.step(h,out[0]-old[0],out[1]-old[1],17*(out[14]-old[14])+3.4*(out[9]-old[9]),2.2*(out[11]-old[11]));
   motion=cloth.step(out,t*1000);
   trail.push([t,out.slice()]);
   while(trail.length>2&&trail[1][0]<t-1.15)trail.shift();
  }
  const delayed=stamp=>{
   for(let j=trail.length-1;j>=0;j--)if(trail[j][0]<=stamp)return trail[j][1];
   return initial;
  };
  const trace={...delayedHistory(delay=>delayed(t-delay)),motion};
  return {values:out.slice(),trace,time:t,phase,age};
 }
 return {set,advance,get phase(){return phase},get age(){return age}};
}
