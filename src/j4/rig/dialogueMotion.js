import {makeDeck} from './ambient.js';

const ease=x=>.5-.5*Math.cos(Math.PI*Math.max(0,Math.min(1,x)));
const wave=(t,a,b,c,d)=>ease((t-a)/(b-a))*(1-ease((t-c)/(d-c)));
const safe=(x,min=0,max=1)=>Number.isFinite(x)?Math.max(min,Math.min(max,x)):0;

// Pick a way of paying attention once per turn. Conversation has its own
// history, so drawing a new response can't replace an idle gesture in flight.
export function makeDialogueMotion(random){
 const between=(a,b)=>a+(b-a)*random();
 const decks={
  listen:makeDeck(['incline','acknowledge','curious','follow'],random),
  think:makeDeck(['recall','consider','weigh','read'],random),
  reply:makeDeck(['nod','warm','explain','assure'],random)
 };
 const accents=makeDeck(['dip','shift','soften','look'],random);
 let style='',side=1,amount=1,start=0,returning=false,interrupted=false;
 let nextCue=0,cue='',cueAt=-10,duration=1,lastVoice=-10,voiceAt=-10;
 let energy=0,voiced=false;
 function enter(phase,previous,time,from){
  style=decks[phase]?.draw()??'';
  if(!style)return;
  interrupted=phase==='listen'&&previous==='reply';
  returning=phase==='reply'&&time-lastVoice<1.4;
  // If already looking to one side, first turn back towards the speaker.
  // A brief break between two pieces of speech keeps the same orientation.
  if(!returning){
   side=phase!=='think'&&Math.abs(from[0])>4 ? Math.sign(from[0]) : random()<.5?-1:1;
   amount=between(.82,1.06);
  }
  start=from[14];cue='';voiced=false;energy=0;voiceAt=-10;
  nextCue=phase==='listen'?between(1.65,2.85):phase==='think'?between(1.15,2.15):between(1.72,2.6);
 }
 function pose(phase,age,t,sample){
  const hear=phase==='listen',think=phase==='think',speak=phase==='reply';
  const open=speak?safe(sample.open):0,stress=speak?safe(sample.cadence):0;
  const sounding=open>.055;
  if(sounding){
   if(!voiced&&t-lastVoice>.095)energy=0;
   if(voiceAt<0)voiceAt=age;
   lastVoice=t;
  }
  const onset=sounding&&(!voiced||stress>energy+.17);
  voiced=sounding;energy=stress;
  // Wait for an actual syllable, even when the playback flag is already set.
  if(age>=nextCue&&(!speak||onset||(sounding&&age-nextCue>.65))){
   cue=accents.draw();cueAt=age;duration=between(.88,1.21);
   nextCue=age+(think?between(2.55,4.3):hear?between(3.15,5.1):between(2.1,3.95));
  }
  const p=(...a)=>wave(age,...a),q=(...a)=>wave((age-cueAt)/duration,...a);
  const dip=cue==='dip'?q(0,.35,.4,.89):0;
  const shift=cue==='shift'?q(0,.87,1.22,2.31):0;
  const look=cue==='look'?q(0,.21,.59,1.06):0;
  const soft=cue==='soften'?q(0,.6,.88,1.83):0;
  const air=sample.air??0;
  const v=Array(28).fill(0);
  v[2]=sample.eyes??1;v[8]=1;v[11]=air;
  if(hear){
   const focus=p(0,.2,.44,1.08),lean=p(.06,.78,1.44,2.7);
   const tilt=style==='incline'?lean:0,ack=style==='acknowledge'?p(.88,1.24,1.33,1.87):0;
   const curious=style==='curious'?p(.07,.55,1,1.9):0;
   const track=style==='follow'?p(.36,.92,1.33,2.11):0;
   const stop=interrupted?p(0,.2,.43,1):0;
   v[0]=side*(5.5+3.7*tilt-3*track+1.8*curious);
   v[1]=.44+.89*stop+1.83*curious-3.25*ack-1.37*tilt;
   v[4]=side*(.12+.24*focus-.26*track);
   v[6]=.067+.135*lean+.063*ack;v[7]=.09+.134*curious+.16*stop;
   v[9]=side*(.56+1.78*tilt-.78*track);v[10]=.074*lean;
   v[12]=.04+.11*curious+.1*ack;
   v[14]=.38*start+side*(.14+.16*lean);v[15]=side*(1.17+.82*tilt);
   v[16]=.043*ack;v[17]=.13+.13*lean+.069*stop;
  }else if(think){
   const up=style==='recall',down=style==='read',weigh=style==='weigh';
   const search=p(0,.19,.81,1.77),drift=p(.17,.97,1.51,2.58);
   const revise=weigh?p(.75,1.32,1.64,2.24):0;
   const reflect=style==='consider'?p(.15,.29,.35,.63):0;
   v[0]=side*(4.6+(up?4:2.55)*drift-4.3*revise);
   v[1]=(down?-5.35:up?3.8:-1.83)*(.46+.54*drift)-1.32*reflect;
   v[2]*=.91-.74*reflect-.06*revise;
   v[4]=side*(.212+.34*search-.39*revise);
   v[5]=-.092;v[6]=-.077;v[7]=.128*search-.123*drift+.13*revise;
   v[9]=side*(.75+1.09*drift-1.87*revise);v[10]=.08*reflect;
   v[12]=(down?-.39:up?.34:-.12)*(.52+.48*search);
   v[14]=.5*start+.182*side*drift;v[15]=side*(.56+.91*drift);
   v[16]=down?.105*drift:0;
   v[25]=.5+.13*drift;v[26]=-.245;v[27]=.13+.065*reflect;
  }else{
   const elapsed=voiceAt<0||returning?-1:age-voiceAt;
   const nod=wave(elapsed,.105,.42,.48,.99)*(style==='nod'?1:style==='assure'?.69:.24);
   const smile=wave(elapsed,.04,.47,.91,1.91);
   const openUp=style==='explain'?wave(elapsed,.25,1,1.35,2.21):0;
   const assure=style==='assure'?wave(elapsed,.08,.6,.85,1.72):0;
   v[0]=side*(3.91+3.19*openUp-1.55*nod);
   v[1]=.36-4.1*nod+1.82*openUp-.56*stress;
   v[2]*=1-(style==='nod'?.82:.12)*wave(elapsed,.29,.39,.43,.65);
   v[3]=.575*open;v[5]=safe(sample.formOffset,-.4,.4)*2.1;
   v[4]=side*(.12-.17*smile+.18*openUp);
   v[6]=.107+(style==='warm'?.245:.126)*smile+.051*stress;
   v[7]=.073+.098*stress+.09*openUp;
   v[9]=side*(.27+1.22*assure+.71*openUp);v[10]=.075*nod+.053*stress;
   v[12]=.025+.163*nod;v[14]=.28*start+side*(.13+.23*openUp);
   v[15]=side*(.72+1.3*openUp);v[16]=.044*nod;v[17]=.13*assure;
   v[26]=.09*smile;
  }
  const gain=sample.simplify?.52:amount;
  v[0]=gain*(v[0]+side*(2.93*shift-1.42*look)+.45*Math.sin(.88*t));
  v[1]=gain*(v[1]-(hear?3.18:2.43)*dip+1.46*look+.83*air);
  v[2]*=1-.076*soft-.055*dip;v[4]+=side*(.084*shift-.18*look);
  v[6]+=.12*soft;v[7]+=.112*look;v[9]=gain*(v[9]+side*1.25*shift);
  v[10]+=.076*air+.079*dip;v[12]+=.12*look+.067*dip;
  v[13]=Math.max(0,v[6])*.78;v[14]=gain*(v[14]+side*.24*shift);
  v[15]=gain*(v[15]+side*1.22*shift);v[17]+=.09*soft;
  return v;
 }
 return {enter,pose,get style(){return style},get cue(){return cue}};
}
