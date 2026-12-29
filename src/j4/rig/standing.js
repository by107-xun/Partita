// The full-length view shares all chest, sleeve and scarf vertices with
// the portrait. Lower panels have independent front, lining and leg depths.
// Part indices: 0 wool, 1 lining, 2 dress, 3/4 stockings, 5 boots, 6/7 cuffs,
// 8/9 belt tabs, 10/11 palms, 12/13 inner cuff lips. Boundaries are measured on the original 1024 x 1536 drawing.
export function standing({grid,mat,scene,smooth}){
 const {sqrt,max,min,sin,PI}=Math;
 function panel(name,index,rows,shape,hem=()=>0){
  const material=mat('garment');material.uniforms.fanIndex.value=index;
  grid(52,98,(u,v)=>{
   const y=rows[0][0]+v*(rows.at(-1)[0]-rows[0][0])+hem(u)*v**5;
   const x=smooth(rows,y)+(smooth(rows,y,2)-smooth(rows,y))*u;
   return [x,y,...shape(x,y,u,v)];
  },material,scene).name=name;
 }
 for(const side of [-1,1]){
  const left=side<0,tag=left?'L':'R';
  const rows=left?[[835,413,492],[968,408,488],[1110,406,483],[1196,415,480],[1240,421,476],[1300,430,474],[1365,432,475]]:
    [[835,532,608],[968,536,615],[1110,541,617],[1196,544,608],[1240,548,603],[1300,551,595],[1365,551,593]];
  panel('Stocking '+tag,left?3:4,rows,(x,y,u)=>{
   const z=22*max(0,1-Math.abs(y-1000)/325)+24*sin(PI*u)**.55;
   // Continue unobstructed stocking colour behind the coat opening.
   const l=left?449-.145*(y-940):540+.047*(y-1160);
   const r=left?482+.032*(1160-y):564+.169*(y-940);
   const safe=min(r-6,max(x,l+6));
   return [z,y>1196?x:safe,y];
  });
  panel('Boot '+tag,5,left?[[1305,427,482],[1317,419,487],[1346,414,497],[1385,428,488],[1450,422,495],[1500,418,506],[1520,418,506]]:
    [[1305,543,600],[1317,538,607],[1346,529,611],[1385,540,602],[1450,531,605],[1500,521,608],[1520,521,608]],
    (x,y,u)=>[43+21*sin(PI*u),x,y]);
  const rowsCoat=left?[[626,397,496],[680,379,490],[765,363,476],[850,347,463],[942,326,448],[1050,301,432],[1150,275,418],[1160,274,417],[1175,291,415],[1182,305,413],[1192,304,412],[1228,305,408]]:
   [[626,528,622],[680,531,643],[765,540,665],[850,551,685],[942,565,699],[1050,583,727],[1150,600,749],[1160,602,750],[1175,605,732],[1193,608,709],[1228,614,682]];
  panel('Overcoat '+tag,0,rowsCoat,(x,y,u,v)=>{
   const w=(left?u:1-u),turn=sqrt(max(0,1-(1-w)**2));
   const z=-6+turn*(89+v*16)-max(0,679-y)*.36;
   return [z,x,y];
  },u=>left?-33*(1-u)**1.35:-33*u**1.35);
  panel('Belt '+tag,left?8:9,left?[[566,421,424],[585,410,420],[617,394,416],[760,349,375],[880,305,335],[988,277,306],[1009,301,302]]:
   [[566,598,603],[587,605,616],[617,613,631],[760,655,680],[880,690,718],[988,720,747],[1009,722,723]],
   (x,y,u)=>[-33+12*sin(PI*u),left?288.+u*24.:711.+u*24.,945.+3*sin(y*.074)]);
 }
 panel('Lining',1,[[705,378,649],[902,345,686],[1158,306,716]],(x,y)=>[-98,x,y],u=>8*sin(PI*u));
 panel('Pleated dress',2,[[636,486,544],[740,478,548],[941,447,566]],(x,y,u)=>{
  const w=(y-640)/301;
  return [40+18*sin(PI*u)+w*(20+4*cosineFold(x)),x,y];
 },u=>3*sin(PI*u));
 function cosineFold(x){return Math.cos((x-510)*.24)}
}
