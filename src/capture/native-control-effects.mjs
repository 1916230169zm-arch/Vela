import { traceRandomClick, randomEffects } from './native-random-controls.mjs';
import {readClipPlanes,bindClipPlanes} from './native-clip-planes.mjs';
import {sampleUniforms,observeUniforms,completeOptions} from './native-uniform-effects.mjs';
import {orbitState,probeModeInput} from './native-mode-input.mjs';
import {DynamicPanels} from './native-dynamic-panels.mjs';
import {watchFramePreview} from './native-frame-preview.mjs';
// Probe local controls in an independent copy of the source page. Only changed,
// observable Unity-representable properties become bindings in the exported scene.
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function domPath(el){
  if(el.id)return '#'+CSS.escape(el.id);
  const parts=[];
  for(;el&&el!==el.ownerDocument.body;el=el.parentElement)
    parts.unshift(el.localName+':nth-child('+([...el.parentElement.children].indexOf(el)+1)+')');
  return 'body > '+parts.join(' > ');
}
// A delegated click may rebuild an entire list via innerHTML. Retain the
// captured identity, not the old DOM object or an unrelated node in its slot.
function liveWidget(doc,original){
  const path=domPath(original),tag=original.localName,id=original.id;
  const keys=Object.entries(original.dataset||{}).filter(([,v])=>v&&v.length<=128);
  const owner=original.parentElement?.closest('[id]')?.id;
  const same=el=>el&&el.localName===tag&&(!id||el.id===id)&&keys.every(([k,v])=>el.dataset[k]===v);
  return ()=>{
    const direct=doc.querySelector(path);
    if(same(direct))return direct;
    const group=owner?doc.getElementById(owner):doc;
    if(!group||id||!keys.length&&!/^h[1-6]$/.test(tag))return null;
    const matches=Array.from(group.getElementsByTagName(tag)).filter(same);
    return matches.length===1?matches[0]:null;
  };
}
function nodePath(node,root){
  const p=[];for(;node&&node!==root;node=node.parent){if(!node.parent)return null;p.unshift(node.parent.children.indexOf(node));}
  return p;
}
export function rememberControlScene(writer,scene,camera){
  writer.controlPaths=new Map();
  for(const node of writer.objects.keys()){
    if(node===camera||node.isBone||!(node.isLight||node.isGroup||node.isCamera||node.isMesh||node.isLine||node.isPoints))continue;
    const path=nodePath(node,scene);if(path)writer.controlPaths.set(node,path);
  }
}
function candidate(win,source){
  const rows=win.__threeUnityScenes||[];
  return rows.filter(c=>c.renderer&&c.camera&&c.scene?.type===source.type).sort((a,b)=>
    Math.abs(a.scene.children.length-source.children.length)-Math.abs(b.scene.children.length-source.children.length))[0];
}
function close(frame){
  for(const obj of new Set((frame.contentWindow?.__threeUnityScenes||[]).map(c=>c.renderer)))try{obj?.forceContextLoss?.();}catch{}
  frame.remove();
}
async function open(source,selector,activation,unlock=[],attempts=120,stepped=false,allowAsyncChildren=false,continuous=false){
  const frame=document.createElement('iframe');frame.name=stepped?'three-native-motion-probe':'three-native-control-probe';
  frame.setAttribute('sandbox','allow-scripts allow-same-origin');frame.setAttribute('aria-hidden','true');
  frame.style.cssText='position:fixed;inset:0;border:0;z-index:-2147483647;pointer-events:none;width:'+innerWidth+'px;height:'+innerHeight+'px';
  frame.src=location.href;document.body.append(frame);
  try{
    let activated=false,replayed=false,activeFrames=0,lastEye;
    for(let i=0;i<attempts;i++){
      const w=frame.contentWindow;
      const advanced=stepped&&w.__threeUnityStep?.(0);
      const app=candidate(w,source),el=w.document.querySelector(selector);
      if(continuous){
        // A loading pass can draw the complete scene with an auxiliary camera.
        // Yield between callbacks so promise continuations can queue the next
        // RAF, then require the same camera on consecutive rendered frames.
        activeFrames=advanced&&app?.camera&&lastEye===app.camera?activeFrames+1:0;
        lastEye=app?.camera;
        if(activeFrames<2){await wait(80);continue;}
      }
      // Some renderers paint a placeholder with the final camera before loading
      // the models. Sampling that draw loses all controls installed after load.
      if(app&&el&&(!w.__threeUnityLoading?.()||i>=attempts-3)&&(!stepped||app.scene.children.length===source.children.length||allowAsyncChildren&&i>=12)){
        if(activation&&!activated){
          const trigger=w.document.querySelector(activation);
          if(trigger&&!trigger.disabled){trigger.click();activated=true;await wait(1100);continue;}
        }
        if(!replayed){replayed=true;for(const key of unlock){w.document.querySelector(key)?.click();await wait(180);}}
        if(!el.disabled&&el.getClientRects().length)return {frame,app,el,win:w};
      }
      await wait(100);
    }
    throw Error('未收到独立页面中的控件与渲染相机');
  }catch(e){close(frame);throw e;}
}
// An iframe shares storage with the main capture window. Keep exploratory
// selections out of the next probe's starting progress/settings.
export function preserveProbeStorage(){
  const records=[];
  for(const name of ['localStorage','sessionStorage'])try{
    const storage=window[name];
    records.push([storage,new Map(Object.keys(storage).map(k=>[k,storage.getItem(k)]))]);
  }catch{}
  return ()=>{
    for(const [storage,saved] of records)try{
      for(const key of Object.keys(storage))if(!saved.has(key))storage.removeItem(key);
      for(const [key,value] of saved)if(storage.getItem(key)!==value)storage.setItem(key,value);
    }catch{}
  };
}

// Confirm an undeclared selector on an independent copy before touching the
// source scene. Navigation, scene replacement and pure CSS tabs are excluded.
export async function confirmModelChoice(scene,current,other,activation,selected,signature){
  let probe;
  const restore=preserveProbeStorage();
  try{
    probe=await open(scene,domPath(current),activation?.isConnected?domPath(activation):null,[],32);
    const {win,app,el}=probe,doc=win.document,canvas=app.renderer.domElement;
    const next=doc.querySelector(domPath(other));
    if(!next||next.disabled||!el.matches(selected)||next.matches(selected))return false;
    const active=target=>doc===win.document&&canvas.isConnected&&el.isConnected&&next.isConnected&&
      target.matches(selected)&&!(target===el?next:el).matches(selected);
    await wait(220);
    const baseline=signature(app.scene);
    await wait(180);
    if(!active(el)||signature(app.scene)!==baseline)return false;
    next.click();
    await wait(320);
    if(!active(next)||signature(app.scene)===baseline)return false;
    el.click();
    await wait(320);
    return active(el);
  }catch{return false;}
  finally{
    if(probe)close(probe.frame);
    restore();
  }
}

// Independent probes are required here. The page used to capture the meshes
// may already have visited every choice when its original selection is restored.
export async function probeChoiceSequence(scene,activation,buttons,read,rows){
  let probe;
  const restore=preserveProbeStorage();
  try{
    const selectors=buttons.map(domPath);
    probe=await open(scene,selectors[0],activation?.isConnected?domPath(activation):null,[],32);
    const doc=probe.win.document;
    const dialogs=[];
    for(const [el,row] of rows){
      if(!el.isConnected||el.form||row.kind!=='button')continue;
      const targets=(row.rules||[]).filter(r=>r.source==='Observed HTML dialog text'&&r.kind==='text'&&/\d/.test(r.prefix));
      if(!targets.length)continue;
      const fields=[];
      for(const {target,prefix} of targets){
        const original=[...rows].find(([,item])=>item.key===target)?.[0];
        if(original?.isConnected&&original.id)fields.push({target,prefix,id:original.id});
      }
      if(fields.length)dialogs.push({selector:domPath(el),control:row.id,fields});
      if(dialogs.length>=4)break;
    }
    const sample=()=>{
      const labels=read(doc);
      for(const {selector,control,fields} of dialogs){
        const opener=doc.querySelector(selector);
        if(!opener||opener.disabled||!opener.getClientRects().length)continue;
        const previous=new Set(doc.querySelectorAll('dialog[open]'));
        opener.click();
        for(const dialog of doc.querySelectorAll('dialog[open]')){
          if(previous.has(dialog))continue;
          for(const {target,id} of fields){
            const field=doc.getElementById(id);
            if(dialog.contains(field))labels.set(control+'\0'+target,field.innerText.trim());
          }
          dialog.close();
        }
      }
      return labels;
    };
    await wait(180);
    const values=[sample()];
    for(const index of [0,0,1,0,2,1,2]){
      const button=doc.querySelector(selectors[index]);
      if(!button||button.disabled||!button.getClientRects().length)return null;
      button.click();
      await wait(155);
      if(probe.win.document!==doc||!probe.app.renderer.domElement.isConnected)return null;
      values.push(sample());
    }
    return {values,dialogs};
  }catch{return null;}
  finally{
    if(probe)close(probe.frame);
    restore();
  }
}
const directText=el=>el.textContent.trim().replace(/\s+/g,' ');
export function readControlStyle(el){
  const s=el.ownerDocument.defaultView.getComputedStyle(el);
  const color=value=>{
    const m=/^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/.exec(value);
    return m?{r:+m[1]/255,g:+m[2]/255,b:+m[3]/255,a:m[4]===undefined?1:+m[4]}:null;
  };
  const border=[s.borderTopColor,s.borderRightColor,s.borderBottomColor,s.borderLeftColor];
  return {color:color(s.color),background:color(s.backgroundColor),
    border:parseFloat(s.borderTopWidth)>0&&border.every(x=>x===border[0])?color(border[0]):null};
}
function presetPalette(a,b,d,widgets){
  const result=[];
  for(const [el,row] of widgets){
    if(!el.isConnected||!el.closest('button'))continue;
    const target=row.key,start=a.ui.get(target)?.style,pre=b.ui.get(target)?.style,end=d.ui.get(target)?.style;
    if(!start||!pre||!end)continue;
    const item={target};
    for(const field of ['color','background','border']){
      if(!pre[field]||!end[field]||JSON.stringify(start[field])!==JSON.stringify(pre[field])||
        JSON.stringify(pre[field])===JSON.stringify(end[field]))continue;
      item[field]=true;item[field+'On']=end[field];
    }
    if(item.color||item.background||item.border)result.push(item);
  }
  return result;
}
function watchQuality(app,writer){
  // Observe the source renderer in this control's disposable frame. Nested
  // draws (reflection, shadow probes) are not screen resolution changes.
  const measured=writer.separableBloom,r=app.renderer;
  if(!measured||!r?.isWebGLRenderer||!r.domElement)return;
  const previous=r.render;
  let depth=0,base,last;
  const ratio=()=>r.domElement.width/Math.max(1,r.domElement.getBoundingClientRect().width);
  const initial={postProcess:1,haloWidth:measured.x,haloHeight:measured.y,scale:ratio()};
  function observe(scene,camera){
    const target=r.getRenderTarget();
    if(scene===app.scene&&camera===app.camera){
      base=target?.texture;
      if(!target)last={postProcess:-1,scale:ratio()};
    }else if(!target&&base){
      const m=(scene.isMesh?scene:scene.children?.length===1?scene.children[0]:null)?.material;
      if(m?.fragmentShader!==measured.shader||m.uniforms?.[measured.base]?.value!==base)return;
      const texture=m.uniforms?.[measured.halo]?.value;
      if(!texture?.isRenderTargetTexture||!texture.image||!base.image)return;
      const x=texture.image.width/base.image.width,y=texture.image.height/base.image.height;
      if(x>0&&x<=1&&y>0&&y<=1)last={postProcess:1,haloWidth:x,haloHeight:y,scale:ratio()};
      base=null;
    }
  }
  r.render=function(scene,camera,...args){
    if(!depth)observe(scene,camera);
    depth++;
    try{return previous.call(this,scene,camera,...args);}finally{depth--;}
  };
  return {
    begin(){if(last)Object.assign(initial,last);},
    read(){return last&&{...last,scale:ratio()};},
    finish(states){
      r.render=previous;
      const rows=states.map(s=>s.renderQuality);
      for(const s of states)delete s.renderQuality;
      if(!(initial.scale>=.1&&initial.scale<=2)||!rows.length||rows.some(q=>!q||!(q.scale>=.1&&q.scale<=2)))return;
      const changed=q=>q.postProcess!==initial.postProcess||Math.abs(q.scale-initial.scale)>.02||
          (q.postProcess>0&&Math.abs(q.haloWidth-initial.haloWidth)>.01);
      if(!rows.some(changed))return;
      for(let i=0;i<rows.length;i++)Object.assign(states[i],rows[i]);
      return {...initial,initialQuality:true};
    }
  };
}
function sample(app,nodes,widgets){
  const poses=new Map(),lights=new Map(),ui=new Map();
  for(const [node,id] of nodes){
    if(node.isLight){
      const v=node.target?.getWorldPosition(node.position.clone()).sub(node.getWorldPosition(node.position.clone())).normalize();
      lights.set(id,{node:id,type:node.type,color:node.color.toArray(),intensity:node.intensity,decay:node.decay,
        ground:node.groundColor?.toArray(),position:node.position.toArray(),direction:v?[v.x,v.y,-v.z]:null});
    }else{
      const values=node.material?.isShaderMaterial?Object.values(node.material.uniforms||{}).map(u=>u?.value).filter(Number.isFinite):null;
      poses.set(id,{node:id,p:node.position.toArray(),q:node.quaternion.toArray(),visible:node.visible,values,
        wire:node.isMesh?(Array.isArray(node.material)?node.material.every(m=>m.wireframe):!!node.material?.wireframe):null});
    }
  }
  for(const [el,row] of widgets){
    const style=el.ownerDocument.defaultView.getComputedStyle(el);
    const visible=el.getClientRects().length>0 && style.visibility!=='hidden';
    ui.set(row.key,{target:row.key,visible,opacity:Number(style.opacity),
      style:visible&&el.closest('button')?readControlStyle(el):null,
      value:el.localName==='input'&&el.type==='range'?+el.value:null,
      text:visible&&el.childElementCount===0 && ['button','label'].includes(row.kind)?directText(el):null});
  }
  const orbit=app.renderer.domElement.ownerDocument.defaultView.__threeUnityProbeOrbits?.get(app.camera);
  return {mode:orbitState(orbit),zoom:app.camera.zoom,fov:app.camera.getEffectiveFOV?.(),ortho:app.camera.isOrthographicCamera?(app.camera.top-app.camera.bottom)/(2*app.camera.zoom):null,
    uniforms:sampleUniforms(nodes),clip:readClipPlanes(app.renderer),autoRotate:orbit?.autoRotate,target:orbit?.target.toArray(),orbitActive:orbit?.enabled,poses,lights,ui,w:app.renderer.domElement.width,wTarget:app.drawWidth,cssWidth:app.renderer.domElement.getBoundingClientRect().width,time:performance.now()};
}
const diff=(a,b)=>a&&b?Math.hypot(...a.map((v,i)=>v-b[i])):0;
function poseDistance(a,b){return diff(a?.p,b?.p);}
function rate(a,b,id){return 1000*poseDistance(a.poses.get(id),b.poses.get(id))/Math.max(1,b.time-a.time);}
function stoppedShaders(a,b,c,d) {
  const ids=[];
  for(const [id,pose] of a.poses){
    if(!pose.values?.length)continue;
    const before=b.poses.get(id)?.values, after=c.poses.get(id)?.values, last=d.poses.get(id)?.values;
    if(!before||!after||!last)continue;
    if(pose.values.some((v,i)=>Math.abs(v-before[i])>.001 && Math.abs(after[i]-last[i])<1e-6))ids.push(id);
  }
  return ids;
}
function matchNodes(writer,scene,cam,app){
  const matches=[];
  for(const [node,id] of writer.objects){
    if(node===cam){matches.push([app.camera,id]);continue;}
    if(node.isBone||!node.isLight&&!node.isGroup&&!node.isCamera&&!node.isMesh&&!node.isLine&&!node.isPoints&&!node.isSprite)continue;
    const path=writer.controlPaths?.get(node)||nodePath(node,scene);if(!path)continue;
    const copy=path.reduce((o,i)=>o?.children[i],app.scene);
    if(copy?.type===node.type&&copy.name===node.name)matches.push([copy,id,writer.nodes[+id.slice(1)]?.program?.uniforms]);
  }
  return matches;
}
function changedLight(a,b,c){
  if(!a||!b)return null;
  // Compare each channel against its own background motion. An animated lamp
  // must not lose its path when the user only changes its brightness.
  const changed=delta=>delta(b,c)>Math.max(.028,7*delta(a,b));
  const setColor=changed((l,r)=>Math.max(diff(l.color,r.color),diff(l.ground,r.ground)));
  const setDirection=changed((l,r)=>diff(l.direction,r.direction));
  const setPosition=changed((l,r)=>diff(l.position,r.position)/(1+Math.hypot(...l.position)));
  const setIntensity=changed((l,r)=>Math.abs(l.intensity-r.intensity)/(1+Math.abs(l.intensity)));
  return setColor||setDirection||setPosition||setIntensity?{...c,setColor,setDirection,setPosition,setIntensity}:null;
}
function rotationDistance(a,b){
  if(!a?.q||!b?.q)return 0;
  // Opposite quaternion signs encode exactly the same orientation.
  const dot=a.q.reduce((sum,v,i)=>sum+v*b.q[i],0);
  return 2*Math.acos(Math.min(1,Math.abs(dot)));
}
export function observeControlChanges(base,before,after,last){
  const changes=[],lights=[],jumps=[];
  for(const [key,c] of after.ui){
    const a=before.ui.get(key), stable=base.ui.get(key);
    const text=c.text!=null&&c.text.length<=220&&a.text===stable.text&&c.text!==a.text;
    const opacity=Math.abs(c.opacity-a.opacity)>.01&&Math.abs(a.opacity-stable.opacity)<.01;
    const setValue=c.value!=null&&a.value===stable.value&&c.value!==a.value;
    if(c.visible!==a.visible||opacity||text||setValue)changes.push({setValue,value:c.value,target:key,setVisible:c.visible!==a.visible,visible:c.visible,
      setOpacity:opacity,opacity:c.opacity,setText:text,text:text?c.text:''});
  }
  for(const [id,c] of after.lights){
    const light=changedLight(base.lights.get(id),before.lights.get(id),c);
    if(light)lights.push(light);
  }
  const ambient=l=>l.type==='AmbientLight'||l.type==='HemisphereLight';
  if(lights.some(ambient))for(const l of after.lights.values())if(ambient(l)&&!lights.some(item=>item.node===l.node))lights.push(l);
  const moving=[];
  for(const [id,c] of after.poses){
    const natural=rate(base,before,id), during=poseDistance(before.poses.get(id),c);
    if(natural>.025)moving.push(id);
    const setPosition=during>Math.max(.2,natural*(after.time-before.time)/1000*5+.12);
    const prior=before.poses.get(id),angularRate=rotationDistance(base.poses.get(id),prior)/Math.max(1,before.time-base.time);
    const setRotation=rotationDistance(prior,c)>Math.max(.02,angularRate*(after.time-before.time)*5+.005);
    if(setPosition||setRotation){
      const dest=last.poses.get(id)||c;
      jumps.push({node:id,setPosition,setRotation,p:[dest.p[0],dest.p[1],-dest.p[2]],q:[-dest.q[0],-dest.q[1],dest.q[2],dest.q[3]]});
    }
  }
  const stopped=moving.filter(id=>rate(after,last,id)<.07*rate(base,before,id));
  const density=s=>(s.wTarget||s.w)/Math.max(1,s.cssWidth);
  const w0=density(before),w=density(after);
  const scaleChange=w0>0&&Math.abs(w-w0)>w0*.018&&Math.abs(w0-density(base))<w0*.005;
  const visibility=[];
  for(const [node,v] of last.poses){const a=base.poses.get(node), b=before.poses.get(node);if(a&&b&&a.visible===b.visible&&b.visible!==v.visible)visibility.push({node,visible:v.visible});}
  return {changes,lights,jumps,stopped,visibility,renderScale:scaleChange?w/w0:0};
}
function backupUI(s,state){
  return state.changes.map(c=>({...c,text:s.ui.get(c.target).text||'',visible:s.ui.get(c.target).visible,opacity:s.ui.get(c.target).opacity}));
}
export async function captureControlEffects(writer,scene,camera,options){
  window.__threeUnityExportCounterSpecs=options.exportWorkerCounters||[];
  const rows=options.liveControls;
  if(!rows||!camera||options.context?.navigationPage)return 0;
  const controls=[...rows].filter(([el,row])=>
    !el.closest('form,a[href],dialog,[inert]') && (!el.disabled||options.context?.activatedControl) && !row.target &&
    (el.localName==='select'&&el.options.length>=2&&el.options.length<=16||
     el.localName==='button'&&!el.hasAttribute('popovertarget')&&row.id!==options.languageControl&&!row.rules?.some(r=>r.kind.startsWith('audio'))&&(!row.rules?.length||el.hasAttribute('aria-pressed'))));
  const states=[],pauseControls=[],meshControls=[];let skyCount=0;
  const panels=new DynamicPanels(writer,camera,readControlStyle);
  const activation=options.context?.activatedControl;
  const activatedSelector=activation?.isConnected?domPath(activation):null;
  let clipCommands=[],morphCommands=[];
  if(writer.clipIndex?.length||writer.morphs?.size){
    let probe;const restore=preserveProbeStorage();
    try{
      const {observeClipCommands}=await import('./native-clip-controls.mjs');
      probe=await open(scene,'body',activatedSelector,[],90);
      const {win,app}=probe;
      for(let i=0;i<25&&app.scene.children.length!==scene.children.length;i++)await wait(100);
      const widgets=[...rows].filter(([el])=>el.isConnected)
        .map(([el,row])=>[win.document.querySelector(domPath(el)),row]).filter(([el])=>el);
      const result=observeClipCommands(writer,win,matchNodes(writer,scene,camera,app),widgets);
      clipCommands=result.commands;morphCommands=result.weights;
    }catch(e){writer.warn('动作控制复测未完成。'+e.message);}
    finally{if(probe)close(probe.frame);restore();}
  }
  const unlockPaths=new Map(),aliases=new Map(),viewChoices=[];
  controls.sort(([a],[b])=>Number(!a.getClientRects().length)-Number(!b.getClientRects().length));
  for(const [el,row] of rows){if(el.localName!=='button')continue;for(const key of Object.keys(el.dataset)){const token=key+'\0'+el.dataset[key];if(!aliases.has(token))aliases.set(token,[]);aliases.get(token).push([el,row]);}}
  let progress=0;
  for(const [origin,row] of controls){
    if(++progress===1||progress%8===0||progress===controls.length)await writer.progress('正在验证控件 '+progress+' / '+controls.length);
    let probe;const startIndex=states.length,restore=preserveProbeStorage();
    if(!origin.getClientRects().length&&!unlockPaths.has(row.key)&&!activatedSelector)continue;
    const seedCamera=[origin.getAttribute('aria-label'),origin.title,origin.id,directText(origin)].join(' ');
    const resetPose=/(?:^|[\W_])(?:reset|home|initial|restore|overview)(?:button|[\W_]|$)|初始|复位|重置|全景|总览/i.test(seedCamera);
    try{
      probe=await open(scene,domPath(origin),activatedSelector,unlockPaths.get(row.key),unlockPaths.has(row.key)?32:120);
      let {app,win}=probe;
      let el=probe.el;
      // A selected mode can be a no-op at startup. Prime it using the adjacent
      // control only when both buttons declare the same data-driven mode group.
      const siblings=Array.from(el.parentElement.children).filter(n=>n.localName==='button'&&n!==el&&!n.disabled);
      const sharedKey=Object.keys(el.dataset).find(key=>siblings.some(peer=>peer.dataset[key]!==undefined));
      const modePeer=sharedKey&&siblings.find(peer=>{
        const a=el.dataset[sharedKey],b=peer.dataset[sharedKey];if(!a||!b||a===b)return false;
        const prefix=a.match(/^(.+[-_:])[^-_:]+$/)?.[1];return prefix&&b.startsWith(prefix);
      });
      const selected=el.matches('[aria-pressed=true],[aria-selected=true],[aria-current=true],.active,.selected');
      const alt=selected&&siblings.find(peer=>sharedKey&&peer.dataset[sharedKey]!=null||
        peer.matches('[aria-selected=false],[aria-pressed=false]')&&el.hasAttribute('aria-pressed')&&resetPose);
      let selectPeer=alt||(sharedKey&&siblings.length===1?siblings[0]:modePeer)||
        (resetPose&&viewChoices.length?win.document.querySelector(viewChoices[0]):null);
      if(selectPeer&&!activatedSelector){
        // A common dataset prefix can also describe links that replace the
        // whole list. Never start a measurement on a discarded control.
        const locate=liveWidget(win.document,el);
        selectPeer.click();await wait(1250);
        const current=locate();
        if(!current?.getClientRects().length||current.disabled){
          close(probe.frame);probe=null;restore();selectPeer=null;
          probe=await open(scene,domPath(origin),null,unlockPaths.get(row.key),unlockPaths.has(row.key)?32:120);
          ({app,win,el}=probe);
        }else el=current;
      }
      const findTrigger=liveWidget(win.document,el);
      const sourceDocument=win.document,canvas=app.renderer.domElement,wasConnected=canvas.isConnected;
      const nodes=matchNodes(writer,scene,camera,app);
      const widgets=[...rows].filter(([o,r])=>o.isConnected&&['button','label','panel','select','slider','field'].includes(r.kind))
        .map(([o,r])=>[win.document.querySelector(domPath(o)),r]).filter(([o])=>o);
      const locate=widgets.map(([original])=>liveWidget(win.document,original));
      const {watchCanvasExports}=await import('./native-png-export.mjs');
      const takeDownload=watchCanvasExports(win,app.renderer.domElement,widgets,options.exportWorkerCounters);
      const framePreview=watchFramePreview(win,canvas);
      let pngLayout=null;
      const snap=()=>{
        if(win.document!==sourceDocument||(wasConnected&&!canvas.isConnected))throw Error('操作重新加载了页面或替换了三维画布，需核对其场景效果');
        if(!el.isConnected)el=findTrigger()||el;
        for(let i=0;i<widgets.length;i++)if(!widgets[i][0].isConnected){
          const next=locate[i]();
          if(next)widgets[i][0]=next;
        }
        // Sample the destination of a CSS fade even when the source transition
        // takes longer than the short 3D motion measurement interval.
        for(const anim of win.document.getAnimations())if(win.CSSTransition && anim instanceof win.CSSTransition &&
          (anim.transitionProperty==='opacity'||anim.transitionProperty==='visibility'))try{anim.finish();}catch{}
        return sample(app,nodes,widgets);
      };
      const isSelect=el.localName==='select', originalValue=el.value;
      const quality=isSelect?watchQuality(app,writer):null;
      const choices=isSelect?[...el.options].map(o=>o.value).filter(v=>v!==originalValue):['',''];
      if(activatedSelector){
        let prev=app.camera.position.clone(),z=app.camera.zoom;
        // Startup animations can leave pose and zoom unchanged while their worker is still building the model.
        await wait(5500);
        for(let j=0;j<20;j++){await wait(200);const now=app.camera.position,current=app.camera.zoom;
          if(now.distanceTo(prev)<.001&&Math.abs(current-z)<.0001)break;
          prev.copy(now);z=current;
        }
      }
      if(selectPeer&&activatedSelector){selectPeer.click();await wait(1250);}
      if(resetPose&&!selectPeer){const orbit=win.__threeUnityProbeOrbits?.get(app.camera);if(orbit){
        app.camera.position.x+=Math.max(1,app.camera.position.distanceTo(orbit.target)*.35);orbit.update();
      }}
      const start=snap();let first,previous,randomCount=0,cycle;
      const cycleEvents=[];
      const replaced=isSelect?[]:panels.remember(widgets);
      // A reset performed immediately after startup may already be at its
      // destination. Let the original scene travel before probing such buttons.
      if(!isSelect&&pauseControls.length)await wait(1400);
      for(const [i,val] of choices.entries()){
        if(!el.isConnected){
          if(first&&!isSelect){
            const again={...first,press:2};
            delete again.finalZoom;
            states.push(again);
            writer.warn('控件 '+row.id+' 在操作后被替换，已保留首次测得的变化，新增控件及后续流程仍需核对。');
            break;
          }
          throw Error('无法可靠识别替换后的操作目标');
        }
        if(isSelect&&i>0){el.value=originalValue;el.dispatchEvent(new win.Event('change',{bubbles:true}));}
        const toggle=!activatedSelector&&!isSelect&&i===1&&pauseControls.length&&el!==win.document.querySelector(pauseControls[0].selector)?win.document.querySelector(pauseControls[0].selector):null;
        if(toggle)toggle.click();
        // Distinguish authored view presets (absolute zoom) from incremental zoom buttons.
        // The first two clicks from an untouched camera cannot distinguish a reset
        // from an ordinary second click which happens to produce no visual change.
        const cameraId=writer.objects.get(camera);
        const viewProbe=i===1&&!isSelect&&(resetPose||first?.jumps?.some(j=>j.node===cameraId));
        if(viewProbe){
          const previousZoom=app.camera.zoom;
          if(previousZoom>0){app.camera.zoom=previousZoom*.79;app.camera.updateProjectionMatrix();}
        }
        await wait(140);const a=snap();await wait(270);const b=snap();
        const pressedBefore=toggle?.getAttribute('aria-pressed');
        if(!isSelect)framePreview.begin();
        if(quality&&i===0)quality.begin();
        if(isSelect){el.value=val;el.dispatchEvent(new win.Event('input',{bubbles:true}));el.dispatchEvent(new win.Event('change',{bubbles:true}));}
        else randomCount=traceRandomClick(win,el);
        await wait(140);const c=snap();await wait(660);let d=snap();
        const preview=!isSelect&&framePreview.finish();
        if(preview){
          // Full-screen canvas snapshots are independent of concurrent camera,
          // light and counter changes. Do not bind unrelated animation deltas.
          states.push({control:row.id,press:1,value:'',framePreview:preview,changes:[],lights:[],visibility:[],jumps:[],uniforms:[],wire:[]});
          break;
        }
        const delta=(l,r)=>poseDistance(l.poses.get(cameraId),r.poses.get(cameraId))+diff(l.target,r.target)+Math.abs(l.zoom-r.zoom)+rotationDistance(l.poses.get(cameraId),r.poses.get(cameraId));
        const changed=delta(b,d)>Math.max(.002,delta(a,b)*5);
        let duration=0;
        if(changed&&delta(c,d)>.002){
          for(let trial=0;trial<9;trial++){
            const prev=d;await wait(120);d=snap();
            if(delta(prev,d)<.0002)break;
          }
          duration=Math.min(2,(d.time-b.time-120)*.001);
        }
        const effect=observeControlChanges(a,b,c,d);
        // If a subtree has a different structure after refresh, do not turn
        // the old labels into a permanent hide operation on the next selection.
        const detached=new Set(widgets.filter(([element])=>!element.isConnected).map(([,widget])=>widget.key));
        if(detached.size)effect.changes=effect.changes.filter(change=>!detached.has(change.target));
        if(changed&&cameraId&&d.poses.has(cameraId)){
          const dest=d.poses.get(cameraId);
          // A view preset owns its complete final pose, including small changes
          // that fall below the generic jump thresholds.
          const preset=effect.jumps.find(j=>j.node===cameraId);
          if(preset)preset.setPosition=preset.setRotation=true;
          else effect.jumps.push({node:cameraId,p:[dest.p[0],dest.p[1],-dest.p[2]],q:[-dest.q[0],-dest.q[1],dest.q[2],dest.q[3]]});
          if(options.projectedLabels)
            for(const change of effect.changes)if(options.projectedLabels.has(change.target))change.setVisible=false;
        }
        if(row.rules?.some(r=>r.kind==='text'&&r.source==='Observed HTML audio'))
          for(const change of effect.changes)if(change.target===row.key)change.setText=false;
        for(const change of effect.changes)if(change.setVisible&&change.visible&&!unlockPaths.has(change.target))unlockPaths.set(change.target,[...(unlockPaths.get(row.key)||[]),domPath(origin)]);
        const state={control:row.id,value:val,press:isSelect?0:i+1,changes:effect.changes,lights:effect.lights,jumps:isSelect?[]:effect.jumps,visibility:effect.visibility,scale:effect.renderScale};
        state.uniforms=observeUniforms(a,b,c,d);
        if(effect.renderScale&&!effect.lights.length)state.uniforms=state.uniforms.filter(u=>u.value.length<=2);
        state.wire=[];
        for(const [node,pose] of d.poses)if(pose.wire!=null&&a.poses.get(node)?.wire===b.poses.get(node)?.wire&&pose.wire!==b.poses.get(node)?.wire)state.wire.push({node,enabled:pose.wire});
        const preset=state.jumps.some(j=>j.node===cameraId)&&!isSelect;
        bindClipPlanes(state,b.clip,d.clip,preset);
        // A second press can leave a navigation mode without moving the eye.
        // Sample keys before that press, while the source mode is still live.
        if(d.mode&&(preset||JSON.stringify(b.mode)!==JSON.stringify(d.mode))){
          state.mode={...d.mode};
          if(!isSelect&&JSON.stringify(d.mode)!==JSON.stringify(start.mode)){
            if(first?.mode&&JSON.stringify({...first.mode,keys:undefined})===JSON.stringify(d.mode))state.mode.keys=first.mode.keys;
            else try{state.mode.keys=await probeModeInput(win,app);}catch(e){writer.warn('当前轨道模式的键盘移动复测未完成：'+e.message);}
          }
        }
        if(preset){
          state.styles=presetPalette(a,b,d,widgets);
          // A probe starts from the default view. Include the measured idle
          // colors of other buttons in the same toolbar for arbitrary order.
          const palette=state.styles;
          const groups=new Set([el.parentElement]);
          for(const [other,r] of widgets)if(palette.some(p=>p.target===r.key)){
            const group=other.closest('button')?.parentElement;
            if(group)groups.add(group);
          }
          for(const [other,r] of widgets){
            const button=other.closest('button');
            if(!button||!groups.has(button.parentElement)||!other.isConnected)continue;
            const colors=d.ui.get(r.key)?.style;
            if(!colors)continue;
            const style=palette.find(p=>p.target===r.key)||{target:r.key};
            for(const field of ['color','background','border']){
              if(!colors[field])continue;
              style[field]=true;style[field+'On']=colors[field];
            }
            if(!palette.includes(style))palette.push(style);
          }
          for(const [,r] of widgets){
            if(!r.textRuns?.length)continue;
            const parent=palette.find(p=>p.target===r.key);
            if(parent?.color)for(const target of r.textRuns)palette.push({target,color:true,colorOn:parent.colorOn});
          }
          state.duration=duration;
          if(i===0&&!resetPose)viewChoices.push(domPath(origin));
          if(d.target)state.orbitTarget=[d.target[0],d.target[1],-d.target[2]];
          if(d.fov)state.fov=d.fov;
          if(d.ortho)state.orthoSize=d.ortho;
        }
        if(Number.isFinite(b.zoom)&&b.zoom>0&&Number.isFinite(d.zoom)&&Math.abs(d.zoom-b.zoom)>.001&&Math.abs(b.zoom-a.zoom)<.001){
          const factor=d.zoom/b.zoom;state.zoomFactor=factor;
          if(i===1&&first?.zoomFactor&&Math.abs(first.zoomFactor-factor)>.002){first.zoomTo=first.zoomFactor*start.zoom;first.zoomFactor=0;state.zoomTo=d.zoom;state.zoomFactor=0;}
        }
        if(viewProbe && first && first.finalZoom>0 && Math.abs(b.zoom-first.finalZoom)>.01 && Math.abs(d.zoom-first.finalZoom)<=.002*Math.max(1,d.zoom)){
          first.zoomTo=state.zoomTo=d.zoom;first.zoomFactor=state.zoomFactor=0;
          if(app.camera.isOrthographicCamera)first.orthoSize=state.orthoSize=(app.camera.top-app.camera.bottom)/(2*d.zoom);
          else if(app.camera.isPerspectiveCamera)first.fov=state.fov=app.camera.getEffectiveFOV();
          const preset=first.jumps?.find(j=>j.node===cameraId);
          if(preset && !state.jumps.some(j=>j.node===cameraId))state.jumps.push(preset);
        }
        if(i===0)state.finalZoom=d.zoom;
        const downloaded=takeDownload();
        if(downloaded){state.download=downloaded.name;if(downloaded.layout&&!pngLayout){pngLayout=downloaded.layout;state.png=pngLayout;}}
        if(typeof b.orbitActive==='boolean'&&d.orbitActive!==b.orbitActive)state.orbitActive=d.orbitActive?1:-1;
        if(typeof b.autoRotate==='boolean'&&d.autoRotate!==b.autoRotate)state.orbitRotation=d.autoRotate?1:-1;
        if(b.target&&d.target&&diff(b.target,d.target)>.001)state.orbitTarget=[d.target[0],d.target[1],-d.target[2]];
        if(isSelect){state.snapshot=d;state.renderQuality=quality?.read();if(state.scale)state.scale=((c.wTarget||c.w)/Math.max(1,c.cssWidth))/((start.wTarget||start.w)/Math.max(1,start.cssWidth));}
        if(!activatedSelector && !isSelect && i===1 && previous?.stopped.some(id=>rate(c,d,id)>Math.max(.025,rate(a,b,id)*4))){
          first.pause=1;state.pause=-1;
          // Resuming a clock advances the original animated parameters. Do not
          // replay this natural drift as a fixed material override.
          first.uniforms=[];state.uniforms=[];
          first.pauseShaders=state.pauseShaders=stoppedShaders(previous.a,previous.b,previous.c,previous.d);
          first.jumps=[];state.jumps=[];
          pauseControls.push({selector:domPath(origin),control:row.id});
        }else if(toggle && (pressedBefore==='true'&&toggle.getAttribute('aria-pressed')==='false'||[...d.poses.keys()].some(id=>rate(c,d,id)>.05&&rate(a,b,id)<.03))){
          first.pause=state.pause=-1;first.resetControl=state.resetControl=pauseControls[0].control;
          first.pauseShaders=state.pauseShaders=states.find(s=>s.control===first.resetControl&&s.pause===1)?.pauseShaders;
          first.changes=[...new Map([...first.changes,...state.changes].map(c=>[c.target,c])).values()];
          if(first.jumps.length===0)first.jumps=state.jumps;
          else if(state.jumps.length===0)state.jumps=first.jumps;
        }
        if(state.lights.length&&skyCount<16){
          const name='textures/ui-sky-'+(++skyCount)+'.png';
          const temp={T:writer.T,warn:()=>{}};
          await options.renderExtras.writeNativeSky?.(app.scene,app.camera,{context:{renderer:app.renderer},write:(_,blob)=>options.write(name,blob)},temp);
          if(temp.nativeSky)state.sky=name;
        }
        if(!isSelect&&!activatedSelector&&el.isConnected&&!state.pause&&!preset&&!state.download&&!toggle){
          // A value inside a button may be a multi-position switch. Follow
          // the same child until it returns to the initial label. Avoid
          // expanding arbitrary counters, resets and destructive commands.
          const label=state.changes.find(c=>c.setText&&c.text&&c.text.length<=20&&
            widgets.some(([e,r])=>r.key===c.target&&e!==el&&el.contains(e)));
          if(i===0&&label&&start.ui.get(label.target)?.text){
            cycle={key:label.target,seen:new Set([start.ui.get(label.target).text,label.text])};
          }else if(i>0&&cycle&&label?.target===cycle.key){
            if(label.text===start.ui.get(cycle.key).text){
              for(const light of states.slice(startIndex).flatMap(s=>s.lights||[])){
                if(!state.lights.some(l=>l.node===light.node)&&start.lights.has(light.node)){
                  state.lights.push(start.lights.get(light.node));
                  state.restoreLighting=true;
                }
              }
              // An emitter can fade out later than the text change. Restore
              // its original visibility as soon as the completed cycle closes.
              for(const v of states.slice(startIndex).flatMap(s=>s.visibility||[])){
                const initial=start.poses.get(v.node);
                if(initial&&!state.visibility.some(item=>item.node===v.node))state.visibility.push({node:v.node,visible:initial.visible});
              }
              for(const u of states.slice(startIndex).flatMap(s=>s.uniforms||[])){
                const initial=start.uniforms.get(u.node+'/'+u.property);
                if(initial){
                  const saved=state.uniforms.find(item=>item.node===u.node&&item.property===u.property);
                  if(saved)saved.value=initial.value;
                  else state.uniforms.push(initial);
                }
              }
              cycle.complete=true;
            }else if(i<7&&!cycle.seen.has(label.text)){
              cycle.seen.add(label.text);choices.push('');
            }
          }
        }
        if(cycle)cycleEvents.push({base:a,before:b,after:c,settled:d,text:c.ui.get(cycle.key)?.text});
        if(!first)first=state;
        previous={...effect,a,b,c,d};states.push(state);
      }
      if(cycle&&!cycle.complete&&states.length>startIndex+2)states.splice(startIndex+2);
      if(cycle?.complete){
        try{
          const {linkMeshCycle}=await import('./native-mesh-controls.mjs');
          const label=widgets.find(([,r])=>r.key===cycle.key)?.[0];
          meshControls.push(...linkMeshCycle(app,win,nodes,row.id,label,cycleEvents));
        }catch(e){writer.warn('场景内控件的射线命中验证未完成：'+e.message);}
        const multiple=s=>Number(/^\s*(\d+(?:\.\d+)?)\s*[x×倍]\s*$/i.exec(s)?.[1]);
        const base=multiple(start.ui.get(cycle.key)?.text);
        if(base>0)try{
          const group=states.slice(startIndex).map(state=>({state,multiplier:multiple(state.changes.find(c=>c.target===cycle.key)?.text)}));
          const {measureSpeed}=await import('./native-speed.mjs');
          await measureSpeed(writer,scene,domPath(origin),base,group,app=>matchNodes(writer,scene,camera,app),close);
        }catch(e){writer.warn('倍速操作未能验证：'+e.message);}
      }
      if(first)delete first.finalZoom;
      if(!isSelect&&randomCount){const recipe=randomEffects(win,el,widgets,randomCount);if(recipe)for(const state of states.slice(startIndex))state.random=recipe;}
      if(pngLayout && options.languageControl){
        const language=widgets.find(([,r])=>r.id===options.languageControl)?.[0];
        if(language){language.click();await wait(150);el.click();
          for(let n=0;n<24;n++){await wait(80);const alt=takeDownload();if(alt){if(alt.layout)states[startIndex].alternatePng=alt.layout;break;}}
        }
      }
      if(isSelect){
        const related=states.filter(r=>r.control===row.id);
        const initialQuality=quality?.finish(related);
        const defaults=completeOptions(related,start);
        // Every selector option restores all channels changed by any option,
        // without taking over independent channels on that same light.
        const channels=new Map();
        for(const light of related.flatMap(r=>r.lights)){
          const fields=channels.get(light.node)||{};
          for(const key of ['setPosition','setDirection','setIntensity','setColor'])if(light[key])fields[key]=true;
          channels.set(light.node,fields);
        }
        const snapshotLights=snapshot=>Array.from(channels,([id,fields])=>({...snapshot.lights.get(id),...fields}));
        const changes=new Map(related.flatMap(r=>backupUI(start,r)).map(c=>[c.target,c]));
        const skies=related.some(r=>r.sky);
        for(const state of related){
          state.lights=snapshotLights(state.snapshot);
          if(skies&&!state.sky)state.sky=writer.nativeSky?.map;
          delete state.snapshot;
        }
        states.push({...defaults,restoreLighting:true,control:row.id,value:originalValue,press:0,changes:[...changes.values()],lights:snapshotLights(start),
          scale:related.some(r=>r.scale>0)?1:0,...initialQuality,sky:related.some(r=>r.sky)?writer.nativeSky?.map:null});
      }
      if(first&&replaced.length)try{await panels.capture(replaced,widgets,row,app,win);}
      catch(e){writer.warn('动态面板 '+row.id+' 采集未完成：'+e.message);}
    }catch(e){states.splice(startIndex);writer.warn('控件 '+row.id+' 的运行状态未完成采样：'+e.message);}
    finally{
      if(probe)close(probe.frame);
      restore();
    }
  }
  // Repeated markup often binds the same delegated action in two toolbars. Share
  // verified numeric effects only across the exact same authored dataset action.
  for(const siblings of aliases.values()){
    if(siblings.length!==2)continue;
    for(const [el,row] of siblings){const other=siblings.find(([x])=>x!==el)[1];
      for(const item of states.filter(s=>s.control===row.id)){
        const peer=states.find(s=>s.control===other.id&&s.press===item.press);
        if(!peer||item.changes?.some(c=>c.setValue))continue;
        const numeric=peer.changes?.filter(c=>c.setValue);if(numeric?.length)item.changes.push(...numeric);
      }
    }
  }
  // Discrete selectors must also restore their original labels when clicked a
  // second time. The two independent click probes alone cannot observe that.
  for(const [control,absolute] of options.choiceLabels||[]) {
    const keys=new Set(absolute.map(c=>c.target));
    for(const press of [1,2]) {
      let state=states.find(s=>s.control===control&&s.press===press);
      if(!state){state={control,press,value:'',changes:[]};states.push(state);}
      state.changes=state.changes.filter(c=>!keys.has(c.target)).concat(absolute);
    }
  }
  // Compiled controls already apply the authored operations to the live transform.
  // Replaying the probe's entire pose would also reset independent axes and
  // alternate the object between its first and second positions on later clicks.
  const owned=new Map();
  for(const action of writer.actions||[]){
    if(!['click','change','input'].includes(action.trigger)||!action.input)continue;
    let nodes=owned.get(action.input);
    if(!nodes)owned.set(action.input,nodes={pose:new Set(),visible:new Set()});
    if(['position','rotation','translation'].includes(action.property))nodes.pose.add(action.node);
    if(action.property==='visible')nodes.visible.add(action.node);
  }
  for(const state of states){
    const nodes=owned.get(state.control);if(!nodes)continue;
    if(state.jumps)state.jumps=state.jumps.filter(p=>!nodes.pose.has(p.node));
    if(state.visibility)state.visibility=state.visibility.filter(p=>!nodes.visible.has(p.node));
  }
  // A two-click snapshot of a history-dependent label is only the first
  // transition. NativeSceneVariants computes the value from the whole group.
  for(const state of states){
    const targets=options.choiceCounterTargets?.get(state.control);
    if(!targets)continue;
    for(const change of state.changes)if(targets.has(change.target))change.setText=false;
    state.changes=state.changes.filter(c=>c.setVisible||c.setOpacity||c.setText||c.setValue);
  }
  const isEffect=s=>s.framePreview||s.mode||s.setClip||s.wire?.length||s.uniforms?.length||s.random||s.visibility?.length||s.pause||s.scale||s.sky||s.download||s.zoomFactor||s.zoomTo||s.orbitActive||s.orbitRotation||s.orbitTarget||s.changes?.length||s.lights?.length||s.jumps?.length;
  try{await panels.extend(scene,rows);}catch(e){writer.warn('附加视口的交互流程采集未完成：'+e.message);}
  const panelData=panels.finish(states);
  const active=new Set(states.filter(isEffect).map(s=>s.control));
  const actions=states.filter(s=>active.has(s.control));
  try{
    const {lightCycle}=await import('./native-light-cycle.mjs');
    panelData.cycle=await lightCycle(writer,scene,rows,actions,app=>matchNodes(writer,scene,camera,app));
    // A UV-less solid PBR material with a customization hook can receive
    // dynamic light directly. A baked daytime atlas would stay bright at night.
    if(panelData.cycle&&writer.relightable?.size){
      for(const [id,base] of writer.relightable)writer.materials[+id.slice(1)]=base;
      writer.warn('检测到日照循环，无原始贴图的实体标准材质将动态受光，自定义材质钩子仍可能有差异。');
    }
  }catch(e){writer.warn('日照周期未能验证：'+e.message);}
  const initialPlanes=readClipPlanes(options.context?.renderer);
  if(meshControls.length)panelData.meshControls=meshControls;
  if(actions.length||initialPlanes.length||clipCommands.length||morphCommands.length)
    await options.write('native-control-effects.json',JSON.stringify({states:actions,initialPlanes,clipCommands,morphCommands,...panelData}));
  return actions.filter(isEffect).length;
}
export {open as openControlProbe,close as closeControlProbe,domPath,matchNodes};
