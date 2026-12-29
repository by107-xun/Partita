import {makeLive} from './rig/live.js';
import {actions,idleStudy} from './rig/everyday.js';
import {makeIdlePlan,overlay} from './rig/ambient.js';
import {activePose,handoff} from './rig/poseCut.js';

const clamp=x=>Math.max(0,Math.min(1,x));
const aliases={整理围巾:'scarf',扶眼镜:'glasses',双手取暖:'warm',拨弄耳发:'ear',低头看袖口:'cuff',抬眼望远:'distance',缩肩避风:'chill',困倦点头:'doze'};
const gestures=new Set(Object.keys(actions).filter(k=>k!=='idle'));
export function makeCompanion(random=Math.random){
 const live=makeLive(idleStudy(0)),plan=makeIdlePlan(random);
 let elapsed=0,voiceTail=0,thoughtTail=0,manual=null,last=null,release=null,poke=0,glance=0;
 function playAction(key){
  const id=aliases[key]??key;
  if(!gestures.has(id)||manual||plan.current||release||live.phase!=='rest')return false;
  manual={id,age:0,amount:1};plan.reset();plan.remember(id);
  return true;
 }
 function advance(dt,input,sway){
  elapsed+=dt;
  const {recording,speaking,thinking,listening,mouth=0,muted,simplify}=input;
  // Listening is an active utterance, not the persistent microphone switch.
  // Short gaps between playback chunks must not trigger another answering nod.
  if(recording||muted||input.interrupted)voiceTail=0;
  else if(speaking||mouth>.055)voiceTail=.26;
  else voiceTail=Math.max(0,voiceTail-dt);
  // The first text chunk can arrive before the audio. Hold the gaze briefly
  // so that we don't flick through idle between thinking and the answer.
  if(recording||voiceTail>0||input.interrupted||listening)thoughtTail=0;
  else thoughtTail=thinking?.42:Math.max(0,thoughtTail-dt);
  const next=recording?'listen':voiceTail>0?'reply':thinking||thoughtTail>0?'think':listening?'listen':'rest';
  if(live.phase!==next){
   if(next!=='rest'&&last&&activePose(last)!==-1&&!release)release={from:last.slice(),age:0};
   manual=null;plan.reset();live.set(next);
  }
  const sample={open:muted?0:mouth,formOffset:input.form??0,cadence:input.cadence??0};
  if(input.poke)poke=1.85;
  if(input.idleAct||input.typing)glance=1.38;
  if(next!=='rest')poke=glance=0;
  const base=idleStudy(elapsed);
  if(next==='rest'){
   if(manual){manual.age+=dt;if(manual.age>=9)manual=null}
   const event=manual||plan.tick(dt,!simplify&&!release&&!input.working);
   const p=event?overlay(base,actions[event.id](event.age),event.age,event.amount):base;
   if(!event){
    const happy=['happy','smile','joy','开心'].includes(input.emotion);
    const sad=['sad','upset','委屈'].includes(input.emotion);
    const touch=Math.sin(Math.PI*poke/1.85)**2,attend=Math.sin(Math.PI*glance/1.38)**2;
    p[6]=Math.min(.54,p[6]+.36*touch+(happy?.18:sad?-.135:0));
    p[13]=Math.max(0,.77*p[6]);p[1]+=.86*attend-2.88*touch;
    p[2]*=1-.62*touch;p[4]+=.15*attend;p[7]+=.09*attend;
    if(input.working){p[12]-=.16;p[1]-=1.3}
   }
   sample.idle=p;
  }
  poke=Math.max(0,poke-dt);glance=Math.max(0,glance-dt);
  const frame=live.advance(dt,sample,sway);
  const p=frame.values;
  if(release){
   release.age+=dt;
   const u=clamp(release.age/1.35);
   handoff(release.from,p.slice(),p,u,1);
   if(u>=1)release=null;
  }else if(sample.idle){
   for(let i=18;i<=24;i++)p[i]=sample.idle[i]??0;
   // Compensate for the lid filter so the painted handover stays on the blink.
   if(activePose(p)!==-1)p[2]=Math.min(p[2],sample.idle[2]);
  }
  last=p;
  return {...frame,gesture:manual?.id??plan.current?.id??''};
 }
 return {advance,playAction};
}
