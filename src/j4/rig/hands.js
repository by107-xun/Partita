import {restHand} from './restHand.js';
const {cos,sin,max,min,PI}=Math;
const ease=(a,b,v)=>{const s=max(0,min(1,(v-a)/(b-a)));return s*s*(3-2*s)};
export function makeHands({grid,mat,scene,smooth}){
 const updates=[];
 for(const side of [-1,1]){
  const tag=side<0?'L':'R',left=side<0;
  const wool=mat('forearm'+tag);
  // The rounded end remains under the upper sleeve at small bends and
  // supplies the elbow silhouette when the forearm crosses the chest.
  const contour=[[-41,.4],[-38,15],[-31,26],[-19,34],[-8,38.5],[0,40.1],[14,39.2],[32,39.9],[58,40.6],
   [88,42.8],[106,43.8],[118,42.6],[124,45.5],[137,46],[145,42.9],[158,42.6],[180,39.9],[191,39.1],[194,38.5]];
  const outer=(a,b)=>{
   const along=-41+b*235,theta=2*PI*a;
   const radius=smooth(contour,along);
   const u=sin(theta),v=cos(theta);
   const crease=sin(.124*along+2.1*u*side+.45*v)*2.3*(1-ease(0,64,along));
   const r=(radius+crease*ease(-32,-6,along))*(1-.048*ease(42,142,along));
   const w=u*r,z=v*r*.96;
   // Map the illustrated strap around the wrist, including its reverse
   // side. Its centre line slopes across the original drawing.
   const h=max(0,along),fraction=h/194;
   const mid=left?366-73*fraction:661+64*fraction;
   const x=mid+w*(.63+.25*ease(31,119,h));
   const y=567+fraction*189+min(0,along)*.48-side*w*.321-6.8*ease(148,194,h);
   return [504+w,205-along,z,x,y];
  };
  grid(80,88,outer,wool,scene).name='Sleeve bend '+tag;
  grid(80,20,(a,b)=>{
   const r=38.5-38.4*b;
   return [504+r*sin(2*PI*a),205-(194-38*b),.96*r*cos(2*PI*a),700,-b-1];
  },wool,scene).name='Cuff lining '+tag;
  // Sweater under the outer coat. The cuff hides the wrist joint
  // even with the sleeve opening facing the camera.
  grid(100,20,(a,b)=>{
   const angle=2*PI*a, rib=cos(22*angle);
   const r=24+.45*rib+3.6*(1-b)-11*ease(.68,1,b);
   const end=171+24*b+1.5*sin(angle+.65);
   return [504+r*sin(angle),205-end,.97*r*cos(angle),rib,-3-b];
  },wool,scene).name='Knit cuff '+tag;
  updates.push([tag,restHand(grid,scene,side,wool.uniforms.tex)]);
 }
 return arms=>{for(const [id,fn] of updates)fn(arms[id])};
}
