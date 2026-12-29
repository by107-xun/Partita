import {standing} from './standing.js';
import {locks,weights,lockSections} from './locks.js';
// The garment and sleeve stations use portrait coordinates. Each ring has
// two silhouette limits, a centre depth and a depth radius. Wrapping the
// back of each surface lets overlapping parts change order as the body turns.
export function buildBody({grid,mat,scene,smooth,profile}){
 standing({grid,mat,scene,smooth});
 const {sin,cos,PI,max,min,abs,sqrt}=Math, tau=2*PI;
 const mix=(a,b,w)=>a+(b-a)*w;
 const clamp=(t,l=0,h=1)=>max(l,min(h,t));
 function shell(name,stations,kind,texture,shape=()=>0){
 const mesh=grid(100,96,(a,b)=>{
 const t=tau*a,y=mix(stations[0][0],stations.at(-1)[0],b);
 const left=smooth(stations,y,1),right=smooth(stations,y,2);
 const x=mix(left,right,.5+.5*sin(t)),front=cos(t);
 const z=smooth(stations,y,3)+front*smooth(stations,y,4)+max(0,front)*shape(x,y);
 return [x,y,z,...texture(x,y,front),t];
 },mat(kind),scene);
 mesh.name=name;
 }
 const coat=[[311,471,546,-20,19],[329,445,575,-17,41],[345,420,608,-14,58],
 [360,395,630,-11,65],[383,389,634,-8,69],[412,395,628,-6,78],
 [462,402,619,-5,82],[520,403,614,-6,72],[552,415,609,-10,68],
 [587,414,609,-10,66],[641,389,629,-8,75],[720,362,655,-6,89]];
 shell('Coat • rib cage',coat,'coat',(x,y)=>{
 const safe=clamp(x,418,598);
 const u=mix(safe,x,clamp((y-348)/32));
 return [u,y];
 },(x,y)=>4*Math.exp(-(((x-452)/32)**2+((y-437)/54)**2)));
 // A lifted lapel panel changes silhouette against the knit front.
 function frontDepth(x,y){
 const a=smooth(coat,y),b=smooth(coat,y,2);
 const cosT=sqrt(max(0,1-((2*x-a-b)/(b-a))**2));
 return smooth(coat,y,3)+cosT*(smooth(coat,y,4)+4*Math.exp(-(((x-452)/32)**2+((y-437)/54)**2)));
 }
 for(const row of [
 [[369,463,464],[384,447,471],[417,403,478],[457,433,487],[503,480,497],[524,497,500],[535,502,502.2]],
 [[346,421,423],[362,409,449],[377,405,454],[384,403,431],[389,401,402]],
 [[350,603,605],[360,604,619],[372,607,619],[388,614,618]]]){
 grid(30,42,(a,b)=>{
 const y=mix(row[0][0],row.at(-1)[0],b),x=mix(profile(row,y),profile(row,y,2),a);
 return [x,y,frontDepth(x,y)+.55+(1-a)*8*sin(PI*b),x,y];
 },mat('lapel'),scene).name='Coat • folded lapel';
 }
 // Shoulder caps, upper sleeves and elbow bends are separate from the coat.
 const left=[[352,412,421,-22,2],[363,394,426,-16,20],[384,386,426,-14,33],
 [425,375,423,-11,38],[483,356,417,-9,41],[533,337,413,-7,39],
 [561,325,408,-3,42],[613,306,392,4,47],[640,294,382,8,48],[675,280,367,17,45],[720,262,352,25,43]];
 const right=[[351,604,617,-19,3],[365,600,635,-15,24],[389,599,640,-13,34],
 [425,604,650,-10,39],[480,609,667,-8,43],[529,617,683,-4,45],
 [564,625,698,0,44],[610,638,713,4,47],[639,646,725,9,49],[677,661,738,19,45],[720,678,754,26,42]];
 shell('Sleeve • left',left,'sleeveL',(x,y)=>[clamp(x,smooth(left,y)+3.1,max(smooth(left,y)+3.1,404)),max(358,y)]);
 shell('Sleeve • right',right,'sleeveR',(x,y)=>[min(smooth(right,y,2)-4.8,max(x,min(630,smooth(right,y,2)-2))),max(359,y)]);
 // Collar return and rolled wool around the base of the neck.
 shell('Scarf • rear collar',[[275,510,546,-30,9],[281,466,564,-26,18],[291,445,579,-30,43],
 [319,432,585,-24,54],[342,439,591,-21,47],[353,458,565,-24,20]],'collar',(x,y)=>[clamp(x,438,578),clamp(y+10,300,335)]);
 const levels=[[414,343,343],[418,333,347],[426,323,351],[431,311,353],[436,305,355],[439,291,356],
 [446,287,358],[456,289,361],[469,293,364],[488,295,366],[510,294,368],[535,291,365],
 [552,289,360],[568,286,355],[579,284,352],[585,298,350],[590,310,349],[601,315,349],[616,328,350],[629,349,350]];
 grid(144,46,(a,b)=>{
 const x=mix(414,633,a),top=smooth(levels,x),base=smooth(levels,x,2);
 const y=mix(top,base,b),k=(x-515)/119;
 const z=8+sqrt(max(0,1-k*k))*(61+18*b+5*sin(2.8*PI*b))+9*clamp((x-538)/25)*b;
 return [x,y,z,x,y]},mat('scarf'),scene).name='Scarf • double wrap';
 // Separate scarf ends, the nearer strip lies above the darker one.
 for(const front of [false,true]){
 const rows=front?[[351,539,584,78],[386,533,581,91],[452,524,577,95],[560,516,576,87],[664,514,576,98],[718,511,575,106],[742,510,575,107]]:
 [[343,579,603,54],[372,575,609,74],[431,572,615,83],[534,568,623,81],[649,570,633,94],[719,571,637,98],[763,573,640,101]];
 grid(34,82,(a,b)=>{
 const y=mix(rows[0][0],rows.at(-1)[0],b),x=mix(smooth(rows,y),smooth(rows,y,2),a);
 const z=smooth(rows,y,3)+5*sin(a*PI)-3*cos(a*tau);
 return [x,y,z,x,y]},mat(front?'tailFront':'tailRear'),scene).name=front?'Scarf • sky':'Scarf • slate';
 }
 // Graduated hair ends: nested curved strands behind the arms, attached
 // to the back hair at the shoulders, not to the coat or sleeves.
 for(const d of [-1,1])locks.forEach((_,i)=>{
 const ends=mat('ends');
 ends.uniforms.strandWeight.value=weights[i];
 const stations=lockSections(i,d),bars=stations.length-1;
 grid(16,bars,(a,b)=>{
 const {mid,r,blend,y,room}=stations[Math.round(b*bars)];
 // Shared depth arc, with a smaller bevel than the spacing of two
 // adjacent layers. The old independent humps could swap depth.
 const z=-78-i*5.4+sin(PI*a)*3.15*sin(PI*b)+sin((y-310)*.016)*10-36*(1-blend);
 return [mid-d*(a*2-1)*r,y,z,a,b,room];
 },ends,scene).name='Hair • silver tip '+d+'/'+i;
 });
}
