import {openControlProbe,closeControlProbe,preserveProbeStorage,domPath,matchNodes} from './native-control-effects.mjs';
import {observeAutonomousMotion} from './native-autonomous-motion.mjs';
import {probeKeyCodes,eventKey,motionCodes,nativeKey} from './native-probe-keys.mjs';

// Emulate only layout in this document. Browser fullscreen would also resize
// the user's host window. Keep fixed-size controls fixed in the expanded HUD.
function expandedBounds(win,container,controls,live,shown){
  const original=container.getAttribute('style'),css=container.style;
  const oldAttr=container.getAttribute('data-tu-expanded');
  const rules=win.document.createElement('style');
  try{
    const rewritten=[];
    for(const sheet of win.document.styleSheets)try{
      for(const rule of sheet.cssRules)
        if(rule.selectorText?.includes(':fullscreen'))
          rewritten.push(rule.cssText.replaceAll(':fullscreen','[data-tu-expanded]'));
    }catch{}
    rules.textContent=rewritten.join('\n');
    win.document.head.appendChild(rules);
    container.setAttribute('data-tu-expanded','');
    for(const [name,value] of Object.entries({position:'fixed',inset:'0',width:win.innerWidth+'px',height:win.innerHeight+'px',
      'max-width':'none','max-height':'none',margin:'0',transform:'none',border:'none',transition:'none'}))
      css.setProperty(name,value,'important');
    const byKey=new Map(controls.map(x=>[x.r.key,live(x)])),result=[];
    for(const {r} of controls){
      const el=byKey.get(r.key),host=byKey.get(r.parent);
      if(!el||el===container||!host||!container.contains(host)||!host.contains(el)||!shown(el)||r.kind==='viewport')continue;
      const rect=el.getBoundingClientRect(),box=host.getBoundingClientRect();
      if(!box.width||!box.height||!rect.width||!rect.height)continue;
      result.push({key:r.key,x:(rect.x-box.x)/box.width,y:(rect.y-box.y)/box.height,w:rect.width/box.width,h:rect.height/box.height});
    }
    return result;
  }finally{
    rules.remove();
    if(oldAttr==null)container.removeAttribute('data-tu-expanded');else container.setAttribute('data-tu-expanded',oldAttr);
    if(original==null)container.removeAttribute('style');else container.setAttribute('style',original);
  }
}

// Validate both directions on the disposable probe. Never request host
// fullscreen. Record only the container toggled by the original handler.
async function expansion(win,controls,live,shown,view){
  const doc=win.document;
  for(const b of controls.filter(x=>x.r.kind==='button'&&/全屏|full.?screen|⛶/i.test([x.r.accessible,x.r.label].join(' ')))){
    const button=live(b);
    if(!shown(button)||!button.isConnected)continue;
    let current=null;
    const set=value=>{current=value;doc.dispatchEvent(new win.Event('fullscreenchange'));return win.Promise.resolve();};
    try{
      Object.defineProperty(doc,'fullscreenElement',{configurable:true,get:()=>current});
      doc.exitFullscreen=()=>set(null);
      win.Element.prototype.requestFullscreen=function(){return set(this);};
      button.click();await Promise.resolve();
      const parent=controls.find(x=>live(x)===current);
      if(!parent||!current?.contains(view)||!current.contains(button))continue;
      const exit=button.getAttribute('aria-label')||button.title;
      const fullControls=expandedBounds(win,current,controls,live,shown);
      button.click();await Promise.resolve();
      if(!current)return {expand:b.r.id,expandKey:b.r.key,viewportKey:parent.r.key,exitLabel:exit,fullControls,
        expandLabel:button.getAttribute('aria-label')||button.title,iconOnly:/^[^\p{L}\p{N}]+$/u.test(b.r.label||'')};
    }catch{}
  }
}

// A start button can replace a preview with a new scene having the very
// same geometry. Validate input on the new camera; never replay its page.
export async function restartCamera(writer,scene,camera,navigation){
  if(globalThis.__tuHasRulePanel){
    const {panelController}=await import('./native-rule-panel.mjs');
    try{
      const result=await panelController(writer,scene,camera,navigation);
      if(result)return result;
      writer.warn('游戏面板未能复现输入状态，继续检测其他控制器。');
    }catch(e){writer.warn('游戏面板探测未完成：'+e.message);}
  }
  const link=navigation?.links?.find(x=>x.target===navigation.key);
  if(!link||!camera.isPerspectiveCamera||writer.hasOrbit||!writer.options.liveControls)return;
  const restore=preserveProbeStorage();
  let probe,restoreDraw;
  try{
    probe=await openControlProbe(scene,link.selector,null,[],100,true,true);
    const {win,el}=probe,doc=win.document;
    const controls=[...writer.options.liveControls].filter(([e])=>e.isConnected).map(([e,r])=>({path:domPath(e),r}));
    const live=x=>doc.querySelector(x.path);
    const read=e=>e?.textContent?.trim().replace(/\s+/g,' ')||'';
    const shown=e=>!!e?.getClientRects().length;
    const hidden=controls.filter(x=>!shown(live(x)));
    const trigger=controls.find(x=>x.r.id===link.input);
    if(!trigger)return;
    const before=new Set(win.__threeUnityScenes.map(v=>v.scene));
    el.click();
    let time=0,sampleShadows=null;
    function tick(ms=25){
      if(!win.__threeUnityStep(time+=ms))throw Error('重新创建场景后没有帧回调');
      sampleShadows?.(time);
    }
    tick();
    const app=win.__threeUnityScenes.find(v=>!before.has(v.scene)&&v.camera?.isPerspectiveCamera&&
      v.renderer?.domElement===probe.app.renderer.domElement);
    if(!app)return;
    const eye=app.camera,view=app.renderer.domElement;
    const render=app.renderer.render;
    app.renderer.render=()=>{};
    sampleShadows=writer.options.renderExtras?.measureManualShadows?.(app.scene,writer,app.renderer);
    const step=n=>{for(let i=0;i<n;i++)tick();};
    const begin=eye.position.clone(),yaw=eye.rotation.y,pitch=eye.rotation.x;
    const input=(code,on)=>view.dispatchEvent(new win.KeyboardEvent(on?'keydown':'keyup',{bubbles:true,cancelable:true,
      key:eventKey(code),code}));
    function hold(code,n){input(code,true);step(n);input(code,false);}
    const candidates=await probeKeyCodes(win),movement=motionCodes(win,candidates);
    if(!win.__tuController)step(5);
    if(!win.__tuController&&eye.position.distanceTo(begin)>1e-5)return;
    const shownNow=hidden.filter(x=>shown(live(x)));
    const buttons=shownNow.filter(x=>x.r.kind==='button'),reveal=shownNow.filter(x=>x.r.visible===false).map(x=>x.r.key);
    const profile={start:link.input,startLabel:read(live(trigger)),reveal,keys:[],yaw,pitch};
    Object.assign(profile,await expansion(win,controls,live,shown,view));
    if(win.__tuController){
      const {probeRules}=await import('./native-rules.mjs');
      const rules=probeRules({writer,scene,camera,app,profile,read,live,step,controls,shown,win,input,hidden});
      if(rules)return rules;
    }
    const {probeConnectors}=await import('./native-connectors.mjs');
    const connectors=await probeConnectors({writer,scene,camera,app,eye,profile,shownNow,read,live,input,step,controls,shown,win,el,view,render});
    if(connectors)return connectors;
    async function actorMode(reset=false){
      const {probeActor}=await import('./native-actor.mjs');
      // Restart from the same control for each boundary. A long run may
      // already have stopped the simulation before the last direction.
      function fresh(){
        const index=win.__threeUnityScenes.length;
        el.click();step(1);
        const row=win.__threeUnityScenes.slice(index).filter(v=>v.scene?.isScene&&v.scene.children.length)
          .sort((a,b)=>Math.abs(a.scene.children.length-app.scene.children.length)-Math.abs(b.scene.children.length-app.scene.children.length))[0];
        if(!row)return [];
        return matchNodes(writer,scene,camera,row);
      }
      if(reset){
        const next=startAgain();
        if(!next)return;
        step(5);
        sampleShadows=writer.options.renderExtras?.measureManualShadows?.(next.scene,writer,next.renderer);
        return probeActor({writer,scene,camera,app:next,eye:next.camera,profile,shownNow,read,live,input,step,fresh,controls,shown,candidates,movement});
      }
      function startAgain(){
        const index=win.__threeUnityScenes.length;
        app.renderer.render=render;
        try{el.click();step(1);}finally{app.renderer.render=()=>{};}
        return win.__threeUnityScenes.slice(index).find(v=>v.camera?.isPerspectiveCamera&&v.renderer?.domElement===view);
      }
      const {probeInertia}=await import('./native-inertia.mjs');
      try{
        const result=await probeInertia({writer,scene,camera,app,eye,profile,shownNow,read,live,input,step,tick,controls,shown,win,candidates,movement});
        if(result)return result;
      }catch(e){
        if(e.committing)throw e;
        writer.warn('惯性运动未通过验证。'+e.message);
        return actorMode(true);
      }
      return probeActor({writer,scene,camera,app,eye,profile,shownNow,read,live,input,step,fresh,controls,shown,candidates,movement});
    }
    if(eye.rotation.order!=='YXZ'||Math.abs(eye.rotation.z)>.0001||
       Math.abs(eye.fov-camera.fov)>.01||eye.position.distanceTo(camera.position)>.001)return await actorMode();
    for(const code of movement){
      const p=eye.position.clone(),a=eye.rotation.clone();hold(code,8);
      const v=eye.position.clone().sub(p).multiplyScalar(5);
      const dy=(eye.rotation.y-a.y)*5,dx=(eye.rotation.x-a.x)*5;
      if(v.length()+Math.abs(dx)+Math.abs(dy)<.001)continue;
      if(Math.abs(v.y)>.01||!Number.isFinite(v.length()+dy+dx))return;
      const c=Math.cos(a.y),s=Math.sin(a.y);
      profile.keys.push({code:code.replace('Key',''),right:v.x*c-v.z*s,forward:-v.x*s-v.z*c,yaw:dy,pitch:dx});
    }
    if(!profile.keys.length)return await actorMode(true);
    const fw=profile.keys.find(k=>k.forward>.01);
    if(!fw||!profile.keys.some(k=>k.yaw)||eye.position.distanceTo(begin)>.02||Math.abs(eye.rotation.y-yaw)>.001||Math.abs(eye.rotation.x-pitch)>.001)return;
    // Sample post-start transforms separately from the static preview.
    const matches=matchNodes(writer,scene,camera,app);
    const measuredClocks=[];
    for(const [o,node,uniforms] of matches)for(const u of uniforms||[]){
      const value=o.material?.uniforms?.[u.label];
      if(u.size===1&&value&&Number.isFinite(value.value))
        measuredClocks.push({node,property:u.property,value,initial:value.value});
    }
    step(8);
    for(const c of measuredClocks)c.rate=(c.value.value-c.initial)/.2;
    step(16);
    profile.clocks=measuredClocks.filter(c=>Math.abs(c.rate)>.001&&Math.abs(c.value.value-c.initial-.6*c.rate)<.00001)
      .map(c=>({node:c.node,property:c.property,rate:c.rate,initial:c.initial-c.rate*(time-600)/1000}));
    const objects=new Map(matches.filter(([o])=>o.isGroup||o.isMesh).slice(0,512));
    const motion=await observeAutonomousMotion({objects,options:{},warn:m=>writer.warn(m)},()=>time/1000,async()=>tick(1000/30));
    const box=view.getBoundingClientRect();
    view.setPointerCapture=view.releasePointerCapture=()=>{};
    const pointer=(kind,button,dx=0,dy=0)=>view.dispatchEvent(new win.PointerEvent(kind,{button:kind==='pointermove'?-1:button,buttons:kind==='pointerup'?0:[1,4,2][button],
      clientX:box.x+box.width/2+dx,clientY:box.y+box.height/2+dy,pointerType:'mouse',isPrimary:true,pointerId:6,bubbles:true,cancelable:true}));
    function drag(button,x,y){
      pointer('pointerdown',button);pointer('pointermove',button,x,y);pointer('pointerup',button,x,y);step(2);
    }
    for(const button of [2,0,1]){
      const a=eye.rotation.clone();
      drag(button,40,16);
      const x=(eye.rotation.y-a.y)/40,y=(eye.rotation.x-a.x)/16;
      drag(button,-40,-16);
      if(x&&y&&Math.abs(eye.rotation.y-a.y)<1e-5&&Math.abs(eye.rotation.x-a.x)<1e-5){
        profile.drag={button,x,y};break;
      }
    }
    const buttonsBefore=buttons.map(b=>read(live(b)));
    const initialText=new Map(controls.map(x=>[x,read(live(x))]));
    const baseFov=eye.fov;
    // Confirm a reversible viewfinder and a discrete focal-length ladder.
    const hiddenLayers=Array.from(doc.querySelectorAll('div,section,aside')).filter(o=>!shown(o));
    const changed=()=>buttons.findIndex((b,i)=>read(live(b))!==buttonsBefore[i]);
    const commands=candidates.filter(code=>!profile.keys.some(k=>k.code===nativeKey(code))).slice(0,20);
    for(const code of commands){
      hold(code,3);
      const ix=changed();
      const layer=hiddenLayers.find(o=>{const r=o.getBoundingClientRect();return r.width>box.width*.25&&r.width<box.width&&r.height>box.height*.25&&r.height<box.height&&o.getElementsByTagName('button').length===0;});
      if(ix<0||!layer)continue;
      const button=buttons[ix],r=layer.getBoundingClientRect();
      const active=read(live(button));
      const fovs=[baseFov];
      // Find both halves of a reversible ladder by their effect on FOV.
      const zoomIn=commands.find(c=>{
        if(c===code)return false;
        hold(c,2);
        return eye.fov>0&&eye.fov<baseFov-.001;
      });
      if(!zoomIn)break;
      fovs.push(eye.fov);
      for(let i=1;i<32;i++){
        hold(zoomIn,2);if(eye.fov>=fovs.at(-1)-.001)break;
        fovs.push(eye.fov);
      }
      const zoomOut=commands.find(c=>{
        if(c===code||c===zoomIn)return false;
        hold(c,2);return Math.abs(eye.fov-fovs.at(-2))<.001;
      });
      if(!zoomOut)break;
      for(let j=fovs.length-3;j>=0;j--){hold(zoomOut,2);if(Math.abs(eye.fov-fovs[j])>.001)break;}
      if(Math.abs(eye.fov-baseFov)>.001)break;
      live(button).click();step(2);
      if(shown(layer)||changed()>=0)break;
      live(button).click();step(5);
      if(!shown(layer))break;
      const aim=profile.aim={code,control:button.r.id,key:button.r.key,off:buttonsBefore[ix],on:active,fovs,
        x:(r.left-box.left)/box.width,y:(r.top-box.top)/box.height,w:r.width/box.width,h:r.height/box.height,
        zoomIn,zoomOut,tap:-1};
      if(profile.drag){
        let b=profile.drag.button;
        pointer('pointerdown',b);pointer('pointerup',b);step(2);
        if(!shown(layer)){aim.tap=b;hold(code,4);}
      }
      const labels=controls.filter(c=>c.r.kind==='label'&&shown(live(c))&&/\d/.test(read(live(c))));
      const numbers=s=>s.match(/\d+/g)?.map(Number)||[];
      const before=labels.map(x=>read(live(x)));
      const old=new Set(doc.querySelectorAll('canvas'));
      const crops=[],proto=win.CanvasRenderingContext2D.prototype,draw=proto.drawImage;
      restoreDraw=()=>{proto.drawImage=draw;};
      proto.drawImage=function(src,...p){
        if(src===view&&p.length===8)crops.push({target:this.canvas,p});
        return draw.call(this,src,...p);
      };
      const lockText=Array.from(layer.children).map(read);
      const captureCode=commands.find(c=>{
        if([code,zoomIn,zoomOut].includes(c))return false;
        hold(c,5);return crops.some(x=>!old.has(x.target)&&x.target.isConnected);
      });
      if(!captureCode)break;
      const after=labels.map(x=>read(live(x)));
      const thumb=crops.find(c=>!old.has(c.target)&&c.target.isConnected);
      const slot=thumb&&controls.find(x=>live(x)===thumb.target.parentElement);
      if(!slot)break;
      const siblings=controls.filter(x=>x.r.parent===slot.r.parent&&x.r.label&&x.r.kind==='label');
      const countIndex=before.findIndex((s,i)=>s!==after[i]&&numbers(s).length===numbers(after[i]).length&&numbers(s).length>1);
      if(countIndex<0||siblings.length<2)break;
      const values=numbers(before[countIndex]),diff=numbers(after[countIndex]).map((v,i)=>v-values[i]);
      const cost=diff.indexOf(-1),gain=diff.indexOf(1);
      if(cost<0||gain<0){writer.warn('快照前后缺少计数变化。');break;}
      const triggerKey=labels[countIndex];
      const fireByButton=buttons.filter((o,i)=>i!==ix).find(o=>{
        live(o)?.click();step(3);
        return numbers(read(live(triggerKey)))[cost]===values[cost]-2;
      });
      if(!fireByButton){writer.warn('快照按钮未验证。');break;}
      pointer('pointerdown',0);pointer('pointerup',0);step(2);
      const mouse=numbers(read(live(triggerKey)))[cost]===values[cost]-3;
      const crop=thumb.p;
      const frameX=(crop[0]+crop[2]*.5)/view.width,frameY=(crop[1]+crop[3]*.5)/view.height;
      const projected=o=>o.getWorldPosition(eye.position.clone()).project(eye);
      const candidates=matches.filter(([o])=>o.isGroup&&o.visible&&o.parent?.visible&&o.children.length>1&&!o.isScene)
        .map(([o,id])=>({o,id,v:projected(o)})).filter(t=>t.v.z>=-1&&t.v.z<=1)
        .sort((a,b)=>Math.hypot((a.v.x+1)/2-frameX,(1-a.v.y)/2-frameY)-Math.hypot((b.v.x+1)/2-frameX,(1-b.v.y)/2-frameY));
      const match=candidates[0];
      if(!match||Math.abs((match.v.x+1)/2-frameX)>.12||Math.abs((1-match.v.y)/2-frameY)>.12){writer.warn('快照对象未验证。');break;}
      // The nearest origin may belong to a joint. Prefer a repeated sibling
      // group whose whole projects to the observed crop and fits the slot row.
      let root=match;
      for(let p=match.o;p&&!p.isScene;p=p.parent){
        const local=candidates.find(t=>t.o===p);
        if(!local||Math.hypot((local.v.x+1)/2-frameX,(1-local.v.y)/2-frameY)>.12)continue;
        const group=candidates.filter(t=>t.o.parent===p.parent);
        if(group.length>=2&&group.length<=siblings.length)root=local;
      }
      const byX=candidates.filter(t=>t.o.parent===root.o.parent).sort((a,b)=>a.v.x-b.v.x);
      const zero=siblings.indexOf(slot)-byX.indexOf(root);
      if(zero<0||zero+byX.length>siblings.length){writer.warn('目标投影顺序不明确。');break;}
      const header=Array.from(layer.children).map(read).find(t=>t.includes(slot.r.label));
      aim.capture={button:fireByButton.r.id,code:captureCode,mouse,countKey:triggerKey.r.key,format:before[countIndex],cost,gain,
        amount:values[cost],size:crop[2]/view.width,caption:header||'',
        slots:byX.map(({id},i)=>({node:id,key:siblings[i+zero].r.key,label:siblings[i+zero].r.label}))};
      proto.drawImage=draw;
      if(aim.capture.slots.length<siblings.length&&profile.drag)try{
        const {probeCollection}=await import('./native-collection.mjs');
        const result=await probeCollection({profile,eye,app,layer,buttons,button,trigger,triggerKey,slot,siblings,
          step,tick,clock:()=>time/1000,hold,drag,live,read,shown,controls,initialText,matches,byX,lockText,projected,writer,commands});
        if(result){
          profile.collection=result.flow;
          aim.capture.slots=result.slots;
          profile.clocks.push(...result.clocks);
          motion.push(...result.motion);
          // Source phase, not the difference from the still preview pose.
          motion.absolute=true;
        }
      }catch(e){writer.warn('后续阶段验证未完成，保留已确认的基本控制。'+e.message);}
      break;
    }
    return {profile,motion};
  }finally{restoreDraw?.();if(probe)closeControlProbe(probe.frame);restore();}
}
