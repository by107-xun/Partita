import {makeDeck} from './ambient.js';

const ease=x=>.5-.5*Math.cos(Math.PI*Math.max(0,Math.min(1,x)));
const wave=(t,a,b,c,d)=>ease((t-a)/(b-a))*(1-ease((t-c)/(d-c)));

// These are rig controls, not mirrored drawings. Only the direction of the
// attention and the supporting leg change sides; the original asymmetry stays.
const beats={
  curious: {turn:10, pitch:-2, tilt:2.7, smile:.14, brow:.17},
  skyline: {turn:14, pitch:5.9, tilt:1.3, smile:.09, brow:.12},
  reading: {turn:11, pitch:-7.7, tilt:1.6, smile:.04, brow:-.06},
  glanceBack: {turn:14, pitch:1.6, tilt:1.5, smile:.12, brow:.09},
  shy: {turn:8, pitch:-4.7, tilt:2.3, smile:.29, brow:.07},
  settle: {turn:6, pitch:-2.6, tilt:1.1, smile:.07, brow:0},
  notice: {turn:12, pitch:2.5, tilt:2, smile:.17, brow:.19},
  nuzzle: {turn:7, pitch:-5.6, tilt:1.2, smile:.12, brow:-.04},
};

// Independent breathing and eyelid clocks continue between stances. Random
// decisions happen at boundaries only, never once per rendered frame.
export function makeIdleMotion(random=Math.random){
 const deck=makeDeck(Object.keys(beats),random);
 const between=(a,b)=>a+(b-a)*random();
 let breath=0,period=between(3.7,5.2),depth=between(.69,.98);
 let blinkIn=between(1.3,3.4),blinkLength=.31,secondBlink=false;
 let side=0,repeat=false,beat=null,rest=.32,carry=0;

 function begin(){
  const id=deck.draw();
  const previous=side;
  side=!previous ? (random()<.5?-1:1) : repeat||random()<.74 ? -previous : previous;
  repeat=side===previous;
  beat={id,age:0,duration:between(4.55,6.25),amount:between(.87,1.04),
   hold:between(.42,.54),weight:between(.65,.8),from:carry,to:side*between(.07,.22)};
 }
 function reset(){
  // A spoken turn cancels the current intention, not the variation history.
  beat=null;carry=0;rest=between(.65,1.6);
  // Keep an in-progress blink and the current breath across a speech turn.
 }
 function step(dt,blocked=false){
  breath+=dt;
  if(breath>=period){
   breath-=period;period=between(3.7,5.2);depth=between(.69,.98);
  }
  const air=depth*wave(breath/period,0,.4,.44,1);
  blinkIn-=dt;
  if(blinkIn < -blinkLength){
   const double=!secondBlink&&random()<.12;
   blinkIn+=blinkLength+(double?.16:between(2.55,5.15));
   blinkLength=double?.27:between(.29,.41);secondBlink=double;
  }
  const eyes=1-wave(-blinkIn/blinkLength,0,.26,.38,1);
  if(beat){
   beat.age+=dt;
   if(beat.age>=beat.duration){
    carry=beat.to;beat=null;rest=between(.38,1.93);
   }
  }else if(!blocked){
   rest-=dt;
   if(rest<=0)begin();
  }
  const pose=[0,1.62*air,eyes,0,0,0,0,0,1,0,.15*air,air,0,0,carry,0,0,0];
  if(!beat)return pose;
  const {id,age,duration,amount,hold,weight,from,to}=beat;
  const t=age/duration,p=(...args)=>wave(t,...args);
  const style=beats[id];
  const look=p(0,.057,hold-.06,hold+.12);
  // Some changes start from the stance, others are quick eye-led turns.
  const quick=id==='notice'||id==='glanceBack';
  const grounded=id==='settle'||id==='nuzzle';
  const turn=quick ? p(.036,.235,hold,.76) : p(.065,.343,hold,.85);
  const tilt=p(.11,.39,hold+.055,.89);
  const shoulder=grounded ? p(.04,.33,hold,.81) : p(.16,.42,hold+.1,.94);
  const load=grounded ? p(.015,.356,hold+.2,1) : p(.21,.5,hold+.15,1);
  const returnLook=p(hold+.054,hold+.13,hold+.17,hold+.32);
  const smile=p(.29,.48,hold+.105,.88);
  const dip=p(.32,.45,.48,.65);
  const lift=p(.47,.63,.67,.89);
  // Feet stay planted. The trailing hip retains a little weight, including
  // during pauses, rather than snapping to the centered bind pose each time.
  pose[14]=(from+(to-from)*ease(t))*(1-load)+side*weight*load;
  pose[0]=side*amount*style.turn*turn;
  pose[1]+=amount*style.pitch*turn;
  pose[4]=side*(.52*look-.24*turn-.095*returnLook);
  pose[6]=style.smile*smile;
  pose[7]=style.brow*turn;
  pose[9]=side*style.tilt*tilt;
  pose[12]=style.pitch*(.053*look-.019*turn);
  pose[15]=side*(1.28+style.turn*.13)*shoulder;

  switch(id){
   case 'curious': // Lean in, wait, then soften the eyes.
    pose[17]=.195*tilt;pose[2]*=1-.09*smile;break;
   case 'skyline': // Follow something a little higher after the first glance.
    pose[12]+=.19*dip;pose[1]+=1.52*lift;break;
   case 'reading':
    pose[4]-=side*.51*dip;pose[16]=.14*shoulder;pose[1]-=1.13*dip;
    pose[0]-=side*3.5*lift;pose[12]-=.16*lift;break;
   case 'glanceBack':
    // Look back past center while the coat still follows the first turn.
    pose[4]-=side*.35*p(.5,.56,.64,.77);
    pose[0]-=side*5.4*p(.56,.74,.77,.98);pose[9]-=side*1.36*lift;break;
   case 'shy':
    pose[2]*=1-.25*dip;pose[9]-=side*1.75*lift;pose[1]+=2.4*lift;break;
   case 'settle': // Release the shoulders on a long exhale.
    pose[10]+=.26*shoulder-.1*lift;pose[9]-=side*1.67*load;
    pose[0]*=-.68;pose[4]*=-.64;pose[15]*=.55;
    pose[2]*=1-.18*lift;pose[16]=.08*lift;break;
   case 'notice':
    pose[1]-=3.9*dip;pose[7]+=.1*look;pose[17]=.106*turn;break;
   case 'nuzzle': // Tuck the chin into the scarf without lifting a hand.
    pose[10]+=.33*shoulder;pose[16]=.16*tilt;pose[2]*=1-.26*dip;
    pose[0]*=.37;pose[4]*=.22;pose[14]-=.32*side*load;
    pose[1]+=-1.9*dip+2.1*lift;break;
  }
  pose[5]=.09*pose[6];pose[13]=.67*pose[6];
  return pose;
 }
 return {step,reset,get settled(){return !beat},get current(){return beat?.id??''}};
}
