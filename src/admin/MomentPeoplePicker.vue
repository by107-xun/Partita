<script setup lang="ts">

import { computed,onMounted,onUnmounted,ref,watch } from "vue";
import { AVATAR_PORT,type MomentPeopleView,type MomentPersonLabel,type MomentRegion,type PersonCardView } from "../../shared/protocol";
const props=defineProps<{imageKey:string;people:Pick<PersonCardView,"id"|"label"|"hasFace">[]}>();
const emit=defineEmits<{changed:[personId:number];portrait:[label:MomentPersonLabel]}>();
const view=ref<MomentPeopleView|null>(null),busy=ref(false),note=ref(""),message=ref(""),personId=ref(0);
const region=ref<MomentRegion|null>(null),start=ref<{x:number;y:number}|null>(null);
let revision=0;
const imageUrl=computed(()=>`http://localhost:${AVATAR_PORT}/__moment_image?key=${encodeURIComponent(props.imageKey)}`);
const photoUrl=(id:string)=>`http://localhost:${AVATAR_PORT}/__moment_people_photo?id=${encodeURIComponent(id)}`;
const style=(r:MomentRegion)=>({left:r.x*100+"%",top:r.y*100+"%",width:r.w*100+"%",height:r.h*100+"%"});
const selectedName=computed(()=>props.people.find(p=>p.id===personId.value)?.label ?? "");
const round=(n:number)=>Math.round(n*10000)/10000;
async function load() {
  const key=props.imageKey,token=++revision;busy.value=true;message.value="";view.value=null;region.value=null;personId.value=0;
  try {
    const r=await fetch(`http://localhost:${AVATAR_PORT}/__moment_people?key=${encodeURIComponent(key)}`),j=await r.json();
    if(token!==revision)return;if(!r.ok)throw new Error(j.error || "暂时无法打开图片");view.value=j;
  } catch(e){if(token===revision)message.value=e instanceof Error ? e.message : "连接失败，请重试";}
  finally{if(token===revision)busy.value=false;}
}
function point(e:PointerEvent) {
  const r=(e.currentTarget as HTMLElement).getBoundingClientRect();
  return {x:round(Math.max(0,Math.min(1,(e.clientX-r.left)/r.width))),y:round(Math.max(0,Math.min(1,(e.clientY-r.top)/r.height)))};
}
function down(e:PointerEvent){if(e.button!==0 || busy.value)return;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);start.value=point(e);region.value=null;}
function move(e:PointerEvent){if(!start.value)return;const a=start.value,b=point(e);region.value={x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),w:round(Math.abs(a.x-b.x)),h:round(Math.abs(a.y-b.y))};}
function up(e:PointerEvent){move(e);start.value=null;}
async function edit(body:unknown) {
  const r=await fetch(`http://localhost:${AVATAR_PORT}/__moment_people`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  const j=await r.json();if(!r.ok)throw new Error(j.error || "没保存成功");return j;
}
async function save() {
  if(!personId.value || !region.value)return;busy.value=true;message.value="";
  const token=revision;
  try{const {saved}=await edit({action:"save",imageKey:props.imageKey,imageSha256:view.value?.imageSha256,personId:personId.value,region:region.value,note:note.value});
    emit("changed",saved.personId);if(token!==revision)return;
    if(view.value)view.value.labels=[saved,...view.value.labels.filter(r=>r.id!==saved.id)];
    message.value="已保存本张人工标注；未更换人物照片。";
  }catch(e){if(token===revision)message.value=e instanceof Error ? e.message : "保存失败";}finally{if(token===revision)busy.value=false;}
}
async function remove(label:MomentPersonLabel) {
  busy.value=true;const token=revision;
  try{await edit({action:"remove",id:label.id});emit("changed",label.personId);if(token!==revision)return;if(view.value)view.value.labels=view.value.labels.filter(r=>r.id!==label.id);message.value="已撤回标注；另行设置的人物照片不受影响。";}
  catch(e){if(token===revision)message.value=e instanceof Error ? e.message : "撤回失败";}finally{if(token===revision)busy.value=false;}
}
onMounted(load);watch(()=>props.imageKey,load);onUnmounted(()=>{revision++;});
</script>
<template>
  <section class="moment-picker" aria-label="本张图片人物标注">
    <div class="picker-heading"><b>这张图里有谁</b><span>由你确认，不自动认人</span></div>
    <p v-if="busy && !view" role="status">正在本机找候选区域…</p>
    <template v-if="view">
      <p class="picker-hint">{{ view.detector === "unavailable" ? "本机检测暂不可用，仍可直接框选。" : view.candidates.length ? "点击候选框或拖动重新框选；候选可能漏检或误检。" : "没找到候选区域，仍可手动框选；不代表图中没人。" }}</p>
      <div class="picker-image" @pointerdown="down" @pointermove="move" @pointerup="up" @pointercancel="start=null">
        <img :src="imageUrl" alt="在图片上拖动框选要标注的区域" draggable="false" />
        <button v-for="(box,i) in view.candidates" :key="i" class="candidate-box" :style="style(box)" :aria-label="'选择候选区域 '+(i+1)" @pointerdown.stop @click.stop="region={...box}"><span>{{ i+1 }}</span></button>
        <div v-if="region" class="selected-box" :style="style(region)" aria-hidden="true" />
      </div>
      <div class="picker-controls"><button :disabled="busy" @click="region={x:0,y:0,w:1,h:1}">选择整张图</button>
        <label>人物 <select v-model="personId" :disabled="busy"><option :value="0">请选择，不默认使用发帖人</option><option v-for="p in people" :key="p.id" :value="p.id">{{ p.label }}</option></select></label>
      </div>
      <fieldset v-if="region" class="region-fields"><legend>区域（0 到 1，可键盘微调）</legend><label v-for="k in (['x','y','w','h'] as const)" :key="k">{{ ({x:'左',y:'上',w:'宽',h:'高'})[k] }}<input v-model.number="region[k]" type="number" min="0" max="1" step="0.01" :disabled="busy" /></label></fieldset>
      <label class="picker-note">本张图备注<input v-model="note" maxlength="200" placeholder="例如：左侧穿蓝色外套；仅记录你确认的内容" :disabled="busy" /></label>
      <button :disabled="busy || !personId || !region || region.w<0.02 || region.h<0.02" @click="save">确认是{{ selectedName || '所选人物' }}，保存本张标注</button>
      <ul class="picker-labels"><li v-for="label in view.labels" :key="label.id"><img :src="photoUrl(label.id)" alt="人工确认区域的裁图" loading="lazy" />
        <div><b>{{ label.label }}</b><small>你确认的 · {{ label.note || '未加备注' }}</small><div class="picker-controls"><button :disabled="busy" @click="emit('portrait',label)">设为此人的人物照片</button><button :disabled="busy" @click="remove(label)">撤回标注</button></div></div>
      </li></ul>
    </template>
    <p v-if="message" class="picker-hint" role="status">{{ message }}</p><button v-if="!view && !busy" @click="load">重新打开</button>
  </section>
</template>
<style scoped>
.moment-picker{padding:12px;border:1px solid var(--border,#d8d8d8);border-radius:8px;max-width:540px;margin:8px 0}
.picker-heading,.picker-controls{display:flex;align-items:center;flex-wrap:wrap;gap:8px}.picker-heading{justify-content:space-between}
.picker-heading span,.picker-hint,.picker-labels small{font-size:12px;color:var(--muted,#777)}
.picker-image{position:relative;display:block;max-width:512px;touch-action:none;cursor:crosshair;line-height:0}.picker-image>img{display:block;width:100%;height:auto;user-select:none}
.candidate-box,.selected-box{position:absolute;box-sizing:border-box;background:transparent;border:2px dashed #fff;outline:1px solid #426d91;border-radius:2px}
.candidate-box{padding:0;cursor:pointer}.candidate-box span{position:absolute;top:0;left:0;background:#426d91;color:white;font:12px monospace;padding:3px}.selected-box{border:3px solid #db9a35;outline:1px solid #35271b;pointer-events:none}
.picker-controls{margin:8px 0}.picker-controls select{max-width:100%}.region-fields{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0}.region-fields input{width:65px;display:block}
.picker-note{display:block;margin:8px 0}.picker-note input{display:block;width:100%;box-sizing:border-box}.picker-labels{list-style:none;padding:0}.picker-labels li{display:flex;gap:10px;align-items:start;margin-top:12px}
.picker-labels img{width:64px;height:64px;object-fit:contain;border-radius:4px}.picker-labels small{display:block}button:focus-visible,input:focus-visible,select:focus-visible{outline:2px solid #db9a35;outline-offset:2px}
</style>
