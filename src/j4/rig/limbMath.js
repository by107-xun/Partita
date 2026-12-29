const {PI,cos,sin,sqrt,hypot,min,max,abs}=Math,deg=PI/180;
export const plus=(a,b)=>a.map((v,i)=>v+b[i]),sub=(a,b)=>a.map((v,i)=>v-b[i]),scale=(a,s)=>a.map(v=>v*s);
export const dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0),length=a=>hypot(...a);
export const unit=a=>scale(a,1/max(length(a),1e-8)),cross=([a,b,c],[x,y,z])=>[b*z-c*y,c*x-a*z,a*y-b*x];
