import {jawDrive,cheekDrive,gazeDrive,mouthDrive,eyeSmile} from './material.js';
// Coordinates are in the J4 portrait. Build the two eyes independently:
// their lid slopes, canthi and iris widths differ in the source drawing.
const {sin,cos,PI,sqrt,min,max,abs}=Math;
const mix=(a,b,s)=>a+(b-a)*s;
// Traces in portrait space. Each station holds the waterlines, lash
// weight and the relaxed / smiling contact curves. Keep the tilt of J4.
const eyes=[
 {id:'L',iris:[463.35,218.25],axis:-.135,
 shape:[[436,219,219,3.5,219.5,220.6],[439,220.1,222.9,6.5,221.1,218.7],
 [443,218.1,226.3,6.7,223.1,217.1],[449,215.3,230,6.6,225.2,215.5],
 [456,213.2,232,5.5,226.15,214.6],[463,212.6,231.7,5.3,225.9,214.05],
 [470,213,230,4.8,224.3,214.25],[476,214.1,225.6,3.5,221.6,215.3],
 [479,215.8,220,1.9,219.15,216.4],[481,217.3,217.3,.15,217.3,217.3]]},
 {id:'R',iris:[543.7,205.1],axis:-.136,
 shape:[[522,209,209,.1,209,209],[526,205.7,212.3,2.7,211,205.6],
 [531,202.8,216.25,4.2,212.6,202.3],[537,200.7,218.7,4.9,213.25,199.45],
 [544,199.15,219.4,5.35,212.55,197.25],[551,198.2,218.4,5.95,210.6,196.05],
 [557,198.25,215.2,6.2,207.85,195.95],[563,199.5,209.4,6.8,203.95,196.5],
 [566,200.9,204.5,6.55,200.8,197.05],[569,197.8,197.8,3,198,198]]}
];
const sat=x=>min(1,max(0,x));
const ease=x=>sat(x)**2*(3-2*sat(x));
export function expressions({grid,mat,depth,smooth}){
 const updates=[];
 let open=1,gap=0,look=0,form=0,smile=0,brow=0,vertical=0,soft=0,press=0,bias=0,heavy=0;
 function surface(name,kind,cols,rows,fn){
 const material=mat(kind);
 const mesh=grid(cols,rows,fn,material);
 if(kind==='tuft'||kind==='wisp')mesh.renderOrder=2;
 if(kind==='upper')mesh.renderOrder=1;
 mesh.name=name;
 const geo=mesh.geometry,{position,uv}=geo.attributes;
 updates.push(()=>{
 for(let i=0;i<position.count;i++){
 const [x,y,z,u=x,v=y]=fn((i%(cols+1))/cols,Math.floor(i/(cols+1))/rows);
 position.setXYZ(i,x-504,205-y,z);
 uv.setXY(i,u,v);
 }
 position.needsUpdate=uv.needsUpdate=true;
 geo.computeVertexNormals();
 });
 return mesh;
 }
 for(const {id,iris,shape,axis} of eyes){
 const [cx,cy]=iris;
 const left=id==='L',side=left?-1:1;
 surface('Brow '+id,'brow',40,6,(a,b)=>{
 // a starts at the inner brow. Keep the two arcs asymmetric, as drawn.
 const x=left?474-38*a:515+42*a;
 const baseline=left?180.5+9*a-3.8*sin(PI*a):174.7-1.9*a-2.95*sin(PI*a);
 const lift=brow*(5.6-2*a)+(.55+.47*a)*soft+side*look*.57+.92*gap-.48*(1-open)+.56*vertical-heavy*(.42+.52*a)+side*bias*(.58-.32*a);
 const angle=smile*(-.58+1.63*a)+Math.min(smile,0)*4.3*(1-a);
 const y=baseline-lift+angle+(b-.5)*(3.65-.88*a)*sin(PI*a)**.38;
 return [x,y,depth(x,y)+1.1+.4*sin(PI*b),a,b];
 });
 // The source strokes have a soft, irregular contour. Keep their UVs
 // in portrait coordinates while the lash root and waterline articulate.
 const x1=shape[0][0],x2=shape.at(-1)[0],n=96;
 // Hand-set offsets at half closure, from the outside towards the nose.
 // Keep the crown above the pupil as the inner and outer corners settle.
 // Columns: arc correction, smile contact correction and ink pressure.
 const guides=left?
 [[0,1.1,.69,.52],[.075,2.08,.52,1.16],[.19,1.42,-.18,1.24],
 [.33,.15,-.55,1.12],[.49,-1.37,-1.03,.96],[.63,-1.94,-.94,1.03],
 [.78,-1.3,-.28,.9],[.92,.46,.17,.75],[1,.37,.52,.45]]:
 [[0,1.54,1.08,.51],[.096,1.94,.45,1.18],[.23,.92,-.36,1.23],
 [.36,-.22,-.63,1.04],[.53,-1.74,-.89,1.02],[.69,-1.61,-.6,.93],
 [.81,-.82,-.08,.79],[.94,.32,.33,.68],[1,.22,.48,.45]];
 // Relaxed closed smile. Fit the lower edge of the brush stroke in
 // portrait coordinates and vary the width separately at the lash roots.
 const smileLid=left?
 [[436,226.9,2.62],[440,225.7,4.14],[445,223.58,4.63],[451,221.43,4.31],
 [457,220.17,3.75],[464,219.69,3.17],[470,219.9,2.76],[476,220.44,1.8],[481,221.68,.12]]:
 [[522,214.13,.13],[527,211.6,1.95],[532,209.51,2.7],[538,207.55,3.12],
 [545,206.36,3.92],[551,206.02,4.21],[558,206.4,4.58],[564,207.41,4.25],[569,209.38,2.92]];
 const meridians=[];
 function section(i){
 if(meridians[i])return meridians[i];
 const a=i/n,x=mix(x1,x2,a),upper=smooth(shape,x),lower=smooth(shape,x,2);
 const outer=left?1-a:a,arch=sin(a*PI),joy=ease(soft);
 const rest=smooth(shape,x,4);
 // The upper lid rolls over the globe. The nasal corner settles first,
 // followed by the heavier outer lashes. Contact is shared at open=0.
 const closure=1-open;
 const phase=sat(open+open*closure*((outer-.5)*.24+side*(.023+.07*soft+.086*heavy)+heavy*(.5-outer)*.63));
 // Smile and blink have independent guides. The contact line stays
 // below the open lash root. Outer corners settle more than inner ones.
 const relaxed=rest+1.13*arch;
 const laughing=smooth(smileLid,x);
 const contact=mix(relaxed,laughing,joy)+.7*arch*max(0,-vertical);
 const top=upper+arch*((.49+.95*outer)*joy-vertical*(vertical>0?1.26:3.35)-.67*brow+.29*side*look+heavy*(.58+1.38*outer));
 const bottom=lower-arch*((3.26+.29*side)*joy+(vertical>0?2.26:.83)*vertical-.21*side*look-.47*heavy);
 const pivot=cy+axis*(x-cx),radius=25;
 const arc=y=>Math.asin(max(-.99,min(.99,(y-pivot)/radius)));
 const roll=(y,t)=>pivot+radius*sin(mix(arc(contact),arc(y),t));
 const cup=sin(PI*phase)*arch;
 // A rolling lid keeps its arc through the middle of the blink,
 // then wraps under. Both waterlines still meet at exactly one curve.
 const mid=16*phase*phase*(1-phase)*(1-phase);
 // At half closure the fast blink guide gives the nose-side lashes
 // a sharp slant. For sleepy eyes relax both ends onto a softer arc.
 const drowsy=heavy*mid;
 const sweep=mid*smooth(guides,outer)*(1-.73*joy)*(1-.91*heavy)
             +drowsy*(2.98*(outer-.45)+.63*arch);
 const t=roll(top,phase)+cup*(-.55-.64*outer+.42*joy-.76*phase+.24*sin(2*PI*outer))+sweep;
 const l=max(t,roll(bottom,phase**(.71+.2*joy))+cup*(.96*joy-.38)+sweep*(.41+.59*(1-arch)**3));
 const weight=smooth(shape,x,3);
 const pressure=(1.06+3.06*outer+.74*arch)*arch**.46*smooth(guides,outer,3);
 const closed=mix(pressure,smooth(smileLid,x,2),joy);
 const lash=mix(closed,weight,ease(phase))+.24*cup-.32*drowsy*arch;
  return meridians[i]={x,t,l,upper,lower,weight,lash,outer,arch,phase};
 }
 updates.push(()=>{meridians.length=0});
 function globe(x,y){
 const dx=x-cx,dy=y-cy-axis*dx;
 const h=dx/29,v=dy/24;
 return depth(x,y)+.8+2.6*max(0,1-h*h-v*v);
 }
 // A single continuous corneal surface is trimmed by both lid margins.
 // The iris rotates on it in the fragment shader. There is no separate
 // disc that can punch through a half-closed eyelid in an oblique view.
 const eye=surface('Cornea '+id,'globe',n,16,(a,b)=>{
 const {x,t,l}=section(Math.round(a*n)),y=mix(t,l,b);
 return [x,y,globe(x,y),t,l];
 });
 // Closed skin is newly exposed as the upper lid rolls down. Bind the
 // outer 5 px and the crease separately to avoid a stretching eyelid.
 surface('Upper lid '+id,'upper',n,28,(a,b)=>{
 const {x,t,upper,weight,lash,arch}=section(Math.round(a*n));
 const root=upper-weight,base=t-lash;
 const s=b*2;
 const upperSpan=6.3+4.4*arch;
 const tip=base-upperSpan;
 const y=s<=1?mix(t+.58,base,s):mix(base,min(tip,base-.85),s-1);
 const v=s<=1?mix(upper+.58,root,s):mix(root,root-upperSpan,s-1);
 const z=mix(globe(x,y)+.48+.32*sin(PI*min(1,s)),depth(x,y)-.22,ease(s-1));
 return [x,y,z,v,s];
 });
 surface('Lower lid '+id,'lower',n,12,(a,b)=>{
 const {x,l,lower,arch}=section(Math.round(a*n));
 const d=mix(-.27,3.5+3.6*arch,b),y=l+d;
 return [x,y,mix(globe(x,y)+.24,depth(x,y)-.16,ease(b)),lower+d,b];
 });
 // Sweep the canthus with the lash fan, including the fine lateral
 // tip beyond the eye opening. This is distinct from the upper lid.
 surface('Outer corner '+id,'fan',18,8,(a,b)=>{
 const {x,t,phase}=section(left?0:n);
 const reach=left?6.7:6.15;
 const px=x+side*reach*a;
 const lifted=ease(soft)*(1-phase);
 const line=t-(left?1.3:1.05)+a*(1.25-2.41*phase)+.43*sin(PI*a)-lifted*(1.88*a*a+.12);
 const py=line+(b-.5)*(3.5-1.1*phase)*(1-a)**.79;
 const tip=globe(px,py)+.8;
 const z=tip+phase**2*ease(a*1.5)*max(0,73-tip);
 return [px,py,z,a,b];
 });
 // Tip paths follow each eye's own contact curve, including the
 // longer lateral flicks and a few short fine lashes under the root.
 const lashes=left?[[6,6.88,1.7,1.73],[11,5.85,1.81,2],[16,4.3,1,1.37],[23,4.88,1.7,1.48],[33,3.58,1.18,1.2],[39,2.53,1.06,.84]]:
 [[5,6.25,1.63,1.98],[11,6.84,1.74,1.75],[18,4.45,1.1,1.24],[25,4.79,1.88,1.62],[34,3.2,1.26,1.1],[38,2.52,.81,.91]];
 for(const [index,length,swing,width] of lashes){
 surface('Outer lash '+id+index,'tuft',14,4,(a,b)=>{
 const {x,t,phase,lash}=section(left?index:n-index);
 const curl=ease(soft)*(1-phase),fan=sin(PI*phase);
 const px=x+side*a*length*(1+.2*curl);
 const line=t-lash*(.41+.16*curl+.38*fan)
            +swing*a*a*(1-phase-2.43*curl-1.27*fan)+a*(.52-1.19*curl-.85*fan);
 const py=line+(b-.5)*width*(1-a)**.8;
 return [px,py,globe(px,py)+1.28,a,b];
 });
 }
 for(const idx of (left?[14,26,31,49]:[12,21,36,43])){
 surface('Smile fringe '+id+idx,'wisp',10,3,(a,b)=>{
 const {x,t}=section(left?idx:n-idx);
 const px=x+side*a*(4.87-.045*idx);
 const py=t-.91+a*(1.95+.64*cos(idx))-.34*a*a+(b-.5)*.96*(1-a);
 return [px,py,globe(px,py)+1.25,a,b];
 });
 }
 updates.push(()=>{eye.visible=open>.001});
 }
 // Corners slide along the cheek. The central opening has its own
 // rounded section, independent of how far the corners have travelled.
 function lips(a){
 const u=2*a-1,uu=u*u,joy=max(0,smile),round=max(0,-form);
 const spread=joy*(1-.36*round);
 const wide=max(0,form),part=ease(gap*2.8);
 const width=6.6-.73*press+.26*abs(bias)+spread*5.14+form*.86+gap*(.74-2.94*spread)
             +part*(2.61*wide-2.35*round-1.65*round*spread);
 const content=ease(soft)*ease(1-open)*spread*(1-ease(gap*4));
 const x=507.3+(width-.61*content)*u+.28*spread-.26*gap+.54*bias*(1-.44*uu);
 // The original neutral line curves down. A small smile has to
 // lift the ends past it before a response reads at desktop scale.
 const hint=ease(joy/.32)*(1-ease((joy-.34)/.42))*(1-.83*part);
 const lift=hint*(1.24*uu+.16*u-.17)+ (1.37*bias*u*(.4+.6*uu)+press*(.55*uu-.32))*(1-.55*part)+spread*(.28+3.12*(.69*uu+.31*uu*uu)+.47*u+.14*sin(3.2*u))
           +spread*gap*.91*uu+content*(.31*u-.38*uu+.13*sin(PI*u));
 const line=259.68-(1.04-.56*part*round)*u+(1.02-.93*gap-.75*form*(1-round))*uu-lift
           +max(0,-smile)*1.53*uu+.105*sin(4.9*u+.36)*(1-uu);
 const h=max(0,1-uu)**(.60+.31*spread-.134*round+.19*wide);
 const opening=gap*h*(10.35-.74*joy-3.31*wide+.51*round+.32*u);
 const t=line-opening*(.235+.14*round-.09*spread)-.17*gap
        +part*(1-uu)*(.106*cos(5*u+.14)+.096*sin(3.1*u));
 return [x,t,t+opening,h,u];
 }
 // Keep the small irregular painted line at rest. Its weight transfers
 // gradually to two separate vermilion borders as they part.
 const rest=surface('Resting pigment','rest',30,12,(a,b)=>{
 const x=mix(497,517,a),y=mix(255.8,265,b);
 return [x,y,depth(x,y)+.35];
 });
 const inside=surface('Mouth cavity','inside',64,12,(a,b)=>{
 const [x,t,l,h,u]=lips(a),y=mix(t,l,b);
 return [x,y,depth(x,y)+.58-.17*h*sin(PI*b),u,b];
 });
 inside.renderOrder=-1;
 surface('Tongue','tongue',56,8,(a,b)=>{
 const [x,t,l,h,u]=lips(a);
 const y=mix(l,t,(1-b)*h*(.61+.069*u+.07*max(0,form))*ease(gap*3.7));
 return [x,y,depth(x,y)+.69+.16*h*sin(PI*b),u,b];
 });
 surface('Upper teeth','teeth',56,6,(a,b)=>{
 const [x,t,l,h,u]=lips(a);
 const y=mix(t,l,b*h*(.10+.08*max(0,smile))*ease(3.1*gap));
 return [x,y,depth(x,y)+.75,u,b];
 });
 for(const k of [0,1])surface(k?'Lower lip':'Upper lip','lip',64,10,(a,b)=>{
 const [x,t,l,h,u]=lips(a);
 const d=(2.6*b-.10)*(.46+.54*h)*(1-.21*ease(gap*3.9)*(1-ease((gap-.52)*4)));
 const y=k?l+d:t-d;
 return [x,y,depth(x,y)+.9+.26*h*sin(PI*b),u,k+b*.9];
 });
 rest.renderOrder=-2;
 let last='';
 return (lid=1,mouth=0,gaze=0,shape=0,mood=0,lift=0,up=0,eyeMood=0,pressure=0,corner=0,weight=0)=>{
 const key=[lid,mouth,gaze,shape,mood,lift,up,eyeMood,pressure,corner,weight].join(',');
 if(key===last)return;
 last=key;press=pressure;bias=corner;heavy=weight;open=lid;gap=mouth;look=gaze;form=shape;smile=mood;brow=lift;vertical=up;soft=eyeMood;
 eyeSmile.value=soft;
 gazeDrive.value.set(look,vertical,open);
 mouthDrive.value.set(gap,form,smile);
 jawDrive.value=gap*(.72-.08*shape);
 cheekDrive.value=.24*smile+.52*soft+.09*gap+.08*(1-open);
 for(const update of updates)update();
 };
}
