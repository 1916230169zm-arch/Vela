import {probeKeyCodes,eventKey} from './native-probe-keys.mjs';
import {isWorld} from './native-scene-navigation.mjs';
import {measureLighting} from './native-lighting.mjs';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const stamp=t=>Math.floor(t/60)+':'+String(Math.floor(t%60)).padStart(2,'0');

// A clock must advance on its own, report elapsed time and accept seeks.
// Do not interpret ordinary camera, volume or simulation sliders as clocks.
export async function findPlayback(ctx){
  if(!ctx?.renderer||!ctx.drawCandidates)return;
  const labels=[...document.querySelectorAll('output,time,label,span')].filter(e=>!e.children.length);
  const reportsTime=s=>s.getAttribute('aria-valuetext')?.includes(stamp(+s.value))||
    labels.some(l=>l.textContent.trim()===stamp(+s.value));
  const controls=[...document.querySelectorAll('input[type=range]')].filter(s=>
    !s.disabled&&+s.min===0&&+s.max>=3&&+s.max<=600&&+s.step<=1&&
    reportsTime(s)&&s.getClientRects().length);
  if(controls.length!==1)return;
  const slider=controls[0],start=+slider.value,t=performance.now();
  await sleep(360);
  const speed=(+slider.value-start)*1000/(performance.now()-t);
  if(speed<.65||speed>1.4||!reportsTime(slider))return;
  return {slider,duration:+slider.max};
}

export async function recordPlayback(player,writer,scene,camera){
  const {options}=writer,ctx=options.context,{slider,duration}=player;
  const input=el=>options.controlKeys.get(el)||'';
  if(!input(slider))return;
  const parent=ctx.renderer.domElement.parentElement;
  const overlay=[...parent.querySelectorAll('canvas')].find(c=>c!==ctx.renderer.domElement&&c.getContext('2d')&&input(c));
  const pen=overlay?.getContext('2d'),fill=pen?.fillText;
  const start=+slider.value,keys=await probeKeyCodes(window);
  const renderer=ctx.renderer,draw=renderer.render;
  const worlds=[],shots=[],cues=[],chapters=[],tracks=new Map(),controls=[];
  const buttons=[...document.querySelectorAll('button,[role=button]')].filter(el=>input(el));
  const attrs=el=>[el.getAttribute('aria-label'),el.title].filter(Boolean).join(' ');
  const toggle=buttons.find(el=>/暂停|pause/i.test(attrs(el)));
  const fullscreen=buttons.find(el=>/全屏|full.?screen/i.test(attrs(el)));
  const textNodes=[...document.querySelectorAll('span,output,time,label')].filter(el=>input(el)&&!el.children.length);
  const clock=textNodes.find(el=>el.textContent.trim()===stamp(start));
  let label,menu,panel,prior='',current,lines=[];
  const seek=t=>{
    current=null;lines=[];slider.value=t;
    slider.dispatchEvent(new Event('input',{bubbles:true}));
    return current;
  };
  const seen=new Set(),uniforms=new Map(),buffers=new Map(),environments=new Map(),ranges=new Map();
  // A trail, ring or progressive mesh may have an empty draw range at the
  // first render. Preserve the full source index buffer for later seeks.
  function sampleRange(o,id,time){
    const g=o.geometry;
    if(!(o.isMesh||o.isLine||o.isPoints)||!g?.attributes?.position||o.isInstancedMesh||
       o.isSkinnedMesh||o.isLineLoop||g.isInstancedBufferGeometry||Array.isArray(o.material))return;
    const max=g.index?.count??g.attributes.position.count;
    const start=Math.min(max,Math.max(0,Math.floor(g.drawRange?.start||0)));
    let count=Math.max(0,Math.min(max-start,Math.floor(g.drawRange?.count??Infinity)));
    const width=o.isMesh?3:o.isLineSegments?2:1;
    count-=count%width;
    if(o.isLine&&count<2)count=0;
    let r=ranges.get(o);
    if(!r){r={node:id,geometry:g,max,times:[],starts:[],counts:[]};ranges.set(o,r);}
    if(r.geometry!==g||r.max!==max){r.changed=true;return;}
    if(start===r.starts.at(-1)&&count===r.counts.at(-1))return;
    r.times.push(time);r.starts.push(start);r.counts.push(count);
  }
  let budget=48*1024*1024;
  // Capture small, changing vertex buffers in object space. Copy immediately
  // because the renderer overwrites the same typed arrays on every seek.
  function sampleBuffers(o,id,time){
    if(!o.isMesh||o.isSkinnedMesh||o.isInstancedMesh||!o.visible||!o.geometry?.attributes?.position)return;
    const attrs=o.geometry.attributes;
    for(const [name,a] of Object.entries(attrs)){
      if(name!=='position'&&!o.material?.isShaderMaterial)continue;
      if(a.usage!==35048&&a.usage!==35040||a.count>4096||a.itemSize!==3||a.normalized||!(a.array instanceof Float32Array)||a.isInterleavedBufferAttribute)continue;
      const key=id+'/'+name;
      let b=buffers.get(key);
      if(!b){b={node:id,name,count:a.count,times:[],parts:[]};buffers.set(key,b);}
      if(a.version===b.version||a.count!==b.count||b.stopped)continue;
      b.version=a.version;
      const last=b.parts.at(-1);
      if(last&&last.every((v,i)=>v===a.array[i]))continue;
      if(budget<a.array.byteLength){b.stopped=true;writer.warn('时间轴顶点动画超过 48 MiB，后续帧保留最后一次采样。');continue;}
      budget-=a.array.byteLength;
      b.times.push(time);b.parts.push(a.array.slice());
    }
  }
  const vec=v=>v.toArray().map(x=>Math.round(x*1e5)/1e5);
  let lastWorld,prev;
  try{
    slider.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));
    if(pen)pen.fillText=function(text,...args){lines.push(String(text));return fill.call(this,text,...args);};
    // During synchronous seeks the source still evaluates its animation
    // functions. Only skip GPU submissions, including full-screen passes.
    renderer.render=function(s,c){
      if(s?.isScene&&c?.isCamera&&isWorld({scene:s,camera:c})){current={scene:s,camera:c};}
    };
    const first=seek(0),other=seek(duration*.4);
    if(!first||!other||+slider.value<duration*.39)return;
    if(toggle)controls.push(input(toggle));
    if(input(parent))controls.push(input(parent));
    for(const button of buttons){
      const target=document.getElementById(button.getAttribute('aria-controls'));
      const children=target&&[...target.querySelectorAll('button')].filter(el=>input(el)&&/\d+:\d\d/.test(el.textContent));
      if(!children||children.length<2||children.length>64)continue;
      const title=[...button.querySelectorAll('span,label')].find(el=>input(el)&&el.textContent.trim());
      for(const el of children){
        seek(duration*.37);
        el.click();
        if(current&&+slider.value!==+((duration*.37).toFixed(2)))chapters.push({id:input(el),time:+slider.value,title:title?.textContent.trim()||''});
      }
      if(chapters.length>=2){menu=input(button);panel=input(target);label=input(title);break;}
      chapters.length=0;
    }
    const shortcuts=[];
    for(const code of keys){
      const key=eventKey(code);
      seek(duration*.5);
      const name=toggle&&attrs(toggle),open=panel&&document.getElementById(panel)?.hidden,t=+slider.value;
      const send=()=>{
        for(const type of ['keydown','keyup'])document.dispatchEvent(new KeyboardEvent(type,{key,code,bubbles:true,cancelable:true}));
      };
      send();
      if(+slider.value===duration&&t!==duration)shortcuts.push({code,action:'last'});
      else if(toggle&&attrs(toggle)!==name){shortcuts.push({code,action:'toggle'});send();}
      else if(panel&&open!==document.getElementById(panel)?.hidden){shortcuts.push({code,action:'menu'});send();}
      else if(+slider.value!==t)shortcuts.push({code,action:+slider.value===0?'first':+slider.value===duration?'last':'skip',delta:+slider.value-t});
    }
    const dt=Math.max(.1,duration/2300);
    function sampleMaterial(id,time,key,value){
      const k=id+'/@'+key;
      let t=uniforms.get(k);
      if(!t){t={node:id,[key]:true,times:[],values:[]};uniforms.set(k,t);}
      if(t.values.at(-1)===value)return;
      if(t.values.length&&time-t.times.at(-1)>dt*1.5){
        t.times.push(time-dt);t.values.push(t.values.at(-1));
      }
      t.times.push(time);t.values.push(value);
    }
    for(let index=0;index<=Math.ceil(duration/dt);index++){
      const time=Math.min(duration,Math.round(index*dt*1000)/1000);
      let shot=seek(time);
      if(!shot)throw Error('进度条未触发三维渲染');
      const {scene:s,camera:eye}=shot;
      if(!seen.has(s)){
        await writer.progress('正在导入时间轴第 '+(seen.size+1)+' 组三维模型');
        if(!writer.objects.has(s))await writer.hierarchy(s,null,ctx);
        if(s.environment?.isTexture){
          const intercept=renderer.render;
          try{renderer.render=draw;environments.set(s,measureLighting(writer,s,true).environment);}
          finally{renderer.render=intercept;}
        }
        seen.add(s);worlds.push(writer.objects.get(s));
      }
      const world=writer.objects.get(s);
      eye.updateWorldMatrix(true,false);
      const pos=eye.getWorldPosition(new writer.T.Vector3()),q=eye.getWorldQuaternion(new writer.T.Quaternion());
      const cut=s!==lastWorld||prev&&Math.abs(q.dot(prev.q))<.96||prev&&pos.distanceTo(prev.pos)>Math.max(1,pos.length()*.2);
      const fog=s.fog,sky=new writer.T.Color(0,0,0),ground=new writer.T.Color(0,0,0);
      s.traverseVisible(o=>{
        if(!o.isHemisphereLight&&!o.isAmbientLight)return;
        const power=o.intensity/Math.PI;
        sky.add(o.color.clone().multiplyScalar(power));
        ground.add((o.groundColor||o.color).clone().multiplyScalar(power));
      });
      const env=environments.get(s),equator=sky.clone().lerp(ground,.5);
      if(env){
        for(const [c,values] of [[sky,env.sky],[ground,env.ground],[equator,env.equator]])c.add(new writer.T.Color().fromArray(values));
      }
      shots.push({time,world,p:vec(pos),q:vec(q),fov:eye.getEffectiveFOV?.()||eye.fov,near:eye.near,far:eye.far,
        fog:fog?[...vec(fog.color),fog.density||0,fog.near||0,fog.far||0]:[],
        ambient:[...vec(sky),...vec(ground),...vec(equator)],bg:s.background?.isColor?vec(s.background):[],cut:!!cut});
      lastWorld=s;prev={pos,q};
      // Lazy children can replace one another under an existing group.
      // Key by Object3D identity so similar objects remain independently editable.
      const active=new Set();
      s.traverse(o=>{
        if(o===s||o.isCamera||o.isLight)return;
        if(!writer.objects.has(o)&&writer.objects.has(o.parent)&&writer.nodes.length<30000)writer.record(o,writer.objects.get(o.parent),camera);
        const id=writer.objects.get(o);if(!id)return;
        sampleRange(o,id,time);
        sampleBuffers(o,id,time);
        if(o.material?.isMaterial&&!o.isInstancedMesh){
          sampleMaterial(id,time,'visibility',o.material.visible===false?0:1);
          if(o.material.transparent&&!o.material.isShaderMaterial&&Number.isFinite(o.material.opacity))
            sampleMaterial(id,time,'opacity',o.material.opacity);
        }
        if(o.material?.isShaderMaterial&&!o.material.depthWrite){
          for(const [key,u] of Object.entries(o.material.uniforms||{})){
            if(!Number.isFinite(u?.value))continue;
            const k=id+'/'+key;
            if(!uniforms.has(k))uniforms.set(k,{node:id,key,times:[],values:[]});
            const t=uniforms.get(k);t.times.push(time);t.values.push(u.value);
          }
        }
        active.add(id);
        let tr=tracks.get(o);
        const value=[...vec(o.position),...vec(o.quaternion),...vec(o.scale),o.visible?1:0];
        if(!tr){
          tr={world,node:id,keys:[],prev:null};
          tracks.set(o,tr);
        }
        if(!tr.prev||value.some((x,i)=>x!==tr.prev[i])){
          if(tr.prev&&time-tr.last>dt*1.5)tr.keys.push({time:Math.max(tr.last,time-dt),v:tr.prev});
          tr.keys.push({time,v:value});tr.prev=value;tr.last=time;
        }
      });
      for(const tr of tracks.values())if(tr.world===world&&!active.has(tr.node)&&tr.prev[10]){
        const v=tr.prev.slice();v[10]=0;tr.keys.push({time,v});tr.prev=v;tr.last=time;
      }
      const signature=lines.join('|');
      if(overlay&&signature!==prior&&cues.length<120){
        prior=signature;
        const latest={time,caption:signature,texture:null};
        cues.push(latest);
      }
      if(index%60===0){await sleep(0);await writer.bin.flush();}
    }
    // Export only the transparent Canvas2D layer, never the WebGL image.
    // Store one caption asset per cue, sampled away from the fade boundary.
    for(let i=0;i<cues.length;i++){
      const cue=cues[i];seek((cue.time+(cues[i+1]?.time??duration))*.5);
      const img=document.createElement('canvas');img.width=overlay.width;img.height=overlay.height;
      img.getContext('2d').drawImage(overlay,0,0);
      const file='textures/ui-cue-'+i+'.png';
      const blob=await new Promise(resolve=>img.toBlob(resolve,'image/png'));
      if(blob){await options.write(file,blob);cue.texture=file;}
    }
    const animated=[];
    for(const tr of tracks.values()){
      const node=writer.nodes[+tr.node.slice(1)],v=tr.keys[0].v;
      const first=shots.find(f=>f.world===tr.world);
      const late=tr.keys[0].time>first.time+.01;
      if(tr.keys.length===1&&!late){
        node.visible=!!v[10];
        node.matrix=new writer.T.Matrix4().compose(new writer.T.Vector3(...v.slice(0,3)),new writer.T.Quaternion(...v.slice(3,7)),new writer.T.Vector3(...v.slice(7,10))).toArray();
        continue;
      }
      animated.push({node:tr.node,world:tr.world,keys:tr.keys});
    }
    for(const root of worlds)writer.nodes[+root.slice(1)].visible=root===shots[0].world;
    writer.warn('检测到可定位的时间轴。已采样场景切换、相机与模型运动，附加画布按字幕变化保存，部分逐帧顶点和材质效果会有差异。');
    const deformation=[];
    for(const b of buffers.values())if(b.parts.length>1){
      const offset=writer.bin.size;
      for(const part of b.parts)writer.bin.array(part);
      deformation.push({node:b.node,name:b.name,times:b.times,offset,count:b.count*3*b.parts.length});
    }
    const draws=[];
    for(const [o,r] of ranges){
      if(r.changed||o.geometry!==r.geometry)continue;
      const node=writer.nodes[+r.node.slice(1)];
      const before=writer.geometries[+node.geometry?.slice(1)];
      if(r.times.length===1&&(!before&&!r.counts[0]||before?.index.count===r.counts[0]))continue;
      const full=writer.geometry(o,true);
      if(!full||full.position.count!==r.geometry.attributes.position.count*3)continue;
      if(!before){
        node.kind='mesh';node.materials=[writer.material(o.material,o)];writer.drawables++;
      }
      if(full.topology==='triangles')writer.triangles+=(full.index.count-(before?.index.count||0))/3;
      node.geometry=full.id;
      draws.push({node:r.node,times:r.times,starts:r.starts,counts:r.counts});
    }
    return {duration,worlds,shots,deformation,draws,tracks:animated,uniforms:[...uniforms.values()].filter(t=>t.values.some(v=>v!==t.values[0])),cues,chapters,controls,menu,panel,label,shortcuts,
      slider:input(slider),clock:input(clock),overlay:input(overlay),fullscreen:input(fullscreen),toggle:input(toggle)};
  }finally{
    renderer.render=draw;if(pen)pen.fillText=fill;
    slider.value=start;slider.dispatchEvent(new Event('input',{bubbles:true}));
    window.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));
  }
}
