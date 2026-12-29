// Root response and linked tip masses in portrait units. The two sides
// have different lengths and damping. The lateral locks drive their
// trailing ends rather than applying one rotation to the whole sheet.
const bands=[
 // frequency, damping, impulse, travel, axis, parent, transmission
 [25,.64,.55,2.15,0],
 [18,.64,.68,4.15,0],
 [17,.67,.57,3.4,1],
 [14,.57,.49,6.8,0,1,.83],
 [10.8,.54,.58,10,0,3,.79],
 [12,.59,.48,5.4,1,2,.85],
 // L and R: fringe tips, ear locks, long tails
 [20,.59,.25,3.6,0,0,.94],
 [12.6,.53,.39,8.4,0,3,.81],
 [8.9,.55,.5,14,0,4,.93],
 [23,.62,.19,3.2,0,0,.95],
 [14.6,.57,.31,7.4,0,3,.8],
 [10.1,.58,.46,13,0,4,.89],
 [7.65,.56,.22,18,0,8,1.07],
 [8.05,.55,.24,18,0,11,1.06],
 [9.3,.61,.3,8,1,5,.96],
 // The free central fan is driven from the crown, not the shoulder.
 [16.4,.56,.225,4.1,0,0,.88],
 [13.7,.57,.18,4.65,0,15,.89],
 [15.5,.64,.18,2.85,1,2,.87]
];
const limit=(v,n)=>n*Math.tanh(v/n);
export function makeSway(flutter,swing,left,right,silver,fringe){
 const states=bands.map(([w,q,k,max,axis,parent,gain])=>({
  a:w*q,b:w*Math.sqrt(1-q*q),k,max,axis,parent,gain,x:0,v:0
 }));
 // Exact damped oscillator around the midpoint of its moving parent.
 // Subdivide for coupled motion and to keep low frame rates repeatable.
 const mid=new Float64Array(states.length);
 // Keep elastic energy bounded even if a single pointer sample
 // jumps across the full range. Children share part of the parent's
 // travel, but may pass its resting position during the rebound.
 function constrain(s){
  const span=1.36*s.max;
  if(Math.abs(s.x)>span){
   s.x=Math.sign(s.x)*span;
   if(s.v*s.x>0)s.v*=.18;
  }
  if(s.parent==null)return;
  const p=states[s.parent];
  const slack=.62*s.max+.6;
  const d=s.x-p.x;
  if(Math.abs(d)>slack){
   s.x=p.x+Math.sign(d)*slack;
   if((s.v-p.v)*d>0)s.v=.72*p.v+.28*s.v;
  }
 }
 function advance(dt){
  const n=Math.max(1,Math.ceil(Math.min(dt,4)*240)),h=Math.min(dt,4)/n;
  for(let i=0;i<n;i++){
   for(let j=0;j<states.length;j++){
    const s=states[j],{x,v,a,b,parent,gain}=s;
    const target=parent==null?0:gain*mid[parent];
    const u=x-target,decay=Math.exp(-a*h);
    const co=decay*Math.cos(b*h),sn=decay*Math.sin(b*h)/b;
    s.x=target+u*co+(v+a*u)*sn;
    s.v=v*co-(a*v+(a*a+b*b)*u)*sn;
    constrain(s);
    mid[j]=limit((x+s.x)*.5,s.max);
   }
  }
 }
 function send(){
  const v=states.map(s=>limit(s.x,s.max));
  flutter.value.set(v[0],v[1],v[2]);swing.value.set(v[3],v[4],v[5]);
  left?.value.set(v[6],v[7],v[8]);right?.value.set(v[9],v[10],v[11]);
  silver?.value.set(v[12],v[13],v[14]);
  fringe?.value.set(v[15],v[16],v[17]);
 }
 function reset(){for(const s of states)s.x=s.v=0;send()}
 function impulse(dx,dy,weight=0,lift=0){
  for(const s of states){
   const trailing=s.parent===8||s.parent===11||s.parent===5;
   const side=s.parent===4||s.parent===3;
   const inertia=trailing?.84:side?.28:0;
   s.x-=s.k*(s.axis?dy:dx)+inertia*(s.axis?lift:weight);
   constrain(s);
  }
 }
 function step(dt,dx=0,dy=0,weight=0,lift=0){
  advance(Math.max(0,dt));impulse(dx,dy,weight,lift);
  send();return states.some(s=>Math.abs(s.x)+Math.abs(s.v)/s.b>.006);
 }
 const tracks=new Map();
 function seek(fn,t,period){
  const hz=120,n=hz*period;
  if(!tracks.has(fn)){
   const table=[],angles=Array.from({length:n},(_,i)=>{
    const p=fn(i/hz);
    return [p[0],p[1],17*(p[14]||0)+3.4*(p[9]||0)+.58*(p[15]||0),
     2.2*(p[11]||0)+4*(p[10]||0)-4*(p[16]||0)];
   });
   reset();
   for(let i=-n;i<n;i++){
    const j=(i+n)%n,p=angles[(j+n-1)%n],q=angles[j];
    advance(.5/hz);impulse(q[0]-p[0],q[1]-p[1],q[2]-p[2],q[3]-p[3]);advance(.5/hz);
    if(i>=0)table.push(states.map(s=>[s.x,s.v]));
   }
   tracks.set(fn,table);
  }
  const track=tracks.get(fn),u=((t%period)+period)%period*hz,i=Math.floor(u),f=u-i;
  states.forEach((s,j)=>{
   const a=track[i%n][j],b=track[(i+1)%n][j];
   s.x=a[0]+f*(b[0]-a[0]);s.v=a[1]+f*(b[1]-a[1]);
  });
  send();
 }
 const saved=new Float64Array(states.length*2);
 function mixSeek(fn,t,period,strength){
  if(strength<=0)return;
  states.forEach((s,i)=>{saved[2*i]=s.x;saved[2*i+1]=s.v});
  seek(fn,t,period);
  states.forEach((s,i)=>{
   s.x=strength*s.x+(1-strength)*saved[2*i];
   s.v=strength*s.v+(1-strength)*saved[2*i+1];
  });
  send();
 }
 return {reset,step,seek,mixSeek};
}

// Mouth opening and form are separate splines. Zeroes at bilabial
// closures are real contacts. Round the lips before the next vowel
// and retain the preceding shape while the jaw is closing.
function channel(points,t){
 if(t<=0||t>=points.at(-1)[0])return 0;
 const i=points.findIndex(([at])=>at>t);
 const slope=j=>(points[j][1]-points[j-1][1])/(points[j][0]-points[j-1][0]);
 function velocity(j){
  if(j===0||j===points.length-1)return 0;
  const l=slope(j),r=slope(j+1);
  return l*r<=0?0:2*l*r/(l+r);
 }
 const [start,a]=points[i-1],[end,b]=points[i],w=end-start,u=(t-start)/w;
 return a+(b-a)*u*u*(3-2*u)+w*u*(1-u)*((1-u)*velocity(i-1)-u*velocity(i));
}
const gape=[[0,0],[.36,0],[.55,.24],[.68,.075],[.78,0],[.86,0],[1.04,.76],[1.22,.22],[1.37,.46],[1.55,0],[1.83,0],
 [2.02,.58],[2.14,.19],[2.29,.49],[2.47,.06],[2.59,.33],[2.74,.12],[2.92,.52],[3.18,.02],[3.26,0],[3.83,0],
 [4.05,.25],[4.26,.43],[4.38,.02],[4.43,0],[4.5,0],[4.66,.71],[4.84,.24],[5.03,.47],[5.22,.13],[5.33,.34],[5.56,0],[5.99,0],
 [6.18,.45],[6.34,.17],[6.43,0],[6.53,0],[6.65,.48],[6.81,.11],[6.94,.53],[7.13,.22],[7.28,.58],[7.53,.05],[7.73,.28],[7.95,0],[9,0]];
const form=[[0,0],[.32,.02],[.52,.63],[.79,.04],[1.01,-.12],[1.33,.9],[1.61,0],[1.72,0],
 [1.96,-.98],[2.2,-.51],[2.42,.21],[2.58,.92],[2.86,-.31],[3.16,.17],[3.44,0],[3.8,0],
 [4.05,.84],[4.22,.55],[4.43,.02],[4.63,-.11],[4.95,-.83],[5.27,.63],[5.69,0],[5.9,0],
 [6.12,-.76],[6.47,0],[6.62,.74],[6.9,.18],[7.22,-.91],[7.7,.82],[8.21,0],[9,0]];
export function articulation(t){return [channel(gape,t),channel(form,t)]}
