import {dozeStudy} from './expressionTracks.js';
export {dozeStudy};
// Seconds, degrees and drawing pixels. New action channels after the 18
// portrait controls are timing envelopes, grip, local contact and timing.
const {sin,cos,PI,max,min}=Math;
const curve=t=>.5-.5*cos(PI*min(1,max(0,t)));
const pulse=(t,a,b,c,d)=>curve((t-a)/(b-a))*(1-curve((t-c)/(d-c)));
function blink(t,times,holding=false){
 return 1-max(...times.map((a,i)=>(Array.isArray(holding)?holding.includes(i):holding&&i<2)?pulse(t,a-.034,a+.044,a+.153,a+.337):pulse(t,a,a+.083,a+.108,a+.288)));
}
export function idleStudy(time){
 const t=(time%27+27)%27,p=(...a)=>pulse(t,...a);
 // Shorter breaths between changes of attention, longer exhales at rest.
 const air=.62*p(.06,1.48,1.59,3.86)+.83*p(4.07,5.85,6.07,8.89)
  +.49*p(9.13,10.39,10.52,12.62)+.72*p(12.95,14.61,14.76,17.48)
  +.58*p(18.01,19.43,19.6,21.84)+.78*p(22.04,23.79,24.02,26.85);
 const right=p(2.56,4.07,4.86,7.16),left=p(9.77,11.13,12.32,14.44),last=p(19.77,21.45,22.48,24.91);
 const down=p(9.39,10.94,11.94,13.97),up=p(19.7,21.16,22.35,24.22);
 // The eyes acquire the focus first and recenter as the head catches up.
 const look=.48*p(2.23,2.49,4.86,5.33)-.27*right-.46*p(9.42,9.69,12.01,12.51)+.25*left
  +.16*p(16.02,16.27,16.81,17.24)+.36*p(19.44,19.7,22.18,22.65)-.21*last;
 const elevation=-.36*p(9.08,9.37,11.92,12.51)+.17*down+.28*p(19.42,19.74,22.42,22.94)-.13*up;
 const turn=6.7*right-7.9*left+4.8*last;
 const twist=1.42*p(3.18,4.91,5.55,7.64)-1.81*p(10.32,11.98,12.84,14.96)+.96*p(20.36,21.89,23.16,25.27);
 const shift=.32*p(3.66,5.93,7.72,10.31)-.38*p(11.45,13.98,16.09,18.82)+.22*p(20.93,23.04,23.85,26.4);
 const smile=.19*p(3.27,5.21,6.14,8.38)+.14*p(20.04,21.9,23.58,25.05);
 const tilt=.58*right-.61*down+.38*last+.17*shift;
 return [turn,.91*air-4.9*down+3.08*up+.86*right,blink(t,[1.48,5.2,8.77,12.36,16.86,17.24,22.48,25.61]),
  0,look,.09*smile,smile,.082*right+.12*up,1,tilt,.08*down+.055*up,air,elevation,.67*smile,shift,twist,0,.046*down];
}
function daily(id,time){
 const t=time%9,p=(...v)=>pulse(t,...v),air=(.5-.5*cos(4*PI*t/9))*.66;
 if(id===0){
  const look=p(.56,1.45,3.53,4.92),arm=p(.23,2.55,4.13,6.64),tug=p(2.32,3.17,3.48,4.1);
  const recover=p(4.14,5.5,5.8,7.64),smile=.2*p(3.74,4.96,5.91,7.72);
  return [5.9*look-2.8*recover,-9.6*look+2.8*tug+1.6*recover,blink(t,[1.776,4.763,7.12],true),
   0,.19*look,.05*smile,smile,.09*look,1,.72*look,.22*arm+.17*tug,air,-.53*look,.68*smile,-.33*arm,2*look,.16*look,0,
   arm,0,0,p(1.97,2.46,3.59,4.21),tug];
 }
 if(id===1){
  const turn=p(.35,1.84,3.74,5.73),arm=p(.21,2.64,4.04,6.67),lift=p(2.37,2.92,3.16,3.79);
  const glance=p(.23,.55,1.45,2.4),check=p(3.35,3.97,4.49,5.25),smile=.14*p(4.11,5.8,6.29,8.17);
  return [-6.2*turn, -4.8*turn+2.7*lift+1.65*check,blink(t,[1.834,2.85,4.708,7.02],[0,2]),
   0,-.37*glance+.19*check,0,smile,.16*lift,1,-.68*turn,.28*arm,air,-.16*turn+.25*check,.69*smile,
   -.32*arm,-1.7*turn,0,0,0,arm,0,p(2.03,2.5,3.54,4.09),lift];
 }
 const both=p(.21,2.75,5.07,7.56),down=p(.74,2.77,4.28,6.18),squeeze=p(2.25,3.14,4.65,5.26);
 const rub=sin((t-2.22)*PI*1.23)*p(2.65,3.27,4.55,5.1);
 const smile=.28*p(3.07,4.61,5.69,7.3);
 return [2.7*down,-10.2*down+1.1*squeeze,blink(t,[1.912,5.697,8.1],true)*(1-.78*p(3.76,4.09,4.18,4.71)),
 .086*squeeze,.083*down,.18*smile,smile,.12*down,1,.61*down,.49*both+.1*squeeze,air,-.54*down,.79*smile,
 .31*both,1.3*both,.29*down,0,0,0,both,squeeze,rub];
}
export const scarfStudy=staged(t=>daily(0,t),1.875,4.86,1),
 glassesStudy=staged(t=>daily(1,t),1.932,4.806,-1),
 warmStudy=staged(t=>daily(2,t),2.01,5.795,0);
// Small changes of attention: the eyes lead, the head and torso catch up,
// and the hips settle last. No new hand layer is needed.
export function distanceStudy(time){
 const t=time%9,p=(...x)=>pulse(t,...x);
 const gaze=p(.43,.79,2.54,3.47),turn=p(.69,2.24,3.92,6.24);
 const far=p(1.08,2.74,3.63,5.28),returning=p(4.43,4.84,5.03,5.85);
 const weight=p(1.1,2.97,4.32,6.84),soft=p(3.12,4.04,5.07,6.57);
 return [-12.7*turn,6.9*far-1.2*returning,blink(t,[.9,4.69,7.52])*(1-.055*far),
  0,-.48*gaze-.12*far+.24*returning,.022*soft,.22*soft,.11*far,1,-.87*turn,
  -.04*weight,.61*sin(t*PI/4.5)**2,.32*far,.16*soft,-.29*weight,-2.9*weight,0,.12*turn];
}
export function chillStudy(time){
 const t=time%9,p=(...x)=>pulse(t,...x);
 const air=p(.53,1.93,2.13,3.99),shoulders=p(1.08,1.92,2.44,3.93);
 const tuck=p(1.24,2.28,2.53,4.74),exhale=p(2.15,2.61,2.93,3.72);
 const settle=p(3.54,4.68,5.14,6.43),drift=p(.68,2.13,2.91,5.4);
 return [8.4*drift-1.3*settle,-6.8*tuck+1.82*settle,
  blink(t,[.54,5.04,7.87])*(1-.91*p(1.59,1.93,2.1,2.77)),
  .095*exhale,.19*drift-.24*tuck,-.22*exhale,.13*settle,-.17*tuck,1,1.57*drift,
  .76*shoulders-.075*settle,.77*air+.41*p(4.4,6.2,6.41,8.9),-.38*tuck,.15*settle,
  .16*drift,1.92*drift,.32*tuck,.27*shoulders];
}
// Left hand touches a loose lock and sweeps back a little after contact.
export function earStudy(time){
 const t=time%9,p=(...a)=>pulse(t,...a),air=.58*sin(t*PI/4.5)**2;
 const turn=p(.35,1.92,4.708,6.18),glance=p(.14,.51,1.36,2.23);
 const arm=p(.22,2.72,4.52,7.11),stroke=p(2.32,3.58,3.88,4.56);
 const tilt=p(1.26,2.73,3.94,5.28),soft=p(3.55,4.62,5.13,6.99);
 return [8.6*turn,-3.7*turn+1.4*stroke,blink(t,[1.894,3.42,5.176,7.61],[0,2]),
  0,.39*glance-.16*stroke,.025*soft,.2*soft,.13*tilt,1,.91*tilt,.22*arm+.08*stroke,air,-.16*turn,.19*soft,
  -.25*arm,1.4*turn,.03*turn,.22*tilt,0,0,0,p(2.08,2.62,4.11,4.6),stroke,arm,0,0];
}
export function cuffStudy(time){
 const t=time%9,p=(...a)=>pulse(t,...a),air=.54*sin(t*PI/4.5)**2;
 const arm=p(.24,2.62,4.34,6.91),down=p(.37,2.51,4.34,6.23);
 const turn=p(.71,2.05,4.64,6.4),roll=p(2.28,3.13,3.48,4.14),relax=p(4.91,5.87,6.1,7.84);
 return [-6.75*turn+2.35*roll,-13.1*down-1.6*roll+2.1*relax,
  blink(t,[1.829,3.81,4.990,7.13],[0,2])*(1-.13*down),0,-.32*down+.23*roll,0,.1*relax,-.09*down,1,-.77*turn,.14*arm,air,-.64*down,.08*relax,
  -.27*arm,-2.6*turn,.29*down,.04*turn,0,0,0,arm,roll,0,arm,0];
}
// A small intake of breath and a slight dip span each drawing change.
// The head leads the shoulder. No cue controls a forearm or hand position.
function staged(fn,enter,leave,side){
 return t=>{
  const p=fn(t),s=t%9;
  const settle=(at,offset)=>pulse(s,at-.98+offset,at+.08+offset,at+.105+offset,at+1.08+offset);
  const down=settle(enter,0)+.75*settle(leave,-.04);
  const shoulder=settle(enter,.15)-.72*settle(leave,.19);
  p[1]-=1.24*down;
  p[9]+=side*.36*down;
  p[10]+=.106*shoulder;
  p[11]+=.065*settle(enter,-.15);
  p[14]+=.05*side*shoulder;
  return p;
 };
}
export const actions={ear:staged(earStudy,1.992,5.274,1),cuff:staged(cuffStudy,1.927,5.088,-1),scarf:scarfStudy,glasses:glassesStudy,warm:warmStudy,distance:distanceStudy,chill:chillStudy,doze:dozeStudy,idle:idleStudy};
