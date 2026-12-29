import {transform} from './skeleton.js';
import {plus,sub,dot,scale,length,unit,cross} from './limbMath.js';
export {plus,sub,dot,scale,length,unit,cross} from './limbMath.js';
const {cos,sin}=Math,deg=Math.PI/180;
const reject=(v,n)=>sub(v,scale(n,dot(v,n)));
function frame(at,x,y,z){return new Float32Array([...x,0,...y,0,...z,0,...at,1])}
const X=[1,0,0],Y=[0,1,0],Z=[0,0,1];
const matrix=()=>({value:frame([0,0,0],X,Y,Z)});
export const reachUniforms={brushHair:{value:0},sleeveL:matrix(),sleeveR:matrix(),
 action:{value:[0,0,0]},contactL:{value:[0,0,0]},contactR:{value:[0,0,0]}};
function rotateZ([x,y,z],a){return [x*cos(a)-y*sin(a),y*cos(a)+x*sin(a),z]}
export function spectacle(r,p,lift){
 const q=rotateZ([60,-20+lift,71-22],-.091),yaw=p[0]*deg,pitch=-p[1]*deg;
 const v=[cos(yaw)*q[0]+sin(yaw)*q[2],q[1],cos(yaw)*q[2]-sin(yaw)*q[0]];
 const w=rotateZ(v,.091+r.neckRoll);
 return plus([w[0],w[1]*cos(pitch)-w[2]*sin(pitch),22+w[1]*sin(pitch)+w[2]*cos(pitch)],r.offset);
}

// Build only the hanging sleeve and relaxed fingers. The full bent
// sleeves belong to gestureLayers and never use a reach trajectory.
export function restingArms(r){
 const result={action:[0,0,0]},m=r.landmarks;
 for(const side of [-1,1]){
  const key=side<0?'L':'R',elbow=m['elbow'+key],wrist=m['wrist'+key];
  const along=unit(sub(wrist,elbow)),across=unit(reject(X,along));
  // Match the long fingertip on the original drawing, including the
  // distal bend, so the skeleton overlay follows the rendered hand.
  const relax=r.relax[key],angle=.23*relax;
  const palm=r.bones['palm'+key];
  m['fingers'+key]=transform(palm,[4+side*(237-61*.073*relax),-636+61*(1-cos(angle)),36+61*sin(angle)]);
  const contact=transform(palm,[4+side*230,-585,40]);
  result[key]={sleeve:frame(elbow,across,along,cross(along,across)),contact,
   side,relax:r.relax[key],u:0,kind:'rest',tip:null,close:0,slide:0,elbow,wrist,along};
 }
 return result;
}
export function bindReach(s){
 reachUniforms.action.value=s.action;
 for(const key of ['L','R']){
  const h=s[key];
  reachUniforms['sleeve'+key].value=h.sleeve;
  reachUniforms['contact'+key].value=h.contact;
 }
}
