import * as T from 'three';
import {rigUniforms} from './skeleton.js';
import {study} from './material.js';

// The two relaxed hands are painted in the original J4 sheet. Bind their
// own drawing coordinates to the palm bone, including the line between
// fingers. The cuff occludes the hidden extension of the wrist.
export function restHand(grid,scene,side,tex){
 const key=side<0?'L':'R';
 const flex={value:0};
 const mat=new T.ShaderMaterial({
  uniforms:{tex,palm:rigUniforms['palm'+key],fore:rigUniforms['fore'+key],sideSign:{value:side},study,flex},
  side:T.DoubleSide,transparent:true,depthWrite:true,
  vertexShader:`
  varying vec2 st;
  varying vec3 surface;
  uniform mat4 palm,fore;
  uniform float sideSign,flex;
  void main(){
   st=uv;
   vec3 p=position;
   // The thumb hangs in front. Curl the fingertips about the knuckles,
   // preserving the uninterrupted ink contours on the back of the hand.
   float thumb=smoothstep(268.,280.,uv.x)*smoothstep(780.,803.,uv.y);
   float len=max(0.,uv.y-784.);
   float angle=flex*mix(.23,.12,thumb)*smoothstep(0.,48.,len);

   p.y+=len*(1.-cos(angle));
   p.z+=len*sin(angle);
   p.x-=sideSign*flex*len*mix(.073,-.028,thumb);
   float pivot=smoothstep(732.,761.,uv.y);
   vec4 w=mix(fore*vec4(p,1.),palm*vec4(p,1.),pivot);
   surface=w.xyz;
   gl_Position=projectionMatrix*viewMatrix*w;
  }`,
  fragmentShader:`
  uniform sampler2D tex;
  uniform float sideSign,study;
  varying vec2 st;
  varying vec3 surface;
  float maskAt(vec3 rgb){
   float ink=min(rgb.g,rgb.b);
   return max(smoothstep(.017,.046,rgb.r-ink),1.-smoothstep(.77,.902,ink));
  }
  void main(){
   float x=st.x,y=st.y;
   float base=755.+.425*(x-290.);
   if(y>764.&&x>max(283.,306.-.45*(y-764.)))discard;
   vec2 sampleAt=vec2(sideSign>0.?1017.-x:x,max(y,base+3.));
   vec3 pigment=texture2D(tex,sampleAt/vec2(1024.,1536.)).rgb;
   vec2 at=sampleAt/vec2(1024.,1536.);
   vec2 d=clamp(fwidth(sampleAt)*.36,vec2(.21),vec2(.76))/vec2(1024.,1536.);
   float a=.25*(maskAt(texture2D(tex,at+d).rgb)+maskAt(texture2D(tex,at-d).rgb)
               +maskAt(texture2D(tex,at+vec2(d.x,-d.y)).rgb)+maskAt(texture2D(tex,at+vec2(-d.x,d.y)).rgb));
   // Preserve pale highlights inside the hand. Only the outer paper
   // and open gaps between fingers should be transparent.
   float thumbX=285.5-.39*(y-794.);
   float thumb=1.-smoothstep(3.25,4.35,abs(x-thumbX));
   thumb*=smoothstep(778.,784.,y)*(1.-smoothstep(813.,815.,y));
   float heel=1.-smoothstep(13.,16.,length((st-vec2(273.,773.))*vec2(.75,1.52)));
   float sideEdge=255.-.303*(y-779.);
   float indexBand=smoothstep(sideEdge-.5,sideEdge+1.,x)*(1.-smoothstep(263.,267.,x))*smoothstep(774.,781.,y)*(1.-smoothstep(796.,804.,y));
   a=max(a,max(thumb,max(heel,indexBand)));
   if(y<778.){
    float left=275.8-.744*(y-747.);
    float right=307.2-.405*(y-762.);
    float bound=min(x-left,right-x);
    float upper=1.-smoothstep(773.,778.,y);
    a=mix(a,smoothstep(.62,1.48,bound),upper);
    vec3 shade=mix(vec3(.645,.441,.447),vec3(.861,.739,.72),smoothstep(0.,2.4,bound));
    pigment=mix(shade,pigment,smoothstep(2.,10.,y-base));
    pigment=mix(pigment,vec3(.618,.422,.431),upper*(1.-smoothstep(.8,2.18,bound)));
   }
   if(a<.055)discard;
   // Suppress the light paper fringe at the fine ink outline.
   pigment=mix(vec3(.674,.487,.486),pigment,smoothstep(.3,.94,a));
   pigment+=vec3(.019,.013,.011);
   // Preserve the dark contour between skin and the cuff lining.
   if(y>770.){
    float boundary=1.-smoothstep(.3,.98,a);
    pigment=mix(pigment,vec3(.66,.472,.466),.88*boundary);
   }
   vec3 n=normalize(cross(dFdx(surface),dFdy(surface)));
   vec3 color=pigment*(.975+.025*abs(n.z));
   float light=.52+.38*max(0.,dot(n,normalize(vec3(-.4,.6,.73))));
   gl_FragColor=vec4(mix(color,vec3(light),study),a);
  }`});
 const mesh=grid(52,80,(a,b)=>{
  const x=239+76*a,y=722+131*b;
  const mid=290-.41*(y-754);
  const reach=ease(751,819,y);
  const depth=11*Math.sqrt(Math.max(0,1-((x-mid)/22)**2));
  const z=30+depth+6*(1-ease(746,766,y))-3*reach+6*ease(782,813,y)*ease(269,282,x);
  return [504+4+side*214-side*(x-290),y-4.,z,x,y];
 },mat,scene);
 mesh.name='Palm '+key;
 mesh.frustumCulled=false;
 return hand=>{flex.value=hand.relax||0};
}
function ease(a,b,x){const t=Math.min(1,Math.max(0,(x-a)/(b-a)));return t*t*(3-2*t)}
