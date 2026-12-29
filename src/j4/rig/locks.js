const {min,max,abs}=Math;
const clamp=(a,l=0,h=1)=>max(l,min(a,h)),mix=(a,b,t)=>a+(b-a)*t;
// Shape-preserving cubic interpolation prevents faceting at profile stations.
function smooth(rows,x,col=1){
 let i=1;while(i<rows.length-1&&rows[i][0]<x)i++;
 const slope=j=>(rows[j][col]-rows[j-1][col])/(rows[j][0]-rows[j-1][0]);
 function tangent(j){
 if(j<=0||j>=rows.length-1)return slope(i);
 const a=slope(j),b=slope(j+1);
 return a*b<=0?0:2*a*b/(a+b);
 }
 const w=rows[i][0]-rows[i-1][0],t=clamp((x-rows[i-1][0])/w);
 return mix(rows[i-1][col],rows[i][col],t*t*(3-2*t))+w*t*(1-t)*((1-t)*tangent(i-1)-t*tangent(i));
}

// Stations in the painted pose. A row runs from the outer hem to the inner.
export const locks=[
 [[270,391,416],[320,370,412],[391,338,383],[439,322,355],[483,295,325],[534,284,310],[554,286,309],[570,295,312],[579,309,320],[582,319,325],[583,325,325.4]],
 [[274,394,422],[344,367,423],[383,346,404],[435,333,382],[484,327,359],[517,332,347],[534,340,347],[545,353,354]],
 [[312,373,380],[370,333,346],[422,300,315],[455,307,313],[474,327,328]],
 [[333,381,396],[413,332,348],[476,277,293],[521,255,259],[551,263,268],[571,280,284],[576,294,301],[577,301,302]],
 [[356,375,386],[443,325,334],[507,267,277],[565,248,252],[584,249,254],[599,257,263],[605,266,276],[607,276,284],[607.5,284,285]],
 [[332,380,389],[392,340,363],[432,332,344],[482,316,328],[516,310,318],[540,312,320],[552,321,330],[555,331,332]],
 [[320,383,384],[394,312,315],[436,279,282],[459,277,280],[481,291,292]],
 [[350,369,377],[424,342,352],[488,304,314],[523,298,302],[561,307,311],[570,318,318.4]]
 ];
export const weights=[.92,.57,.42,1.04,1.17,.72,.48,.88];
export {smooth};
export function section(i,d,h){
 const rows=locks[i],base=rows[0][0],drop=d>0?13:0;
 const t=(h-base)/(rows.at(-1)[0]-base-drop);
 if(t<-.0001||t>1.0001)return null;
 const y=h+drop*t;
 const k=clamp(t/.23),blend=k*k*(3-2*k);
 const edge=col=>{
  const x=mix(437-i*3,smooth(rows,y,col),blend);
  return d<0?x:1013-x+(i-1)*t*4;
 };
 const a=edge(1),b=edge(2);
 return {mid:(a+b)/2,r:Math.abs(b-a)/2,blend};
}
// Clearance for differential sway only. If two painted ribbons overlap,
// lock their lateral velocities and preserve the original depth order.
export function clearance(i,d,h){
 const p=section(i,d,h);
 if(!p)return 0;
 let gap=11;
 for(let j=0;j<locks.length;j++){
  if(i===j)continue;
  const q=section(j,d,h);
  if(q)gap=min(gap,Math.abs(p.mid-q.mid)-p.r-q.r);
 }
 return max(0,gap)*.31;
}

export function lockSections(i,d){
 const rows=locks[i];
 const bars=96;
 // The width of the free lane varies along each curve. Bake it once,
 // taking a conservative neighbourhood so the tips release gradually.
 const height=b=>mix(rows[0][0],rows.at(-1)[0]-(d>0?13:0),b);
 const stations=Array.from({length:bars+1},(_,k)=>{
  const y=height(k/bars);
  let room=clearance(i,d,y);
  for(let j=-8;j<=8;j++)room=min(room,clearance(i,d,height(clamp((k+j*.5)/bars)))+.18*abs(j));
  return {...section(i,d,y),y,room};
 });
 return stations;
}
