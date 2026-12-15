import {observeAutonomousMotion} from './native-autonomous-motion.mjs';

// Only emit a progression if the source itself accepts every acquisition,
// changes its scene hierarchy and exposes a replayable completion panel.
// The probe owns the stepped document. No script or page is retained.
const norm=s=>s.trim().replace(/\s+/g,' ');
const numeric=s=>(s.match(/\d+/g)||[]).map(Number);
const rgba=c=>c.match(/[\d.]+/g)?.map((x,i)=>+x/(i<3?255:1));
export function panelData(dialog,read,all,filled){
  const panel=dialog.parentElement, win=dialog.ownerDocument.defaultView;
  const bounds=panel.getBoundingClientRect(), host=panel.parentElement.getBoundingClientRect();
  const rect=el=>{
    const b=el.getBoundingClientRect(),style=win.getComputedStyle(el);
    return {x:(b.x-bounds.x)/bounds.width,y:(b.y-bounds.y)/bounds.height,
      w:b.width/bounds.width,h:b.height/bounds.height,font:parseFloat(style.fontSize)||12,
      color:rgba(style.color),bg:rgba(style.backgroundColor),bold:+style.fontWeight>=600,
      centered:style.textAlign==='center',text:read(el)};
  };
  if(!host.width||!bounds.width||!bounds.height)return;
  const cards=[...panel.querySelectorAll('figure')];
  const labels=Array.from(panel.children).filter(el=>!el.children.length&&el!==dialog&&read(el)).map(rect);
  if(!labels.length||cards.length!==all.length)return;
  for(const el of labels)el.text=el.text.replace(/\d+/g,x=>+x===filled?'{count}':x);
  const pictures=cards.map((el,i)=>{
    const pic=el.querySelector('img'),label=el.querySelector('figcaption');
    return {box:rect(el),title:label?rect(label):null,image:pic?rect(pic):null,slot:i};
  });
  const style=win.getComputedStyle(panel);
  return {w:bounds.width/host.width,h:bounds.height/host.height,button:rect(dialog),
    bg:rgba(style.backgroundColor),line:rgba(style.borderTopColor),labels,pictures};
}

// Infer a single-variable readiness gate only if a second cycle confirms it.
// Include absolute angles, since a subject can be available on both sides.
function gate(rows){
  if(rows.length<30||!rows[0].v.length)return;
  const stride=rows[0].v.length;
  let best;
  for(let col=0;col<stride;col++)for(const abs of [false,true]){
    const value=r=>abs?Math.abs(r.v[col].v):r.v[col].v;
    const ordered=rows.map(r=>({x:value(r),ok:r.ok})).sort((a,b)=>a.x-b.x);
    const span=ordered.at(-1).x-ordered[0].x;
    if(span<.01)continue;
    const a=ordered.filter(v=>v.ok),b=ordered.filter(v=>!v.ok);
    if(Math.min(a.length,b.length)<5)continue;
    for(const smaller of [true,false]){
      const lo=smaller?a:b,hi=smaller?b:a;
      const limit=(lo[Math.floor((lo.length-1)*.975)].x+hi[Math.floor(hi.length*.025)].x)*.5;
      const misses=ordered.filter(v=>(v.x<limit)===(v.ok!==smaller)).length;
      if(misses>rows.length*.04||best&&misses>=best.misses)continue;
      const {node,axis}=rows[0].v[col];
      best={node,axis,abs,smaller,limit,misses};
    }
  }
  return best;
}
export async function probeCollection(env){
  const {profile,eye,app,layer,button,trigger,triggerKey,slot,siblings,step,tick,clock,hold,drag,
    live,read,shown,controls,initialText,matches,byX,lockText,projected,writer,commands}=env;
  const {aim}=profile, c=aim.capture,d=profile.drag;
  if(c.amount>64||siblings.length>32||siblings.length<3||byX.length<2)return;
  const focusIndex=lockText.findIndex(s=>s.includes(slot.r.label));
  if(focusIndex<0)return;
  const lock=lockText[focusIndex].replace(slot.r.label,'{target}');
  const focus=()=>read(layer.children[focusIndex]);
  const idOf=new Map(matches), status=()=>numeric(read(live(triggerKey)));
  const parentOf=x=>controls.find(v=>v.r.key===x.r.parent);
  const ticker=controls.find(x=>x!==triggerKey&&x.r.parent===triggerKey.r.parent&&x.r.kind==='label'&&numeric(read(live(x))).length>=2);
  const hints=controls.filter(x=>x!==parentOf(triggerKey)&&x.r.parent===parentOf(triggerKey)?.r.parent&&
    shown(live(x))&&read(live(x))&&live(x).querySelectorAll('button').length===0);
  const hint=hints.length===1?hints[0]:null;
  const hiddenButtons=controls.filter(x=>x.r.kind==='button'&&live(x)&&!shown(live(x)));
  if(!ticker||!hiddenButtons.length)return;
  const slots=[],motion=[],clocks=[],stages=[],flow={stages,lock,recorded:c.caption.replace(slot.r.label,'{target}'),statusKey:ticker.r.key,hintKey:hint?.r.key,
    actions:parentOf(button)?.r.key,shotKey:controls.find(x=>x.r.id===c.button)?.r.key};
  const current=()=>siblings.filter(s=>live(s)?.querySelector('canvas'));
  // Only infer feedback when the HUD returns to its previous text after
  // a measured delay. Keep an actual subject name as a replaceable field
  // only if independent observations agree on the surrounding wording.
  const messages={added:[],repeat:[],blocked:[]};
  const feedback=()=>hint?read(live(hint)):'';
  function expiry(before,elapsed){
    if(!before||!hint||feedback()===before)return;
    const message=feedback();
    let i=elapsed;
    while(i<200&&feedback()===message){step(1);i++;}
    if(feedback()!==before)return;
    return {message,duration:i/40};
  }
  function record(kind,subject,before,elapsed){
    const v=expiry(before,elapsed);
    if(!v||!subject||!v.message.includes(subject))return;
    messages[kind].push({subject,format:v.message.replace(subject,'{target}'),duration:v.duration});
  }
  let entry;
  const vector=o=>o.getWorldPosition(eye.position.clone()).sub(eye.position);
  const world=app.scene;
  let group=byX[0].o.parent, members=byX;
  if(!group?.isGroup||!idOf.has(group)||!group.visible||current().length!==1||!current().includes(slot))return;
  const inside=(o,g)=>{for(let t=o;t;t=t.parent)if(t===g)return true;return false;};
  const move=o=>{
    const {x,y,z}=vector(o);
    drag(d.button,(Math.atan2(-x,-z)-eye.rotation.y)/d.x,(Math.atan2(y,Math.hypot(x,z))-eye.rotation.x)/d.y);
    step(4);
  };
  const sceneState=()=>({node:idOf.get(group),title:read(live(ticker)),first:slots.length,count:members.length,
    position:[eye.position.x,eye.position.y,-eye.position.z],yaw:eye.rotation.y,pitch:eye.rotation.x,
    background:world.background?.isColor?world.background.toArray():null,
    fog:world.fog?.color?.toArray(),density:world.fog?.density,amount:slots.length?status()[c.cost]:c.amount});
  for(let si=0;si<siblings.length;si++){
    const stage=sceneState();
    if(!si){stage.yaw=profile.yaw;stage.pitch=profile.pitch;}
    if(si){
      const objects=new Map(matches.filter(([o])=>inside(o,group)&&(o.isMesh||o.isGroup)).slice(0,512));
      const uniforms=[];
      for(const [o,node,bindings] of matches)if(inside(o,group))for(const u of bindings||[]){
        const v=o.material?.uniforms?.[u.label];
        if(u.size===1&&Number.isFinite(v?.value))uniforms.push({node,property:u.property,v,x:v.value});
      }
      const start=clock();
      // Observe the HUD in parallel with motion. Waiting for the message to
      // expire before sampling would shift the entry pose and readiness gate.
      const sampled=await observeAutonomousMotion({objects,options:{},warn:m=>writer.warn(m)},clock,async()=>{
        tick(1000/30);
        if(entry?.intro&&!stage.intro&&feedback()!==entry.intro){
          stage.intro=entry.intro;stage.introTime=clock()-entry.start;
        }
      });
      motion.push(...sampled);
      const tm=clock();
      const rates=uniforms.map(u=>(u.v.value-u.x)/(tm-start));
      step(12);
      uniforms.forEach((u,i)=>{
        if(Math.abs(rates[i])>.001&&Math.abs(u.v.value-u.x-rates[i]*(clock()-start))<.001)
          clocks.push({node:u.node,property:u.property,rate:rates[i],initial:u.x});
      });
      if(hint)stage.hint=read(live(hint));
      hold(aim.code,5);
      if(!shown(layer))throw Error('未能重新取景');
    }else if(hint)stage.hint=initialText.get(hint);
    step(110);
    if(hint)stage.aimHint=read(live(hint));
    stages.push(stage);
    for(const {o,id} of members){
      const ui=siblings[slots.length];
      if(!ui||!ui.r.label)throw Error('目标域未匹配');
      const label=ui.r.label;
      const item={node:id,key:ui.r.key,label};
      slots.push(item);
      if(current().includes(ui)){
        if(ui!==slot||!c.slots.some(s=>s.key===ui.r.key&&s.node===id))throw Error('初始槽位不匹配');
        continue;
      }
      move(o);
      const ready=lock.replace('{target}',label);
      const joints=matches.filter(([p])=>inside(p,o)).slice(0,36);
      const rows=[];
      for(let i=0;i<144;i++){
        step(4);
        const ok=focus()===ready;
        if(!ok)item.wait=focus();
        rows.push({ok,v:joints.flatMap(([p,node])=>
          [p.rotation.x,p.rotation.y,p.rotation.z,p.scale.x,p.scale.y,p.scale.z].map((v,axis)=>({v,node,axis})))});
      }
      item.gate=gate(rows);
      if(!item.gate&&rows.some(r=>!r.ok))writer.warn('有目标的可用时机未识别为单轴运动条件，保留取景判定。');
      const spare=()=>status()[c.cost]>stage.first+stage.count-current().length;
      if(hint&&item.wait&&item.gate&&spare()){
        for(let i=0;i<150&&focus()!==item.wait;i++)step(2);
        if(focus()===item.wait){
          const prev=status();hold(c.code,2);
          if(!current().includes(ui)&&status()[c.gain]===prev[c.gain]&&status()[c.cost]===prev[c.cost]-1)
            record('blocked',item.wait,stage.aimHint,2);
        }
      }
      for(let i=0;i<125&&focus()!==ready;i++)step(4);
      if(focus()!==ready)throw Error('未核对到目标焦点 '+slots.length);
      const prior=status();
      hold(c.code,5);
      if(!current().includes(ui)||status()[c.gain]!==prior[c.gain]+1||status()[c.cost]!==prior[c.cost]-1)
        throw Error('槽位与计数不一致 '+slots.length);
      if(hint&&shown(layer)&&slots.length<stage.first+stage.count){
        record('added',label,stage.aimHint,5);
        if(spare()&&focus().includes(label)){
          const prev=status();hold(c.code,2);
          if(status()[c.gain]===prev[c.gain]&&status()[c.cost]===prev[c.cost]-1)
            record('repeat',label,stage.aimHint,2);
        }
      }
    }
    if(current().length!==slots.length)throw Error('阶段完成数不符');
    if(slots.length===siblings.length)break;
    const action=live(button);
    if(!shown(action)||action.parentElement.querySelectorAll('button').length!==1||shown(layer))throw Error('未观察到独立的前进操作');
    stage.next=read(action);stage.doneHint=hint&&read(live(hint));
    const hidden=matches.filter(([o])=>o.isGroup&&o.parent===group.parent&&!o.visible);
    const start=clock();
    const advance=commands.find(code=>{
      if([aim.code,aim.zoomIn,aim.zoomOut,c.code].includes(code))return false;
      hold(code,0);if(group.visible)step(1);return !group.visible;
    });
    if(!advance){action.click();step(1);}
    if(hint)entry={intro:feedback(),start};
    if(group.visible)throw Error('未确认键盘切换');
    const active=hidden.filter(([o])=>o.visible);
    if(active.length!==1||status()[c.gain]!==slots.length||!status()[c.cost])throw Error('未确认互斥场景切换');
    group=active[0][0];stage.key=advance||'';
    members=matches.filter(([o])=>o.isGroup&&!o.isScene&&o.parent===group&&o.visible&&o.children.length>1)
      .map(([o,id])=>({o,id,v:projected(o)})).filter(t=>t.v.z>=-1&&t.v.z<=1).sort((a,b)=>a.v.x-b.v.x);
    if(!members.length||slots.length+members.length>siblings.length)throw Error('后续目标数量不符');
  }
  const again=hiddenButtons.filter(b=>shown(live(b)));
  if(again.length!==1||slots.length!==siblings.length||stages.length<2)throw Error('未确认完整结果页');
  const replay=again[0],panel=parentOf(replay),cover=panel&&parentOf(panel);
  if(!cover||!panel||!live(cover)?.contains(live(replay)))throw Error('结果面板缺少稳定的根节点');
  Object.assign(flow,{again:replay.r.id,againKey:replay.r.key,panel:panel.r.key,overlay:cover.r.key});
  flow.win=panelData(live(replay),read,slots,slots.length);
  if(!flow.win)throw Error('终局未读到完整展示区');
  // Validate failure and replay independently. Never invent a zero-attempt
  // result or extrapolate an unconfirmed retry command.
  live(replay).click();step(4);
  if(shown(live(replay))||status()[c.gain]!==0||status()[c.cost]!==c.amount||current().length)throw Error('重新开始未复位');
  hold(aim.code,5);
  for(let j=0;j<c.amount&&!shown(live(replay));j++)hold(c.code,5);
  if(!shown(live(replay))||status()[c.cost]!==0||current().length!==1)throw Error('未验证次数耗尽的分支');
  flow.loss=panelData(live(replay),read,slots,1);
  if(!flow.loss)throw Error('未识别结果卡片');
  const missing=flow.loss.pictures.find(p=>!p.image&&p.title?.text.includes(slots[p.slot].label));
  if(missing)flow.missing=missing.title.text.replace(slots[missing.slot].label,'{target}');
  if(hint&&c.amount>=3)try{
    live(replay).click();step(4);hold(aim.code,5);
    drag(d.button,Math.PI/d.x,0);step(4);
    const prior=status(),before=feedback();
    hold(c.code,2);
    if(!current().length&&status()[c.gain]===0&&status()[c.cost]===prior[c.cost]-1){
      const wrong=expiry(before,2);
      if(wrong){flow.missed=wrong.message;flow.missedTime=wrong.duration;}
    }
  }catch(e){writer.warn('空拍反馈未确认。'+e.message);}
  for(const [kind,items] of Object.entries(messages)){
    const first=items[0];
    if(new Set(items.map(v=>v.subject)).size>=2&&items.every(v=>v.format===first.format&&Math.abs(v.duration-first.duration)<.06)){
      flow[kind]=first.format;flow[kind+'Time']=first.duration;
    }else for(const s of slots){
      const v=items.find(x=>x.subject===(kind==='blocked'?s.wait:s.label));
      if(v){s[kind]=v.format;s[kind+'Time']=v.duration;}
    }
  }
  return {flow,motion,clocks,slots};
}
