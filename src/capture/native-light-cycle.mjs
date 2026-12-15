import {domPath,closeControlProbe,preserveProbeStorage} from './native-control-effects.mjs';
import {emissionOf} from './native-uniform-effects.mjs';
import {pixelImage} from './native-interactions.mjs';
const wait=ms=>new Promise(r=>setTimeout(r,ms));
// An arbitrary projector can also be a shadow or refraction map. Require a
// color target with an observed reflected camera, or a matching pinhole from
// its projection matrix. Only accept a single unambiguous planar surface.
export function cycleReflection(writer,obj){
  const {compiledUniforms,camera,offscreenViews}=writer.options.context||{};
  if(!camera||!obj?.isMesh||obj.isInstancedMesh||obj.isSkinnedMesh||
     !obj.material?.isMeshStandardMaterial||obj.material.transparent)return;
  const inputs=Object.values(compiledUniforms?.get(obj.material)||{}).map(v=>v?.value);
  const textures=inputs.filter(t=>t?.isRenderTargetTexture&&!t.isDepthTexture&&!t.isCubeTexture);
  const matrices=inputs.filter(v=>v?.isMatrix4&&v.determinant());
  if(textures.length!==1||!matrices.length||!(textures[0].image?.width>0))return;
  const g=obj.geometry,T=writer.T;
  if(!g.boundingBox)g.computeBoundingBox();
  const box=g.boundingBox,size=box.getSize(new T.Vector3()).toArray();
  const axis=size.indexOf(Math.min(...size)),epsilon=Math.max(...size)*1e-5;
  if(axis<0||size[axis]>epsilon||size.filter(n=>n>epsilon).length!==2)return;
  const center=box.getCenter(new T.Vector3()),local=new T.Vector3().setComponent(axis,1);
  const normal=local.clone().applyNormalMatrix(new T.Matrix3().getNormalMatrix(obj.matrixWorld));
  const point=center.clone().applyMatrix4(obj.matrixWorld),eye=camera.getWorldPosition(new T.Vector3());
  const reflected=eye.clone().addScaledVector(normal,-2*normal.dot(eye.clone().sub(point)));
  const tolerance=1e-4*Math.max(1,eye.distanceTo(point));
  if(reflected.distanceTo(eye)<tolerance)return;
  const pass=offscreenViews?.get(textures[0]);
  if(pass?.world){
    if(pass.camera===camera||new T.Vector3().setFromMatrixPosition(pass.world).distanceTo(reflected)>tolerance)return;
  }else if(!camera.isPerspectiveCamera||!matrices.some(matrix=>{
    const p=new T.Vector4(0,0,1,0).applyMatrix4(matrix.clone().invert());
    if(Math.abs(p.w)<1e-8)return false;
    const q=new T.Vector3(p.x,p.y,p.z).divideScalar(p.w);
    return q.distanceTo(reflected)<=tolerance||q.applyMatrix4(obj.matrixWorld).distanceTo(reflected)<=tolerance;
  }))return;
  return {plane:[local.x,local.y,-local.z,-local.dot(center)],width:textures[0].image.width};
}
function minutes(text){
  const m=/^([01]?\d|2[0-3]):([0-5]\d)$/.exec(text.trim());
  return m?Number(m[1])*60+Number(m[2]):NaN;
}
// Require a readable clock, a changing directional light and a control
// proven to stop and resume both. Sample one complete authored day in a
// separate simulation; discard slow clocks and non-cyclic changes.
export async function lightCycle(writer,scene,rows,states,match){
  if(!scene.children.some(o=>o.isDirectionalLight)||writer.options.context?.activatedControl)return;
  const clocks=[...rows].filter(([e,r])=>r.kind==='label'&&e.isConnected&&Number.isFinite(minutes(e.textContent)));
  const candidates=[...rows].filter(([e,r])=>e.isConnected&&e.localName==='button'&&e.getAttribute('aria-pressed')==='true'&&states.some(s=>s.control===r.id));
  if(clocks.length!==1||!candidates.length)return;
  const frame=document.createElement('iframe'),restore=preserveProbeStorage();
  frame.name='three-native-motion-probe';
  frame.setAttribute('sandbox','allow-scripts allow-same-origin');
  frame.style.cssText='position:fixed;inset:0;border:0;z-index:-2147483647;pointer-events:none;width:'+innerWidth+'px;height:'+innerHeight+'px';
  frame.src=location.href;
  try{
    document.body.append(frame);
    const win=frame.contentWindow;
    let app;
    for(let i=0;i<45&&!app;i++){
      await wait(80);win.__threeUnityStep?.(0);
      app=win.__threeUnityScenes?.find(c=>c.renderer&&c.scene?.type===scene.type&&c.scene.children.length===scene.children.length);
    }
    if(!app||!win.__threeUnityStep)return;
    for(const item of win.__threeUnityScenes||[])if(item.renderer)item.renderer.render=()=>{};
    const label=win.document.querySelector(domPath(clocks[0][0]));
    if(!label)return;
    const objects=match(app),lights=objects.filter(([o])=>o.isLight);
    const channels=[],extras=[];
    const changedMaterials=new Set(states.flatMap(s=>(s.uniforms||[]).filter(u=>u.property==='_Roughness'||u.property==='_Metallic').map(u=>u.node+'/'+u.property)));
    for(const [obj,node,params] of objects){
      if(extras.length<512&&obj.material?.isMeshStandardMaterial){
        const base=writer.nodes[+node.slice(1)]?.materials?.[0];
        if(!writer.materials[+base?.slice(1)]?.bakedSurface||writer.relightable?.has(base)){
          if(emissionOf(obj))extras.push({node,property:'_Emission',rgb:()=>emissionOf(obj),values:[]});
          for(const [key,property] of [['roughness','_Roughness'],['metalness','_Metallic']]){
            if(changedMaterials.has(node+'/'+property))
              extras.push({node,property,input:{get value(){return obj.material?.[key];}},values:[]});
          }
        }
      }
      for(const p of params||[]){
        const input=obj.material?.uniforms?.[p.label];
        if(p.size===1&&Number.isFinite(input?.value)&&channels.length<128)
          channels.push({node,property:p.property,input,values:[]});
      }
    }
    channels.push(...extras);
    if(!lights.length||lights.length>32)return;
    const read=()=>lights.map(([o])=>{
      const dir=o.target?.getWorldPosition(o.position.clone()).sub(o.getWorldPosition(o.position.clone())).normalize();
      return [...o.color.toArray(),o.intensity,...(o.groundColor?.toArray()||[0,0,0]),...(dir?.toArray()||[0,0,0]),...o.position.toArray()];
    });
    const changed=(a,b)=>a.some((row,i)=>lights[i][0].isDirectionalLight&&row.some((x,j)=>Math.abs(x-b[i][j])>.0001));
    let t=0;
    const step=(n=1)=>{while(n--)if(!win.__threeUnityStep(t+=100))throw Error('源动画回调已停止');};
    const clk=()=>minutes(label.textContent);
    const initial=clk(),begin=read(),frames=[begin];
    if(!Number.isFinite(initial))return;
    const fog=[],background=[],icons=new Map(),markers=[];
    // Track nearby status labels and SVG symbols that change with the clock.
    // Capture changes as discrete keyframes, not one string per rendered frame.
    const badges=[];
    for(const [origin,row] of rows){
      if(origin===clocks[0][0]||origin.parentElement!==clocks[0][0].parentElement||badges.length>=16)continue;
      const copy=win.document.querySelector(domPath(origin));if(!copy)continue;
      if(row.kind==='label'&&!copy.childElementCount)badges.push({target:row.key,copy});
      if(origin.localName==='svg'&&copy.querySelectorAll('use').length===1)
        badges.push({target:row.key,copy,use:copy.querySelector('use')});
    }
    const mark=(list,index)=>{
      for(const b of badges){
        const value=b.use?b.use.getAttribute('href'):b.copy.textContent.trim();
        if(!value||value.length>120||b.use&&!value.startsWith('#')||list.length>=128)continue;
        if(index&&b.old===value)continue;
        b.old=value;
        const key=b.target+'/'+value;
        if(b.use&&!icons.has(key)&&icons.size<24)icons.set(key,{...b,value});
        list.push({target:b.target,text:b.use?'':value,icon:b.use?key:'',tick:index});
      }
    };
    const sample=()=>{
      mark(markers,frames.length-1);
      for(const c of channels)if(c.rgb)c.values.push(...(c.rgb()||[NaN,NaN,NaN]));else c.values.push(c.input.value);
      if(app.scene.fog?.color?.isColor)fog.push(...app.scene.fog.color.toArray());
      if(app.scene.background?.isColor)background.push(...app.scene.background.toArray());
    };
    sample();
    for(let i=1;i<=20;i++){step(5);frames.push(read());sample();}
    const span=(clk()-initial+1440)%1440;
    if(span<20||span>320||!changed(begin,frames.at(-1)))return;
    const start=performance.now();
    let period=0,prev=clk();
    for(let j=21;j<=Math.min(1440,Math.ceil(3200*10/span));j++){
      step(5);const now=clk();frames.push(read());sample();
      if(!Number.isFinite(now)||(now-prev+1440)%1440>30)return;
      if((prev-initial+1440)%1440>1400&&(now-initial+1440)%1440<24){period=t/1000;break;}
      prev=now;
      if(j%40===0){if(performance.now()-start>9500)return;await wait(0);}
    }
    // Local spot/point lights can ride vehicles whose path has a different
    // period. Compare their emission only, and leave their pose to animation.
    if(!period||!frames.at(-1).every((v,i)=>v.slice(0,lights[i][0].isDirectionalLight?13:7)
      .every((x,j)=>Math.abs(x-begin[i][j])<.04*(1+Math.abs(x)))))return;
    let found;
    for(const [origin,r] of candidates.slice(0,4)){
      const b=win.document.querySelector(domPath(origin));if(!b)continue;
      b.click();step(5);const stopped=clk(),still=read();step(15);
      const paused=stopped===clk()&&!changed(still,read());
      b.click();step(18);
      if(paused&&clk()!==stopped&&changed(still,read())){found=r;break;}
    }
    if(!found)return;
    const tracks=[];
    for(const [i,[o,node]] of lights.entries()){
      const staticLight=frames.every(f=>f[i].every((v,j)=>Math.abs(v-begin[i][j])<1e-6));
      if(staticLight&&!o.isAmbientLight&&!o.isHemisphereLight)continue;
      tracks.push({node,type:o.type,decay:o.decay||0,range:o.distance||0,shadow:writer.nodes[+node.slice(1)]?.light?.shadow,
        values:frames.flatMap(f=>f[i].map(x=>Math.round(x*1e6)/1e6))});
    }
    for(const s of states)if(s.control===found.id)s.changes=s.changes.filter(c=>c.target!==clocks[0][1].key);
    const cyclic=(v,n)=>v.length===frames.length*n&&v.every(Number.isFinite)&&
      v.slice(0,n).every((x,i)=>Math.abs(x-v[v.length-n+i])<.0001)&&
      v.some((x,i)=>Math.abs(x-v[i%n])>.001)&&
      v.every((x,i)=>i<n||Math.abs(x-v[i-n])<.1*(1+Math.abs(x)));
    const uniforms=channels.filter(c=>cyclic(c.values,c.rgb?3:1))
      .map(({node,property,values})=>({node,property,values}));
    const cycle={label:clocks[0][1].key,control:found.id,start:initial,duration:period,tracks,uniforms,markers,
      fog:cyclic(fog,3)?fog:undefined,background:cyclic(background,3)?background:undefined};
    // A verified two-state lighting switch can change the entire daily curve.
    // Wait for settling, then run an independent closed period. Align the
    // offset to the original clock instead of freezing lights at click time.
    const toggle=[...rows].find(([e,r])=>e.localName==='button'&&e.getAttribute('aria-pressed')==='false'&&
      states.some(s=>s.control===r.id&&s.press===1&&s.lights?.length)&&
      states.some(s=>s.control===r.id&&s.press===2&&s.restoreLighting));
    if(toggle)try{
      const button=win.document.querySelector(domPath(toggle[0]));
      button.click();step(50+(5-(t/100)%5)%5);
      if(button.getAttribute('aria-pressed')==='true'){
        const alt={control:toggle[1].id,markers:[],offset:Math.round(((clk()-initial+1440)%1440)*(frames.length-1)/1440),fog:[],background:[]};
        const sk=performance.now(),lightFrames=[];
        const action=states.find(s=>s.control===alt.control&&s.press===1);
        const selected=uniforms.concat(action.uniforms||[]);
        const active=channels.filter(c=>selected.some(u=>u.node===c.node&&u.property===c.property));
        const altCurves=active.map(c=>({node:c.node,property:c.property,values:[]}));
        const before=clk();
        for(let i=0;i<frames.length;i++){
          if(i)step(5);
          if(i%40===0){if(performance.now()-sk>9500)break;await wait(0);}
          lightFrames.push(read());mark(alt.markers,i);
          if(cycle.fog)alt.fog.push(...app.scene.fog.color.toArray());
          if(cycle.background)alt.background.push(...app.scene.background.toArray());
          for(const [j,c] of active.entries()){
            const v=altCurves[j].values;
            if(c.rgb)v.push(...c.rgb());else v.push(c.input.value);
          }
        }
        const closed=lightFrames.length===frames.length&&Math.abs(((clk()-before+2160)%1440)-720)<=5&&
          changed(lightFrames[0],lightFrames[Math.floor(frames.length/2)])&&
          lightFrames.at(-1).every((v,i)=>v.slice(0,7).every((x,j)=>Math.abs(x-lightFrames[0][i][j])<.04*(1+Math.abs(x))));
        if(closed){
          alt.tracks=tracks.map(track=>{
            const i=lights.findIndex(([,id])=>id===track.node);
            return {node:track.node,values:lightFrames.flatMap(f=>f[i].map(x=>Math.round(x*1e6)/1e6))};
          });
          alt.uniforms=altCurves.filter(c=>c.values.every(Number.isFinite)&&
            Math.abs(c.values[0]-c.values[c.values.length-(c.property==='_Emission'?3:1)])<.01);
          // Some material hooks activate a projected render-target only after
          // a control lowers the surface roughness. Require both the shader
          // evidence and a single flat, opaque source mesh.
          for(const u of alt.uniforms){
            if(u.property!=='_Roughness')continue;
            const obj=[...writer.objects].find(([,node])=>u.node===node)?.[0];
            const reflection=cycleReflection(writer,obj);
            if(!reflection)continue;
            u.plane=reflection.plane;
            u.scale=reflection.width/innerWidth;
            break;
          }
          cycle.alternate=alt;
        }
      }
    }catch(e){writer.warn('附加灯光状态未能采样，保留控件光照。'+e.message);}
    let serial=0;
    for(const [key,item] of icons){
      const name={key:'daylight-'+(++serial)};
      try{
        item.use.setAttribute('href',item.value);
        await pixelImage(item.copy,name,item.copy.getBoundingClientRect(),win.document,writer.options.write);
      }catch{}
      for(const m of markers.concat(cycle.alternate?.markers||[]))if(m.icon===key)m.icon=name.image||'';
    }
    const changing=new Set(markers.filter(m=>m.tick).map(m=>m.target));
    for(const m of cycle.alternate?.markers||[])if(!markers.some(k=>!k.tick&&k.target===m.target&&k.icon===m.icon&&k.text===m.text))changing.add(m.target);
    for(const list of [markers,cycle.alternate?.markers||[]]){
      for(const m of list)m.phase=m.tick/(frames.length-1);
      for(let i=list.length-1;i>=0;i--)if(!changing.has(list[i].target))list.splice(i,1);
    }
    return cycle;
  }finally{closeControlProbe(frame);restore();}
}
