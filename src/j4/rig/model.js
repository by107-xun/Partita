import {smooth} from './locks.js';
import {makeHands} from './hands.js';
import {buildBody} from './body.js';
import {expressions} from './features.js';
import * as T from 'three';
import {materials,jawTurn,headPose} from './material.js';
const {sin,cos,PI,sqrt,max,min,exp,abs}=Math, tau=2*PI;
const clamp=(a,l=0,h=1)=>max(l,min(a,h)),mix=(a,b,s)=>a+s*(b-a),sq=a=>a*a;
function profile(rows,x,col=1){
 let i=1;while(i<rows.length-1 && rows[i][0]<x)i++;
 const a=rows[i-1],b=rows[i],s=clamp((x-a[0])/(b[0]-a[0]));
 return mix(a[col],b[col],s);
}
const P=(x,y,z)=>new T.Vector3(x-504,205-y,z);
export function makeHead(scene,img,paint){
 const head=new T.Group();scene.add(head);head.name='J4 • cranium';
 const mat=materials(img,paint),art=mat(),hair=mat('hair'),umber=mat('plain',[.224,.194,.226]),wire=mat('wire');
 function place(geometry,material,parent=head){
 const mesh=new T.Mesh(geometry,material);parent.add(mesh);return mesh;
 }
 function grid(m,n,fn,material=art,parent=head){
 const pos=[],uv=[],indices=[],slack=[];
 for(let j=0;j<=n;j++)for(let i=0;i<=m;i++){
 const [x,y,z,u=x,v=y,room]=fn(i/m,j/n);if(room!==undefined)slack.push(room);pos.push(x-504,205-y,z);uv.push(u,v);
 if(i&&j){const k=j*(m+1)+i;indices.push(k-m-2,k-m-1,k,k-m-2,k,k-1)}
 }
 const geo=new T.BufferGeometry();
 geo.setAttribute('position',new T.Float32BufferAttribute(pos,3));if(slack.length)geo.setAttribute('clearance',new T.Float32BufferAttribute(slack,1));
 geo.setAttribute('uv',new T.Float32BufferAttribute(uv,2));geo.setIndex(indices);geo.computeVertexNormals();
 return place(geo,material,parent);
 }
 function line(points,r,material=umber,parent=head){
 const curve=new T.CatmullRomCurve3(points.map(p=>P(...p)));
 return place(new T.TubeGeometry(curve,points.length*6,r,8,false),material,parent)
 }
 function oval(cx,cy,cz,rx,ry,rz,material,parent=head,uv=(x,y)=>[x,y]){
 return grid(64,36,(a,b)=>{
 const h=PI*(b-.5),x=cx+rx*cos(h)*sin(tau*a),y=cy+ry*sin(h),z=cz+rz*cos(h)*cos(tau*a);
 return [x,y,z,...uv(x,y,z)]},material,parent)}
 // The jaw cross sections narrow towards a rounded chin. Eye sockets and
 // nose have local depth. Expression weights are shared with the facial surfaces.
 const jaw=[[-130,1,0],[-105,52,45],[-75,77,69],[-46,81,73],[-19,79,74],[0,74,74],[16,68,74],[27,62,73],[37,55,72],[45,48,71],[53,38,70.4],[61,25,68],[68,12,65.5],[71,6,64.2],[72,0,63.4]];
  function depth(x,y,cosine){
 const u=(x-503-.12*(y-215))/1.01728,v=y-215+.144*u,r=smooth(jaw,v);
 const facing=cosine??sqrt(max(0,1-sq(u/max(.001,r))));
 const bulge=(cx,cy,rx,ry)=>exp(-sq((x-cx)/rx)-sq((y-cy)/ry));
 // The original marks are a small glint and a dot. Keep the bridge
 // low and broad so a turned nose never draws a dark crescent.
 const nose=6.05*bulge(503,240,9.3,7.4)+2.88*bulge(501.6,232,8.4,15);
 const eyes=1.35*(bulge(463,219,18,12)+bulge(544,207,18,12));
 // Broad orbital plane transitioning into receding temples.
 const q=1-facing,loss=facing<0?.86-.88*facing:(.26+.23*clamp((v-6)/38))*q+(.60-.23*clamp((v-6)/38))*q**3.8;
 // A cheekbone forward of the socket, a slight hollow below, then
 // the muzzle. The outline stays soft, but its tangent turns in depth.
 const cheek=2.96*exp(-sq((abs(u)-42)/18)-sq((v-19)/11))
            -.95*exp(-sq((abs(u)-37)/18)-sq((v-33)/10));
 const z=smooth(jaw,v,2)-r*loss+max(0,facing)*(nose+eyes+cheek+2.26*bulge(507,261,15,8));
 return z;
 }
 // Registration of the frontal drawing only. Its left cheek indentation
 // is in image space and must not be baked into the turning mandible.
 const cheeks=[[209,0,0],[223,1,1.7],[238,4.4,2.4],[249,3,4.5],
 [258,-.77,4.85],[265,-3.6,4.5],[270,-4.6,3.6],[275,-4.14,2.7],
 [280,-2.9,.7],[284,-1.5,.22],[288,-.2,.28]];
 // Local sections, measured down the tilted midline. Preserve the soft
 // angle below the cheekbone and roll both sides into the same chin pad.
 const fullness=[[-12,0],[0,-.65],[12,-.62],[23,.24],[34,2.15],
 [46,4.18],[54,4.18],[60,3.08],[66,1.85],[70,.92],[72,0]];
 const profilePositions=[];
 const face=grid(240,168,(a,b)=>{
 const v=72-202*sq(1-b),r=smooth(jaw,v),u=r*sin(tau*a),x=503+u+.12*v,y=215+v-.144*u;
 // The mandibular angle sits above the chin. Keep features registered
 // on the front surface while pulling the underside up toward the ear.
 const z=depth(x,y,cos(tau*a)),t=clamp((v-4)/48);
 const depthDelta=max(0,smooth(jaw,v,2)-z);
 const lift=t*t*(3-2*t)*depthDelta*depthDelta/(depthDelta+7)*.275;
 const height=y-lift;
 const side=clamp(abs(u)/max(12,.8*r));
 const blend=side*side*(3-2*side);
 const widen=smooth(cheeks,height,u<0?1:2)*blend;
 const tip=clamp((v-53)/19);
 // Fit the entire cross section, including its return behind the jaw.
 // Leave the sockets, lips and nose on their original registration.
 const flare=Math.sign(u)*smooth(fullness,v)*blend;
 const jawLift=lift*(1-.16*blend*exp(-sq((v-32)/21)));
 const sx=x+flare+.52*tip*tip-.12*jawLift;
 const sy=y-jawLift-.144*flare-1.32*tip*tip
          -.46*tip**3*exp(-sq(u/6.8));
 profilePositions.push(sx-504,205-sy,z);
 return [x+widen+.52*tip*tip,height-1.32*tip*tip,z,x,y]},mat('face'));
 const shell=new T.BufferGeometry();
 shell.setAttribute('position',new T.Float32BufferAttribute(profilePositions,3));
 shell.setIndex(face.geometry.index);
 shell.computeVertexNormals();
 face.geometry.setAttribute('profilePosition',shell.attributes.position);
 face.geometry.setAttribute('profileNormal',shell.attributes.normal);
 const animate=expressions({grid,mat,depth,smooth});
 const ink=mat('contour',[.38,.222,.241]);ink.side=T.FrontSide;
 const contour=place(face.geometry,ink);
 contour.scale.set(1.011,1.01,1.011);
 // Ear roots attach behind the mandibular hinge. The pinna faces out,
 // so the opposite ear naturally rotates behind the face and side hair.
 for(const d of [-1,1]){
 const cx=d<0?427:584.8,cy=d<0?237:216;
 grid(40,28,(a,b)=>{
 const angle=a*tau,h=PI*(b-.5),u=sin(angle)*cos(h),v=sin(h),w=cos(angle)*cos(h);
 // Fold the helix under the back of the lock, with a shaded concha.
 const rim=exp(-sq((sqrt(u*u+v*v)-.76)/.16))*max(0,w);
 const z=26+11*w-3.1*u+4.9*rim;
 return [cx+d*(14.5*u+5.2*w-2.3*v),cy+16.7*v,z,u,v];
 },mat('ear')).name='Pinna '+d;
 }
 // A little of the warm inner ear shows behind the cheek in the drawing.
 // The lobes turn back into the hair. They sit below the eyeglass arms.
 for(const d of [-1,1]){
 const cx=d<0?446.5:561,cy=d<0?239:230;
 oval(cx,cy,35,10.4,14.4,6.8,mat('lobe'),head,(x,y)=>[(x-cx)*d/11.5,(y-cy)/15.1]);
 }
 const neck=mat('neck');
 neck.uniforms.skull={value:head.matrixWorld};
 grid(80,60,(a,b)=>{
 const t=a*tau,w=23.8+4.8*b+10*b**5;
 return [508+3*b+w*sin(t),225+113*b,3+22*cos(t)];
 },neck,scene).name='Neck • cervical bridge';
 // Continuous front rim and hinge. The arm angles around the skull
 // and finishes behind the top of the ear, within the inner hair.
 for(const [rim,arm] of [
 [[[429,229,55],[435,232,59],[442,238,72],[446,242,75],[461,249,79],[479,245,84],[489,236,86],[492,226,87],[489.5,219.8,87]],
  [[429,229,55],[428,226,49],[430,219,24],[429,219,10],[428,224,2]]],
 [[[515.6,216,87],[514.5,223,87],[522,232,85],[537,238,80],[552,235,75],[564,225,71],[568,218,69],[572,211,62],[578,208,53]],
  [[578,208,53],[579,206,47],[578,203,25],[581,202,12],[582,207,3]]]]){
 line(rim,.72,wire);line(arm,.9,wire);
 const [x,y,z]=arm[0];oval(x,y,z,1.45,1.24,1.2,wire);
 const side=x<500?-1:1;
 // Keep the original half-rim and paint the near hinge in front of the temple lock.
 const cx=side<0?437.9:569.3,cy=side<0?232:211.4;
 line(side<0?[[cx,cy,74.4],[439.9,235.9,74.1],[442,238,72]]:
 [[cx,cy,74.4],[568.9,215,73.3],[568,218,69]],.65,wire);
 // A bent silver shank, seated ahead of the fine wisp, dives under
 // the outer lock. Depth testing exposes different lengths on each side.
 const shank=mat('shank');
 const z0=side<0?78.8:80.9;
 const path=[side<0?[442,238,72]:[568,218,69],
 [cx-side*1.16,cy+2.6,75],[cx,cy,z0],
 [cx+side*4,cy-.74,z0-.6],[cx+side*9.3,cy-1.91,z0-2.18],
 [cx+side*10.85,cy-2.35,z0-4.57],[cx+side*11.6,cy-2.67,65],
 [cx+side*12,cy-6.3,44],[cx+side*12,cy-8,24]];
 line(path,1.04,shank).name='Spectacle temple '+side;
 oval(cx,cy,z0,1.99,1.49,1.14,mat('shank'));
 for(const i of [-1,1]){
 const px=cx+i*side*1.35;
 line([[px-.19,cy-.96,z0+.74],[px+.19,cy+.97,z0+.74]],.36,mat('shank',[.75,.71,.73]));
 }
 line([[cx-3*side,cy+.4,73],[cx,cy,74.4],[cx+2.4*side,cy-.25,72.2]],.78,mat('wire',[1.08,1.07,1.08]));
 }
 line([[491,226,87],[498,222,90],[505,221,90],[515,223,87]],1.27,wire);
 for(const [x,y,z] of [[491,227,87],[515,223,87]])oval(x,y,z,2,1.5,1.3,wire);
 for(const [x,y,z,d] of [[491,226.8,87,-1],[514.6,223,87,1]]){
 line([[x-1*d,y+3,z],[x,y,z+1]],.9,mat('wire',[.92,.90,.93]));
 oval(x+1.9*d,y+.6,z,1.65,1.65,1.1,mat('wire',[.79,.75,.77]));
 }
 // Scalp and beret.
 oval(498,156,-27,111,107,70,umber);
 const crown=[[8,0],[9,18],[13,38],[20,59],[31,78],[44,94],[61,109],[81,121],[102,130],[119,134],[132,134],[142,131],[151,125],[159,117],[165,105],[170,64],[174,1]];
 // Closed beret shell. For each longitude, solve the intersection with
 // the opening, then sweep the band around the *same* rail into the scalp.
 const endAt=a=>smooth([[0,55],[.26,58],[.52,68],[.78,84],[1.02,106],[1.28,134],[1.54,151],[1.73,153],[PI,148]],Math.acos(clamp(cos(a),-1,1)));
 const rings=200,ends=Array.from({length:rings+1},(_,i)=>endAt(i*tau/rings));
 function beret(a,b,band){
 const theta=tau*a,edge=ends[Math.round(a*rings)];
 const y=band?edge:8+(edge-8)*b*b;
 const radius=smooth(crown,y);
 const inset=band?(7.9-3.8*cos(theta))*(1-cos(1.47*b)):0;
 // A slightly oval opening sits against the curved fringe.
 // Share the same front compression with the wool and its binding.
 const x=494+(radius-inset)*sin(theta);
 const squeeze=clamp((y-25)/56);
 const z=(radius-inset)*cos(theta)*(1-.091*squeeze*squeeze*(3-2*squeeze)*max(0,cos(theta)));
 return band?[x,y+1.4*sin(PI*b)+(5.1-1.4*cos(theta))*b,z,b,cos(theta)]:
 [x,y,z,494+(x-494)*.972,clamp(y+2,11,155)];
 }
 grid(rings,94,(a,b)=>beret(a,b,false),mat('cap')).name='Beret • shell';
 grid(rings,14,(a,b)=>beret(a,b,true),mat('welt')).name='Beret • rolled edge';
 // Lining closes the inside of the rolled rim even when viewed from below.
 grid(rings,12,(a,b)=>{
 const [x,y,z]=beret(a,1,true);
 return [mix(x,500,.245*b),y+3.8*b,z*(1-.29*b),b,cos(tau*a)];
 },mat('underband'));
 // Overlapping panels rooted under the rolled edge. Side locks pass in
 // front of them. The rear sheet continues from the same hair volume.
 for(const d of [-1,1]){
 grid(64,66,(a,b)=>{
 const theta=mix(1.04,2.56,a)+.07*sin(b*2.6)+.11*b;
 const y=mix(106,298+19*sin(a*PI),b);
 const r=smooth([[106,93],[128,105],[155,114],[184,118],[222,121],[256,121],[290,113],[320,90]],y);
 const z=cos(theta)*(r-7)-5-38*b*b;
 return [497+d*(r+1.35*cos(a*24+2*b))*sin(theta),y,z,a,b];
 },mat('roots')).name='Hair • crown transition '+d;
 }
 // The temple turns from the front of the scalp into a side plane.
 // A buried root and a rounded return fill the wedge below the wool.
 // The free edge runs behind the swept lock and ends above the ear.
 const bandSections=[
  // y, inside radius, outside radius, depth at the medial and lateral edges
  [79,49,59,51,38],[96,55,80,56,36],[116,62,96,62,35],
  [138,71,107,65,32],[160,84,114,61,30],[179,95,117,53,28],
  [200,106,118,39,23],[220,113,118,21,11],[239,118,118.1,4,3]];
 // Keep one skin all the way down the short side. At each station
 // both edges carry position and depth. The top is a rounded quarter
 // section under the beret; it gradually opens into the shoulder ribbon.
 const shortRail=[
  ...bandSections.slice(0,6).map(([h,l,r,z,w])=>[h,496+l,496+r,z,w]),
  [197,600,617.2,44,27.3],[218,606,621.1,35.5,28.6],
  [240,610,627.9,34.6,34.2],[259,614,635,40,40],
  [300,630,652,44,44],[337,658,674,49,49],[373,698,705,51,51],[383,711,712,52,52]];
 function temple(a,y,side){
  const right=side>0,rows=right?shortRail:bandSections;
  const l=smooth(rows,y,1),r=smooth(rows,y,2),phase=a*PI*.5;
  const t=right?clamp((y-173)/78):0,flat=t*t*(3-2*t);
  const radius=mix(l,r,mix(sin(phase),a,flat));
  const z=mix(smooth(rows,y,4),smooth(rows,y,3),cos(phase))
       -14*exp(-sq((y-112)/36))*(right?.45:1)+4.5*flat*sin(PI*a);
  return [right?radius:497-radius,y,z,a,right?(y-120)/263:(y-79)/160];
 }
 grid(54,88,(a,b)=>temple(a,mix(79,239,b),-1),mat('wrap')).name='Hair • brim to temple L';
 const swept=mat('tress');
 swept.defines.JOINED=1;
 swept.uniforms.strandWeight.value=.64;
 grid(56,172,(a,b)=>temple(a,mix(79,383,b),1),swept).name='Hair • continuous temple R';
 // Fringe follows the parting and the individual tips of the original drawing.
 const fringe=[[388,177],[403,213],[432,217],[442,181],[454,144],[455,165],[459,191],[466,201],[470,203],[465,188],[465,167],[469,189],[477,201],[484,204],[481,195],[489,204],[507,204],[502,191],[512,199],[523,201],[515,184],[511,131],[519,147],[541,177],[557,189],[545,165],[562,187],[569,191],[587,186]];
 function hairZ(x,y){
 const outer=112*sqrt(max(.001,1-sq((x-499)/119)-sq((y-150)/169)))+5;
 const t=clamp((y-97)/88),s=clamp((outer-46)/60);
 return outer-24*t*t*(3-2*t)*s*s*(3-2*s);
 }
 grid(150,64,(a,b)=>{
 const x=mix(404,586,a);
 let bottom=140;
 for(let i=1;i<fringe.length;i++)if(fringe[i-1][0]<=x && x<fringe[i][0]){bottom=profile([fringe[i-1],fringe[i]],x);break}
 if(x>=454&&x<=519) bottom=min(bottom,155+16*clamp((x-454)/15));
 const edge=160-105*sqrt(max(0,1-sq((x-498)/117)));
 const y=mix(edge-4,bottom,b);
 return [x,y,hairZ(x,y),x,max(y,edge+4)]},hair);
 // Overlapping forelocks retain their own silhouettes over a scalp lining.
 // Adjacent tips are offset in depth. The root is buried below the beret.
 const bangs=[
 [[90,473,491],[118,461,482],[151,454,474],[177,457,467],[191,460.8,467.1],[198,464.5,468.3],[202,467.8,469.3],[204.8,469.9,469.98]],
 [[83,487,496],[120,471,489],[153,464,487],[179,467,490],[191,472.7,487.1],[198,479.9,487.2],[201.6,486.4,489.7],[203.2,492.8,492.9]],
 [[85,493,503],[122,481,505],[159,479,504],[181,482.8,505.4],[191,487.5,503.4],[197,492.2,503.7],[200,496.5,505.2],[202.6,503.5,507.5],[203.5,509.7,509.8]],
 [[89,502,510],[135,500,511.6],[162,501,512.65],[182,505.9,515.48],[192,510.7,517.8],[197,516.6,520.06],[199.4,521.9,522.02]],
 [[88,505,522],[119,512,535],[146,520,546],[170,536,552],[185,549,556],[190,557,557.3]]
 ];
 bangs.forEach((rows,i)=>{
 const material=mat('forelock');
 // Use an along/across UV on the long diagonal. Its painted boundary
 // crosses bare skin on the portrait where the moving lock is solid.
 if(i===4)material.defines.DIAGONAL=1;
 material.uniforms.strandWeight.value=[.8,.55,.95,1.08,.63][i];
 const fan=[];
 if(i!==4){
 material.defines.FAN=1;
 material.uniforms.fanIndex.value=i;
 }
 const section=grid(i===4?22:32,i===4?64:96,(a,b)=>{
 const y=mix(rows[0][0],rows.at(-1)[0],b);
 const x=mix(smooth(rows,y),smooth(rows,y,2),a);

 const offset=clamp((y-90)/62)*(.8+sin(PI*a)*1.7+i*.3);
 if(i===4)return [x,y,hairZ(x,y)+offset,a,b];
 fan.push(a,b);
 // Each lock starts flush at the part. Its cross-section turns over
 // independently, then thins continuously with the remaining width.
 const width=smooth(rows,y,2)-smooth(rows,y);
 const arch=clamp((y-92)/64),crown=arch*arch*(3-2*arch);
 const hem=clamp((y-168)/34),free=hem*hem*(3-2*hem);
 const thickness=Math.tanh(width*.17);
 const shoulder=sin(PI*a)*(1+[.25,-.31,.24,-.17][i]*(2*a-1));
 const barrel=[1.35,2.57,3.15,1.83][i]*thickness*shoulder;
 const plane=[.56,1.66,2.99,1.06][i]+[.55,1.23,1.68,.62][i]*sin(b*PI);
 const fold=crown*(plane+barrel)-free*[1.6,1.4,.65,1.1][i];
 const sweep=free*[.84,-.38,.67,-.28][i]*(1-.23*a);
 const arc=clamp((y-162)/31)*(i===0?-1.6*a:i===3?-1.1*a:0);
 return [x+sweep,y+free*[-.51,.17,-.14,-.36][i],hairZ(x,y)+fold,x+arc,y-4*clamp((y-181)/23)**2];
 },material);
 section.name='Hair • forelock '+i;
 if(i!==4)section.geometry.setAttribute('fanUV',new T.Float32BufferAttribute(fan,2));
 });
 // Split the silhouette into a few curved pen strokes. Each grows
 // out of the corresponding rounded ridge, releases late and ends
 // with a vanishing width. Depth testing keeps them behind each other.
 const pens=[
 [0,[[149,457,.1],[169,455.2,1.05],[187,458.8,1.36],[196,462.1,.61],[201.5,465.6,.025]]],
 [0,[[159,464,.1],[180,463.7,.91],[193,468.5,1.27],[200.1,474.1,.04]]],
 [1,[[140,474,.12],[168,470.7,1.32],[187,474,1.64],[198,481.45,.81],[203.3,489.3,.04]]],
 [1,[[155,473,.1],[181,471.3,2.5],[193,475.6,2.65],[199,482.1,1.52],[202.7,488,.035]]],
 [1,[[165,479,.15],[188,482.3,1.4],[199.2,489.3,.48],[204.8,498.7,.03]]],
 [2,[[148,491,.12],[173,490.2,1.15],[190,494.4,1.51],[200,501.2,.78],[204.4,507.6,.03]]],
 [2,[[154,497,.1],[179,498.4,1.45],[193,502.4,1.96],[200,507.3,1.39],[204.6,514.2,.04]]],
 [2,[[165,500,.08],[186,503,1.05],[197,507.7,.73],[202.7,516.3,.015]]],
 [3,[[153,508,.08],[178,509.9,.86],[193,515.1,1.1],[200.3,524.7,.03]]],
 [3,[[147,510,.08],[168,512.4,.95],[184,517.5,.66],[193.3,522.2,.02]]]
 ];
 pens.forEach(([i,rows],j)=>{
 const ink=mat('accent');
 ink.defines.FINE_TIP=1;
 ink.transparent=true;ink.depthWrite=false;
 ink.uniforms.strandWeight.value=[.8,.55,.95,1.08][i];
 ink.uniforms.fanIndex.value=i;
 grid(6,56,(a,b)=>{
 const y=mix(rows[0][0],rows.at(-1)[0],b);
 const slope=(smooth(rows,y+.35)-smooth(rows,y-.35))/.7;
 const w=(a-.5)*smooth(rows,y,2)/Math.hypot(1,slope);
 const x=smooth(rows,y)+w;
 const depth=[2.48,4.82,6.45,2.91][i]+.65*sin(b*PI)-1.1*sq(1-b)-b*b*(j%2?.39:1.12);
 return [x,y-slope*w,hairZ(x,y)+depth,a,b];
 },ink).name='Hair • fringe filament '+j;
 });
 // Separate, tapered strands at the parting. The narrow ribbon on each
 // side rests in the gap between the forehead and the primary fringe.
 for(const [dir,rows] of [
 [-1,[[126,456,460],[151,454,458],[173,456,458],[189,460,460.3]]],
 [1,[[118,509,516],[142,515,522],[160,526,532],[175,539,544],[186,553,553.3]]],
 [-1,[[156,487,489],[182,487,489.8],[196,491.4,493.6],[202,498.4,499.5],[205,504.7,504.8]]],
 [-1,[[158,499,502],[183,502,504],[195,505.7,507.6],[201,512,512.2]]],
 [-1,[[146,468,480],[180,474,481],[198,484,489],[204,496,496.3]]]
 ]){
 const accent=mat('accent');
 if(dir>0)accent.defines.SWEEP_FIBRE=1;
 accent.uniforms.strandWeight.value=dir>0?.62:.47;
 grid(12,54,(a,b)=>{
 const y=mix(rows[0][0],rows.at(-1)[0],b);
 const x=mix(smooth(rows,y),smooth(rows,y,2),a);
 return [x,y,hairZ(x,y)+.7+sin(PI*a)*1.35-4*clamp(1-b/.49),a,b];
 },accent).name='Hair • forehead wisp '+dir;
 }
 // Fine returns under both partings. At rest the original fringe
 // covers these strokes. At elevation they emerge into the two gaps.
 for(const [side,rows] of [
 [-1,[[123,458,463],[150,455,459],[172,454,457.8],[184,456,458.4],[196,461,461.2]]],
 [1,[[122,507,515],[143,513,521],[162,522,531],[176,535,542],[185,548,548.2]]],
 [1,[[143,505,511],[168,509,514],[186,515,518.5],[194,522,522.3]]]
 ]){
 const stroke=mat('fringeReturn');
 const underSweep=side===1 && rows.at(-1)[1]>540;
 if(underSweep)stroke.defines.SWEEP_LINER=1;
 stroke.uniforms.strandWeight.value=underSweep?.63:.76;
 grid(12,46,(a,b)=>{
 const y=mix(rows[0][0],rows.at(-1)[0],b);
 const inner=smooth(rows,y),outer=smooth(rows,y,2);
 const x=mix(inner,outer,a);
 return [x,y,hairZ(x,y)-2.7+.6*sin(PI*a),(a-.5)*(outer-inner),b];
 },stroke).name='Fringe return '+side;
 }
 // Two stepped tips from the same part. Draw the dark split on the
 // surface and let the shorter, lighter strand turn underneath it.
 for(const [index,rail] of [
 [[145,524.5,.08],[157,530.3,.74],[169,537.7,1.52],[178,545.5,1.04],[184,551.7,.62],[187.5,555.8,.04]],
 [[151,540,.12],[165,546.3,2.7],[176,551.4,4.5],[182,555.1,4.9],[186,558.7,3.2],[189,562.5,.06]]
 ].entries()){
 const nib=mat('accent');
 nib.defines.SWEEP_INK=index+1;
 nib.uniforms.strandWeight.value=.63;
 grid(12,56,(a,b)=>{
 const y=mix(rail[0][0],rail.at(-1)[0],b);
 const x=smooth(rail,y)+(a-.5)*smooth(rail,y,2);
 const depth=(index?2.08:4.4)-5*sq(1-clamp(b/.45))+.22*sin(a*PI)*sin(b*PI);
 return [x,y,hairZ(x,y)+depth,a,b];
 },nib).name='Hair • diagonal brush '+index;
 }
 // Thick curved side locks. Each station gives the outer and inner edges.
 const locks=[
 [[85,438,465],[115,407,461],[143,389,454],[160,385,449],[180,386,443],[206,390,434],[218,392,433],[232,398,436],[248,405,435],[258,410,436],[270,418,438],[277,427,444],[281,437,448],[283.4,445,451.4],[284,453.8,454]],
 [[84,560,572],[115,554,595],[140,547,596],[158,550,595],[184,565,592],[192,570,590],[203,572,589],[214,571,587],[235,568,586],[251,567,581],[262,563,576],[267,559,571],[271,555,564],[273,552,557],[273.6,548,548.2]]];
 locks.forEach((rows,k)=>{
 // Continue the same mesh around the temple. Both faces share the outer
 // boundary and have a rounded return, tapering to the tip below the jaw.
 const side=mat('sidelock'),dir=k?1:-1;
 function shell(u,b){
 const y=mix(rows[0][0],rows.at(-1)[0],b),outer=smooth(rows,y,k?2:1),inner=smooth(rows,y,k?1:2);
 const a=Math.min(1,u),sample=mix(inner,outer,a);
 const flick=clamp((y-(rows.at(-1)[0]-5))/5);
 const x=sample-dir*clamp((y-211)/52)*(3.8-2.8*a*clamp((rows.at(-1)[0]-y)/15));
 const rim=clamp((y-161)/35)*clamp((262-y)/40);
 const z=hairZ(x,y)+1+clamp((y-160)/90)*(7+4*sin(a*PI))-13*rim*a**3;
 // Keep the rolled edge in front of the pinna at the root, then
 // bevel it inward toward the lobe. The outer wisps can travel separately.
 if(u<=1)return [x,y-flick**3*(k?1.52:2.17),z,sample,y];
 const t=(u-1)/.65,roll=t*PI*.68;
 const fade=clamp((y-93)/46)*clamp((rows.at(-1)[0]-y)/43);
 const width=fade*(k?5.4:4.75);
 const xx=x+dir*width*sin(roll),zz=z-(1-cos(roll))*fade*26;
 return [xx,y-flick**3*(k?1.52:2.17),zz,outer,y-t*1000];
 }
 // Preserve the previous sampling up to the cheek. Concentrate
 // extra rows at the curl so the rolled edge closes to a single tip.
 grid(66,132,(a,b)=>{
 const j=b*132,prevEnd=k?273:283,first=rows[0][0];
 const before=(prevEnd-first)/(rows.at(-1)[0]-first);
 const split=.86*before;
 return shell(a*1.65,j<=86?j/100*before:mix(split,1,(j-86)/46));
 },side);
 // A second, longer strand covers the junction where the bob meets the back hair.
 const stations=k?[[110,570,590,54],[152,585,608,52],[185,596,615,37],[211,603,619,21],[227,602,620,23],[257,595,621,29],[284,600,618,24],[306,612,623,15],[326,629,632,3],[339,643,643.3,-5]]:
 [[110,408,429,40],[155,389,413,38],[192,382,406,47],[227,385,405,37],[256,388,409,35],[276,388,402,26],[296,381,388,18],[311,373,373.3,6]];
 grid(32,84,(a,b)=>{
 const y=mix(110,stations.at(-1)[0],b),x=mix(smooth(stations,y),smooth(stations,y,2),a);
 const d=k?a:1-a,z=smooth(stations,y,3)+(12*sin(PI*d)-33*d*d)*clamp((stations.at(-1)[0]-y)/50)-(k?0:11*exp(-sq((y-235)/25)));
 return [x,y,z,d,b]},mat('nape')).name='Hair • temple to nape '+dir;
 });
 // Shoulder-side lining, postauricular locks and nape occupy the volume
 // behind the temple. They have different roots and staggered endpoints.
 for(const dir of [-1,1]){
 const sections=dir>0?
 [[98,552,568,57],[142,562,601,68],[181,566,608,64],[201,568,612,39],[225,566,610,33],[247,563,608,34],[266,555,603,19],[285,558,600,-2],[309,570,597,-27],[341,596,597,-54]]:
 [[95,432,454,48],[140,396,450,57],[178,391,440,63],[209,388,435,60],[228,390,438,34],[249,394,445,31],[270,397,461,18],[288,403,467,-2],[315,405,443,-28],[340,406,407,-54]];
 const lock=grid(50,84,(a,b)=>{
 const y=mix(sections[0][0],sections.at(-1)[0],b);
 const lower=clamp((y-248)/86),tuck=lower*lower*(3-2*lower);
 const x=mix(smooth(sections,y),smooth(sections,y,2),dir>0?a:1-a)+dir*tuck*(24+8*a);
 const z=smooth(sections,y,3)-a*47+6*sin(PI*a)-78*tuck;
 return [x,y,z,a,b]},mat('lining'));
 lock.name='Hair • behind ear '+dir;
 // Return the open inner boundary of the side bang to the temple. This
 // keeps the z-buffer continuous between the scalp, the ear and the bang.
 const rows=locks[dir>0?1:0];
 grid(32,96,(a,b)=>{
 const y=mix(136,rows.at(-1)[0]-1,b);
 const edge=smooth(rows,y,dir>0?1:2)-dir*clamp((y-211)/52)*3.8;
 const z=hairZ(edge,y)+1+clamp((y-160)/90)*7;
 const thick=clamp((y-136)/46)*clamp((rows.at(-1)[0]-y)/34);
 const x=edge+dir*thick*(a*1.6-2.6*sin(a*PI));
 const flick=clamp((y-(rows.at(-1)[0]-5))/5);
 return [x,y-flick**3*(dir>0?1.52:2.17),z-1-(z-24)*thick*a,a,b]},mat('return')).name='Hair • inner curl '+dir;
 }
 // Finer inner locks cover the hinge at oblique angles. Their tips
 // return behind the jaw, independently of the outer hair contour.
 for(const d of [-1,1]){
 const rows=d>0?
 [[127,551,566,69],[157,558,577,62],[187,569,580,61],[199,571,578,62],[211,570,579,61],[226,567,577,55],[244,564,573,45],[258,559,567,41],[266,550,550.5,38]]:
 [[140,427,448,65],[171,424,441,68],[209,425,432,64],[227,425,434,59],[242,427,435,47],[256,431,439,42],[267,439,448,39],[270,453,453.5,38]];
 grid(20,64,(a,b)=>{
 const y=mix(rows[0][0],rows.at(-1)[0],b);
 const x=mix(smooth(rows,y),smooth(rows,y,2),d>0?a:1-a);
 return [x,y,smooth(rows,y,3)+(6*sin(PI*a)-8*a)*sin(PI*b),a,b];
 },mat('curl')).name='Hair • temple wisp '+d;
 }
 // Follow the painted hooks rather than ending the side locks at their
 // lowest point. Sweep a tapered ribbon normal to each strand tangent.
 // A narrow overlying lock covers the hinge, curls away from the cheek,
 // then joins the wider side lock. The metal and hair share depth testing.
 for(const [d,rail] of [
 [-1,[[182,438,69,1],[204,432,70,3],[219,433,71,3.5],[231,437,73,5.1],[241,438,69,3],[251,441,61,1.1],[258,446,51,.1]]],
 [1,[[172,572,69,1],[190,574,71,3],[202,572,72,3.5],[212,569,71,4.6],[224,568,68,3],[237,566,59,1.15],[246,561,50,.1]]]
 ]){
 const fringe=mat('temple');
 grid(10,54,(a,b)=>{
 const y=mix(rail[0][0],rail.at(-1)[0],b),x=smooth(rail,y)+d*(a-.5)*smooth(rail,y,3);
 return [x,y,smooth(rail,y,2)+.72*sin(PI*a),a,b];
 },fringe).name='Hair • hinge overlap '+d;
 }
 // An inner lock bridges each hinge and the painted hook at the jaw.
 // Rails follow the scalp first, lifting free of the cheek near the tips.
 for(const [d,rail] of [
 [-1,[[186,437,65,.2],[212,433,70,2.8],[230,436,69,3.95],[241,440,68,2.94],
 [251,445,66,1.55],[256,450,65,.82],[259,455,64,.41],[258,460,64,.02]]],
 [1,[[177,570,68,.18],[198,573,68,3.1],[211,569,69,4.3],[224,566,70,3.25],
 [234,562,67,2.35],[241,557,65,1.22],[245,551,64,.49],[246,547,64,.02]]]
 ]){
 const curve=new T.CatmullRomCurve3(rail.map(([y,x,z])=>P(x,y,z)));
 const widths=rail.map((v,i)=>[i/(rail.length-1),v[3]]);
 for(const k of [0,1]){
 const inner=mat('tendril');
 inner.uniforms.strandWeight.value=k?.9:.55;
 grid(12,68,(a,b)=>{
 const q=curve.getPoint(b),v=curve.getTangent(b),w=smooth(widths,b);
 const offset=(a-.5)*w*(k?.18:1)-k*1.72*sin(PI*b);
 return [504+q.x-d*v.y*offset,205-q.y-d*v.x*offset,q.z+.82*sin(PI*a)+.6*k,a,b];
 },inner).name='Cheek lock '+d+' '+k;
 }
 }
 // The cheek locks have a narrow root, a full middle and a separated
 // silver tip. Their return arcs nest into the bob at rest. When seen
 // from beside the ear the tips project past one another over the cheek.
 const hooks=[
  [-1,[[427,194,59,1],[430,222,63,5],[434,241,62,8.4],[441,251,62,4.7],[450,255,63,1.43],[459,253,64,.04]]],
  [-1,[[418,193,53,1],[421,225,57,6],[430,247,59,12.5],[438,258,60,6.6],[447,263,61,2.25],[458,261,62,.04]]],
  [-1,[[409,208,53,1.5],[416,237,53,8.6],[425,256,59,14.6],[436,269,57,8.6],[445,274,56,3.36],[456,274,57,.04]]],
  [1,[[577,180,60,1],[574,204,65,4.8],[570,222,65,7.9],[564,232,65,4.6],[560,237,66,1.26],[550,239,66,.04]]],
  [1,[[582,187,54,1],[580,211,58,5.6],[574,233,59,12.3],[567,244,60,6.4],[557,250,61,2.31],[547,247,62,.04]]],
  [1,[[586,199,51,1],[581,233,55,6.7],[576,249,57,13.3],[568,259,58,8.25],[560,264,57,2.71],[549,263,57,.04]]]
 ];
 hooks.forEach(([hand,points],i)=>{
 const rail=new T.CatmullRomCurve3(points.map(([x,y,z])=>P(x,y,z)));
 const widths=points.map((p,j)=>[j/(points.length-1),p[3]]);
 const hair=mat('hook');
 hair.uniforms.strandWeight.value=[.61,.93,1.27][i%3];
 grid(20,72,(a,b)=>{
 const q=rail.getPoint(b),t=rail.getTangent(b);
 const w=(a-.5)*smooth(widths,b)*hand;
 const z=q.z+sin(PI*a)*sin(PI*b)*2.3*clamp((1-b)/.25);
 return [504+q.x-t.y*w,205-q.y-t.x*w,z,a,b];
 },hair).name='Swept cheek lock '+i;
 // A finer strand leaves each lock obliquely before the bend.
 // Vary the separation and length so their silhouettes do not repeat.
 const floss=mat('filament');
 floss.uniforms.strandWeight.value=hair.uniforms.strandWeight.value;
 const split=[2.25,-3.31,4.15,-1.86,3.61,-4.2][i];
 grid(6,52,(a,b)=>{
 const t=b*(i%2?.963:1),q=rail.getPoint(t),v=rail.getTangent(t);
 const curl=clamp((b-.42)/.58);
 const w=hand*(split*curl*(.79+.56*sin(PI*curl))+(a-.5)*(1.32-1.21*curl*curl));
 return [504+q.x-v.y*w-hand*2.66*curl**3,205-q.y-v.x*w,q.z+1.34,a,b];
 },floss).name='Separated tip '+i;
 });
 // The temple and the root of the helix overlap. Cover the join
 // with two slightly different arcs, leaving the outer ear rim free.
 for(const [d,points] of [
 [1,[[582,178,54,.4],[589,198,51,4.4],[589,214,49,4.8],[586,227,47,2.6],[580,239,46,.2]]],
 [1,[[585,182,53,.3],[592,202,49,1.8],[592,214,48,1.2],[589,223,47,.1]]],
 [-1,[[425,198,59,.6],[430,226,57,3.2],[433,241,53,2.2],[442,253,52,.1]]]
 ]){
 const path=new T.CatmullRomCurve3(points.map(([x,y,z])=>P(x,y,z)));
 const widths=points.map((p,j)=>[j/(points.length-1),p[3]]);
 grid(10,40,(a,b)=>{
 const mid=path.getPoint(b),t=path.getTangent(b),w=(a-.5)*smooth(widths,b);
 return [504+mid.x-t.y*w,205-mid.y-t.x*w,mid.z+.58*sin(PI*a),a,b];
 },mat('temple')).name='Pinna overlap '+d;
 }
 const fine=[
 [[422,217,60,2],[429,242,59,3],[436,255,57,3.1],[446,265,55,2.2],[451,268,53,1.15],[455,267,51,.79],[457,265,50,.04]],
 [[412,212,46,.04],[418,231,48,1.4],[425,249,49,1.8],[437,264,52,1.5],[451,271,51,.1]],
 [[577,199,58,2],[572,226,55,3],[566,246,53,2.3],[558,259,52,1.1],[554,261,50,.1]],
 [[576,220,57,2],[570,242,53,2],[562,258,53,1.9],[557,263,51,1.1],[553,263,50,.1]],
 [[407,221,43,.04],[413,245,45,2],[423,262,51,4.8],[435,275,56,7.6],[446,281,53,5.6],[451,282.6,51,2.5],[454,282,49,1.4],[457,280,47,.1]],
 [[579,226,58,1],[574,247,56,3],[565,264,56,5],[557,272,53,3.6],[553,273.8,51,1.6],[550,273.2,49,.82],[548,271,47,.1]],
 [[584,216,58,1],[582,239,56,1.45],[575,260,56,1.2],[564,272,55,.1]],
 [[402,207,59,.1],[405,237,56,.91],[416,269,53,1.16],[433,281,47,.1]]
 ];
 fine.forEach((points,i)=>{
 const rail=new T.CatmullRomCurve3(points.map(([x,y,z])=>P(x,y,z)));
 const widths=points.map((p,j)=>[j/(points.length-1),p[3]]);
 const material=mat('silk');
 material.uniforms.strandWeight.value=[.88,.73,.76,.93,.95,.96,1.1,1.16][i];
 grid(8,66,(a,b)=>{
 const mid=rail.getPoint(b),t=rail.getTangent(b);
 const w=(a-.5)*smooth(widths,b);
 return [504+mid.x-t.y*w,205-mid.y-t.x*w,mid.z+.35*sin(PI*a),a,b];
 },material).name='Hair • swept curl '+i;
 });
  // A long ribbon sweeps past the helix before curling under the
 // jaw. The two sides have different lengths and different partings.
 for(const [hand,points] of [
 [-1,[[404,169,55,1],[403,197,67,8],[404,221,72,12.6],[404,244,69,13.1],[414,262,67,15.6],[428,275,62,12.8],[444,283,60,6.9],[457,284,58,2.5],[464,281,57,.08]]],
 [1,[[586,154,57,1],[586,177,65,5],[587,199,71,8],[587,219,72,9],[584,239,69,11.3],[576,258,63,11.5],[563,271,60,6.8],[552,275,60,2.5],[545,273,58,.06]]]
 ]){
 const spine=new T.CatmullRomCurve3(points.map(([x,y,z])=>P(x,y,z)));
 const widths=points.map((p,i)=>[i/(points.length-1),p[3]]);
 for(const k of [0,1]){
 const paint=mat('brushlock');
 paint.uniforms.strandWeight.value=1+k;
 grid(k?6:18,84,(a,b)=>{
 const t=spine.getTangent(b),q=spine.getPoint(b);
 const w=smooth(widths,b);
 const r=hand*(k?(.43*w+2.38*sin(PI*b)+(a-.5)*1.14):w*(a-.5));
 return [504+q.x-t.y*r,205-q.y-t.x*r,q.z+1.6*sin(PI*a),a,b];
 },paint).name='Ear veil '+hand+' / '+k;
 }
 }
 // Strands cross silhouette boundaries, with their roots behind the cap.
 function strand(pts,width,shade,anchor=false){
 const path=new T.CatmullRomCurve3(pts.map(p=>P(...p)));
 grid(4,52,(a,b)=>{
 const mid=path.getPoint(b),t=path.getTangent(b);
 const w=width*(.18+.82*sin(PI*b)**.63)*(a-.5);
 return [504+mid.x-t.y*w,205-mid.y-t.x*w,mid.z+sin(a*PI)*.9]},mat(anchor?'flyaway':'loose',shade));
 }
 const mocha=[.363,.319,.341],light=[.575,.51,.532];
 strand([[416,131,60],[392,162,64],[372,208,62],[364,250,55],[383,272,52],[396,254,48]],2,mocha);
 strand([[411,149,68],[379,203,71],[375,255,66],[387,282,56]],1.1,mocha);
 strand([[587,133,62],[604,169,61],[616,221,49],[637,268,35],[641,306,25]],1.4,mocha);
 strand([[600,152,48],[613,201,46],[610,251,44],[613,283,43],[625,309,40],[646,331,35]],2.32,mocha,true);
 strand([[614,225,45],[609,263,44],[616,292,43],[629,313,41],[645,330,36]],.77,light,true);
 
 
 // Fine edge strands share the rear hair's shoulder anchoring.
 const gleam=[.598,.527,.546];
 strand([[402,143,47],[380,185,63],[369,237,64],[365,269,69],[337,323,64],[335,353,58]],1.8,mocha,true);
 strand([[405,135,42],[384,166,59],[375,209,56],[372,246,57],[382,265,64]],.85,gleam,true);
 // Tapered tresses overlap the shoulder mass and separate towards the tips.
 for(const right of [false,true]){
 if(!right){
 const sections=[[120,410,419,21],[152,391,413,42],[202,384,402,49],[244,382,398,51],[274,373,391,56],[311,359,378,60],[351,331,349,65],[385,302,307,69],[394,294,295,70]];
 const tailMat=mat("tress");
 tailMat.uniforms.strandWeight.value=1.22;
 grid(26,72,(a,b)=>{
 const y=mix(sections[0][0],sections.at(-1)[0],b),x=mix(smooth(sections,y),smooth(sections,y,2),a);
 const r=1-a,z=smooth(sections,y,3)+4.5*sin(r*PI);
 return [x,y,z,r,b];
 },tailMat);
 }
 // A rounded intermediate fall between the temple lining and the
 // shoulder curtain. Its edges are buried at both attachments.
 const spine=right?
 [[124,574,586,15],[152,584,608,20],[187,595,620,17],[222,600,628,16],[263,599,634,14],[305,605,643,5],[347,628,663,-4],[383,657,677,-22],[410,681,681.2,-49]]:
 [[125,404,422,14],[151,384,414,15],[184,376,406,12],[222,370,397,10],[267,363,398,8],[309,349,394,-4],[349,340,375,-19],[387,324,347,-32],[415,318,318.2,-54]];
 const arcMat=mat('tress');arcMat.uniforms.strandWeight.value=.38;
 grid(38,98,(a,b)=>{
 const y=mix(spine[0][0],spine.at(-1)[0],b);
 const r=right?a:1-a;
 const x=mix(smooth(spine,y),smooth(spine,y,2),a);
 const z=smooth(spine,y,3)+13*sin(PI*r)-11*r*r;
 return [x,y,z,r,b];
 },arcMat).name='Hair • ear to shoulder '+(right?'R':'L');
 // A narrow lock folds around the side, between the recessed ear
 // lining and the outer curtain. Its root is hidden by the beret.
 const veil=mat('tress');veil.uniforms.strandWeight.value=.13;
 const edgeRows=[[123,93,10,12],[150,102,15,21],[178,110,19,23],[208,118,21,18],
   [240,124,21,14],[274,129,18,2],[311,137,14,-21],[346,147,9,-55],[373,153,.1,-86]];
 const side=right?1:-1;
 const mantle=(a,b)=>{
  const y=mix(123,373,b),r=smooth(edgeRows,y),w=smooth(edgeRows,y,2);
  const dist=r+w*(a-.52);
  const z=smooth(edgeRows,y,3)+7.6*sin(a*PI)-a*18;
  return [497+side*dist+4*b,y,z,a,b];
 };
 grid(20,83,mantle,veil).name='Hair • outer fold '+side;
 // Fine loose hairs spring from a continuous rounded root, then
 // relax against the outer fall above the silver tips.
 for(let i=0;i<2;i++){
  const line=mat('flyaway',i?[.434,.38,.39]:[.305,.267,.29]);
  grid(3,78,(a,b)=>{
   const t=.12+.85*b;
   const [x,y,z]=mantle(.82+.12*i,t);
   const bend=sin(PI*b);
   const reach=(i?9.8:14.2)*bend*b;
   return [x+side*(reach+bend*(a-.5)*(i?.82:1.36)),y,z+5.5*bend-2.8,a,b];
  },line).name='Hair • fine edge '+side+'/'+i;
 }
 }
 strand([[596,150,53],[612,181,59],[625,224,49],[642,266,44],[660,310,48],[662,351,42]],1.55,mocha,true);
 strand([[606,160,49],[614,197,57],[630,244,56],[644,271,60],[650,313,61]],.85,gleam,true);
 // Long back hair, neck and scarf remain anchored at the shoulders.
 // Rear hair follows the ears and progressively rests on the fixed shoulders.
 const outline=[[90,76,72],[136,92,82],[169,101,94],[205,117,102],[245,124,102],[283,132,94],[320,143,91],[370,151,82],[403,147,79],[439,136,73],[482,120,70],[520,86,63],[542,1,3]];
 grid(128,86,(a,b)=>{
 const y=mix(90,542,b),r=smooth(outline,y),d=smooth(outline,y,2);
 const start=mix(.92,.67,clamp((y-211)/102)),angle=mix(start,tau-start,a);
 const dir=sin(angle),x=497+5*clamp((y-160)/76)+dir*(r+1.1*sin(angle*14+y*.006));
 // Recess the rear curtain behind both pinnae. At rest the helix is
 // visible, while the turned-away ear remains behind the temple lining.
 const recess=33*exp(-sq((y-216)/40)-sq((abs(dir)-.78)/.111));
 const descent=clamp((y-218)/142);
 const z=-14+cos(angle)*d-109*descent*descent*(3-2*descent)-recess;
 return [x,y,z,angle,b]},mat('mane'));
 buildBody({grid,mat,scene,profile,smooth});
 const moveHands=makeHands({grid,mat,scene,smooth});
 const pivot=new T.Group();pivot.position.z=22;scene.add(pivot);
 // Follow the original eye line. A yaw about the global vertical
 // otherwise introduces opposite pitch errors at the two extremes.
 const swivel=new T.Group();
 pivot.add(swivel);swivel.add(head);head.position.z=-22;
 const roll=.091;
 head.rotation.z=-roll;
 function orient(pitch,yaw,bank){
 // Share the elevation between local and screen axes. Counter-roll
 // about the jaw, so the far eye is not carried down as the chin rises.
 const upward=max(0,-sin(pitch));
 const level=(.84-.13*sin(yaw))*sin(yaw)*upward*clamp(upward/.12);
 pivot.position.x=-51*level;
 pivot.rotation.set(pitch,0,bank+roll+level);
 headPose.value.set(sin(yaw),upward,level);
 swivel.rotation.y=yaw;
 jawTurn.value=abs(yaw);
 }
 return {pivot,animate,orient,moveHands};
}
