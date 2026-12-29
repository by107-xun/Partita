import * as T from 'three';
import {rigUniforms,transform} from './skeleton.js';
import {reachUniforms} from './reach.js';

// Bind the alternate sleeve directly to the clavicle and ribs. Only one
// set of left-arm drawables is ever visible, including in paused frames.
export function makeScarfPose(scene,img,study){
 const down=scene.children.filter(o=>/^(Sleeve • left|Sleeve bend L|Cuff lining L|Knit cuff L|Palm L|Finger L \d)$/.test(o.name));
 if(down.length!==5)throw Error('Missing original arm layers '+down.length);
 const tex=new T.Texture(img);tex.flipY=false;tex.anisotropy=4;tex.needsUpdate=true;
 const pose={value:[0,0,0]};
 const material=new T.ShaderMaterial({
  uniforms:{...rigUniforms,pose,study,tex:{value:tex}},
  transparent:true,depthWrite:true,side:T.DoubleSide,
  vertexShader:`
  varying vec2 st;
  varying vec3 surface;
  uniform mat4 ribBone,clavL;
  uniform vec3 pose;
  void main(){
    st=uv;
    vec3 p=position;
    // Front of folded forearm, with a separate follow-through at the elbow.
    float fore=smoothstep(650.,815.,uv.x*1024.+uv.y*630.);
    float palm=smoothstep(.50,.82,uv.x)*(1.-smoothstep(.27,.48,uv.y));
    float tip=smoothstep(.78,.89,uv.x)*(1.-smoothstep(.22,.32,uv.y));
    float lever=fore*clamp((p.y+358.)/240.,.0,1.);
    float slack=pose.x;
    p.xy+=vec2(-6.,-8.)*slack*lever;
    p.xy+=vec2(5.,7.)*pose.z*lever;
    p.xy+=vec2(-1.5,-2.1)*tip*pose.y;
    p.z+=5.*pose.z*palm-2.5*pose.y*tip;
    float elbow=smoothstep(.49,.83,st.y);
    p.xy+=vec2(3.*pose.z-4.*slack,1.5*pose.z-2.*slack)*elbow;
    vec4 world=mix(clavL*vec4(p,1.),ribBone*vec4(p,1.),fore);
    surface=world.xyz;
    gl_Position=projectionMatrix*viewMatrix*world;
  }`,
  fragmentShader:`
  uniform sampler2D tex;
  uniform float study;
  varying vec2 st;
  varying vec3 surface;
  void main(){
    vec4 paint=texture2D(tex,st);
    if(paint.a<.11)discard;
    vec3 n=normalize(cross(dFdx(surface),dFdy(surface)));
    vec3 c=(paint.rgb-.5)*1.055+.5;
    c*=.98+.02*n.z;
    c.rb+=vec2(-.012,.006)*(1.-smoothstep(.41,.62,st.x)*(1.-smoothstep(.2,.34,st.y)));
    float light=.55+.36*max(0.,dot(n,normalize(vec3(-.4,.6,.73))));
    gl_FragColor=vec4(mix(c,vec3(light),study),smoothstep(.1,.87,paint.a));
  }`});
 const coords=[],uv=[],tri=[],nx=84,ny=132;
 const ease=x=>{x=Math.min(1,Math.max(0,x));return x*x*(3-2*x)};
 for(let j=0;j<=ny;j++)for(let i=0;i<=nx;i++){
  const u=i/nx,v=j/ny,x=u*1024,y=v*1536,k=j*(nx+1)+i;
  const band=x+.41*y;
  const fore=ease((band-650)/165);
  const round=Math.sqrt(Math.max(0,1-((x+.49*y-941)/206)**2));
  const upper=Math.sqrt(Math.max(0,1-((x+.19*y-455)/189)**2));
  const z=(-11+42*upper)*(1-fore)+(94+34*round-12*ease((x-680)/188))*fore;
  // Let the back of the cap tuck underneath the original lapel.
  const cap=(1-fore)*(1-ease((y-300)/615));
  const strap=fore*ease((y-491)/135)*(1-ease((y-825)/353));
  const across=x+.52*y-949;
  coords.push(392+(x-420)*.189+9*cap-504+.017*across*strap,205-(349+(y-265)*.212+5*cap-5*fore+.008*across*strap),z);uv.push(u,v);
  if(i&&j)tri.push(k-nx-2,k-nx-1,k,k-nx-2,k,k-1);
 }
 const geo=new T.BufferGeometry();
 geo.setAttribute('position',new T.Float32BufferAttribute(coords,3));
 geo.setAttribute('uv',new T.Float32BufferAttribute(uv,2));geo.setIndex(tri);
 const up=new T.Mesh(geo,material);up.name='Scarf hold';scene.add(up);
 return (rig,arm,close,tug)=>{
  up.visible=arm>=.5;
  for(const m of down)m.visible=!up.visible;
  if(!up.visible)return;
  const slack=(1-arm)*2;
  pose.value=[slack,close,tug];
  const mark=(x,y,z)=>transform(rig.bones.ribBone,[x-504,205-y,z]);
  const l=rig.landmarks;
  l.elbowL=mark(369+3*tug-4*slack,546,94);
  l.wristL=mark(440+4*tug-5*slack,396-5*tug+5*slack,109);
  l.fingersL=mark(478+5*tug-6*slack,321-7*tug+8*slack,95);
  reachUniforms.contactL.value=mark(451+4*tug,351-6*tug,109);
  reachUniforms.action.value=[tug,0,0];
 };
}
