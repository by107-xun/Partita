import {reachUniforms} from './reach.js';
import {rigUniforms,skullOffset,drape,wool,gesture} from './skeleton.js';
import * as T from 'three';
// A UV stencil selects only the visible skin and features on the original sheet.
// Lens rims are separate geometry. The stencil is generated in memory at load.
function skinStencil(){
 const canvas=document.createElement('canvas');canvas.width=canvas.height=1024;
 const g=canvas.getContext('2d');g.scale(4,4);g.translate(-380,-90);
 g.fillStyle='white';
 g.fill(new Path2D('M435 210 Q444 179 454 147 Q456 195 470 208 Q496 209 527 202 Q517 181 513 139 Q536 177 560 189 L569 191 L569 220 L558 236 Q543 262 511 284 Q464 273 455 255 L438 223 Z'));
 g.globalCompositeOperation='destination-out';g.lineCap='round';
 for(const [w,d] of [
 [3.6,'M432 229 C449 261 488 253 492 227 Q502 218 514 224 C525 249 564 244 571 210'],
 [4,'M489 219 L492 231 M513 216 L514 227 M562 211 L578 210 M432 231 L440 232'],
 [6.5,'M488 228 L494 226 M512 223 L518 222']]){
 g.lineWidth=w;g.stroke(new Path2D(d))}
 return new T.CanvasTexture(canvas);
}
export const torso={value:new T.Vector3()}, cloth={value:new T.Vector3()};
export const tuck={value:0},study={value:0}, flutter={value:new T.Vector3()};
export const fringeFlex={value:new T.Vector3()};
export const paintAmount={value:1};
export const headPose={value:new T.Vector3()};
export const jawTurn={value:0};
export const jawDrive={value:0}, cheekDrive={value:0};
export const eyeSmile={value:0};
export const leftHair={value:new T.Vector3()},rightHair={value:new T.Vector3()},hairPower={value:1};
export const swing={value:new T.Vector3()}, silverEnds={value:new T.Vector3()};
export const mouthDrive={value:new T.Vector3()};
export const gazeDrive={value:new T.Vector3(0,0,1)};
const facial=new Set(['face','contour','brow','globe','upper','lower','fan','tuft','wisp','lip','tongue','teeth','inside','rest']);
export function materials(img,paint){
 const atlas=new T.Texture(paint);
 const tex=new T.Texture(img),mask=skinStencil();for(const t of [tex,mask,atlas]){t.flipY=false;t.anisotropy=4;t.needsUpdate=true}
 return function material(kind='art',color=[1,1,1]){
 return new T.ShaderMaterial({transparent:['brushlock','shank','filament','wire','lower','upper','tuft','wisp','tendril','teeth','tongue','lip','rest','inside'].includes(kind),depthWrite:!['brushlock','shank','filament','wire','tuft','wisp','tendril','rest','lip','teeth','tongue'].includes(kind),side:kind==='wire'||kind==='shank'?T.FrontSide:T.DoubleSide,defines:{['M_'+kind]:1,RIGGED:facial.has(kind)?1:0},
 uniforms:{...reachUniforms,...rigUniforms,skullOffset,drape,wool,gesture,headPose,fringeFlex,fanIndex:{value:0},atlas:{value:atlas},paintAmount,study,eyeSmile,jawTurn,mouthDrive,gazeDrive,torso,cloth,tuck,flutter,swing,leftHair,rightHair,silverEnds,hairPower,strandWeight:{value:1},jawDrive,cheekDrive,tex:{value:tex},mask:{value:mask},tint:{value:new T.Vector3(...color)}},
 vertexShader:`
 #ifdef DIAGONAL
 varying vec2 brushUV;
 #endif
 varying vec2 coord; varying vec3 local; varying vec3 N; varying vec3 viewAxis; varying vec3 clothPoint; uniform vec3 drape,wool,gesture,action,contactL,contactR;
 uniform float jawDrive,cheekDrive,strandWeight,tuck,fanIndex;
 uniform vec3 fringeFlex;
 #ifdef FAN
 attribute vec2 fanUV;
 varying vec2 fibreUV;
 #endif
 uniform vec3 gazeDrive;
 #if defined(M_face) || defined(M_contour)
 attribute vec3 profilePosition,profileNormal;
 uniform float jawTurn;
 #endif
 uniform float brushHair;
 uniform vec3 flutter,swing,torso,cloth,headPose,leftHair,rightHair,silverEnds;
 uniform float hairPower;
 #if defined(M_ends)||defined(M_sleeveL)||defined(M_sleeveR)
 attribute float clearance;
 #endif

 mat2 rot(float a){return mat2(cos(a),sin(a),-sin(a),cos(a));}
 uniform mat4 sleeveL,sleeveR;
 uniform mat4 palmL,palmR,foreL,foreR,thighL,thighR,shinL,shinR;
 uniform mat4 pelvisBone,lumbarBone,ribBone,clavL,clavR,armL,armR,neckBone;
 uniform vec3 skullOffset;
 vec3 lift(){return skullOffset;}
 // Continuous skin weights in drawing coordinates. All cloth layers
 // share the same spine and acromion blend, including collision probes.
 mat4 spine(vec3 p,float y){
 float a=smoothstep(397.,535.,y),b=smoothstep(510.,644.,y);
 mat4 m=(ribBone*(1.-a)+lumbarBone*a)*(1.-b)+pelvisBone*b;
 float wing=smoothstep(18.,110.,abs(p.x-6.))*smoothstep(299.,354.,y)*(1.-smoothstep(363.,452.,y));
 return m*(1.-wing)+(p.x<6.?clavL:clavR)*wing;
 }
 vec3 expandChest(vec3 p,float y){
 float air=torso.z*smoothstep(318.,408.,y)*(1.-smoothstep(426.,563.,y));
 p.xz+=air*vec2(.024*(p.x-6.),.059*(p.z+10.));
 return p;
 }
 vec3 rib(vec3 p,float y){
 return (spine(p,y)*vec4(expandChest(p,y),1.)).xyz;
 }
 // Limit only the inward component of the swing. Use the supporting
 // plane at the posed point so a large step cannot tunnel past the
 // collider and land on its opposite side. Keep tangential slip.
 vec3 slideAlong(vec3 travel,vec3 normalDir,float gap,float softness){
 float inward=max(0.,-dot(normalDir,travel));
 float room=max(.001,gap);
 float permitted=room*tanh(inward/room);
 float contact=1.-smoothstep(0.,softness+inward,gap);
 return travel+normalDir*(inward-permitted)*contact;
 }
 vec3 capsule(vec3 p,vec3 travel,vec3 a,vec3 b,float radius){
 vec3 ab=b-a;
 vec3 line=a+clamp(dot(p-a,ab)/dot(ab,ab),0.,1.)*ab;
 vec3 r=p-line;
 float len=length(r);
 return slideAlong(travel,r/max(len,.001),len-radius,5.);
 }
 // The mesh and its backfacing outline share the same anatomical coordinates.
 // Rotate in the sagittal plane around the hinge at the base of the ear.
 #ifdef M_neck
 uniform mat4 skull;
 varying float jawGap;
 #define TURN_AXIS skull[2].x
 #else
 #define TURN_AXIS normalMatrix[2].x
 #endif
 vec3 expression(vec3 p){
 float u=(p.x-503.-.12*(p.y-215.))/1.01728;
 float v=p.y-215.+.144*u;
 float front=smoothstep(-16.,35.,p.z);
 float load=smoothstep(22.,62.,v)*front;
 // The lower jaw rotates under the mouth. The maxilla stays fixed.
 load*=mix(.09,1.,smoothstep(45.,65.,v));
 float theta=jawDrive*.096*load;
 float dy=v-6.,dz=p.z-11.;
 float drop=dy*(cos(theta)-1.)+dz*sin(theta);
 p.y+=drop;
 p.x+=.12*drop;
 p.z+=dz*(cos(theta)-1.)-dy*sin(theta);
 vec2 q=vec2((abs(u)-41.)/23.,(v-18.)/14.);
 float raise=cheekDrive*exp(-dot(q,q))*front;
 p.y-=raise*2.35;
 p.z+=raise*1.95;
 p.x+=raise*sign(u)*1.2;
 // Foreshorten the far orbital rim, keeping the tear duct anchored.
 // Apply the same displacement to skin, cornea, brows and cilia.
 float orbital=smoothstep(26.,65.,abs(u))*exp(-v*v/360.);
 float recede=smoothstep(.03,.49,sign(u)*TURN_AXIS);
 p.x-=sign(u)*2.95*recede*orbital*front;
 p.y+=.29*sign(u)*recede*orbital*front;
 // The two quarter views have unequal foreshortening because the
 // portrait is tilted. Map the nose, philtrum and chin as one pad.
 float axis=TURN_AXIS;
 float turn=smoothstep(.0,.47,abs(axis)),right=smoothstep(-.34,.38,axis);
 float along=smoothstep(4.,34.,v)*front;
 float cheekPlane=exp(-pow(abs(v-33.)/19.,2.));
 float farFace=smoothstep(0.,.38,axis*sign(u));
 float chin=smoothstep(42.,70.,v);
 float pad=exp(-pow(abs(u)/(18.+8.*chin),2.));
 float median=mix(.27,6.08,right);
 p.x+=turn*along*(median*mix(.18,1.,pad)+1.27*right*chin);
 // Turn the nose and upper lip on a shared, wider plane. The tip
 // should not pull a sharp peak out of the cheek during a nod.
 float noseField=exp(-pow(abs(u)/16.,2.)-pow(abs(v-23.)/15.,2.));
 p.x+=turn*front*noseField*mix(-1.86,3.22,right);
 p.z-=turn*front*2.1*exp(-pow(abs(p.x-503.)/10.,2.)-pow(abs(p.y-240.)/8.4,2.));
 // Shallow curvature between malar pad, muzzle and chin. Taper before
 // either the silhouette or the eye sockets. Keep the jawline intact.
 float relief=turn*front*smoothstep(13.,25.,v)*(1.-smoothstep(53.,67.,v));
 float zygoma=exp(-pow(abs(abs(u)-34.)/21.,2.)-pow(abs(v-26.)/18.,2.));
 float muzzle=exp(-pow(abs(u)/20.,2.)-pow(abs(v-42.)/15.,2.));
 p.z+=relief*(1.54*zygoma+.83*muzzle)*(1.-smoothstep(32.,54.,abs(u)));
 // Restore the far cheek under the outer corner, tapering continuously
 // toward the jaw instead of shearing the chin with the orbital rim.
 float flank=smoothstep(20.,54.,abs(u));
 p.x+=turn*sign(u)*flank*(.06+1.59*farFace)*cheekPlane;
 p.y-=turn*along*(1.48+.55*chin+.73*right*pad);
 p.y+=turn*.43*smoothstep(55.,71.,v)*exp(-pow(abs(u)/10.,2.));
 p.y+=turn*flank*cheekPlane*(.18+.51*farFace);
 // Cilia, lids and globe share the same projection correction.
 float eyeLine=exp(-pow(abs(v)/17.,2.))*front;
 p.x-=turn*sign(u)*eyeLine*2.12*smoothstep(5.,36.,abs(u));
 // Slightly lower the superior lid on the far side. Compress both
 // waterlines about the same axis so that closed eyes stay sealed.
 p.y+=turn*eyeLine*(1.65+1.05*right+right*u*.039
                      -(.058+.08*farFace)*(v-.8));
 p.y-=turn*.97*eyeLine*smoothstep(44.,68.,abs(u));
 // Keep the chin pad continuous with the underside in an upward view.
 float raised=smoothstep(.0,.39,headPose.y);
 float raisedTurn=raised*turn;
 // At elevation, the curved outer eye socket was dropping much more
 // than the lacrimal corner. Correct it on the shared eye surfaces.
 float eyeBand=eyeLine*smoothstep(9.,26.,abs(u));
 // Retain breathing room between the far lashes and side lock;
 // the eye's own ink stays registered to the globe.
 p.x-=turn*sign(u)*farFace*eyeBand*(2.64-.68*right);
 p.y+=turn*eyeBand*(.45-.055*v+.18*farFace);
 p.y-=turn*.56*eyeBand*smoothstep(34.,58.,abs(u));
 p.y+=raisedTurn*eyeBand*(.62-smoothstep(38.,64.,abs(u))*(1.47+.36*farFace));
 p.x-=raisedTurn*eyeBand*sign(u)*.79;
 // The projected arc of the near eye used to lose height twice:
 // once with the head rotation and again with orbital foreshortening.
 // Centre the correction on the iris, not the outer tip. A shared
 // field keeps the tear line joined at every blink phase.
 float lateral=abs(u);
 float orbitalBand=front*smoothstep(9.,24.,lateral)*(1.-smoothstep(49.,72.,lateral));
 float envelope=orbitalBand*(1.-smoothstep(11.,26.,abs(v)));
 float aperture=mix(.086+.038*right,.026-.073*raised,farFace);
 p.y+=turn*envelope*(v-1.65)*aperture;
 // Give the caruncle space beside the nose pad without widening the face.
 float canthus=smoothstep(8.,17.,lateral)*(1.-smoothstep(20.,46.,lateral));
 p.x+=turn*sign(u)*farFace*front*exp(-v*v/320.)*(canthus*1.02+eyeBand*(.57+1.8*smoothstep(32.,55.,lateral)));
 p.y-=turn*farFace*canthus*eyeLine*(.54+raised*.64);
 // Leave the lip above the fuller chin pad. Round the two planes
 // joining the pad without lowering the entire cheek or the eyes.
 float lower=smoothstep(40.,65.,v);
 float rim=smoothstep(6.,23.,abs(u))*(1.-smoothstep(38.,58.,abs(u)));
 p.y+=raisedTurn*(3.98*lower+1.79*rim*cheekPlane-1.76*pad*cheekPlane);
 p.y+=turn*lower*(.96*rim-.08*pad);
 p.y+=raisedTurn*lower*(1.34*pad-.98*rim);
 p.y+=raisedTurn*smoothstep(56.,72.,v)*exp(-pow(abs(u)/9.5,2.))*.88;
 p.x+=turn*sign(u)*rim*(.75+1.14*raisedTurn)*smoothstep(34.,58.,v);
 p.x+=raisedTurn*axis*5.1*lower*front;
 p.z-=raisedTurn*lower*2.35;
 p.y-=raised*1.15*smoothstep(47.,69.,v)*exp(-u*u/238.);
 p.y+=raised*.74*smoothstep(32.,53.,v)*(1.-smoothstep(33.,62.,p.z));
 return p;
 }
 #ifdef M_neck
 // Project a short chain of lower mandibular stations using the same
 // jaw skinning, speech and pivot as the actual face. Measure the
 // falloff in model units so zooming never changes the edge softness.
 vec2 underside(float u,float v,float z){
 vec3 q=expression(vec3(503.5+u+.12*v,215.+v-.144*u,z));
 return (skull*vec4(q.x-504.,205.-q.y,q.z,1.)).xy+lift().xy;
 }
 float heightAt(vec2 a,vec2 b,float x){
 float t=clamp((x-a.x)/max(1.,b.x-a.x),0.,1.);
 return mix(a.y,b.y,t);
 }
 #endif
 void main(){
 coord=uv;local=position+vec3(504.,-205.,0.);local.y=-local.y;
 viewAxis=normalize(normalMatrix[2]);
 N=normalMatrix*normal;
 vec3 pos=position;
 // Keep the painted framing around the eyes in the neutral pose.
 // At the crown keep the new relief even at rest.
 float relief=1.-smoothstep(128.,178.,local.y)*(1.-smoothstep(.0,.32,length(viewAxis.xy)));
 #if RIGGED
 vec3 baseN=normal;
 #if defined(M_face) || defined(M_contour)
 // Face and outline share the same relief and normals. Measure
 // rotation in the portrait's own frame, independently of pitch.
 float weight=smoothstep(.0,.444,jawTurn);
 pos=mix(position,profilePosition,weight);
 baseN=mix(normal,profileNormal,weight);
 local=vec3(pos.x+504.,205.-pos.y,pos.z);
 #endif
 vec3 posed=expression(local);
 pos+=vec3(1.,-1.,1.)*(posed-local);
 #ifdef M_fan
 // The lateral tip wraps behind the outer canthus on the far side.
 float hiding=smoothstep(.0,.46,sign(local.x-504.)*viewAxis.x);
 pos.x-=sign(local.x-504.)*coord.x*3.14*hiding;
 pos.y+=hiding*coord.x*1.23;
 pos.z-=coord.x*coord.x*6.4*hiding;
 #endif
 #ifdef M_tuft
 float tipRise=smoothstep(.03,.44,abs(viewAxis.x))*smoothstep(.41,.98,gazeDrive.z);
 pos.y+=tipRise*(1.25+coord.x*(1.79+1.68*coord.x));
 pos.z+=tipRise*.48;
 #endif
 // Rotate the normal with the local tangent plane, including cheek compression.
 vec3 tx=(expression(local+vec3(.2,0.,0.))-posed)*5.;
 vec3 ty=(expression(local+vec3(0.,.2,0.))-posed)*5.;
 vec3 tz=(expression(local+vec3(0.,0.,.2))-posed)*5.;
 vec3 n=cross(ty,tz)*baseN.x-cross(tz,tx)*baseN.y+cross(tx,ty)*baseN.z;
 N=normalMatrix*(n*vec3(1.,-1.,1.));
 #endif
 #ifdef M_wire
 pos.y+=action.y*(1.-smoothstep(53.,79.,abs(local.x-504.)));
 // Seat both pads a little lower as the frame pitches up. Recess the
 // bridge toward the nose to account for its extra projection in yaw.
 float fit=smoothstep(.0,.46,abs(headPose.x));
 float elevated=smoothstep(.0,.35,headPose.y);
 float nasal=1.-smoothstep(12.,33.,abs(local.x-503.));
 pos.z-=nasal*fit*(2.19+1.37*elevated);
 float endPin=1.-smoothstep(216.,223.,local.y+.14*(local.x-503.));
 pos.y-=nasal*fit*(.86+1.28*elevated+1.7*endPin);
 // The far end of the half-rim tucks under the side bang.
 float templeTurn=smoothstep(.15,.46,sign(local.x-503.)*headPose.x);
 pos.z-=templeTurn*7.*smoothstep(54.,67.,abs(local.x-503.));
 #endif
 // Only the tips respond to angular acceleration. Roots and hinges stay seated.
 // Shorten the exposed crown slightly. Derive the displacement from
 // the same coordinates on rim, lining and hair so no seam opens.
 #if defined(M_wrap) || defined(M_cap) || defined(M_underband) || defined(M_welt) || defined(M_hair) || defined(M_sidelock) || defined(M_forelock) || defined(M_fringeReturn) || defined(M_accent) || defined(M_roots) || defined(M_nape) || defined(M_tress) || defined(M_lining)
 float frontCap=smoothstep(-12.,79.,local.z);
 float pitchHat=smoothstep(.01,.375,headPose.y);
 float swivelHat=smoothstep(.0,.47,abs(headPose.x));
 float lowBrim=(4.1+5.*pitchHat+2.1*swivelHat)*frontCap;
 pos.y-=lowBrim*smoothstep(9.,58.,local.y)*(1.-smoothstep(74.,177.,local.y));
 #endif
 #if defined(M_hair) || defined(M_sidelock) || defined(M_forelock) || defined(M_fringeReturn) || defined(M_accent) || defined(M_return)
 // Keep the receding silhouette tangent to the upper arc. Move
 // the outer bevel much more than the face-side hem of the bang.
 vec2 scalp=(local.xy-vec2(499.,150.))/vec2(119.,169.);
 float shell=112.*sqrt(max(.001,1.-dot(scalp,scalp)))+5.;
 float dome=smoothstep(46.,106.,shell);
 float depthOld=24.*smoothstep(97.,185.,local.y);
 // Use one convex section from the parting to the brow. The
 // previous succession of ease curves changed curvature twice.
 float height=local.y-131.;
 float crownZ=98.4-.00153*height*height;
 float centre=5.+112.*sqrt(max(.001,1.-pow(abs((local.y-150.)/169.),2.)));
 float fade=1.-smoothstep(195.,246.,local.y);
 float depthNew=max(0.,centre-crownZ);
 pos.z+=relief*fade*dome*(depthOld-depthNew);
 float crownR=abs(local.x-500.);
 float outerR=relief*smoothstep(51.,96.,crownR);
 float away=smoothstep(.0,.46,headPose.x*sign(local.x-500.));
 // Turn the hem over the temple in one arc. At rest keep the
 // hand-placed asymmetry of the original part.
 float temple=smoothstep(121.,195.,local.y)*(1.-smoothstep(202.,251.,local.y));
 float apex=exp(-pow(abs(local.y-141.)/34.,2.));
 pos.x+=sign(local.x-500.)*outerR*((1.4+away*3.2)*temple-(1.15+away*2.2)*apex);
 pos.z+=outerR*(1.1+3.2*away)*temple;
 #if defined(M_sidelock)||defined(M_tress)||defined(M_flyaway)||defined(M_lining)||defined(M_accent)
 float sweepContact=(1.-smoothstep(5.,57.,abs(local.x-408.)))*smoothstep(116.,189.,local.y)*(1.-smoothstep(243.,350.,local.y));
 pos+=sweepContact*brushHair*vec3(-10.,4.6,-3.8);
 #endif
 #ifdef M_sidelock
 // The return over the ear folds in by 13 units. Unroll only its
 // outside corner on the far side, tapering back into the cheek.
 float bevel=away*outerR*exp(-pow(abs(local.y-211.)/34.,2.));
 float rightEdge=step(502.,local.x);
 pos.z+=bevel*(2.25+5.3*rightEdge);
 pos.x+=sign(local.x-500.)*bevel*(.4+rightEdge*1.2);
 #endif
 #endif
 #if defined(M_wrap) || defined(JOINED)
 float hand=sign(local.x-498.);
 float turnOut=smoothstep(.05,.46,hand*headPose.x);
 float front=sin(1.57*coord.x);
 #ifdef JOINED
 // Ease from the temple into the shoulder. Only one outer edge, one
 // set of depths and one motion field, including during fast turns.
 float cover=turnOut*smoothstep(135.,190.,local.y)*(1.-smoothstep(176.,250.,local.y));
 pos.z+=cover*10.6*front;
 pos.x+=cover*2.3;
 #else
 float cover=turnOut*smoothstep(139.,198.,local.y)*(1.-smoothstep(213.,239.,local.y));
 pos.z+=cover*6.*front;
 pos.x+=hand*cover*1.6;
 #endif
 #endif
 vec3 follow=mix(leftHair,rightHair,smoothstep(484.,525.,local.x));
 #if defined(M_forelock) || defined(M_accent) || defined(M_fringeReturn)
 float fall=smoothstep(121.,211.,local.y);
 // Lay the tips closer to the forehead during extension. Keep the
 // roots under the beret and close the part at both temples gradually.
 float up=smoothstep(.02,.38,headPose.y);
 float rootFall=smoothstep(119.,197.,local.y);
 float part=local.x-503.;
 float lateral=smoothstep(10.,42.,abs(part));
 float curtain=up*rootFall;
 #ifdef DIAGONAL
 // Flatten the ridge as the two edges meet. At rest the tip uses
 // exactly the original coordinates, including the UV interpolation.
 float finish=smoothstep(182.,190.,local.y)*smoothstep(.0,.34,length(headPose.xy));
 pos.y+=up*smoothstep(169.,190.,local.y)*(2.15-.8*smoothstep(.0,.44,headPose.x));
 pos.x+=finish*(1.35-.29*coord.x);
 pos.z-=finish*(1.19+1.7*sin(3.141593*coord.x));
 #endif
 #ifdef SWEEP_INK
 float emerge=smoothstep(.0,.34,length(headPose.xy));
 pos.z-=7.*(1.-emerge);
 pos.y+=up*smoothstep(169.,190.,local.y)*1.32;
 #endif
 #ifdef M_fringeReturn
 // Roll the auxiliary strokes into the inner edge instead of
 // shifting a full-width ribbon across the brow at low pitch.
 #ifndef SWEEP_LINER
 pos.x-=coord.x*(1.-up);
 #else
 // Retract into the diagonal's shadow, never into open air. Match
 // its transverse speed and diverge only where the tip peels away.
 float t=local.y-160.;
 float seat=532.55+.75*t+.0066*t*t;
 pos.x+=(seat-local.x)*(1.-up);
 pos.z+=(1.-up)*(1.6+.44*coord.x);
 // Roll the hidden lip under the moving lock. Move the outer rail
 // farther, retaining the free, tapered end above the brow.
 float fold=up*(.28+.72*smoothstep(.0,.38,headPose.x))*smoothstep(134.,163.,local.y);
 float lip=smoothstep(-2.8,1.1,coord.x);
 float endRoll=smoothstep(169.,185.,local.y);
 pos.x+=fold*(lip*(2.9+.95*endRoll)+3.95*endRoll);
 pos.z+=fold*(1.15+lip*1.18);
 #endif
 #endif
 pos.y-=curtain*(8.-2.25*lateral+.5*strandWeight);
 pos.z-=curtain*(2.3-.7*lateral);
 pos.x-=curtain*(2.85*sign(part)*lateral+headPose.x*4.);
 float fringe=hairPower*mix(strandWeight,.82,.35)*fall*mix(flutter.x,follow.x,.79*fall);
 #ifdef FAN
 fibreUV=fanUV;
 #endif
 #if defined(FAN) || defined(FINE_TIP)
 // Tip follows the arc of a flexible lock. The free interior clumps
 // trail the outer ones; constrain travel relative to their neighbours.
 float reach=smoothstep(129.,207.,local.y);
 float flex=fanIndex<.5?.24:(fanIndex<1.5?.57:(fanIndex<2.5?.96:.39));
 float wave=mix(fringeFlex.x,fringeFlex.y,flex);
 float carry=wave-mix(flutter.x,follow.x,.79*fall);
 float glide=1.72*tanh(carry*.7)*reach*hairPower;
 fringe+=glide*(.53+.57*flex);
 float rock=hairPower*reach*fringeFlex.z;
 pos.z+=rock*(.38+.26*flex)-.032*fringe*fringe;
 pos.y+=rock*.22+.025*glide*glide;
 #endif
 pos.x+=fringe;
 pos.y+=fringe*fringe*.012+hairPower*(.28-.13*up)*flutter.z*fall;
 pos.z+=hairPower*flutter.z*strandWeight*fall*.72;
 #endif
 #ifdef M_loose
 float f=smoothstep(.0,.94,coord.y);
 float slip=hairPower*f*mix(flutter.y,follow.y,f);
 pos.x+=slip;
 pos.y+=f*(.009*slip*slip+.46*hairPower*swing.z);
 pos.z+=.32*slip*sign(local.x-504.);

 #endif
 #if defined(M_sidelock) || defined(M_return) || defined(M_curl) || defined(M_silk) || defined(M_temple) || defined(M_tendril) || defined(M_hook) || defined(M_filament) || defined(M_brushlock)
 vec3 travel=vec3(0.);
 float tip=smoothstep(193.,289.,local.y);
 // The nearer lock rests against the cheek. On the receding side
 // the same lock rolls inward, over the arm of the glasses.
 float hand=sign(local.x-504.);
 float yaw=hand*viewAxis.x;
 float far=smoothstep(.0,.48,yaw),near=smoothstep(.0,.48,-yaw);
 float root=smoothstep(167.,219.,local.y);
 float innerLock=1.-smoothstep(70.,94.,abs(local.x-504.));
 float contact=innerLock*root;
 pos.x+=hand*((near*1.2-far*2.65)*contact+1.15*near*tip);
 pos.z+=contact*(near*(2.4+4.*tip)-far*1.4);
 // Blend the short and long followers along each lock, keeping
 // both sides of its folded edge coincident.
 float bend=smoothstep(184.,296.,local.y);
 // Limit inward travel against the cheek and let the tip skim
 // along it. Restrain the root over the hinge. Gravity returns the
 // ends to the drawn pose, with a lift proportional to the arc.
 float h=local.y+(hand>0.?11.:0.);
 float freeTip=smoothstep(225.,283.,h);
 float rail=1.-innerLock*.87*exp(-pow(abs(h-230.)/15.,2.));
 float motion=hairPower*rail;
 float lateral=mix(flutter.y,swing.x,bend);
 float curl=mix(lateral,follow.y,freeTip);
 float inward=max(0.,-hand*curl);
 float press=innerLock*(1.-.67*freeTip)*inward;
 float drift=motion*bend*(curl+.38*hand*press);
 float deep=motion*mix(flutter.z,swing.z,bend);
 // Fine tips share the bulk motion. Limit the additional strand
 // movement so adjacent tufts retain the drawn overlap on reversal.
 float extra=2.1*tanh(motion*mix(swing.x,follow.y,.64)/3.65);
 travel.x+=drift*.96;
 travel.y+=drift*(.009*drift-.19*hand)*bend+motion*bend*.29*press;
 travel.z+=deep*bend*.74+.18*hand*drift+motion*.44*press*bend;
 #ifdef M_brushlock
 travel.x+=.34*extra*coord.y*coord.y;
 travel.y-=hand*.23*extra*coord.y*coord.y;
 pos.z+=near*3.65;
 #endif
 float liftHair=smoothstep(.04,.37,headPose.y)*smoothstep(183.,277.,local.y);
 pos.y-=liftHair*(7.4+3.7*near);
 // Carry the side of the fringe out past the crown instead of
 // pinching it against the ear at every elevation.
 float templeArc=relief*smoothstep(47.,92.,abs(local.x-504.))*exp(-pow(abs(h-202.)/51.,2.));
 pos.x+=hand*(templeArc*(.48+far*(1.7+2.5*headPose.y))-liftHair*.55);
 pos.z+=templeArc*(.25+far*1.7);
 #if defined(M_silk) || defined(M_tendril)
 float loose=coord.y*coord.y;
 travel.x+=.44*extra*loose;
 travel.y-=.31*hand*extra*loose;
 #endif
 #if defined(M_hook) || defined(M_filament)
 float arc=smoothstep(.06,.96,coord.y);
 // Near tips round the cheek while the far tips turn behind the jaw.
 // Use real depth tests at the face, hinge and ear throughout the turn.
 // The top wisp sweeps down under the rim. Lower curls progressively
 // fall behind the cheek instead of emerging together like a comb.
 float level=smoothstep(.65,1.26,strandWeight);
 float nest=near*arc;
 pos.x+=hand*arc*(7.9-(13.1-6.7*level)*near+4.2*far);
 pos.y-=nest*(4.1+level*3.1);
 pos.z-=nest*(2.7+level*6.9);
 pos.z+=arc*(-10.4+near*(13.3+strandWeight*1.54)-far*9.2);
 // Nest the base of the outer curl beneath the bob. It only emerges
 // below the ear. Keep its tip free to follow a separate arc.
 float rootCover=1.-smoothstep(.44,.87,coord.y);
 pos.z-=rootCover*max(0.,strandWeight-1.)*84.;
 pos.y+=arc*(1.9*near-1.14*far);
 pos.y-=near*coord.y*coord.y*(hand<0.?4.1:5.8)*(1.-level);
 pos.x+=hand*nest*(hand<0.?-.57:1.4);
 pos.x+=hand*nest*(1.7+level*1.52)*sin(coord.y*3.14159);
 pos.y-=nest*(1.-level)*(1.-coord.y)*5.;
 float trail=coord.y*coord.y*strandWeight;
 float lag=mix(motion*flutter.y,extra,arc)*trail*.78;
 travel.x+=lag*.57;
 travel.y-=hand*lag*.42;
 travel.z+=deep*trail*.55;
 #ifdef M_filament
 travel.x+=.19*extra*trail;
 travel.y-=hand*.23*extra*trail;
 #endif
 #endif
 #ifdef M_tendril
 pos.z-=far*12.*smoothstep(.08,.88,coord.y)+near*4.2*smoothstep(.38,.82,coord.y);
 pos.x-=hand*3.55*near*coord.y;
 #endif
 #if defined(M_sidelock) || defined(M_return)
 // The wider side part tucks behind the visible ear at high yaw.
 float hinge=exp(-pow(abs(local.y-(hand<0.?232.:214.))/32.,2.));
 float width=smoothstep(73.,105.,abs(local.x-504.));
 pos.x-=hand*near*hinge*width*(hand<0.?3.4:2.);
 // Follow the near cheek down, bringing the rolled silver tip
 // back inward beneath the ear without moving the hinge.
 // Keep the temporal hairline continuous as the helix is exposed.
 float parting=exp(-pow(abs(local.y-(hand<0.?213.:201.))/18.5,2.));
 pos.x-=hand*near*width*parting*(hand<0.?1.85:1.58);
 float hookTurn=near*smoothstep(226.,hand<0.?284.:274.,local.y);
 pos.x-=hand*hookTurn*(hand<0.?3.2:4.7);
 pos.y-=hookTurn*(hand<0.?1.85:4.2);
 // Front and return meet along a rounded rail over the ear.
 // Raise the outer edge before it clears the helix.
 if(hand<0.)pos.z+=smoothstep(.0,.32,-yaw)*hinge*width*max(0.,59.-pos.z);
 #endif
 // Spread the middle of the lock, leaving the original root and tip.
 float swivel=smoothstep(.025,.46,abs(headPose.x));
 float rollBody=exp(-pow(abs(h-236.)/39.,2.))*swivel;
 pos.x+=hand*rollBody*(1.45+.94*near);
 pos.z+=rollBody*(1.14+near*1.58);
 // The pad follows speech and the smile. At the hinge slide over
 // the frame; the wisp behind the temple stays on its own side.
 vec3 radii=vec3(73.+cheekDrive,66.+jawDrive*3.,66.);
 vec3 radial=(pos-vec3(2.,-11.,10.))/radii;
 float gap=(length(radial)-1.)*65.;
 travel=slideAlong(travel,normalize(radial/radii),gap,10.);
 vec3 hingePos=hand<0.?vec3(-66.,-27.,78.8):vec3(65.,-6.4,80.9);
 vec3 armEnd=hingePos+vec3(11.*hand,2.6,-14.);
 travel=capsule(pos,travel,hingePos,armEnd,3.05);
 travel=capsule(pos,travel,hingePos,hingePos+vec3(-10.*hand,-10.,-5.),2.2);
 // Take up slack in depth on the approaching side of the face.
 float sideMotion=dot(travel,vec3(hand,0.,0.));
 float soften=1.-smoothstep(0.,14.,gap);
 travel.z+=near*soften*max(0.,-sideMotion)*.29;
 pos+=travel;
 #endif
 #if defined(M_ear) || defined(M_lobe)
 float handed=sign(local.x-504.);
 float tuckEar=smoothstep(.03,.42,handed*viewAxis.x);
 pos.x-=handed*(tuckEar*6.-smoothstep(.06,.42,-handed*viewAxis.x)*.6);
 pos.z-=tuckEar*5.;
 #ifdef M_ear
 float showEar=smoothstep(.05,.46,-handed*viewAxis.x);
 pos.z+=showEar*(handed<0.?9.2:6.8);
 if(handed<0.)pos.x-=showEar*12.1;
 else pos.x+=showEar*1.88;
 pos.y-=showEar*(handed<0.?1.7:.8);
 #endif
 #endif
 #if defined(M_tress) || defined(M_flyaway) || defined(M_mane) || defined(M_lining) || defined(M_nape)
 vec3 restingLock=pos;
 float freeEnd=smoothstep(183.,401.,local.y);
 float back=mix(flutter.y,swing.y,smoothstep(194.,311.,local.y));
 float sweep=hairPower*freeEnd*mix(back,follow.z,smoothstep(260.,391.,local.y));
 float reach=.55;
 #ifdef M_nape
 reach=.74;
 #endif
 #ifdef M_tress
 reach=strandWeight<.2?.56:.77+.17*strandWeight;
 #endif
 #ifdef M_flyaway
 reach=1.12;
 #endif
 // Keep the roots behind the scarf. Permit a wider arc beyond
 // the shoulder and divert inward travel vertically near the wool.
 float flank=sign(local.x-504.);
 float wool=smoothstep(258.,302.,local.y)*(1.-smoothstep(326.,372.,local.y))
            *(1.-smoothstep(80.,142.,abs(local.x-504.)));
 float slide=max(0.,-sweep*flank)*wool;
 // In a reversal most of the displacement belongs to the whole
 // bundle. Keep extra lateral travel smaller than the painted seams.
 float group=.82*(sweep+.77*flank*slide);
 float desired=reach*(sweep+.77*flank*slide);
 float room=.58+1.18*smoothstep(266.,409.,local.y);
 pos.x+=group+room*tanh((desired-group)/room);
 reach=mix(.82,reach,.42);
 pos.y+=reach*(sweep*(.006*sweep-.085*flank)+.36*slide+hairPower*.44*freeEnd*swing.z);
 pos.z+=reach*freeEnd*(.59*hairPower*swing.z+.27*sweep*flank-.53*slide);
 #endif
 #if defined(M_scarf)||defined(M_collar)||defined(M_tailFront)||defined(M_tailRear)
 // Compression of the rolled scarf when the shoulders rise, tapering
 // into the loose ends. Keep the front rim clear of the jaw.
 float bundle=smoothstep(1.75,5.65,cloth.y);
 float gatherHeight=1.-smoothstep(333.,447.,local.y);
 pos.y+=bundle*gatherHeight*(3.2+3.7*smoothstep(21.,87.,abs(local.x-506.)));
 pos.z+=bundle*gatherHeight*2.4;
 #endif
 #ifdef M_scarf
 // The dark rear lip of the knitted collar sits behind the jaw. The
 // front edge yields locally as the chin approaches, without moving the shoulders.
 float contact=tuck*(1.-smoothstep(289.,335.,local.y))*(1.-smoothstep(23.,73.,abs(local.x-510.)));
 pos.z-=contact*1.25;
 pos.y-=contact;
 float gather=exp(-pow(abs(pos.x+36.)/37.,2.)-pow(abs(local.y-326.)/37.,2.));
 pos+=action.x*gather*vec3(5.,7.,5.);
 
 #endif
 #ifdef DIAGONAL
 brushUV=coord;
 float inset=clamp((local.y-134.)/34.,0.,1.);
 float dipped=clamp((local.y-181.)/23.,0.,1.);
 coord=local.xy+vec2(3.*inset,-4.*dipped*dipped-3.*inset);
 #endif
 vec4 world=modelMatrix*vec4(pos,1.);
 #if defined(M_forearmL)||defined(M_forearmR)
 mat4 cuffFrame=
 #ifdef M_forearmL
 sleeveL;
 #else
 sleeveR;
 #endif

 float straighten=1.-smoothstep(-.93,-.46,cuffFrame[1].y);
 if(pos.y<0.)pos.xz*=1.-.36*smoothstep(0.,16.,-pos.y)*straighten;
 #endif
 #if defined(M_forearmL)
 world=sleeveL*vec4(pos,1.);
 N=mat3(sleeveL)*N;
 #elif defined(M_forearmR)
 world=sleeveR*vec4(pos,1.);
 N=mat3(sleeveR)*N;
 #elif defined(M_lapel)||defined(M_coat)||defined(M_sleeveL)||defined(M_sleeveR)||defined(M_scarf)||defined(M_collar)||defined(M_tailRear)||defined(M_tailFront)

 mat4 bodyFrame=spine(pos,local.y);
 vec3 fitted=expandChest(pos,local.y);
 #if defined(M_sleeveL)||defined(M_sleeveR)
 float sleeve=smoothstep(346.,414.,local.y);
 bodyFrame=bodyFrame*(1.-sleeve)+(pos.x<6.?armL:armR)*sleeve;
 float elbow=smoothstep(511.,567.,local.y);
 fitted.x=mix(fitted.x,(pos.x<6.?-139.:151.)+.67*(pos.x-(pos.x<6.?-138.:158.)),elbow);
 fitted.z=mix(fitted.z,pos.z,sleeve)*(1.-.32*elbow);
 #endif
 #if defined(M_lapel)||defined(M_coat)||defined(M_sleeveL)||defined(M_sleeveR)
 float outside=sign(pos.x-6.);
 float crown=smoothstep(318.,363.,local.y)*(1.-smoothstep(375.,453.,local.y));
 float cap=crown*smoothstep(53.,105.,abs(pos.x-6.));
 float reach=clamp(-outside*gesture.z*3.4,-1.,1.);
 float pressed=gesture.x+.36*gesture.y*outside;
 fitted.z+=cap*(5.2+reach*6.1+3.1*pressed);
 fitted.y+=cap*(1.8+1.6*reach);
 fitted.x+=cap*outside*(reach*2.9-pressed*1.8);
 #ifdef M_lapel
 float fall=smoothstep(352.,399.,local.y)*(1.-smoothstep(431.,531.,local.y));
 fitted.z+=fall*(1.8+abs(gesture.z)*11.+gesture.x*4.8);
 #endif
 #endif
 world.xyz=(bodyFrame*vec4(fitted,1.)).xyz;
 N=normalize(mat3(bodyFrame)*N);
 #if defined(M_sleeveL)||defined(M_sleeveR)
 // Share the same circular seam when extended. During deep flexion
 // the two tubes overlap under the rounded end instead of folding flat.
 mat4 cuffFrame=pos.x<6.?sleeveL:sleeveR;

 float straighten=1.-smoothstep(-.93,-.46,cuffFrame[1].y);
 vec3 upper=normalize(mat3(bodyFrame)*vec3(-outside*36.,195.,-13.));
 vec3 joinRing=(cuffFrame*vec4(40.1*sin(clearance),0.,38.5*cos(clearance),1.)).xyz;
 vec3 joinTop=joinRing+upper*(571.-local.y);
 world.xyz=mix(world.xyz,joinTop,straighten*smoothstep(478.,567.,local.y));
 #endif
 #if defined(M_tailFront)||defined(M_tailRear)
 float lengthWeight=smoothstep(356.,657.,local.y);
 vec3 hanger=rib(vec3(48.,-151.,75.),356.);
 world.x=mix(world.x,hanger.x+(pos.x-48.)+cloth.z*.7,lengthWeight*.48);
 // Pin both roots under the collar. Let the two loose ends settle separately.
 #ifdef M_tailFront
 float driftTip=wool.x;
 #else
 float driftTip=wool.y;
 #endif
 world.x+=lengthWeight*driftTip;
 world.y+=lengthWeight*(wool.z+.007*driftTip*driftTip);
 world.z+=lengthWeight*(abs(cloth.z)*.32+3.+.16*abs(driftTip));
 #endif
 #elif defined(M_garment)
 mat4 m=pelvisBone;
 if(fanIndex<2.5||(fanIndex>7.5&&fanIndex<9.5)){
  // Let the fabric fall from the fitted waist. Roll changes the height
  // of the hip seam but must not lever a long skirt sideways like a rod.
  float belt=step(7.5,fanIndex),lining=step(.5,fanIndex)*(1.-step(1.5,fanIndex));
  float dress=step(1.5,fanIndex)*(1.-belt);
  float dist=clamp((local.y-635.)/mix(582.,365.,belt),0.,1.);
  float release=smoothstep(639.,842.,local.y);
  float side=sign(pos.x-6.);
  float arc=dist*dist*(1.6-.6*dist);
  vec3 center=vec3(6.,-427.,-8.);
  vec3 base=(m*vec4(center,1.)).xyz-center;
  vec3 start=(m*vec4(pos,1.)).xyz;
  vec3 hung=start;
  hung.x-=m[1].x*(pos.y-center.y);
  hung.x-=base.x*.17*dist;
  hung.y-=(m[0].y*(pos.x-center.x)+m[2].y*(pos.z-center.z))*.76*dist;
  hung.z-=m[1].z*(pos.y-center.y)*.84;
  float drift=mix(drape.x,drape.y,belt)*(1.-.35*dress);
  float turn=drape.z;
  float bow=gesture.x;
  float spread=abs(turn)*.74+abs(drift)*.105;
  hung.x+=arc*(drift+side*spread-.14*turn*(pos.z*.1));
  hung.y+=arc*(.0019*drift*drift+side*turn*.56+spread*.34);
  hung.z+=arc*(side*turn*2.45+spread+bow*8.);
  // Seam ridges and recessed folds are shaped in depth. Adjacent edges
  // of the two panels keep their own phase when the pelvis reverses.
  float fold=(abs(pos.x-6.)-dist*76.)*.068+side*turn*.082;
  float wool=(1.-max(lining,dress))*(1.-belt);
  hung.z+=wool*dist*(4.75+spread)*sin(fold);
  hung.x+=wool*arc*turn*.48*cos(fold);
  world.xyz=mix(start,hung,release);
 }else if(fanIndex<4.5){
  float q=smoothstep(923.,1044.,local.y);
  m=fanIndex<3.5?thighL*(1.-q)+shinL*q:thighR*(1.-q)+shinR*q;
  world.xyz=mix((m*vec4(pos,1.)).xyz,pos,smoothstep(1250.,1344.,local.y));
 }else if(fanIndex>5.5){
  m=pos.x<6.?foreL:foreR;
  if(fanIndex>9.5&&fanIndex<11.5){
   float grip=smoothstep(758.,792.,local.y);
   m=m*(1.-grip)+(pos.x<6.?palmL:palmR)*grip;
   float relax=smoothstep(787.,849.,local.y);
   pos.z+=relax*(gesture.x*4.+gesture.y*2.+abs(gesture.z)*7.);
  }
  world.xyz=(m*vec4(pos,1.)).xyz;
 }else m=mat4(1.);
 N=normalize(mat3(m)*N);
 #elif defined(M_neck)
 // Widen the attachment under the raised jaw; keep the scarf end
 // fixed and shape the back of the neck instead of exposing a cylinder.
 float arch=smoothstep(.01,.36,headPose.y)*(1.-smoothstep(248.,304.,local.y));
 float stem=pos.x-5.;
 pos.x+=arch*(stem*.255+headPose.x*5.8);
 pos.z+=arch*(4.4+2.*sin(stem*.08));
 // Round out the neck at the collar and draw in the sides just
 // below the jaw. Leave the scarf contact in its original position.
 pos.z+=smoothstep(265.,298.,local.y)*13.;
 float turnNeck=smoothstep(.02,.4,abs(headPose.x));
 float height=exp(-pow(abs(local.y-276.)/20.,2.));
 pos.x+=height*(turnNeck*.052+arch*.035)*(headPose.x*7.-stem);
 world.xyz=mix((neckBone*vec4(pos,1.)).xyz,rib(pos,316.),smoothstep(276.,330.,local.y));
 N=mat3(neckBone)*N;
 vec2 a=underside(-49.,42.,44.),b=underside(-24.,60.5,58.);
 vec2 mid=underside(0.,70.4,63.4);
 vec2 d=underside(24.,60.5,58.),e=underside(49.,42.,44.);
 float sx=world.x;
 float left=mix(heightAt(a,b,sx),heightAt(b,mid,sx),smoothstep(b.x-5.,b.x+5.,sx));
 float right=mix(heightAt(mid,d,sx),heightAt(d,e,sx),smoothstep(d.x-5.,d.x+5.,sx));
 jawGap=mix(left,right,smoothstep(mid.x-6.,mid.x+6.,sx))-world.y;
 #elif defined(M_ends)
 world.xyz=mix(rib(pos,341.),pos+lift()*.72,smoothstep(318.,600.,local.y));
 world.xyz=mix(pos+lift(),world.xyz,smoothstep(255.,355.,local.y));
 world.x+=cloth.z*.65*smoothstep(304.,548.,local.y);
 // These lower locks start behind the shoulders. Their separate mass
 // follows the upper tress, leaving the buried root in the coat frame.
 float arc=smoothstep(312.,565.,local.y);
 float side=sign(local.x-504.);
 float endLag=side<0.?silverEnds.x:silverEnds.y;
 float wave=mix(follow.z,endLag,arc*min(1.,strandWeight));
 // Separate the common arc from the relative travel. The shorter
 // neighbouring ends cannot overtake a long end on a fast reversal.
 float track=hairPower*arc*mix(follow.z,endLag,arc);
 float free=hairPower*arc*strandWeight*wave;
 float travel=track+clearance*tanh((free-track)/max(.025,clearance));
 world.x+=travel;
 world.y+=track*(.005*track+.14*side)+.51*arc*hairPower*silverEnds.z;
 world.z+=.22*side*track+.42*hairPower*arc*silverEnds.z;
 N.xz=rot(-torso.x)*N.xz;
 #else
 world.xyz+=lift();
 #if defined(M_sidelock) || defined(M_return) || defined(M_hook) || defined(M_filament) || defined(M_silk) || defined(M_curl) || defined(M_brushlock) || defined(M_tendril)
 vec3 restTip=world.xyz-mat3(modelMatrix)*travel;
 vec3 stopA=rib(vec3(5.,-110.,59.),315.);
 vec3 stopB=rib(vec3(6.+hand*70.,-104.,48.),309.);
 world.xyz=restTip+capsule(restTip,world.xyz-restTip,stopA,stopB,17.);
 #endif
 #if defined(M_roots) || defined(M_lining) || defined(M_mane) || defined(M_flyaway) || defined(M_tress) || defined(M_nape)
 // Distribute twist along the entire fall. Linear interpolation of
 // the two end positions loses radius, especially at the ear.
 float s=smoothstep(147.,426.,local.y);
 #ifdef M_lining
 s=mix(s,1.,smoothstep(238.,335.,local.y));
 #endif
 #ifdef JOINED
 float release=smoothstep(160.,247.,local.y);
 s*=release;
 #endif
 float yawMix=smoothstep(.0,.46,abs(headPose.x));
 float sideHair=sign(local.x-504.);
 float spread=smoothstep(63.,108.,abs(local.x-504.));
 float cushion=exp(-pow(abs(local.y-255.)/68.,2.))*spread*yawMix;
 #ifdef JOINED
 cushion*=release;
 #endif
 float shortening=1.-sqrt(max(.01,1.-2.*s*(1.-s)*(1.-sqrt(1.-headPose.x*headPose.x))));
 world.xyz=mix(world.xyz,rib(pos,340.),s);
 world.x+=sideHair*(cushion*5.2+shortening*abs(pos.x)*spread);
 world.z+=cushion*3.8;
 #if defined(M_tress) || defined(M_flyaway) || defined(M_lining) || defined(M_nape)
 // Collar surface in the moving shoulder frame. Compute a swept
 // correction for the moving tress, not a push on the resting shape.
 vec3 localSwing=pos-restingLock;
 vec3 hairMove=mix(mat3(modelMatrix)*localSwing,rib(pos,340.)-rib(restingLock,340.),s);
 vec3 seamA=rib(vec3(6.+sideHair*61.,-109.,45.),314.);
 vec3 seamB=rib(vec3(6.+sideHair*100.,-130.,27.),335.);
 vec3 rest=world.xyz-hairMove;
 world.xyz=rest+capsule(rest,hairMove,seamA,seamB,23.);
 #endif
 #endif
 #endif
  clothPoint=world.xyz;gl_Position=projectionMatrix*viewMatrix*world;
 }`,
 fragmentShader:`
 #ifdef DIAGONAL
 varying vec2 brushUV;
 #endif
 varying vec2 coord;varying vec3 local;varying vec3 N; varying vec3 viewAxis; varying vec3 clothPoint; uniform vec3 drape,wool,gesture,action,contactL,contactR;
 #ifdef M_neck
 varying float jawGap;
 #endif
 uniform float study,cheekDrive,eyeSmile,strandWeight,fanIndex;
 #ifdef FAN
 varying vec2 fibreUV;
 #endif
 uniform vec3 gazeDrive,mouthDrive,headPose;
 uniform sampler2D tex,mask,atlas;
 uniform float paintAmount;
 // Each patch uses its own coordinates. Keep samples inside their own
 // quadrant even at the outermost vertex and during a blink.
 vec3 detail(vec2 tile,vec2 uv){
 return texture2D(atlas,.5*(tile+clamp(uv,vec2(.013),vec2(.987)))).rgb;
 }
 vec3 strands(float u,float v){
 vec3 paint=detail(vec2(0.,1.),vec2(u,v));
 return mix(paint,paint.bgr,.155)*vec3(.972,.977,1.009);
 }uniform vec3 tint;
 vec3 sampleArt(vec2 a){return texture2D(tex,a/vec2(1024.,1536.)).rgb;}
 vec3 threadSample(vec2 p,vec2 delta){
 vec2 size=vec2(1024.,1536.);
 return textureGrad(tex,p/size,dFdx(delta)/size,dFdy(delta)/size).rgb;
 }
 vec3 weavePatch(vec2 fabric){
 vec2 cell=vec2(39.,20.);
 vec2 t=mod(fabric+vec2(18.,12.),cell);
 vec2 f=smoothstep(vec2(.42),vec2(.58),t/cell);
 vec2 p=vec2(495.,33.)+t;
 return mix(mix(threadSample(p,fabric),threadSample(p-vec2(cell.x,0.),fabric),f.x),
        mix(threadSample(p+vec2(1.,-cell.y),fabric),threadSample(p-cell+vec2(1.,0.),fabric),f.x),f.y);
 }
 void main(){
 float x=local.x,y=local.y,z=local.z;
 vec3 c=sampleArt(coord);
 float edge=abs(normalize(N).z);
 float rotationMix=smoothstep(.0,.42,length(viewAxis.xy));
 float reLight=1.-smoothstep(128.,178.,y)*(1.-smoothstep(.0,.32,length(viewAxis.xy)));
 #ifdef M_face
 float u=(x-503.-.12*(y-215.))/1.01728;
 float v=y-215.+.144*u;
 float vis=texture2D(mask,(coord-vec2(380.,90.))/256.).a*smoothstep(14.,41.,z);
 float blush=exp(-pow(abs(abs(u)-44.)/22.,2.)-pow(abs(v-15.)/13.,2.));
 vec3 skin=mix(vec3(.977,.918,.904),vec3(.975,.801,.805),blush);
 float seam=smoothstep(29.,45.,abs(u))*smoothstep(15.,32.,v);
 c=mix(skin,c,vis*(1.-.9*seam));
 c=mix(c,skin,smoothstep(456.,470.,x)*(1.-smoothstep(514.,526.,x))*smoothstep(187.,203.,y)*(1.-smoothstep(205.,215.,y)));
 // Skin underneath movable features must have no baked lashes or lips.
 float leftArea=length(vec2((x-456.)/29.,(y-220.+.135*(x-456.))/16.));
 float rightArea=length(vec2((x-546.)/29.,(y-205.+.135*(x-546.))/17.));
 float lips=max(abs(x-507.)/8.,abs(y-260.)/3.5);
 vec3 underEye=mix(skin,vec3(.984,.892,.883),.54*smoothstep(9.,36.,abs(u)));
 c=mix(underEye,c,smoothstep(.98,1.42,min(leftArea,rightArea)));
 c=mix(skin,c,smoothstep(.92,1.32,lips));
 // Preserve the two original nose marks. The gentle side shade and
 // the shadow beneath the bridge depend on the head's forward axis.
 float side=viewAxis.x,up=viewAxis.y;
 vec2 nose=vec2((x-502.8+side*7.)/5.7,(y-241.7-up*5.)/5.4);
 float falloff=exp(-dot(nose,nose))*length(vec2(side,up*.64));
 c=mix(c,vec3(.887,.635,.625),falloff*.23);
 // Wrap the colour around the cheek plane. Keep a narrow warm
 // reflected edge and let the soft side shadow follow the curl.
 float turn=smoothstep(.015,.47,abs(side));
 // Clear the portrait's old lens-shaped mask edge when the animated
 // rim leaves it. Feather from the orbital floor into the cheek, away
 // from the tear ducts and central nose marks.
 float orbitalFloor=smoothstep(5.,14.,v)*(1.-smoothstep(32.,45.,v));
 float cleanCheek=orbitalFloor*smoothstep(9.,19.,abs(u))*(1.-smoothstep(49.,60.,abs(u)));
 vec3 washSkin=mix(skin,underEye,1.-smoothstep(9.,25.,v));
 c=mix(c,washSkin,.94*turn*cleanCheek);
 // Feather the erased outline of the old painted nose pads.
 float bridge=exp(-pow(abs(x-502.)/18.5,4.)-pow(abs(y-222.)/8.9,4.));
 c=mix(c,skin,turn*bridge*.98);
 float facing=sign(u)*side;
 float closeSide=smoothstep(.0,.46,-facing),away=smoothstep(.0,.46,facing);
 float edgeU=abs(u);
 float sidePlane=smoothstep(24.,60.,edgeU)*smoothstep(-10.,12.,v)*(1.-smoothstep(35.,54.,v));
 float hollow=exp(-pow(abs(edgeU-39.)/16.,2.)-pow(abs(v-31.)/10.,2.));
 c-=vec3(.049,.093,.082)*(sidePlane*(.26*closeSide+.46*away)+.15*hollow*turn);
 float templeLine=64.-.29*max(0.,v-7.)-.012*pow(max(0.,v-15.),2.)-3.*away;
 float occlusion=exp(-pow(abs(edgeU-templeLine)/6.2,2.))*smoothstep(-7.,8.,v)*(1.-smoothstep(25.,40.,v));
 c-=vec3(.037,.065,.056)*occlusion*(.51+.49*turn);
 float noseWing=exp(-pow(abs(x-503.+side*12.)/4.5,2.)-pow(abs(y-240.)/6.8,2.));
 c-=vec3(.016,.032,.027)*noseWing*turn;
 float border=min(x-435.+.28*(y-210.),568.-x);
 float shadow=min(border, y-202.+.045*pow(abs(x-490.),2.));
 float shade=(1.-smoothstep(-15.,10.,shadow))*smoothstep(163.,193.,y);

 // The original brow strokes are replaced by articulated ribbons.
 float underBrow=1.-smoothstep(-27.,-22.,v);
 c=mix(c,skin,underBrow*.99);
 // Soft contact gradients between the part, the two temples and the brows.
 float h=max(0.,y-133.);
 float partL=min(x-435.+.28*(y-210.),455.-x+.004*h*h);
 float partR=min(x-511.-.0025*h*h,511.+.56*h+.004*h*h-x);
 float exposed=max(partL,partR);
 float gap=max(1.-smoothstep(-3.,12.,exposed),1.-smoothstep(145.,185.,y));
 float root=1.-smoothstep(143.,202.,y);
 float penumbra=1.-smoothstep(-8.,15.,border);
 float warm=max(.88*shade,max(gap*root,penumbra*(1.-smoothstep(214.,260.,y))));
 c*=mix(vec3(1.),vec3(.93,.817,.821),warm);
 c+=vec3(.014,.019,.018)*exp(-pow(abs(x-505.)/34.,2.)-pow(abs(y-206.)/24.,2.));
 // The pen lines and soft pigment below the lower lashes follow each cheek.
 vec2 cheek=vec2((abs(u)-47.)/16.,(v-16.)/5.4);
 float flush=exp(-dot(cheek,cheek));
 float hatch=smoothstep(.52,.98,cos(1.49*u+.94*v));
 c=mix(c,vec3(.98,.667,.696),flush*(.061+.060*hatch));
 float lowerJaw=smoothstep(41.,70.,v)*(1.-smoothstep(37.,69.,z));
 c*=mix(vec3(1.),vec3(.947,.811,.82),lowerJaw);
 c=mix(c,vec3(.994,.625,.633),blush*max(0.,cheekDrive)*.115);
 float content=eyeSmile*(1.-smoothstep(.08,.71,gazeDrive.z));
 float strokes=smoothstep(.74,.98,cos(2.05*u+1.11*v+.23*sin(.68*u)));
 float warmth=exp(-pow(abs(abs(u)-40.)/17.8,2.)-pow(abs(v-15.2)/8.8,2.));
 c=mix(c,vec3(.966,.542,.533),content*warmth*(.083+.132*strokes));
 // Preserve the paper-white glint in profile. Keep the strong edge
 // shading for the jaw and temples, away from the nose and philtrum.
 float center=1.-smoothstep(11.,31.,abs(u));
 float rimShade=(1.-smoothstep(.04,.54,edge))*(1.-center*(1.-smoothstep(35.,57.,v)));
 c*=mix(vec3(1.),vec3(.86,.73,.73),rimShade*(1.-.47*turn));
 c*=mix(vec3(.84,.69,.7),vec3(1.),smoothstep(5.,42.,z));
 // Broken warm shadow beneath the moving hair, soft bounce from
 // the scarf. Keep pigment fixed to the portrait as the head turns.
 float temple=abs(u)+.21*v-2.*sin(.21*v);
 float sideWash=smoothstep(40.,66.,temple)*(1.-smoothstep(23.,49.,v));
 float grain=fract(52.982*fract(dot(floor(coord*1.7),vec2(.06711,.00584))))-.5;
 c=mix(c,vec3(.805,.568,.591),turn*sideWash*(.16+.09*sin(.14*v+.21*u)));
 c+=turn*(vec3(.011,.009,.008)*grain+vec3(.022,.017,.019)*lowerJaw);
 // Pigment follows the portrait rather than the screen. Broken
 // hatching stays in the blush and falls away along the lower cheek.
 vec2 brush=vec2(u+.14*v,v-.12*u);
 float veil=exp(-pow(abs(edgeU-39.)/19.,2.)-pow(abs(v-18.)/10.,2.));
 float dashes=smoothstep(.71,.98,cos(1.64*brush.x+1.22*brush.y+.28*sin(.47*v)));
 float fleck=.5+.5*sin(.43*u+.17*v);
 c=mix(c,vec3(.985,.639,.63),turn*veil*(.117+.114*dashes*fleck));
 // Pigment and hatch marks are UV-bound to the cheek, so they lift
 // with the smile and retain the same orientation on either side.
 vec2 blushUV=vec2(.5+(abs(coord.x-505.)-39.)/54.,.5+(coord.y-233.+.14*(coord.x-505.))/40.);
 vec3 rouge=detail(vec2(1.),blushUV);
 float wash=exp(-dot((blushUV-.5)*vec2(2.8,3.),(blushUV-.5)*vec2(2.8,3.)));
 float tintWeight=paintAmount*turn;
 c=mix(c,rouge,tintWeight*wash*.36);
 c+=tintWeight*wash*(rouge-detail(vec2(1.),blushUV+vec2(.012,.012)))*.7;
 float plane=smoothstep(13.,41.,v)*(1.-smoothstep(41.,68.,v));
 c+=turn*vec3(.006,.013,.012)*plane*closeSide;
 // A small offset shadow from the lower rim lands on the cheek.
 float bandU=(u-(u<0.?-40.:37.))/27.5;
 float castY=33.4-14.1*bandU*bandU-1.4*bandU;
 float shadeLine=exp(-pow(abs(v-castY)/2.55,2.))*(1.-smoothstep(.38,1.,abs(bandU)));
 c-=turn*closeSide*vec3(.006,.014,.012)*shadeLine;
 // Let the cheek receive a soft broken shadow beneath the fringe.
 float fEdge=57.-.35*(v-18.)+1.25*sin(.24*v);
 float lockShade=exp(-pow(abs(edgeU-fEdge)/3.5,2.))*smoothstep(6.,16.,v)*(1.-smoothstep(29.,42.,v));
 c-=closeSide*vec3(.031,.071,.06)*lockShade;
 // Broad diffuse planes instead of a specular skin highlight. Use
 // the moving cheek normal for light direction, and preserve the
 // cheek ink and original nose marks at the centre of the portrait.
 float volume=turn*smoothstep(7.,21.,v)*(1.-smoothstep(57.,71.,v));
 vec3 surface=normalize(N)*sign(N.z);
 float key=dot(surface,normalize(vec3(-.32,.42,.86)));
 float halfTone=(1.-smoothstep(.17,.91,key))*(1.-smoothstep(51.,67.,edgeU));
 float cushion=exp(-pow(abs(edgeU-32.)/23.,2.)-pow(abs(v-26.)/16.,2.));
 float jawPlane=smoothstep(32.,59.,v)*smoothstep(9.,40.,edgeU);
 float noseSide=exp(-pow(abs(u+side*15.)/7.,2.)-pow(abs(v-24.)/13.,2.));
 float chinLight=exp(-pow(edgeU/14.,2.)-pow(abs(v-56.)/7.,2.));
 float lipShade=exp(-pow(abs(u-1.)/6.4,2.)-pow(abs(v-50.)/2.7,2.));
 c-=volume*(vec3(.034,.056,.048)*halfTone+vec3(.045,.071,.058)*jawPlane
           +vec3(.015,.029,.024)*noseSide+vec3(.016,.032,.027)*lipShade);
 c+=volume*(vec3(.013,.027,.02)*cushion*closeSide+vec3(.012,.018,.013)*chinLight);
 c+=turn*lowerJaw*vec3(.008,.012,.021);
 // Narrow brush accent below the nose and a pointed off-white glint.
 vec2 tip=vec2(x-503.3-side*2.7,y-241.2-up*2.2);
 float glint=exp(-pow(abs(tip.x-side*tip.y*.72)/1.44,2.)-pow(abs(tip.y)/2.46,2.));
 float dotInk=exp(-pow(abs(tip.x+side*1.85)/.6,2.)-pow(abs(tip.y-3.7)/1.28,2.));
 c=mix(c,vec3(1.,.997,.976),turn*.92*glint);
 c-=turn*vec3(.084,.142,.109)*dotInk;
 c=mix(vec3(.36,.19,.22),c,smoothstep(.02,.22,edge)+(.99-smoothstep(.02,.22,edge))*(1.-smoothstep(20.,42.,abs(u)))*(1.-smoothstep(47.,60.,v)));
 #endif
 #ifdef M_brow
 float atEdge=abs(coord.y*2.-1.);
 c=mix(vec3(.587,.445,.457),vec3(.878,.733,.752),smoothstep(.22,1.,atEdge));
 #endif
 #if defined(M_globe) || defined(M_upper) || defined(M_lower) || defined(M_fan)
 bool left=x<500.;
 vec2 center=left?vec2(463.35,218.25):vec2(543.7,205.1);
 float outside=left?436.:569.,inside=left?481.:522.;
 float u=clamp((x-outside)/(inside-outside),0.,1.);
 float open=gazeDrive.z;
 // Keep the original frontal ink registration at rest. New paint
 // is revealed as the cornea turns and new eyelid areas become visible.
 float eyePaint=paintAmount*max(rotationMix,smoothstep(.0,.7,length(gazeDrive.xy)+.74*(1.-open)));
 vec3 lidSkin=mix(vec3(.976,.909,.894),vec3(.984,.921,.910),u);
 #endif
 #ifdef M_globe
 // Inverse rotation of a shallow painted iris on the cornea. The
 // catchlight remains in the original material, independent of the lids.
 vec2 q=local.xy-center;
 float squint=smoothstep(.0,.92,eyeSmile);
 float drift=1.88*sin(3.14159*open)*(1.-squint);
 vec2 delta=vec2(5.15*gazeDrive.x,drift-3.56*gazeDrive.y-.69*gazeDrive.x-1.09*eyeSmile);
 float reach=38.;
 vec2 angle=asin(delta/reach);
 float sphere=sqrt(max(0.,reach*reach-dot(q,q)));
 vec2 point=q*cos(angle)-sphere*sin(angle);
 // At simultaneous yaw and elevation the corneal projection shears
 // the painted pupil diagonally. Unskew about its optical centre;
 // pigment, catchlights and limbus remain on one shared surface.
 float sweep=smoothstep(.02,.46,abs(headPose.x));
 float nearEye=smoothstep(-.22,.22,(left?1.:-1.)*headPose.x);
 float tilt=sweep*headPose.x*headPose.y*(.48+.57*nearEye);
 point.x+=tilt*point.y;
 point.x*=1.+sweep*mix(-.029,.026,nearEye);
 vec2 uvIris=center+point;
 vec2 radial=point/(left?vec2(13.75,13.74):vec2(13.8,14.06));
 float r=length(radial);
 float originalDist=length(q/vec2(13.85,14.));
 float distTop=y-coord.x;
 float originalTop=left?212.38+.014*(x-462.)*(x-462.):198.15+.0086*(x-552.)*(x-552.);
 float upper=left?212.38+.014*(uvIris.x-462.)*(uvIris.x-462.):198.15+.0086*(uvIris.x-552.)*(uvIris.x-552.);
 vec3 iris=sampleArt(uvIris);
 // Bring out the original flecks at close range without inventing
 // a new reflection. Use only the pigment inside the iris.
 vec2 dd=vec2(.86,0.);
 vec3 surround=.25*(sampleArt(uvIris+dd)+sampleArt(uvIris-dd)+sampleArt(uvIris+dd.yx)+sampleArt(uvIris-dd.yx));
 iris+=.32*eyePaint*(iris-surround)*(1.-smoothstep(.64,.87,r));
 vec3 pole=mix(vec3(.215,.164,.195),vec3(.338,.267,.299),smoothstep(-1.,-.26,radial.y));
 iris=mix(pole,iris,smoothstep(upper-1.,upper+.7,uvIris.y));
 vec3 white=mix(vec3(.762,.63,.644),vec3(.99,.95,.944),smoothstep(0.,9.,distTop));
 vec3 base=sampleArt(local.xy);
 float nearCorner=1.-smoothstep(.105,.255,u);
 // Preserve hand-painted tear ducts and varying pigment at each corner.
 float uncovered=1.-smoothstep(1.085,1.36,originalDist);
 // Clear the exposed pigment at the sides, retaining the original
 // soft contact with the lower lid when gaze is neutral.
 float limb=smoothstep(.13,.78,abs(radial.x));
 float clear=smoothstep(.0,1.62,length(delta)+limb*(sweep*.32+abs(tilt)*8.));
 float pulled=smoothstep(.12,3.4,abs(originalTop-coord.x));
 float redraw=max(clear*uncovered,pulled*(1.-nearCorner));
 float tear=smoothstep(.70,.98,u);
 white=mix(white,vec3(.982,.906,.893),tear*.88);
 white=mix(white,vec3(.931,.809,.805),.29*smoothstep(.66,1.,(y-coord.x)/max(.1,coord.y-coord.x)));
 vec3 wall=mix(base,white,redraw);
 float irisEdge=1.-smoothstep(.932,1.014,r);
 vec3 limbus=mix(vec3(.31,.213,.235),vec3(.711,.559,.535),smoothstep(-.4,.87,radial.y));
 iris=mix(iris,limbus,clear*.50*smoothstep(.85,1.03,r));
 // J4's original iris, pupil, catchlights, sclera and tear duct travel
 // together. Only the lash surface receives ink from the new paint.
 c=mix(wall,iris,irisEdge);
 c*=1.-.19*(1.-smoothstep(.0,5.5,distTop))*(1.-open);
 c=mix(c,vec3(.61,.454,.45),.16*(1.-smoothstep(.32,1.,open))*(1.-smoothstep(.0,1.45,coord.y-y)));
 #endif
 #ifdef M_upper
 float v=coord.x,s=coord.y;
 vec3 stroke=sampleArt(vec2(x,v));
 float outer=1.-smoothstep(.05,.22,u);
 float tip=smoothstep(.86,1.,u);
 vec3 ink=mix(vec3(.251,.169,.199),vec3(.405,.230,.239),outer*.67+tip*.65);
 float pressure=smoothstep(.12,.94,open);
 float lidShade=exp(-pow(abs(s-1.)*3.4,2.));
 vec3 skin=lidSkin-vec3(.015,.065,.059)*lidShade;
 // Keep the painted core across the entire blink. Only the narrow
 // contour outside it rolls onto the upper lid and catches light.
 // Use the painted upper lash as a continuous strip of pigment.
 // Paper shows through at the taper, at brush overlaps and at the fold.
 float trace=dot(stroke,vec3(.25,.63,.12));
 float drag=(trace-.31)*.16;
 float dry=smoothstep(.56,1.23,s+drag);
 vec3 pigment=mix(ink,clamp(stroke,vec3(.164,.101,.134),vec3(.403,.29,.31)),.63);
 float body=sin(3.14159*u);
 float softEnd=smoothstep(.69,1.,u);
 pigment=mix(pigment,vec3(.62,.358,.35),.36*softEnd+.15*outer);
 pigment+=vec3(.105,.071,.054)*smoothstep(.22,.56,trace);
 float strokeWeight=smoothstep(.50,.94,s)*smoothstep(.0,.36,body);
 pigment=mix(pigment,vec3(.59,.384,.384),.135+.19*strokeWeight);
 vec3 contact=mix(pigment,skin,dry);
 // The lash overhangs the iris. Feather its underside by coverage;
 // mixing in bright skin here would paint a light line over the pupil.
 contact=mix(contact,skin,.36*softEnd*(1.-smoothstep(.0,.24,s)));
 float ridge=1.12+.28*body+.071*u+.054*sin(7.1*u+.37);
 float fold=exp(-pow(abs(s-ridge)*10.,2.))*sin(3.14159*u);
 float warm=smoothstep(.0,.85,eyeSmile);
 contact-=vec3(.026,.08,.074)*fold*(.62+.38*sin(5.12*u));
 // A trace of the irregular painted lash roots and dry liner remains
 // above the bent eyelid. Sample only a narrow band of ink, never hair.
 float bristle=(1.-smoothstep(.24,.69,trace))*smoothstep(.81,1.08,s)*(1.-smoothstep(1.09,1.43,s));
 contact-=vec3(.112,.114,.109)*bristle*body;
 contact+=vec3(.084,.056,.045)*warm*exp(-pow(abs(s-.62)*5.,2.))*body;
 contact-=vec3(.005,.025,.022)*body*exp(-pow(abs(s-1.1)*2.4,2.));
 // A wash above the closed lid and a short, fine second crease.
 float content=warm*(1.-smoothstep(.04,.78,open));
 float ridge2=1.21+.125*body+.035*sin(u*7.1);
 float liner=exp(-pow(abs(s-ridge2)*22.,2.))*smoothstep(.08,.38,u)*(1.-smoothstep(.56,.95,u));
 float silk=sin(19.*s+6.1*u+1.3*sin(10.*u))*.5+.5;
 vec3 brushed=mix(vec3(.199,.122,.148),vec3(.411,.247,.247),.21+.42*silk+.28*softEnd);
 float core=smoothstep(.0,.16,s)*(1.-smoothstep(.72,.99,s+drag));
 contact=mix(contact,brushed,content*.64*core);
 contact-=content*(vec3(.097,.193,.168)*liner+vec3(.014,.051,.045)*fold);
 float fade=smoothstep(1.36,1.82,s);
 float edgeFade=smoothstep(1.1,1.38,s)*max(outer,tip);
 float fringe=left?smoothstep(453.,464.,x)*(1.-smoothstep(202.,206.,v)):1.-smoothstep(187.,192.,v);
 float moving=1.-smoothstep(.0,.61,.18*abs(gazeDrive.y)+1.-open);
 vec3 painted=mix(stroke,skin,max(max(fade,edgeFade),fringe));
 // Retain the bristle tips but do not stretch the skin above them.
 float mask=1.-smoothstep(1.04,1.38,s);
 float pen=pressure*(mask+(1.-mask)*moving);
 c=mix(contact,painted,pen);
 // Trace the underside and thickness of the newly painted lid. The
 // original arc, lash widths and smile lines still belong to the rig.
 float tx=.145+.807*u;
 float bow=tx-.551;
 float rootY=.406+.56*bow*bow+.019*max(.0,.25-u);
 float inkWidth=.092*pow(max(.0,1.-u),.29)+.012;
 float ty=rootY-inkWidth*min(s,1.)-.194*max(0.,s-1.);
 vec3 newInk=detail(vec2(.0),vec2(tx,ty));
 float inkMask=1.-smoothstep(.47,.77,newInk.g);
 vec3 strokeColor=mix(newInk,vec3(.253,.169,.201),.21);
 float coverage=eyePaint*pressure*smoothstep(.0,.12,body)*(1.-smoothstep(1.52,1.86,s));
 c=mix(c,strokeColor,coverage*inkMask*.40);
 c=mix(c,mix(newInk,skin,.50),coverage*(1.-inkMask)*smoothstep(.93,1.25,s)*.48);
 #endif
 #ifdef M_lower
 float b=coord.y;
 vec3 paper=mix(vec3(.976,.842,.838),lidSkin,u);
 vec3 art=sampleArt(vec2(x,coord.x));
 float rim=smoothstep(.04,.64,open);
 float movement=smoothstep(.0,1.32,length(gazeDrive.xy*vec2(5.15,3.6))+1.88*sin(3.14159*open));
 // Do not drag the bottom of the old iris along with the waterline.
 float underIris=1.-smoothstep(11.5,15.7,abs(x-center.x));
 float lifted=smoothstep(0.,.83,eyeSmile);
 float sclera=max(lifted,movement)*underIris*(1.-smoothstep(.0,.33,b));
 art=mix(art,paper,sclera);
 c=mix(paper,art,rim);
 float root=1.-smoothstep(.025,.28,b);
 c-=vec3(.034,.081,.084)*root*(1.-open);
 c-=vec3(.106,.167,.147)*root*lifted*open*sin(3.14159*u);
 // Warm, broken waterline as the lower lid lifts. A separate curve
 // gives the lower lashes a place to sit when iris pixels are cleared.
 float pen=exp(-pow(abs(b-.071)*10.,2.))*smoothstep(.06,.23,u)*(1.-smoothstep(.60,.9,u));
 c=mix(c,vec3(.662,.389,.386),pen*lifted*.59*smoothstep(.12,.77,open));
 float tx=.179+.714*u;
 float curve=.67-.68*pow(abs(tx-.55),2.)-.039*(1.-smoothstep(.18,.34,tx));
 vec3 lash=detail(vec2(.0),vec2(tx,curve+.146*b));
 float lowInk=1.-smoothstep(.53,.83,lash.g);
 float lowerMask=eyePaint*rim*smoothstep(.0,.15,u)*(1.-smoothstep(.73,.94,u));
 c=mix(c,mix(lidSkin,lash,.86),lowerMask*(.11+.49*lowInk));
 c-=lowerMask*vec3(.035,.075,.074)*exp(-pow(abs(b-.053)*11.,2.));
 float marks=exp(-pow(abs(sin(31.*u+.83*sin(18.*u)+b*.91))*3.25,2.));
 c-=vec3(.169,.202,.19)*marks*lowerMask*(1.-smoothstep(.12,.37,b));
 #endif
 #ifdef M_wisp
 c=mix(vec3(.31,.177,.182),vec3(.61,.371,.36),coord.x);
 #endif
 #ifdef M_tuft
 c=mix(vec3(.275,.158,.177),vec3(.46,.256,.25),coord.x);
 #endif
 #ifdef M_fan
 c=mix(vec3(.235,.148,.176),vec3(.386,.270,.28),coord.x);
 #endif
 #ifdef M_rest
 if(length((coord-vec2(507.,260.))/vec2(10.,4.))>.86)discard;
 c=mix(vec3(.977,.918,.904),c,1.-smoothstep(.27,.78,length((coord-vec2(507.,260.))/vec2(10.,4.))));
 #endif
 #ifdef M_inside
 float v=coord.y;
 c=mix(vec3(.624,.312,.351),vec3(.937,.578,.586),smoothstep(.03,1.,v));
 c=mix(vec3(.66,.358,.37),c,smoothstep(.01,.42,mouthDrive.x));
 c+=vec3(.08,.04,.03)*coord.x*coord.x;
 c=mix(c,vec3(.79,.52,.49),.205*(1.-smoothstep(.54,.86,mouthDrive.x)));
 #endif
 #ifdef M_teeth
 c=mix(vec3(.91,.674,.639),vec3(1.,.93,.866),coord.y);
 #endif
 #ifdef M_tongue
 c=mix(vec3(.974,.661,.664),vec3(.877,.491,.513),coord.y);
 c-=vec3(.01,.032,.03)*pow(abs(coord.x),2.);
 c=mix(c,vec3(.944,.698,.656),.29*(1.-smoothstep(.54,.86,mouthDrive.x)));
 #endif
 #ifdef M_lip
 float u=coord.x;
 bool bottom=coord.y>=1.;
 float d=fract(coord.y)/.9;
 float part=smoothstep(0.,.45,mouthDrive.x);
 float ends=smoothstep(.35,.89,abs(u));
 vec3 tintLip=bottom?vec3(.846,.513,.517):vec3(.622,.344,.358);
 c=mix(tintLip,vec3(.934,.692,.664),smoothstep(.025,.51,d));
 c+=vec3(.042,.074,.058)*exp(-pow(abs(u+.14)*2.,2.))*(1.-part);
 c-=vec3(.102,.113,.102)*ends;
 // The small relaxed smile has dry corners and a much lighter centre.
 float warmLip=smoothstep(.05,.66,mouthDrive.z)*(1.-part);
 c=mix(c,vec3(.981,.754,.721),.36*warmLip*(1.-ends));
 c+=vec3(.05,.085,.081)*warmLip*exp(-pow(abs(u-.12)*3.,2.));
 float closedSmile=warmLip*eyeSmile*(1.-smoothstep(.03,.69,gazeDrive.z));
 c-=vec3(.124,.171,.159)*ends*closedSmile;
 float shine=exp(-pow(abs(u+.08)*6.,2.)-pow(abs(d-.42)*8.,2.));
 if(bottom)c=mix(c,vec3(1.,.993,.966),closedSmile*shine);
 #endif
 #ifdef M_cap
 float opening=length(vec2((x-498.)/117.,min(0.,y-160.)/105.));

 // Map distances along the crown instead of clamping projected pixels at the rim.
 vec2 radial=vec2(x-494.,z);
 float theta=atan(length(radial),124.-y);
 vec2 fabric=radial*(127.*theta/max(.01,length(radial)))*vec2(.89,.72);
 // A repeating swatch of the original weave, cross-faded only along tile edges.
 vec2 arc=vec2(atan(x-494.,z)*103.,theta*108.);
 vec3 side=weavePatch(mat2(.966,.259,-.259,.966)*arc);
 vec3 swatch=mix(weavePatch(fabric),side,smoothstep(43.,72.,y));
 float ambient=.95-.25*smoothstep(30.,155.,y)-.09*smoothstep(60.,130.,abs(x-494.));
 float original=smoothstep(37.,85.,z);
 c=mix(swatch*ambient,c,original);
 c*=.64+.36*smoothstep(.998,1.066,opening+step(z,0.));
 c*=.67+.33*smoothstep(.015,.25,edge);
 #endif
 #ifdef M_underband
 // In the opening, let the shaded root show under the narrow piping.
 float fold=smoothstep(.0,.076,coord.x);
 vec3 root=strands(.67+.143*sin(.032*x+.011*y),.071+.19*coord.x);
 float fall=smoothstep(62.,163.,y);
 float sweep=abs(x-496.)-26.*fall;
 vec3 locks=strands(.49+.0029*sweep,.02+.31*fall);
 float bend=sin(.83+1.11*fall);
 float u=abs(x-495.)-(y-79.)*bend*.48;
 vec3 bridge=strands(.242+.0051*abs(u)+.041*coord.x,.034+.31*fall);
 vec3 shade=mix(root,locks,.72)*(.965+.074*fall);
 c=mix(vec3(.185,.157,.179),mix(shade,bridge,.52),fold);
 float wind=abs(x-496.)-.59*(y-77.);
 vec3 rootStroke=strands(.515+.00265*wind,.052+.225*smoothstep(62.,167.,y));
 c=mix(c,rootStroke*.932,fold*smoothstep(29.,60.,abs(x-495.))); 
 #endif
 #ifdef M_welt
 float t=coord.x;
 c=mix(vec3(.162,.135,.16),vec3(.305,.267,.292),smoothstep(.0,.26,t));
 c*=.78+.22*edge;
 c*=1.-.27*smoothstep(.34,.96,t);
 #endif
 #if defined(M_wrap) || defined(JOINED)
 vec3 rootTone;
 {
 float a=coord.x,b=clamp((y-79.)/160.,0.,1.);
 float hand=step(498.,x);
 float arc=a+.067*sin(4.6*b+.83*a);
 vec3 grain=strands(mix(.584,.391,hand)+.215*arc,.014+.471*b);
 vec3 edgeInk=strands(.601+.062*a,.058+.29*b);
 float lit=sin(3.14159*a);
 c=mix(edgeInk,grain,.18+.65*lit)*(.923+.067*lit);
 c*=.82+.18*smoothstep(.05,.31,b);
 rootTone=c;
 }
 #endif
 #ifdef M_roots
 float h=coord.x,b=coord.y;
 float strand=h*5.2+.12*sin(4.*b)+b*.09;
 c=sampleArt(vec2(610.+4.5*sin(strand*2.8)+b*6.,197.+b*84.));
 c+=.031*sin(6.28*strand)+.009*sin(31.*strand);
 c*=.81+.19*smoothstep(.12,.39,b);
 c=mix(c,strands(.595+.34*h,.043+.355*b)*.98,.58);
 c*=.93+.07*edge;
 #endif
 #ifdef M_fringeReturn
 float appear=smoothstep(.02,.38,headPose.y);
 if(appear<.015)discard;
 float b=coord.y;
 float fibre=coord.x;
 c=sampleArt(vec2(490.+fibre+5.*b,143.+49.*b));
 c=mix(c,vec3(.28,.23,.25),.18+.18*smoothstep(1.,3.,abs(fibre)));
 c+=.036*sin(fibre*2.8+.7*b)+.058*b;
 #ifdef SWEEP_LINER
 // Follow the soft return into the diagonal with a broken warm edge.
 float rail=fibre+.48*sin(6.1*b)-.5;
 vec3 lining=strands(.327+.015*rail,.143+.408*b);
 vec3 base=mix(vec3(.365,.313,.355),vec3(.50,.429,.445),smoothstep(.49,1.,b));
 float ink=exp(-pow(abs(rail+1.24)/.48,2.));
 float glow=exp(-pow(abs(rail+.43)/.69,2.));
 vec3 stroke=mix(base,lining,.36)+(.022*glow-.03*ink)*smoothstep(.33,.82,b);
 c=mix(c,stroke,.87*smoothstep(.14,.6,b));
 #endif
 #endif
 #ifdef M_accent
 float a=coord.x,b=coord.y;
 c=sampleArt(vec2(488.+10.*a+5.*b,142.+54.*b));
 c*=.84+.18*smoothstep(.0,.32,min(a,1.-a));
 c+=.045*smoothstep(.4,.86,b);
 c=mix(sampleArt(local.xy),c,smoothstep(.19,.47,b));
 #ifdef FINE_TIP
 float tipLight=smoothstep(.37,.97,b);
 vec3 glaze=strands(.285+.077*fanIndex+.023*a,.26+.35*b);
 c=mix(vec3(.394,.337,.371),vec3(.65,.534,.55),tipLight);
 c=mix(c,glaze+.055,.25)+.045*sin(3.141593*a);
 #endif
 #ifdef SWEEP_FIBRE
 float brush=a-.14*sin(b*5.7+.72);
 vec3 accent=strands(.315+.05*brush,.151+.38*b);
 float glint=exp(-pow(abs(brush-.55)/.21,2.));
 vec3 tip=mix(vec3(.419,.358,.387),accent,.39)+.036*glint+.047*smoothstep(.72,.98,b);
 c=mix(c,tip,.82*smoothstep(.32,.74,b)*smoothstep(.0,.28,length(headPose.xy)));
 #endif
 #ifdef SWEEP_INK
 float emerge=smoothstep(.0,.34,length(headPose.xy));
 if(emerge<.01)discard;
 // Uneven paired marks from the brush tip, not a repeated stripe.
 float s=a+.065*sin(6.*b+.35);
 vec3 grain=strands(.38+.045*s,.231+.336*b);
 float accent=exp(-pow(abs(s-.36-.12*b)/.21,2.));
 float end=smoothstep(.47,.94,b);
 #if SWEEP_INK==1
 // Taper the pressure as well as the silhouette. The root should
 // melt into the half tone instead of starting with a hard pen stop.
 float pressure=smoothstep(.22,.52,b)*(1.-.42*smoothstep(.64,.94,b));
 vec3 edgeInk=mix(vec3(.379,.326,.36),vec3(.285,.242,.275),pressure);
 c=mix(edgeInk,grain,.35)+.029*end+.031*accent;
 #else
 c=mix(vec3(.369,.302,.333),grain,.52)+.049*end;
 c+=.032*accent-.059*exp(-pow(abs(s-.71)/.115,2.))*(1.-.6*end);
 #endif
 #endif
 #endif
 #ifdef M_curl
 float a=coord.x,b=coord.y;
 c=sampleArt(vec2(605.+a*9.,205.+73.*b));
 c+=.035*sin(19.*a+2.*b);
 c+=.19*exp(-pow(abs(a-.58)*3.5,2.))*smoothstep(.6,1.,b);
 c*=.84+.16*smoothstep(.0,.17,min(a,1.-a));
 #endif
 #ifdef M_lobe
 float dist=length(coord);
 c=mix(vec3(.69,.465,.47),vec3(.92,.724,.697),smoothstep(-.8,.92,coord.y));
 c*=.79+.21*smoothstep(.0,.27,edge);
 c*=.81+.17*smoothstep(-.5,.85,coord.x);
 c*=1.-.13*smoothstep(.75,1.,dist);
 #endif
 #if defined(M_hook) || defined(M_filament)
 float band=coord.x,d=coord.y;
 float strength=sin(band*3.14159);
 float fibre=band+.072*sin(d*4.5);
 vec3 strand=sampleArt(vec2(608.+9.*fibre,191.+89.*d));
 vec3 silver=vec3(.703,.655,.671)+.072*strength;
 float reflection=smoothstep(.35,1.,d)*(.43+.46*strength);
 c=mix(strand,silver,reflection);
 c+=.032*cos(23.*fibre)+.016*sin(41.*fibre+2.*d);
 c+=.055*exp(-pow(abs(band-.67)*8.,2.))*smoothstep(.41,.81,d);
 c=mix(vec3( .209,.17,.183),c,.69+.31*smoothstep(.0,.37,strength));
 c+=.053*exp(-pow(abs(band-.22-.09*sin(d*5.))*17.,2.));
 c=mix(c,vec3(.83,.763,.747),.32*smoothstep(.70,.99,d));
 #endif
 #ifdef M_tendril
 float a=coord.x,b=coord.y;
 vec3 hair=sampleArt(vec2(606.+a*6.+2.1*sin(b*5.),192.+b*73.));
 float silver=smoothstep(.32,.95,b);
 c=mix(hair,vec3(.715,.641,.654),silver*(.43+.39*sin(3.14*a)));
 c*=.68+.32*smoothstep(.0,.26,min(a,1.-a));
 #endif
 #ifdef M_temple
 float u=coord.x,h=coord.y;
 c=sampleArt(vec2(x<500.?425.-4.*u:576.+u*5.,y));
 c=mix(c,vec3(.606,.535,.54),.51*smoothstep(.59,.97,h));
 c*=.72+.29*smoothstep(.01,.32,min(u,1.-u));
 #endif
 #ifdef M_brushlock
 float band=coord.x,d=coord.y;
 float faceSide=smoothstep(.04,.43,-sign(x-504.)*viewAxis.x);
 float silver=smoothstep(.37,.9,d);
 float fiber=band+.053*sin(5.*d)+.021*sin(d*9.);
 float streak=.026*sin(18.*fiber+3.*d)+.016*sin(42.*fiber-5.*d);
 float ridge=exp(-pow(abs(fiber-.61)*6.,2.));
 vec3 arc=mix(vec3(.321,.277,.307),vec3(.787,.742,.744),silver);
 c=arc+streak+.042*ridge;
 vec3 flow=strands(.14+.55*band+.13*(1.-d),.016+.96*d);
 c=mix(c,flow*vec3(1.04,1.04,1.038),.56*paintAmount);
 c=mix(c,vec3(.223,.174,.188),.45*smoothstep(.32,.51,abs(band-.5)));
 #endif
 #ifdef M_silk
 float s=coord.x,t=coord.y;
 vec3 base=sampleArt(vec2(605.+s*7.,227.+39.*t));
 float silver=smoothstep(.23,.79,t)*(.54+.35*sin(s*3.14159));
 c=mix(base,vec3(.81,.75,.75),silver);
 c*=.65+.35*smoothstep(.0,.26,min(s,1.-s));
 #endif
 #ifdef M_ear
 vec2 q=coord;
 float r=length(q);
 vec3 base=sampleArt(vec2(593.4+7.*q.x,216.+14.5*q.y));
 float fold=exp(-pow(abs(length((q-vec2(.09,-.07))*vec2(1.19,.98))-.68)*8.,2.));
 float hollow=exp(-dot(q,q)*4.);
 c=mix(base,vec3(.956,.744,.726),.46);
 c-=vec3(.121,.159,.152)*fold+vec3(.057,.088,.079)*hollow;
 c+=vec3(.06,.077,.062)*smoothstep(.69,.88,r);
 // Outer helix and a short, darker antihelix in the concha.
 float arch=length((q-vec2(.14,.03))*vec2(1.29,.99));
 c-=vec3(.13,.132,.11)*exp(-pow(abs(arch-.53)*8.,2.))*(1.-smoothstep(.1,.54,q.y));
 c=mix(c,vec3(.44,.26,.28),.51*smoothstep(.935,1.,r));
 // Short discontinuous line inside the ear and reflected light
 // on the lower lobe. The exposed edge falls under the hair.
 float rotation=smoothstep(.02,.45,-sign(x-504.)*viewAxis.x);
 float innerInk=exp(-pow(abs(length((q-vec2(.16,.21))*vec2(1.12,1.))-.38)*12.,2.));
 float arcInk=exp(-pow(abs(length((q-vec2(.14,-.05))*vec2(1.25,1.))-.64)*19.,2.));
 float foldLight=exp(-pow(abs(q.y-.32+.35*q.x)*5.,2.));
 vec3 paper=mix(vec3(.917,.683,.661),vec3(.99,.851,.806),smoothstep(.3,.94,r));
 paper-=vec3(.16,.214,.181)*arcInk*(1.-smoothstep(-.32,.42,q.y));
 paper-=vec3(.061,.116,.09)*hollow;
 paper-=vec3(.085,.127,.11)*innerInk*(1.-smoothstep(.10,.47,q.y));
 paper+=vec3(.074,.069,.045)*exp(-pow(abs(q.y+.31+.24*q.x)*5.,2.));
 paper-=vec3(.042,.056,.058)*(1.-smoothstep(-.22,.12,q.x));
 paper+=vec3(.052,.072,.076)*foldLight;
 paper=mix(paper,vec3(.42,.255,.29),smoothstep(.915,1.,r)*.75);
 c=mix(c,paper,.89*rotation);
 float cover=(1.-smoothstep(-.24,.71,q.x))+.35*(1.-smoothstep(-.73,.43,q.y));
 c*=mix(vec3(1.),vec3(.84,.70,.71),clamp(cover,0.,1.)*(1.-.46*rotation));
 c*=.72+.28*smoothstep(.0,.37,edge);
 #endif
 #if defined(M_lining) || defined(M_return)
 float k=coord.x,b=coord.y;
 float curve=sin(b*4.6+.3);
 vec2 strip=vec2(606.+k*8.+curve*1.9+6.*b,204.+85.*b);
 c=sampleArt(strip);
 float fine=.019*sin(k*35.+curve*1.9)+.012*sin(k*49.+b*3.);
 c+=fine;
 #ifdef M_lining
 c*=.80+.14*smoothstep(0.,.5,k)+.07*smoothstep(.43,.8,b);
 c=mix(c,vec3(.182,.151,.185),.61*smoothstep(247.,284.,y)*(1.-smoothstep(.12,.62,k)));
 c*=.78+.22*smoothstep(.0,.09,k);
 float fall=smoothstep(249.,318.,y);
 c=mix(c,vec3(.248,.216,.243)+.016*sin(k*15.+.054*y),.76*fall);
 c=mix(c,strands(.492+.236*k,.054+.405*b)*.856,.54*smoothstep(.26,.75,b));
 #else
 c*=mix(1.09,.66,smoothstep(0.,.88,k));
 c+=.09*smoothstep(.57,.96,b)*(1.-k);
 #endif
 #endif
 #ifdef M_sidelock
 float roll=max(0.,(y-coord.y)*.001);
 float edgeY=160.-105.*sqrt(max(.0,1.-pow(abs(coord.x-498.)/117.,2.)));
 c=sampleArt(vec2(coord.x,max(y,edgeY+6.)));
 // Suppress the baked hinge glints on the portrait. Only the wire casts them.
 float overHinge=min(length((coord.xy-vec2(435.,232.))/vec2(6.,4.)),
                     length((coord.xy-vec2(571.,211.))/vec2(6.,4.)));
 c=mix(sampleArt(vec2(coord.x,y-5.)),c,smoothstep(.5,1.15,overHinge));
 float temple=min(length((coord.xy-vec2(435.,224.))/vec2(8.,23.)),
                  length((coord.xy-vec2(569.,199.))/vec2(6.,18.)));
 c=mix(sampleArt(vec2(coord.x+(x<500.?-9.:10.),y)),c,smoothstep(.51,1.34,temple));
 if(roll>.0001){
 vec2 grain=vec2(603.+roll*11.,211.+(y-160.)*.53);
 vec3 base=sampleArt(vec2(coord.x,max(y,edgeY+6.)));
 c=mix(base,sampleArt(grain),smoothstep(0.,.22,roll));
 }
 if(y<173. && (x<405. || x>598.) && c.g>.80)c=mix(c,vec3(.36,.31,.34),smoothstep(.80,.96,c.g));
 c*=mix(mix(.63,1.,smoothstep(-15.,67.,z)),mix(.87,1.,smoothstep(-15.,61.,z)),reLight);
 c*=mix(.78+.22*smoothstep(.015,.36,edge),.91+.09*smoothstep(.015,.32,edge),reLight);
 float lightSide=smoothstep(.01,.46,-sign(x-504.)*viewAxis.x);
 float rootShade=exp(-pow(abs(y-(x<500.?220.:208.))/16.,2.));
 c=mix(c,vec3(.305,.269,.294),lightSide*rootShade*.42);
 float seamBrush=smoothstep(86.,103.,abs(x-504.))*exp(-pow(abs(y-219.)/19.,2.));
 c=mix(c,vec3(.349,.301,.327)+.026*sin(.65*x+.041*y),seamBrush*lightSide*.68);
 float wisps=abs(x-505.)+.54*y+.008*pow(max(0.,y-225.),2.);
 float dry=sin(1.83*wisps+.04*y)+.56*sin(2.93*wisps-.18*y);
 c+=vec3(.018,.017,.016)*dry*smoothstep(236.,269.,y);
 // Strand UVs follow the rolled edge. Bend the tips toward the jaw
 // without stretching a horizontal sample into the root.
 float rootMix=smoothstep(132.,177.,y);
 float flowU=abs(x-504.)-9.*sin((y-155.)*.026)+.25*(y-253.+sqrt((y-253.)*(y-253.)+301.));
 float flowV=(y-(x<500.?147.:132.))/(x<500.?139.:146.);
 vec3 highLock=strands(.034+flowU*.0072+roll*.085,.75*flowV);
 highLock=highLock*vec3(1.03,1.028,1.024)+.011;
 c=mix(c,highLock,paintAmount*lightSide*rootMix*(.49+.28*rootShade)*(1.-.56*roll));
 // The original exposed ear is painted into the lock's outer UVs.
 // Use the strand field across this seam, including the bevel. The
 // separate ear mesh remains visible where the near lock opens.
 float receding=smoothstep(.01,.4,sign(x-504.)*viewAxis.x);
 float templeBand=smoothstep(174.,201.,y)*(1.-smoothstep(243.,267.,y));
 float earBand=smoothstep(57.,70.,abs(coord.x-504.));
 float pigment=smoothstep(.051,.105,c.r-c.g);
 float repair=templeBand*max(earBand,pigment)*receding;
 vec3 underLock=highLock*(.938+.06*sin(flowU*.68))+.009*dry;
 c=mix(c,underLock,repair);
 // Use a strip along the rolled seam. This part of the surface is
 // almost edge-on; sampling the cap above it produced a square notch.
 float rootEdge=smoothstep(71.,104.,abs(x-498.))*(1.-smoothstep(166.,203.,y));
 vec3 rolled=strands(.538+.18*roll+.031*sin(y*.027),.041+.28*smoothstep(103.,199.,y));
 c=mix(c,rolled*.958,reLight*rootEdge*(.51+.39*smoothstep(.015,.3,roll)));

 #endif
  #if defined(M_hair) || defined(M_forelock)
 // The hair part has undercuts that a single height field cannot describe.
 // Remove the painted brows from the moving strands.
 float browY=x<500.?181.-.30*(x-463.):171.+.003*(x-538.)*(x-538.);
 float browMask=1.-smoothstep(1.,3.3,abs(y-browY));
 if((x>434.&&x<473.)||(x>524.&&x<566.)) c=mix(c,sampleArt(vec2(coord.x,coord.y-5.)),browMask);
 // Keep the diagonal lock free of the original eyebrow crossing.
 if(x>528. && y>146.){
 float center=532.+.69*(y-158.);
 float w=(1.-smoothstep(4.,9.,abs(x-center)))*smoothstep(148.,165.,y)*(1.-smoothstep(184.,191.,y));
 vec3 streak=sampleArt(vec2(x+6.,y-6.))*(1.+.08*smoothstep(160.,185.,y));
 c=mix(c,streak,w);
 }
 float sweptView=smoothstep(.0,.28,length(headPose.xy));
 #ifdef DIAGONAL
 // Seat the left edge under the thin accent as the brow turns.
 float openEdge=2.15*sweptView*smoothstep(152.,170.,y);
 #else
 float openEdge=0.;
 #endif
 // Central locks have their own tapered boundaries; the diagonal
 // opening belongs only to the backing and the swept lock.
 #ifndef FAN
 if(x>517. && x<557. && y>143. && x<510.-openEdge+.53*(y-133.)+.0047*pow(abs(y-133.),2.)) discard;
 if(x>511. && x<524. && y>134.+(x-511.)*2. && x>511.+.0018*pow(abs(y-134.),2.))discard;
 #endif
 #ifdef M_hair
 // The backing just over the temple has a second sliver of the
 // original brow. Carry the grain along the tangent of the diagonal.
 float diagonal=smoothstep(535.,549.,x)*(1.-smoothstep(564.,571.,x))*smoothstep(143.,165.,y);
 float bundle=x-541.-.68*(y-162.)-.005*(y-162.)*(y-162.);
 vec3 dryLock=strands(.39+.011*bundle,.26+.005*(y-139.));
 vec3 lining=mix(vec3(.361,.305,.343),dryLock,.59)+.017;
 lining+=.027*exp(-pow(abs(bundle-3.)/1.7,2.))-.031*exp(-pow(abs(bundle-1.)/.65,2.));
 c=mix(c,lining,sweptView*diagonal*(.67+.32*smoothstep(.25,.47,c.g)));
 if(x>448. && x<566. && y>138. && c.g>.71)discard;
 #endif

 #ifdef DIAGONAL
 // Use the mesh to cut this strand. The portrait contains a wedge of
 // skin between two painted tips, which used to punch a hole in it.
 float across=brushUV.x,b=brushUV.y;
 float sweepInk=across+.079*sin(6.2*b+.45)+.036*sin(9.3*b+across);
 vec3 lock=strands(.245+.158*sweepInk,.112+.46*b);
 vec3 baseInk=mix(vec3(.338,.29,.325),vec3(.489,.408,.427),smoothstep(.61,1.,b));
 vec3 curl=mix(baseInk,lock+.043,.41);
 float stroke=exp(-pow(abs(sweepInk-.32)/.050,2.));
 float loose=exp(-pow(abs(sweepInk-.37)/.075,2.));
 curl+=vec3(1.,.89,.84)*(.023*loose-.032*stroke)*smoothstep(.60,.84,b);
 curl-=.042*(1.-smoothstep(.03,.24,across));
 float bleed=max(smoothstep(.412,.575,c.g),smoothstep(.063,.12,c.r-c.g));
 float lower=smoothstep(146.,167.,y);
 // Preserve the neutral lash clearance at the last few pixels.
 float aperture=smoothstep(176.,184.,y)*(1.-sweptView);
 if(y>176. && c.g>mix(1.,.62,aperture))discard;
 c=mix(c,curl,lower*max(bleed*(1.-aperture),sweptView*(.64+.35*smoothstep(154.,174.,y))));
 c*=1.006;
 c-=vec3(.032,.028,.025)*smoothstep(187.,206.,y);
 #elif defined(M_forelock)
 #ifdef FAN
 // Avoid cutting holes in the turned hem when a portrait sample
 // catches a painted eyelid. The lighter edge is warm reflected skin.
 float s=fibreUV.x,d=fibreUV.y;
 float run=s+.054*sin(d*5.7+fanIndex*1.1);
 vec3 hairInk=strands(.221+.088*fanIndex+.112*run,.085+.56*d);
 float end=smoothstep(.59,.98,d);
 vec3 thread=mix(vec3(.34,.29,.325),vec3(.592,.487,.503),end);
 thread=mix(thread,hairInk+end*.156,.25);
 float bleed=max(smoothstep(.465,.623,c.g),smoothstep(.057,.135,c.r-c.g));
 float edgeInk=1.-smoothstep(.0,.17,min(s,1.-s));
 float retouch=smoothstep(144.,177.,y)*max(bleed,.28+.35*edgeInk+.27*smoothstep(174.,201.,y));
 c=mix(c,thread,retouch);
 c=mix(c,thread,.52*edgeInk*smoothstep(155.,188.,y));
 // Soft turning plane, occlusion at the overlap and a narrow reflected
 // streak. Avoid duplicating the painted highlight under the brim.
 float face=smoothstep(103.,149.,y)*(1.-.42*smoothstep(187.,205.,y));
 float rib=sin(3.141593*s);
 float axis=.44-.28*headPose.x+.076*sin(1.9*fanIndex+d*5.);
 float crest=exp(-pow(abs(s-axis)/.258,2.));
 float seam=(1.-smoothstep(.015,.19,s))*(.78+.22*sin(5.2*d+fanIndex));
 float feather=exp(-pow(abs(run-.69)/.055,2.))*smoothstep(.48,.83,d);
 float edgeGlow=smoothstep(.76,.98,s)*smoothstep(.61,.86,d);
 c+=vec3(1.,.943,.94)*face*(.038*crest+.019*rib-.027-.021*seam+.013*feather+.026*edgeGlow);
 c+=face*(.067*headPose.x*(s-.5)+.031*headPose.y*crest);
 // The pale break below the original glint follows the lock's
 // convex section. Stagger the reflected wash across the parting.
 float patchY=132.+5.1*sin(1.76*fanIndex)+8.*headPose.y+5.*(s-axis);
 float wash=exp(-pow(abs(y-patchY)/14.,2.))*crest;
 float dry=1.-smoothstep(.016,.068,abs(run-.35-.045*fanIndex));
 c+=vec3(.055,.048,.053)*wash*(1.-.47*dry);
 c+=vec3(.033,.031,.026)*smoothstep(179.,203.,y)*(.44+.56*rib);
 #else
 if(y>141. && (c.g>.62 || (x>458. && x<470. && y>165. && c.r-c.g>.104))){
 if(x<453. || x>523.)discard;
 c=sampleArt(vec2(clamp(x,472.,503.),clamp(y-6.,148.,194.)))*.975;
 }
 c*=1.006;
 float shine=exp(-pow(abs(x-465.5)/4.6,2.)-pow(abs(y-178.)/12.,2.));
 c=mix(c,sampleArt(vec2(462.+.025*(y-169.),y-5.)),shine);
 c-=vec3(.032,.028,.025)*smoothstep(187.,206.,y);
 #endif
 #endif
 c*=mix(.79+.21*smoothstep(.005,.36,edge),.89+.11*smoothstep(.005,.28,edge),reLight);
 #endif
 #if defined(M_hair) || defined(M_forelock) || defined(M_sidelock) || defined(M_accent) || defined(M_fringeReturn)
 // Original glints are painted into the portrait. Roll off only the
 // brightest part, carrying the half tone down the same painted lock.
 float elevation=smoothstep(.0,.38,headPose.y);
 float radius=abs(x-495.);
 float cap=1.-smoothstep(122.,159.,y);
 float light=smoothstep(.36,.7,c.g);
 c-=vec3(.061,.057,.056)*light*cap*(.71+.29*elevation);
 // Lower the glint gradually into the centre of each lock instead
 // of leaving a bright shelf directly below the brim.
 float centreGlow=smoothstep(.14,.45,abs(headPose.x))+.55*elevation;
 float lift=exp(-pow(abs(y-141.-radius*.08)/23.,2.));
 float sideBias=1.-smoothstep(46.,89.,radius);
 c+=vec3(.026,.024,.023)*lift*sideBias*min(1.,centreGlow);
 // Match the rolled lining and scalp to the same ink at the root.
 // The original opening is asymmetric. An oval UV clip used to pull
 // the black seam into the brighter hair, especially over the left brow.
 float hidden=clamp((x-495.)/108.,-1.,1.);
 float rimY=63.+51.*hidden*hidden-9.*hidden+17.*pow(abs(hidden),4.);
 float under=1.-smoothstep(rimY+4.,rimY+16.,y);
 float wind=abs(x-496.)-.59*(y-77.);
 vec3 rootStroke=strands(.515+.00265*wind,.052+.225*smoothstep(62.,167.,y));
 vec3 rootWash=rootStroke*(.90+.12*smoothstep(rimY-3.,rimY+12.,y));
 c=mix(c,rootWash,under*smoothstep(32.,62.,radius));
 float midArc=exp(-pow(abs(y-157.-radius*.24)/36.,2.));
 float warm=reLight*midArc*(1.-smoothstep(.295,.52,c.g));
 c+=vec3(.035,.032,.033)*warm*(.7+.57*smoothstep(29.,83.,radius));
 #endif
 #if defined(M_hair) || defined(M_sidelock) || defined(M_forelock) || defined(M_return)
 // Brush through the overlap in resting scalp space. The two shells
 // use different portrait UVs, but the same stroke turns over both.
 {
 float dir=sign(x-500.);
 float sideTurn=smoothstep(.065,.46,abs(headPose.x));
 float back=smoothstep(.02,.45,dir*headPose.x);
 float right=step(500.,x);
 float v=y+right*10.;
 float d=v-183.;
 float root=abs(x-500.)-mix(77.,72.,right)+.00435*d*d-.075*d;
 float flow=root*(1.+.0017*(v-144.))+.75*sin(v*.044+.034*root);
 // On the inside wall the across-strand direction is depth.
 // x alone runs backward around the bevel, stretching a single
 // texel across the exposed cheek-side return at full yaw.
 #ifdef M_return
 flow=mix(-18.,-6.,right)-16.*coord.x+1.05*sin(.041*(v-181.));
 #endif
 float sweep=smoothstep(99.,138.,v)*(1.-smoothstep(195.,239.,v));
 float flank=smoothstep(-25.,-8.,flow)*(1.-smoothstep(14.,32.,flow));
 float band=exp(-pow(abs(v-198.)/26.,2.));
 vec3 paint=strands(.46+.0087*flow+.029*right,.09+.00345*(v-102.));
 // Leave the glints and the original asymmetric hairline exposed.
 float tooth=exp(-pow(abs(flow-3.+.045*d)/1.13,2.));
 float glint=exp(-pow(abs(flow+.7+.027*d)/3.75,2.));
 float reflected=exp(-pow(abs(flow-8.)/8.,2.));
 paint+=vec3(1.,.93,.96)*(.024*glint+.012*reflected-.031*tooth);
 paint*=1.-.055*back;
 float join=flank*sweep*sideTurn*(.38+.33*back*band);
 #ifdef M_return
 float wall=back*smoothstep(147.,185.,v)*(1.-smoothstep(220.,256.,v));
 // A very thin, shaded fold. Restrain contrast as the surface
 // becomes edge-on instead of magnifying separate dark fibres.
 vec3 inner=mix(vec3(.304,.267,.296),paint,.48)*(1.-.12*coord.x);
 // The narrow inside wall is visible between the brow and the arm
 // of the glasses. Two unequally spaced ink marks merge at the root
 // and taper out independently, leaving the deep contact shadow.
 float along=clamp((v-147.)/91.,0.,1.);
 float ferrule=coord.x+.072*sin(5.5*along-.62)-.07*along;
 float rootMark=exp(-pow(abs(ferrule-.23)/(.043+.034*along),2.));
 float splitMark=exp(-pow(abs(ferrule-.51-.12*along)/.034,2.));
 float softMark=exp(-pow(abs(ferrule-.33)/.105,2.));
 float stroke=smoothstep(.14,.47,along)*(1.-smoothstep(.54,.91,along));
 vec3 inkWash=strands(.51-.168*ferrule,.15+.53*along);
 inner=mix(inner,inkWash*.95,stroke*.36);
 inner+=vec3(.97,.92,.89)*stroke*(.033*softMark-.032*rootMark-.021*splitMark);
 c=mix(c,inner,max(join,wall*.88));
 #else
 // Suppress the old skin-coloured bleed at the hidden brow. Retain
 // the real gaps of the fringe; the glass, brow and eye are separate.
 float residue=back*band*smoothstep(51.,66.,abs(x-500.))*(1.-smoothstep(77.,87.,abs(x-500.)));
 c=mix(c,paint,max(.855*residue,join*(1.-.85*smoothstep(.42,.65,c.g))));
 #endif
 }
 #endif
 #ifdef M_nape
 float u=coord.x,b=coord.y;
 float v=clamp(y,178.,295.);
 vec3 hair=sampleArt(vec2(605.+max(0.,v-210.)*.057+u*(9.+max(0.,v-209.)*.085),v));
 vec3 glaze=strands(.23+.49*u,.15+.56*b);
 c=mix(hair,glaze,smoothstep(.32,.91,b)*.72)*vec3(.91,.88,.90);
 c*=.77+.21*sin(3.14159*(.14+.74*u));
 c=mix(c,strands(.535+.186*u-.061*b,.056+.61*b)*.92,.45);
 #endif
 #ifdef M_mane
 // Unwrap around the head. The painted flecks stay attached as the
 // hair rolls past the silhouette instead of stretching across it.
 float r=abs(x-502.);
 float a=abs(coord.x-3.141593);
 float fall=smoothstep(142.,453.,y);
 float drift=.021*sin(4.7*fall+.6*a)+.027*fall;
 float u=.083+.308*a+drift;
 vec3 velvet=strands(u,.069+.56*fall);
 velvet-=.41*max(velvet-vec3(.364,.32,.342),vec3(0.));
 float light=smoothstep(47.,123.,r);
 c=mix(vec3(.204,.173,.206),velvet*(.81+.12*light),.17+.83*light);
 c*=.94+.06*smoothstep(.015,.28,edge);
 c=mix(c,strands(.65+.097*(a-1.57),.084+.46*fall)*.957,
       .58*light*(1.-smoothstep(208.,311.,y)));
 #endif
 #ifdef M_tress
 // Wash of the original brown under a second grain. Map the strokes
 // along each lock; leave a dark line on the shaded (inside) edge.
 float a=coord.x,b=coord.y;
 float outer=step(.45,strandWeight);
 float hand=step(503.,x);
 float sweep=a+.065*sin(4.3*b+1.6*a)+.092*b;
 float start=mix(.46,.133,hand)+outer*.088;
 float u=start+mix(.233,.118,outer)*sweep;
 vec3 ink=strands(u,.034+.77*b);
 vec3 base=sampleArt(vec2(605.+a*9.+b*4.,208.+b*76.));
 float rim=smoothstep(.0,.14,a)*(1.-smoothstep(.86,1.,a));
 float turn=sin(3.14159*b);
 c=mix(base,ink,.57+.18*turn)*(.83+.17*rim);
 c-=.51*max(c-vec3(.392,.353,.384),vec3(0.))*(1.-smoothstep(.51,.94,b));
 c+=vec3(.043,.040,.039)*smoothstep(.54,1.,b)*outer;
 c+=.026*exp(-pow(abs(sweep-.68)*9.,2.))*turn;
 c*=.8+.20*smoothstep(.0,.055,min(a,1.-a));
 // Narrow mantle under the crown. Break up the outside edge with
 // tapered lines that share its own coordinates and depth.
 if(strandWeight<.2){
  vec3 veil=strands(.496+.237*a+.036*turn,.046+.585*b);
  float seam=.036*sin(5.6*b)+.065*b;
  float pen=exp(-pow(abs(a-.76-seam)*38.,2.));
  float ridge=exp(-pow(abs(a-.79-seam)*34.,2.));
  c=veil*(.871+.106*rim)+(.044*ridge-.038*pen)*turn;
  c=mix(c,vec3(.316,.277,.309),.26*(1.-rim));
 }
 #endif
 #ifdef JOINED
 c=mix(rootTone,c,smoothstep(157.,243.,y));
 #endif
 #if defined(M_lapel)||defined(M_coat)||defined(M_sleeveL)||defined(M_sleeveR)||defined(M_garment)
 // Reconstruct the normal after skinning. Preserve the painted lighting,
 // adding only a light grazing rim and the shadow of the lifted lapel.
 vec3 area=cross(dFdx(clothPoint),dFdy(clothPoint));
 vec3 fabricN=area/max(length(area),.00001);
 fabricN*=sign(fabricN.z);
 float sideCoat=sign(x-510.);
 float near=-sideCoat*gesture.z;
 float ambient=dot(fabricN,vec3(-.42,.57,.71));
 #ifdef M_garment
 if(fanIndex<.5){
   float swing=smoothstep(668.,1050.,y);
   c*=1.+swing*(.087*(ambient-.58)-.076*(1.-abs(fabricN.z)));
 }
 #else
 float shoulder=smoothstep(320.,360.,y)*(1.-smoothstep(408.,507.,y));
 float relief=shoulder*smoothstep(40.,109.,abs(x-510.));
 c*=1.+relief*(.127*(ambient-.49)+.209*near-.08*(1.-abs(fabricN.z)));
 #ifdef M_coat
 float foldLine=402.+.858*(y-417.)-x;
 float foldMask=smoothstep(412.,432.,y)*(1.-smoothstep(504.,540.,y));
 float width=6.2+abs(gesture.z)*14.+gesture.x*5.;
 c*=1.-.186*foldMask*exp(-abs(foldLine-2.)/width)*smoothstep(-6.,1.,foldLine);
 #endif
 #ifdef M_lapel
 c*=1.+.046*(ambient-.43)+.057*near;
 #endif
 #endif
 #endif
 #ifdef M_garment
 // Fringes of the original white paper are outside the painted contour.
 vec3 sourceWool=sampleArt(coord);
 float ink=min(sourceWool.r,min(sourceWool.g,sourceWool.b));
 // The same source contains both hand and lining. Keep only the
 // wrist beneath the curved opening. The cuff owns the rear lip.
 float outward=abs(x-508.);
 float cuffU=clamp(256.-outward,0.,84.);
 float rimY=742.7+.13*cuffU+.0036*cuffU*cuffU;
 if(fanIndex>5.5&&fanIndex<7.5&&y>rimY)discard;
 if(fanIndex>11.5){
  float rimDepth=y-rimY;
  c=sampleArt(vec2(701.,769.))*(.58+.37*smoothstep(-1.,9.,rimDepth));
  ink=.4;
 }
 if(fanIndex>9.5&&fanIndex<11.5&&y<778.){
  float dy=y-755.;
  if(outward<201.+.27*dy || outward>237.+.8*dy)discard;
  // Continue skin into the opening instead of projecting the light
  // upper rim from the source a second time onto the moving hand.
  float under=smoothstep(rimY+1.5,rimY+5.8,y);
  vec3 wristTone=sampleArt(vec2(729.+2.*sin(outward*.21),757.));
  c=mix(wristTone*(.79+.2*smoothstep(rimY-2.,rimY+4.,y)),c,under);
 }
 if(fanIndex<.5&&y>791.&&ink>.846)discard;
 if(ink>(fanIndex>9.5?.946:.897))discard;
 if(fanIndex>4.5&&fanIndex<5.5)c*=1.-smoothstep(.51,.91,ink)*.67;
 if(fanIndex>9.5&&y>764.&&ink>.86&&c.r-c.b<.023)discard;
 if(fanIndex>7.5&&fanIndex<9.5){
  c*=.76+.21*smoothstep(612.,849.,y)+.035*sin(y*.037);
 }
 if(fanIndex<.5){
  if(x>503.)c=mix(c,sampleArt(vec2(572.+(x-565.)*.45,837.+(y-780.)*.32))*(.77+.23*smoothstep(701.,789.,y)),(1.-smoothstep(762.,794.,y))*(1.-smoothstep(630.,647.,x)));
  c*=.996+.004*smoothstep(640.,737.,y);
 }else if(fanIndex<1.5)c=sampleArt(vec2(509.+.064*(x-510.),1085.+sin(y*.017)*39.))*.83;
 else if(fanIndex<2.5){
  if(y<805.)c=mix(sampleArt(vec2(485.+.55*(x-474.),855.+.28*(y-742.)))*.90,c,smoothstep(765.,805.,y));
 }
 #endif
 #if defined(M_sleeveL)||defined(M_sleeveR)
 if(y>574.)discard;
 if(y>510.&&min(c.r,min(c.g,c.b))>.83)c=sampleArt(vec2(x<510.?372.:656.,543.))*.83;
 if(x>600.&&y>420.)c=mix(c,sampleArt(vec2(max(635.,coord.x),y)),smoothstep(420.,500.,y));
 #endif
 #ifdef M_coat
 if(y>679.)discard;
 if(y>505.&&x<427.&&min(c.r,min(c.g,c.b))>.83){
   c=sampleArt(vec2(428.+.27*(x-409.),498.+.11*(y-550.)))*.82;
 }
 if(x>510. && x<max(614.+smoothstep(376.,546.,y)*22.,610.+(y-500.)*.19) && y>358.){
 float tail=clamp(543.-(y-350.)*.16,511.,541.);
 if(x>tail-5.)c=sampleArt(vec2(509.+3.*sin((x-515.)*.16),min(522.,max(380.,y))));
 if(x>570.)c=sampleArt(vec2(638.+.14*(x-620.),clamp(454.+.27*(y-423.),430.,513.)))*(.74+.18*smoothstep(596.,621.,x));
 }
 if(x<417. && y>394. && y<570.){
  vec3 sideFabric=sampleArt(vec2(405.+.29*(x-398.)+.17*(y-416.),clamp(y,439.,496.)));
  float hide=(1.-smoothstep(400.,413.,x))*smoothstep(394.,407.,y)*(1.-smoothstep(428.,465.,y));
  c=mix(c,sampleArt(vec2(max(x,410.),y)),smoothstep(394.,421.,y));
  c=mix(c,sideFabric*(.83+.15*smoothstep(393.,414.,x)),hide);
 }
 c*=.75+.25*smoothstep(.01,.47,edge);
 #endif
 #if defined(M_sleeveL)||defined(M_sleeveR)
 c*=.68+.32*smoothstep(.02,.4,edge);
 #endif
 #ifdef M_collar
 c=sampleArt(vec2(472.+.31*(x-493.),304.+sin(y*.22)*7.))*.69;
 #endif
 #if defined(M_scarf)||defined(M_tailFront)||defined(M_tailRear)
 c*=.79+.21*smoothstep(.01,.47,edge);
 #endif
 #ifdef M_ends
 float s=coord.x;
 float silver=smoothstep(332.,549.,y);
 c=mix(vec3(.30,.261,.291),vec3(.803,.77,.786),silver);
 float along=coord.y;
 float ribbon=s+.033*sin(5.8*along+2.*s);
 float fibre=.224+.18*ribbon+.04*sin(2.5*along)+.31*fract(3.3*strandWeight);
 vec3 paper=strands(fibre,.32+.645*silver);
 c=mix(c,paper,.39);
 c+=.026*sin(ribbon*8.+y*.017)+.015*cos(ribbon*17.);
 c+=.061*silver;
 c+=.022*silver*sin(s*3.14159);
 c*=.60+.40*smoothstep(.0,max(.075,min(.48,fwidth(s)*1.05)),min(s,1.-s));
 #endif
 #ifdef M_neck
 // Warm cast shadow and a narrow contact shadow track the jaw.
 // The scarf reflects cooler light into the lower part of the neck.
 float elevation=smoothstep(.0,.36,headPose.y);
 float facing=(x-510.)/27.;
 float plane=facing+.32*headPose.x;
 float gap=max(0.,jawGap);
 float castShade=1.-smoothstep(1.,13.+4.*elevation,gap+1.7*plane);
 float contact=exp(-gap*.32);
 float bounce=smoothstep(272.,300.,y);
 float silk=exp(-pow(abs(plane+.24)/.73,2.));
 float stemShade=smoothstep(.5,1.08,abs(plane));
 c=mix(vec3(.792,.606,.63),vec3(.86,.71,.706),bounce);
 c+=vec3(.031,.026,.022)*silk-vec3(.081,.068,.069)*stemShade;
 c-=vec3(.131,.131,.111)*castShade+vec3(.092,.086,.084)*contact;
 c+=vec3(.002,.008,.022)*bounce;
 c-=vec3(.051,.053,.051)*(1.-smoothstep(.05,.52,edge));
 float hollow=exp(-pow(abs(plane-.43*headPose.x-.015*(y-275.))/.51,2.));
 c-=vec3(.038,.027,.019)*hollow*(1.-bounce);
 c+=.003*sin(x*.88-y*.17)+.0018*cos(x*1.9+y*.11);
 #endif
 #if defined(M_contour) || defined(M_plain) || defined(M_flyaway) || defined(M_loose)
 c=vec3(1.);
 #endif
 #ifdef M_contour
 float tip=smoothstep(224.,272.,y);
 float ink=smoothstep(.01,.45,abs(viewAxis.x));
 c+=ink*(.074+.134*tip+.034*sin(.33*x+.23*y));
 c+=vec3(.12,.28,.27)*tip*ink*smoothstep(.01,.36,viewAxis.y);
 #endif
 #ifdef M_shank
 float gleam=normalize(N).y;
 c=mix(vec3(.236,.194,.223),vec3(.832,.785,.779),smoothstep(.33,.97,edge));
 c+=.141*gleam;
 c-=.105*smoothstep(5.,11.,abs(x-(x<500.?437.9:569.3)));
 #endif
 #ifdef M_wire
 c=mix(vec3(.51,.43,.45),vec3(.887,.859,.87),smoothstep(.10,.97,edge));
 float turnInk=smoothstep(.015,.45,abs(viewAxis.x));
 c+=turnInk*(vec3(.115,.121,.105)*(edge-.69)+.054*normalize(N).y-.036);
 #endif
 #if defined(M_forearmL)||defined(M_forearmR)
 vec3 areaN=cross(dFdx(clothPoint),dFdy(clothPoint));
 vec3 silkN=areaN/max(length(areaN),.000001);
 silkN*=sign(silkN.z);
 edge=abs(silkN.z);
 float facing=dot(silkN,vec3(-.36,.46,.74));
 float run=205.-local.y;

 float crumple=1.-smoothstep(4.,79.,run);
 float seam=.5+.5*sin(run*.138+local.z*.041+local.x*.063);
 if(coord.y< -2.5){
   float knit=-coord.y-3.;
   c=vec3(.315,.277,.295)*(.72+.21*facing+.073*coord.x+.21*smoothstep(.44,.74,knit));
   c*=1.-.37*smoothstep(.79,.97,knit);
  }
 else if(coord.y<0.){
   float band=-coord.y-1.;
   c=mix(vec3(.68,.618,.638),vec3(.282,.23,.266),smoothstep(.02,.16,band));
   c*=.65+.36*(1.-smoothstep(.05,.8,band))+.12*facing;
  }
 else{
  if(min(c.r,min(c.g,c.b))>.846)c=sampleArt(vec2(351.,588.));
  if(run<90.){
   float ridge=local.x-504.;
   vec3 fold=sampleArt(vec2(359.+.41*ridge,565.+.57*run-.16*ridge));
   c=mix(fold,c,smoothstep(14.,87.,run));
  }
  c*=.93+.125*facing-.16*(1.-smoothstep(.03,.47,edge));
  c*=1.-.087*crumple*pow(seam,5.);
  c*=1.-.15*smoothstep(190.,194.,run);
 }
 #endif
 #if defined(M_scarf)||defined(M_tailFront)||defined(M_tailRear)||defined(M_coat)||defined(M_lapel)
 vec3 deltaL=contactL-clothPoint,deltaR=contactR-clothPoint;
 float shadowL=exp(-dot(deltaL.xy,deltaL.xy)/1730.)*smoothstep(0.,18.,deltaL.z)*(1.-smoothstep(44.,136.,deltaL.z));
 float shadowR=exp(-dot(deltaR.xy,deltaR.xy)/1730.)*smoothstep(0.,18.,deltaR.z)*(1.-smoothstep(44.,136.,deltaR.z));
 c*=1.-.16*max(shadowL,shadowR);
 #endif
 #if defined(M_forearmL)||defined(M_forearmR)
 vec3 n=silkN;
 #else
 vec3 n=normalize(N)*sign(N.z);
 #endif
 float diffuse=max(0.,dot(n,normalize(vec3(-.45,.58,.64))));
 vec3 clay=mix(vec3(.23,.21,.28),vec3(.94,.84,.76),diffuse*.78+.22*edge);
 float opacity=1.;
 #if defined(M_lip) || defined(M_rest)
 float change=smoothstep(0.,1.,max(mouthDrive.x*7.,max(abs(mouthDrive.y)*2.,abs(mouthDrive.z)*3.3)));
 #endif
 #ifdef M_brushlock
 float sideStroke=step(1.5,strandWeight);
 float edgeInk=mix(smoothstep(.0,.22,band),.56,sideStroke);
 opacity=faceSide*smoothstep(.13,.48,d)*edgeInk*(1.-smoothstep(.91,1.,d));
 #endif
 #ifdef FINE_TIP
 opacity=smoothstep(.08,.51,b)*(1.-smoothstep(.79,1.,b))*(.31+.46*sin(3.141593*a));
 #endif
 #ifdef M_filament
 opacity=(.34+.44*strength)*smoothstep(.33,.68,d)*(1.-smoothstep(.77,1.,d));
 #endif
 #ifdef M_inside
 opacity=smoothstep(.0,.105,mouthDrive.x);
 #endif
 #ifdef M_rest
 float lipBorder=length((coord-vec2(507.,260.))/vec2(10.,4.));
 opacity=(1.-change)*(1.-smoothstep(.27,.76,lipBorder)*smoothstep(.0,.35,abs(viewAxis.x)));
 c-=vec3(.052,.048,.05)*smoothstep(.01,.46,abs(viewAxis.x))*(1.-smoothstep(.42,.89,c.g));
 #endif
 #ifdef M_lip
 opacity=change*(1.-smoothstep(.82,1.,abs(u)))*(1.-smoothstep(.012,.82-.20*warmLip,d));
 opacity*=bottom?.48:.9;
 opacity*=1.-part*(.16+.32*ends);
 opacity*=1.-.14*smoothstep(.05,.23,mouthDrive.x)*(1.-smoothstep(.5,.82,mouthDrive.x));
 if(bottom)opacity=max(opacity,.8*shine*closedSmile);
 #endif
 #ifdef M_teeth
 opacity=smoothstep(.09,.51,mouthDrive.x)*(.095+.19*max(0.,mouthDrive.z))*(1.-smoothstep(.35,.85,abs(coord.x)));
 #endif
 #ifdef M_tongue
 opacity=smoothstep(.07,.39,mouthDrive.x)*smoothstep(0.,.36,coord.y)*(1.-smoothstep(.46,.97,abs(coord.x)));
 #endif
 #ifdef M_fan
 c+=.042*rotationMix*coord.x;
 #endif
 #ifdef M_lower
 opacity=(1.-smoothstep(.25,.92,coord.y))*mix(.38,1.,smoothstep(.02,.32,open));
 opacity*=(1.-smoothstep(.92,1.,u))*(1.-.13*lifted);
 #endif
 #ifdef M_upper
 opacity=1.-smoothstep(1.41,1.95,s);
 opacity*=mix(.22+.78*smoothstep(.0,.17,s),1.,smoothstep(.71,1.,open));
 #endif
 #ifdef M_wisp
 opacity=.75*smoothstep(.56,.95,eyeSmile)*(1.-smoothstep(.0,.44,gazeDrive.z))*(1.-smoothstep(.15,.99,coord.x));
 #endif
 #ifdef M_tuft
 float fineLash=.72*paintAmount*rotationMix*smoothstep(.64,.96,gazeDrive.z);
 opacity=max(1.-smoothstep(.54,.93,gazeDrive.z),fineLash)*(1.-smoothstep(.66,1.,coord.x))*.76*(1.-.5*abs(2.*coord.y-1.));
 #endif
 #ifdef M_tendril
 opacity=(.49+.48*smoothstep(.0,.29,min(a,1.-a)))*(1.-smoothstep(.78,1.,b));
 #endif
 #ifdef M_shank
 float reach=abs(x-(x<500.?437.9:569.3));
 opacity=smoothstep(.025,.33,-sign(x-504.)*viewAxis.x)
          *(1.-smoothstep(8.,11.35,reach));
 #endif
 #ifdef M_wire
 // Allow the far rim to recede where the higher side lock covers it.
 float farSide=smoothstep(.095,.41,sign(x-503.)*viewAxis.x);
 // Feather into the receding strand before the metal hinge. Both
 // the cap and the cable must vanish before an isolated glint forms.
 float outer=abs(x-503.);
 float cover=smoothstep(.18,.445,sign(x-503.)*headPose.x);
 opacity=1.-farSide*smoothstep(65.5-cover*9.,70.-cover*7.,outer);
 c=mix(c,vec3(.471,.378,.385),.36*farSide*smoothstep(52.,66.,outer));
 #endif
 if(opacity<.003)discard;
 gl_FragColor=vec4(mix(c*tint,clay,study),opacity);
 }`});
 };
}
