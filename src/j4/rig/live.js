import {makeDialogueMotion} from './dialogueMotion.js';
import {idleStudy} from './everyday.js';
import {delayedHistory} from './skeleton.js';
import {interactive} from './drape.js';
import {activePose,handoff} from './poseCut.js';

const sat=x=>Math.max(0,Math.min(1,x));
const ease=x=>.5-.5*Math.cos(Math.PI*sat(x));
const wave=(t,a,b,c,d)=>ease((t-a)/(b-a))*(1-ease((t-c)/(d-c)));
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
export function makeLive(start,random=Math.random){
 const dialogue=makeDialogueMotion(random);
 let origin=null;
 let t=0,age=0,phase=null,initial=start.slice(),answered=false;
 while(initial.length<28)initial.push(0);
 const out=initial.slice(),velocity=empty(),cloth=interactive(),trail=[[0,initial]];
 cloth.reset(initial,0);
 let motion=cloth.step(initial,0);
 const gesture=activePose(initial)!==-1;
 function set(next,displayed){
  if(!states.includes(next))throw Error('unknown conversation state');
  if(next===phase)return;
  answered=phase==='reply'&&age>.6;
  // The sleeve cut may have closed the eyes ahead of the lid spring.
  // Resume from those visible lids so interrupting it cannot pop them open.
  if(displayed&&displayed[2]<out[2]){out[2]=displayed[2];velocity[2]=0}
  origin=phase===null?null:out.slice();
  dialogue.enter(next,phase,t,out);
  phase=next;age=0;
 }
 function pose(sample){
  const quiet=phase==='rest';
  const v=quiet ? empty() : dialogue.pose(phase,age,t,sample);
  if(quiet){
   const idle=sample.idle??idleStudy(t);
   for(let j=0;j<18;j++)v[j]=idle[j];
   const soften=answered?wave(age,0,.31,.65,1.76):0;
   v[6]+=.156*soften;v[13]+=.121*soften;
   for(let j=25;j<28;j++)v[j]=idle[j]??0;
  }
  // Always enter from the last displayed pose, including interrupted turns.
  // Eyes find the speaker first. Audio, blink and breathing run uninterrupted.
  if(origin){
   const settle=quiet ? .84 : sample.releasing ? .89 : .52;
   v[2]=Math.min(v[2],origin[2]+(1-origin[2])*ease(age/.19));
   const body=ease(age/settle),head=ease(age/(settle*.74)),focus=ease(age/.143);
   for(const j of [0,1,4,6,7,9,10,12,13,14,15,16,17,25,26,27]){
    const amount=j===4||j===12?focus:j===0||j===1||j===6||j===7||j>=25?head:body;
    v[j]=origin[j]+(v[j]-origin[j])*amount;
   }
   if(age>=settle)origin=null;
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
  return {values:out.slice(),trace,time:t,phase,age,style:dialogue.style,cue:dialogue.cue};
 }
 return {set,advance,get phase(){return phase},get age(){return age}};
}
