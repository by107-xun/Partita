// Damped response of a moving support. Use the same impulse response
// for sampled animation and for interactive steering. Units: px, degrees, s.
const {sin,cos,exp,sqrt,PI}=Math;
const limit=(x,r)=>r*Math.tanh(x/r);
const rates=[[7.45,.53],[9.5,.49],[8.3,.56],[13.5,.58],[11,.61],[7.2,.64],[5.65,.68],[9.25,.7]];
function drivers(p){
 const turn=(p[0]||0)*(p[8]??1),load=p[14]||0,twist=p[15]||0;
 const bend=p[16]||0,listen=p[17]||0,lean=p[9]||0;
 const scarf=load*22+turn*.53+twist*.83+lean*3.75+listen*4;
 return [load*24+turn*.19+twist*.47,load*23+turn*.29+twist*.6,
   3.4*load-.21*turn-.6*twist,turn*.43+twist+load*6+lean*1.4+listen*9,
   bend*19+listen*6+(p[10]||0)*5-(p[1]||0)*.22,scarf,scarf*.87,
   (p[11]||0)*3.7+(p[10]||0)*6.5+(p[1]||0)*.38-7*bend];
}
function motion(d){
 return {hem:limit(1.91*d[0],18),belt:limit(2.26*d[1],22),flutter:limit(d[2],5),
   wrist:limit(1.37*d[3],10),flex:limit(d[4],9),front:limit(d[5],9),rear:limit(d[6],11),lift:limit(d[7],4)};
}
// Exact free response about a fixed target, underdamped.
function coefficients([omega,z],dt){
 const a=omega*z,w=omega*sqrt(1-z*z),decay=exp(-a*dt);
 const c=cos(w*dt)*decay,s=sin(w*dt)*decay/w;
 return [c+a*s,s,-omega*omega*s,c-a*s];
}
const hz=100;
const table=new WeakMap();
function cycle(fn,period){
 const count=Math.round(period*hz),data=Array.from({length:count},(_,i)=>drivers(fn(i/hz)));
 const k=rates.map(r=>coefficients(r,1/hz)),x=data[0].slice(),v=x.map(()=>0),out=[];
 // One warm-up lap removes the artificial stationary initial condition.
 for(let n=0;n<count*2;n++){
  const i=n%count,p=data[i],q=data[(i+1)%count];
  if(n>=count)out.push(x.map((s,j)=>s-p[j]));
  for(let j=0;j<k.length;j++){
   const [a,b,c,d]=k[j],target=(p[j]+q[j])*.5,dx=x[j]-target;
   x[j]=target+a*dx+b*v[j];v[j]=c*dx+d*v[j];
  }
 }
 return out;
}
export function response(fn,time,period=9){
 if(!table.has(fn))table.set(fn,cycle(fn,period));
 const data=table.get(fn),f=((time%period+period)%period)*hz,i=Math.floor(f),u=f-i;
 return motion(data[i%data.length].map((x,j)=>x+(data[(i+1)%data.length][j]-x)*u));
}
export function interactive(){
 let x=null,v,last=0;
 return {
  reset(p,t){x=drivers(p);v=x.map(()=>0);last=t},
  step(p,t){
   if(!x)this.reset(p,t);
   const dt=Math.max(0,(t-last)*.001);last=t;
   const goal=drivers(p),d=goal.map((target,j)=>{
    const [a,b,c,k]=coefficients(rates[j],dt),delta=x[j]-target;
    x[j]=target+a*delta+b*v[j];v[j]=c*delta+k*v[j];return x[j]-target;
   });
   return {...motion(d),active:d.some((r,i)=>Math.abs(r)+Math.abs(v[i])*.09>.008)};
  }
 };
}
