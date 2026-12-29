import {articulation} from './motion.js';
// Timings are in seconds. Leave room at both ends for a quiet return
// to the exact J4 face. The three final values live after the hand slots:
// lip pressure, difference between the two corners, and lid heaviness.
const ease=x=>.5-.5*Math.cos(Math.PI*Math.min(1,Math.max(0,x)));
function clock(time){
 const t=(time%9+9)%9;
 const p=(a,b,c,d)=>ease((t-a)/(b-a))*(1-ease((t-c)/(d-c)));
 const blink=(a,close=.087,hold=.025,release=.19)=>1-p(a,a+close,a+close+hold,a+close+hold+release);
 const air=.53*p(.06,1.48,1.73,4.03)+.65*p(4.31,5.93,6.12,8.94);
 return {t,p,blink,air};
}
function face(body,pressure,bias,heavy){
 return [...body,0,0,0,0,0,0,0,pressure,bias,heavy];
}
export function speechStudy(time){
 const {t,p,blink}=clock(time);
 const [raw,form]=articulation(t);
 // The vowels keep their timing; a quieter voice needs less jaw travel.
 // Articulate mostly at the centre without pumping the corners per syllable.
 const gap=raw*(.77-.115*raw);
 const glance=p(3.09,3.33,3.76,4.24),turn=p(3.34,4.16,4.48,5.59);
 const beat=p(2.68,3.09,3.16,3.72)+.62*p(6.1,6.48,6.56,7.12);
 const settle=p(7.35,7.94,8.04,8.79);
 const start=p(.16,.71,1.21,1.79),warm=p(3.76,4.55,5.17,5.96);
 const finish=p(6.64,7.53,8.03,8.93);
 const smile=.15*start+.12*p(1.84,2.28,2.71,3.45)+.235*warm+.32*finish;
 const soft=.084*p(.48,1.02,1.24,1.75)+.17*p(4.08,4.79,5.41,5.99)+.26*p(6.94,7.81,8.11,8.98);
 const close=blink(1.53)*blink(3.49,.088,.032,.203)*blink(5.66)*blink(8.21,.092,.04,.21);
 const focus=.12*p(.23,.49,1.2,1.66)-.41*glance+.19*turn-.11*p(5.25,5.44,5.86,6.2);
 const breath=.58*p(.01,.36,.49,2.98)+.51*p(3.14,3.77,3.88,5.56)+.45*p(5.57,5.97,6.03,8.5);
 return face([-5.7*turn+.91*start,1.31*turn-2.36*beat-1.24*settle,
  close*(1-.076*beat-.095*soft),gap,focus,.76*form,smile,.13*start+.18*warm-.07*beat,1,
  -.51*turn+.17*finish,.058*beat,breath,-.16*glance+.084*beat-.086*settle,soft,-.093*turn,-.89*turn,0,.064*beat],
  .28*p(1.41,1.58,1.71,1.86)+.19*p(5.39,5.62,5.78,6.06),.17*warm-.12*finish,.04*settle);
}

export function thinkStudy(time){
 const {p,blink,air}=clock(time);
 const glance=p(.57,.86,4.23,4.72),turn=p(.94,2.04,4.48,5.94);
 const up=p(.66,1.06,2.57,3.12),search=p(2.79,3.03,4.05,4.37);
 const weigh=p(1.75,2.77,3.96,5.08),pause=p(3.87,4.67,5.11,5.95);
 const resolve=p(5.21,6.08,6.78,8.39),nod=p(5.82,6.29,6.39,7.26);
 const lids=blink(.36)*blink(4.39,.132,.085,.285)*blink(7.48);
 return face([-6.28*turn+1.12*resolve,2.17*up-2.34*pause-2.64*nod,
  lids*(1-.104*weigh-.058*pause),0,-.58*glance+.24*turn+.16*search+.09*resolve,
  -.13*weigh+.045*resolve,-.12*weigh+.268*resolve,.145*up-.162*weigh+.17*resolve,1,
  -.87*turn-.26*weigh,.06*pause,air,.315*up-.19*search-.22*pause+.092*nod,
  .205*p(5.46,6.29,6.98,8.59),-.16*turn,-.98*turn,0,.087*pause],
  .78*weigh+.18*pause,-.41*weigh+.23*resolve,.18*weigh+.19*pause);
}

export function listenStudy(time){
 const {p,blink,air}=clock(time);
 const glance=p(.25,.5,1.15,1.94),turn=p(.55,1.88,5.36,7.39);
 const tilt=p(1.17,2.56,4.74,6.37),step=p(1.14,2.44,5.32,7.42);
 const answer=p(3.45,3.93,4.06,4.84),follow=p(4.89,5.22,5.28,5.89);
 const attend=p(.44,1.05,2.12,3.13),warm=p(3.85,4.71,5.93,7.42);
 const eyes=blink(1.96)*blink(3.69,.098,.044,.215)*blink(6.89);
 // Keep watching the speaker through a small nod. The eyes lift just
 // enough to offset the dip; the smile reaches the lids a beat later.
 return face([10.3*turn-1.41*answer,1.39*turn-4.81*answer-1.41*follow,
  eyes*(1-.041*tilt-.063*warm),0,.5*glance+.177*turn-.085*p(2.49,2.71,3.07,3.34)-.23*p(5.49,5.82,6.25,7.14),
  .044*warm,.065*attend+.336*warm,.19*attend-.084*answer+.052*warm,1,
  1.11*tilt,.09*tilt,air,.074*turn+.168*answer+.072*follow,
  .314*p(4.12,5,6.2,7.58),.31*step,2.42*step,0,.47*tilt],
  .22*p(2.36,2.97,3.42,3.87),.109*warm,.062*tilt);
}

export function dozeStudy(time){
 const {p,blink,air}=clock(time);
 const tired=p(.24,2.45,3.86,5.62),dip=p(2.06,3.54,3.83,5.04);
 const slow=p(1.93,2.81,3.77,4.59),lift=p(4.27,5.13,5.31,6.26);
 const tilt=p(1.08,3.06,4.01,5.93),breath=p(2.37,3.28,3.91,4.88);
 const wake=p(4.66,5.29,5.61,6.43),settle=p(5.93,6.81,7.26,8.74);
 const lids=(1-.39*tired)*(1-slow)*blink(.79,.15,.055,.36)*blink(5.47,.129,.049,.31)*blink(7.78,.11,.041,.266);
 return face([-3.03*tilt+1.16*lift,-2.81*tired-6.01*dip+1.79*lift,lids,
  .096*breath,-.18*p(.45,1.1,3.97,4.86)+.14*wake,-.048*breath,-.041*tired+.18*settle,
  -.043*tired+.155*lift,1,-1.53*tilt,-.098*dip+.122*lift,air*.85,
  -.245*p(.4,1.99,4.28,5.35)+.087*wake,.115*settle,-.176*tilt,-1.23*tilt,.23*dip,-.12*tilt+.068*lift],
  -.49*breath,-.19*tired+.119*settle,.91*tired+.15*settle);
}
