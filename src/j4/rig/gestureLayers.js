import * as T from 'three';
import {rigUniforms,transform} from './skeleton.js';
import {reachUniforms,spectacle} from './reach.js';
import {makeScarfPose} from './scarfPose.js';

const ease=x=>{x=Math.min(1,Math.max(0,x));return x*x*(3-2*x)};
const bell=x=>Math.sqrt(Math.max(0,1-x*x));
const armSet=(scene,side)=>scene.children.filter(m=>m.name==='Sleeve • '+(side==='L'?'left':'right')||
 new RegExp('^(Sleeve bend |Cuff lining |Knit cuff |Palm |Finger )'+side+'( |$)').test(m.name));

// Relief of the bent sleeve, including a clavicle cap behind the raised wrist.
// X and Y are the original paint coordinates, independent of render resolution.
function glassesPoint(x,y){
 const fore=ease((y*.51+300-x)/80);
 const hood=(1-fore)*(1-ease((y-480)/635));
 const cap=bell((x-.10*y-548)/210);
 const tube=bell((x-.375*y-143)/175);
 const z=(1-fore)*(1+39*cap)+fore*(102+29*tube-27*(1-ease((y-80)/430)));
 const hand=1-ease((y-480)/211);
 const band=fore*ease((y-484)/150)*(1-ease((y-807)/345));
 const across=x-.409*y-116;
 return [564+(x-84)*(.205-.011*hand)-30*hood+.028*band*across,
  225+(y-79)*.216+53*hood+21*ease((y-722)/650)-.009*band*across-7*fore*ease((y-80)/438)*(1-ease((y-543)/428)),z,fore];
}
// Painted edge at the gap between upper sleeve and buckle. Each pair
// gives image row and distance to the outer edge of the near sleeve.
const seam=[[0,223],[412,226],[468,251],[518,263],[528,277],[559,296],
 [614,321],[660,345],[707,400],[761,436],[842,490],[915,576],[1040,640],[1255,680]];
function warmPoint(x,y){
 const dx=x-625;
 // The inner upper sleeve sits behind both lapel and scarf tails.
 // The front surface crosses the sleeve at the outside seam of the cuff.
 const i=seam.findIndex(row=>row[0]>y);
 const [lo,d0]=seam[i-1],[hi,d1]=seam[i];
 const limit=d0+(d1-d0)*(y-lo)/(hi-lo);
 const fore=ease((limit+10-Math.abs(dx))/20);
 const edge=1-ease((y-260)/575);
 const upper=bell((Math.abs(dx)-444)/186);
 const roll=bell((Math.abs(dx)-.48*y+71)/183);
 // The inward edge is behind the painted lapel until the folded cuff
 // passes over it. Do not let the cap poke through the scarf.
 const inner=1-ease((Math.abs(dx)-286)/109);
 const z=(1-fore)*(-9+37*upper-70*inner)+fore*(125+34*roll+9*edge);
 const along=ease((y-410)/620);
 return [511+dx*(.239+.046*along),326+(y-101)*.244+6*edge*(1-fore),z,fore];
}
function earPoint(x,y){
 // Keep the complete skin contour in front. The shoulder cap begins
 // beyond the wrist, in the transparent gap between cuff and shoulder.
 const seam=586-.85*(y-407)+28*(1-ease((y-320)/80));
 const edge=seam+(563-.192*(y-594)-seam)*ease((y-461)/108);
 const fore=Math.max(1-ease((y-328)/57),ease((edge+11-x)/22));
 const cap=(1-fore)*(1-ease((y-458)/530));
 const depth=(1-fore)*(3+27*bell((x-629)/187))+fore*(100+32*bell((x+.183*y-542)/148));
 const hand=1-ease((y-396)/254);
 const trim=(y-44)*.033*(1-ease((y-550)/655));
 const band=ease((y-450)/140)*(1-ease((y-860)/382))*fore;
 const across=x+.21*y-538;
 return [413+(x-669)*(.221-.019*hand)-12*cap+.034*band*across,
  183+(y-44)*.233-trim*fore+78*cap+22*ease((y-432)/70)*(1-ease((y-521)/42))*(1-fore)+.007*band*across,depth,fore];
}
function cuffPoint(x,y){
 const fore=ease((y+.23*x-840)/54),drop=ease((y-135)/815);
 const z=(-8+32*bell((x-190)/154))*(1-fore)+fore*(127+36*bell((y+.178*x-1009)/147));
 const wrist=ease((x-739)/140);
 const band=fore*ease((x-372)/178)*(1-ease((x-763)/96));
 return [406+.235*(x-202)-43*drop-.026*(x-816)*wrist,
 350+(y-132)*.241-.05*(x-206)*fore+.017*band*(y+.178*x-954)-.013*wrist*(y-797),z,fore];
}
function layer(scene,img,study,warm,kind=0){
 const texture=new T.Texture(img);texture.flipY=false;texture.anisotropy=4;texture.needsUpdate=true;
 const delta={value:[0,0,0]},phase={value:[0,0,0]};
 const material=new T.ShaderMaterial({
  uniforms:{...rigUniforms,delta,phase,study,tex:{value:texture}},defines:{WARM:+warm,KIND:kind},
  transparent:true,side:T.DoubleSide,depthWrite:true,
  vertexShader:`
  attribute float frontWeight;
  varying vec2 st;
  varying vec3 surface;
  uniform mat4 clavL,clavR,ribBone;
  uniform vec3 delta,phase;
  void main(){
   st=uv;
   float front=frontWeight;
   vec3 p=position;
   float slack=phase.x, hold=phase.y, slide=phase.z;
   #if KIND == 1
    float wrist=front*(1.-smoothstep(.30,.84,uv.y));
    float fingertip=front*(1.-smoothstep(.12,.37,uv.y));
    float elbow=smoothstep(.5,.88,uv.y);
    p.xy+=vec2(-7.,-15.)*wrist*slack+vec2(-5.*slack+2.*slide,-5.*slack)*elbow;
    p.xy+=vec2(-13.*slide,8.*slide)*wrist+vec2(-2.4,-3.6)*hold*fingertip;
    vec4 world=mix(clavL*vec4(p,1.),ribBone*vec4(p,1.),front);
    world.xyz+=wrist*delta;
   #elif KIND == 2
    // The sleeve rolls around the crook of the elbow. The knuckles
    // follow a slightly smaller arc than the buckle.
    float part=smoothstep(.09,.44,uv.x)*front;
    float theta=part*(-.23*slack+.127*slide);
    vec2 joint=vec2(-141.,-340.);
    mat2 rot=mat2(cos(theta),sin(theta),-sin(theta),cos(theta));
    p.xy=joint+rot*(p.xy-joint);
    p.y-=4.2*slide*smoothstep(.67,.94,st.x);
    p.z+=10.*slide*part;
    vec4 world=mix(clavL*vec4(p,1.),ribBone*vec4(p,1.),front);
   #elif WARM
    float side=smoothstep(.43,.57,uv.x);
    float hands=front*(1.-smoothstep(.33,.75,uv.y));
    float elbow=smoothstep(.48,.84,uv.y);
    float signX=side*2.-1.;
    // One common anchor keeps the cupped palms together. Opposite
    // roll at the wrists transmits a little pressure into each sleeve.
    p.x+=hands*(slide*2.1+hold*.7);
    p.y+=hands*(8.*hold+1.9*slide+signX*slide*1.35-19.*slack);
    p.z+=hands*(hold*4.+signX*slide*1.4);
    p.xy+=vec2(signX*(slack*10.-hold*5.),-5.*slack+2.*hold)*elbow;
    vec4 shoulder=mix(clavL*vec4(p,1.),clavR*vec4(p,1.),side);
    vec4 world=mix(shoulder,ribBone*vec4(p,1.),front);
    // Smooth the lateral movement across the fold. A hard depth break
    // must not pull neighbouring UVs apart when the shoulders rise.
    float across=1.-smoothstep(.15,.33,abs(st.x-.5)-.55*max(0.,st.y-.45));
    vec4 pin=vec4(p.xy,30.+83.*across,1.);
    world.xy=mix(mix(clavL*pin,clavR*pin,side),ribBone*pin,across).xy;
   #else
    float palm=front*(1.-smoothstep(.23,.82,uv.y));
    float elbow=smoothstep(.57,.86,uv.y);
    p.xy+=vec2(12.,-17.)*slack*palm+vec2(5.*slack-3.*hold,-6.*slack+1.6*slide)*elbow;
    p.z+=2.*hold*elbow;
    vec4 world=mix(clavR*vec4(p,1.),ribBone*vec4(p,1.),front);
    world.xyz+=palm*delta;
   #endif
   surface=world.xyz;
   gl_Position=projectionMatrix*viewMatrix*world;
  }`,
  fragmentShader:`
  varying vec3 surface;
  varying vec2 st;
  uniform sampler2D tex;
  uniform float study;
  void main(){
   vec4 paint=texture2D(tex,st);
   if(paint.a<.20)discard;
   vec3 n=normalize(cross(dFdx(surface),dFdy(surface)));
   vec3 c=(paint.rgb-.5)*1.038+.5;
   c*=.977+.023*n.z;
   // A shared warm tint in the skin only, leaving the blue-grey wool alone.
   float skin=smoothstep(.03,.098,paint.r-paint.b);
   c+=skin*vec3(.009,.006,.004);
   #if KIND == 1
    c+=skin*vec3(-.004,.005,.004);
   #endif
   c.rb+=vec2(-.008,.005)*smoothstep(.33,.48,st.y);
   float light=.55+.36*max(0.,dot(n,normalize(vec3(-.4,.6,.73))));
   gl_FragColor=vec4(mix(c,vec3(light),study),smoothstep(.2,.9,paint.a));
  }`});
 const nx=warm?254:94,ny=warm?235:134,uv=[],pos=[],front=[],index=[];
 for(let j=0;j<=ny;j++)for(let i=0;i<=nx;i++){
  const u=i/nx,v=j/ny,k=j*(nx+1)+i;
  const [x,y,z,f]=(kind===1?earPoint:kind===2?cuffPoint:warm?warmPoint:glassesPoint)(u*img.naturalWidth,v*img.naturalHeight);
  pos.push(x-504,205-y,z);uv.push(u,v);front.push(f);
  if(i&&j)index.push(k-nx-2,k-nx-1,k,k-nx-2,k,k-1);
 }
 const geo=new T.BufferGeometry();
 geo.setAttribute('position',new T.Float32BufferAttribute(pos,3));
 geo.setAttribute('uv',new T.Float32BufferAttribute(uv,2));
 geo.setAttribute('frontWeight',new T.Float32BufferAttribute(front,1));geo.setIndex(index);
 const mesh=new T.Mesh(geo,material);mesh.name=kind===1?'Tuck hair':kind===2?'Check cuff':warm?'Cupped hands':'Adjust glasses';scene.add(mesh);
 return {mesh,phase,delta};
}

export function makeGestures(scene,images,study){
 const left=armSet(scene,'L'),right=armSet(scene,'R');
 if(left.length!==5||right.length!==5)throw Error('Arm group changed');
 const scarf=makeScarfPose(scene,images[0],study);
 const specs=layer(scene,images[1],study,false),mitts=layer(scene,images[2],study,true);
 const hair=layer(scene,images[3],study,false,1),cuff=layer(scene,images[4],study,false,2);
 return (rig,p,show)=>{
  const [a,b,c,hold,slide,d=0,e=0]=p.slice(18),strength=Math.max(a,b,c,d,e);
  const slack=Math.min(1,Math.max(0,2*(1-strength)));
  const marks=rig.landmarks;
  const at=(x,y,z)=>transform(rig.bones.ribBone,[x-504,205-y,z]);
  scarf(rig,show&&a?Math.max(.5,a):0,hold,slide);
  specs.mesh.visible=show&&b>0;mitts.mesh.visible=show&&c>0;
  for(const m of right)m.visible=!specs.mesh.visible&&!mitts.mesh.visible;
  hair.mesh.visible=show&&d>0;cuff.mesh.visible=show&&e>0;
  if(mitts.mesh.visible||hair.mesh.visible||cuff.mesh.visible)for(const m of left)m.visible=false;
  if(!show)return;
  if(d){
   const base=at(413,183,112);
   const dx=rig.offset[0]-base[0]-90+.55*p[0];
   const dy=rig.offset[1]-base[1]+20-.45*p[1];
   hair.delta.value=[dx,dy,0];hair.phase.value=[slack,hold,slide];
   marks.elbowL=at(328-4*slack,479+6*slack,100);
   marks.wristL=at(362+dx-13*slide-7*slack,277-dy-8*slide+15*slack,108);
   marks.fingersL=at(412+dx-15*slide-7*slack,190-dy-8*slide+15*slack,115);
  }else if(e){
   cuff.phase.value=[slack,hold,slide];
   marks.elbowL=at(363,546,108);
   marks.wristL=at(510,484+33*slack-19*slide,137);
   marks.fingersL=at(579,480+53*slack-24*slide,140);
   reachUniforms.contactL.value=marks.wristL;
  }else if(b){
   const lift=slide*3.9;
   const target=spectacle(rig,p,lift);
   const base=at(...glassesPoint(84,79).slice(0,3));
   const pad=[target[0]+.6,target[1]-.45,target[2]+19];
   const diff=pad.map((k,i)=>k-base[i]);
   specs.delta.value=diff;specs.phase.value=[slack,hold,slide];
   reachUniforms.action.value=[0,lift,0];
   marks.elbowR=at(682+5*slack,500+6*slack,106);
   marks.wristR=at(617+diff[0]*.87+10*slack,318-diff[1]*.87+15*slack,110);
   marks.fingersR=[pad[0]+12*slack,pad[1]-17*slack,pad[2]];
   reachUniforms.contactR.value=at(601+diff[0],273-diff[1],105);
  }else if(c){
   mitts.phase.value=[slack,hold,slide];
   for(const key of ['L','R']){
    const s=key==='L'?-1:1;
    marks['elbow'+key]=at(511+s*(119+10*slack-5*hold),545+5*slack,89);
    marks['wrist'+key]=at(511+s*28,414+19*slack-8*hold,128);
    marks['fingers'+key]=at(511+2*slide+s*9,347+19*slack-8*hold,144);
    reachUniforms['contact'+key].value=at(511+s*16,365+19*slack-8*hold,132);
   }
   reachUniforms.action.value=[0,0,hold];
  }
 };
}
