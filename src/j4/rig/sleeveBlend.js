import * as T from 'three';

// Both passes use the same camera, expression, hair and body pose. Only
// the selected sleeve changes. Blend premultiplied pixels once, without
// exposing two different positions of the eyes, hair or coat.
export function makeSleeveBlend(renderer,scene){
 const make=()=>new T.WebGLRenderTarget(1,1,{samples:4});
 const low=make(),high=make(),quad=new T.Scene();
 const uniforms={low:{value:low.texture},high:{value:high.texture},
  phase:{value:0},center:{value:0},span:{value:0},cuff:{value:0},ear:{value:0}};
 const mat=new T.ShaderMaterial({uniforms,depthTest:false,depthWrite:false,
  vertexShader:`varying vec2 st;void main(){st=uv;gl_Position=vec4(position.xy,0.,1.);}`,
  fragmentShader:`
   varying vec2 st;
   uniform sampler2D low,high;
   uniform float phase,center,span,cuff,ear;
   void main(){
    vec4 a=texture2D(low,st),b=texture2D(high,st);
    // Retire the low wrist first. The shoulder and elbow have a longer,
    // softer overlap. Leave time for the upper fingers to resolve last.
    float y=(st.y-.5)*span+center;
    float order=smoothstep(-558.,mix(-171.,-295.,cuff),y);
    // Do not fade out the low elbow before the folded sleeve covers
    // the joint. Only the fingertips get the full time offset.
    float at=mix(.456,.516,order);
    float joint=1.-smoothstep(42.,175.,abs(y+344.));
    // The distal drawings are far apart. Keep one readable until
    // the other arrives, then trade them during the blink.
    // The ear pose spans the largest distance. Exchange the two hands
    // together at the blink, but let the elbow settle over a longer interval.
    at=mix(at,mix(.477,.501,order),ear);
    float elbow=1.-smoothstep(32.,137.,abs(y+297.));
    float width=mix(.117+.308*joint,.073+.272*elbow,ear);
    at=mix(at,.48,joint*.57);
    float mixAmount=smoothstep(max(.0,at-width),min(1.,at+width),phase);
    gl_FragColor=mix(a,b,mixAmount);
   }`});
 const screen=new T.Mesh(new T.PlaneGeometry(2,2),mat);
 screen.frustumCulled=false;quad.add(screen);
 const draw=(cam,t,slot,show)=>{
  if(t<=0||t>=1){show(t>=1);renderer.render(scene,cam);return}
  const {width,height}=renderer.domElement;
  try{
   for(const target of [low,high]){
    target.setSize(width,height);
    renderer.setRenderTarget(target);show(target===high);renderer.render(scene,cam);
   }
  }finally{renderer.setRenderTarget(null)}
  uniforms.phase.value=t;uniforms.cuff.value=+(slot===24);uniforms.ear.value=+(slot===23);
  uniforms.center.value=cam.position.y+(cam.top+cam.bottom)*.5;
  uniforms.span.value=(cam.top-cam.bottom)/cam.zoom;
  renderer.render(quad,cam);
 };
 draw.dispose=()=>{low.dispose();high.dispose();screen.geometry.dispose();mat.dispose()};
 return draw;
}
