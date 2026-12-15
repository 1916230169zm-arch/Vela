import {probeKeyCodes,eventKey,nativeKey} from './native-probe-keys.mjs';
import {topology,pathsFor,requireShape as check} from './connector-graph.mjs';
import {panelData} from './native-collection.mjs';
import {progressData} from './native-course.mjs';
import {matchNodes} from './native-control-effects.mjs';

const xyz=p=>[p.x,p.y,-p.z],rot=q=>[-q.x,-q.y,q.z,q.w];
const pose=o=>[...xyz(o.position),...rot(o.quaternion)];
const equal=(a,b)=>a.length===b.length&&a.every((x,i)=>Math.abs(x-b[i])<1e-6);
const rgba=s=>{const v=s.match(/[\d.]+/g)?.map((x,i)=>+x/(i<3?255:1))||[0,0,0,0];return v.length===3?[...v,1]:v;};
const tint=m=>[...m.color.clone().convertLinearToSRGB().toArray(),m.opacity];
const css=s=>({bg:rgba(s.backgroundColor),color:rgba(s.color),border:rgba(s.borderTopColor)});
const numbers=s=>(s.match(/\d+/g)||[]).map(Number);
const fmt=s=>s.replace(/\d+/,'{n}');
const kv=(o,id)=>({node:id,position:xyz(o.position),rotation:rot(o.quaternion),fov:o.fov||0});
const rawEmission=m=>m.emissive.clone().multiplyScalar(m.emissiveIntensity).toArray();

// Detect a collection of pick volumes by references, not identifiers. An
// unrelated app with a keyboard or a grid alone must never enter this probe.
function findSlots(scene){
  const slots=new Map();
  scene.traverse(o=>{
    if(!o.isMesh||o.visible||!(o.geometry?.parameters?.radius>0))return;
    for(const s of Object.values(o.userData||{})){
      if(!s||typeof s!=='object')continue;
      const fields=Object.values(s);
      if(!fields.includes(o)||!fields.includes(o.parent))continue;
      const data=fields.find(f=>f&&typeof f==='object'&&!f.isObject3D&&Object.values(f).some(v=>Array.isArray(v)&&v.length===3&&v.every(Number.isFinite)));
      const number=fields.find(v=>Number.isInteger(v)&&v>0);
      const ring=fields.find(f=>f?.isMesh&&f!==o&&f.parent===o.parent&&f.material?.color);
      const label=fields.find(f=>f?.isSprite&&f.parent===o.parent);
      if(data&&ring&&label&&number)slots.set(data,{number,ring,label,pick:o,pivot:o.parent});
    }
  });
  return slots;
}

// Defer all asset writes until the original accepts every exported solution.
// Object3D.clone cannot clone cyclic references in userData. Snapshot child
// membership separately before stage changes dispose the live scene.
function pendingAssets(writer,scene,camera){
  const rows=[],textures=writer.textures.length,base=writer.nodes.length;
  function save(o,parent,hidden=false,refs=new Map()){
    const id='n'+(base+rows.length);
    refs.set(o,id);
    if(o.matrixAutoUpdate)o.updateMatrix();
    const snapshot=Object.create(o);
    snapshot.visible=!hidden&&o.visible;
    snapshot.matrix=o.matrix.clone();
    if(o.material&&(o.isSprite||o.material.transparent))snapshot.material=o.material.clone();
    rows.push({snapshot,parent,id});
    for(const c of o.children)save(c,id,false,refs);
    return id;
  }
  return {save,parent:writer.objects.get(scene),async commit(){
    // Permit texture decoders queued by an input-triggered scene rebuild to
    // finish. A stepped animation frame alone doesn't yield to the decoder.
    const maps=new Set(rows.flatMap(({snapshot:o})=>Object.values(o.material||{}).filter(m=>m?.isTexture&&!m.isRenderTargetTexture)));
    const limit=performance.now()+4000;
    while(performance.now()<limit&&Array.from(maps).some(m=>!(m.image?.width>0)))
      await new Promise(resolve=>setTimeout(resolve,50));
    try{
      await writer.reuseDecodedImages(maps);
      for(const {snapshot,parent,id} of rows){
        check(writer.record(snapshot,parent,camera).id===id,'动态资源顺序变化');
        await writer.bin.flush();
      }
      if(writer.textures.length>textures)await writer.writeTextures(textures);
    }catch(e){e.committing=true;throw e;}
  }};
}

function dynamicMap(writer,scene,camera,app,board){
  const matches=matchNodes(writer,scene,camera,app);
  const pairs=new Map(matches.filter(([o])=>{
    for(let p=o;p;p=p.parent)if(p===board)return false;
    return o&&o!==app.camera;
  }));
  // Billboard sprites are normally omitted from the transform probe.
  for(const [i,o] of app.scene.children.entries()){
    const src=scene.children[i];
    if(o.isSprite&&src?.isSprite&&writer.objects.has(src))pairs.set(o,writer.objects.get(src));
  }
  pairs.set(app.camera,'');
  return {pairs,preview:new Map(matches).get(board)};
}

function fitDrifts(series,elapsed){
  const result=[];
  for(const {node,x} of series){
    const a=x[1]-x[0],b=x[2]-x[1],c=x[3]-x[2];
    if(Math.abs(b)<1e-6)continue;
    const speed=Math.acos((a+c)/(2*b));
    const amplitude=a/(Math.sin(speed*(elapsed+1))-Math.sin(speed*elapsed));
    const origin=x[0]-amplitude*Math.sin(speed*elapsed);
    if(Number.isFinite(speed)&&speed>0&&x.every((v,i)=>Math.abs(v-origin-amplitude*Math.sin(speed*(i+elapsed)))<1e-4))
      result.push({node,x:origin,amplitude,speed});
  }
  return result;
}

export async function probeConnectors(ctx){
  let {app,eye}=ctx;
  const {writer,scene,camera,view,win,live,read,shown,controls,profile,step,el,render}=ctx;
  let slots=findSlots(app.scene);
  if(slots.size<2||slots.size>96)return;
  const groups=new Map();
  for(const x of controls.filter(x=>x.r.kind==='button'&&shown(live(x)))){
    if(!groups.has(x.r.parent))groups.set(x.r.parent,[]);
    groups.get(x.r.parent).push(x);
  }
  const buttons=[...groups.values()].find(g=>g.length>=4&&g.some(x=>/^[[(]?\d(?=\s|$|[\])])/.test(live(x).getAttribute('aria-keyshortcuts')||read(live(x)))));
  if(!buttons)return;
  const host=live(buttons[0]).parentElement;
  const all=()=>Array.from(host.children).filter(b=>b.tagName==='BUTTON');
  const labels=all().map(read);
  const bar=Array.from(win.document.querySelectorAll('progress')).find(shown);
  const owner=bar&&controls.find(x=>live(x)===bar.parentElement);
  if(!owner||labels.length!==buttons.length)return;
  const hud=controls.filter(x=>bar.parentElement.contains(live(x)));
  const value=hud.find(x=>x.r.kind==='label'&&/^0\s*\/\s*\d+$/.test(read(live(x))));
  const label=hud.find(x=>x!==value&&x.r.kind==='label'&&live(x).parentElement===live(value||owner).parentElement);
  const hint=hud.find(x=>live(x).parentElement===bar.parentElement&&read(live(x))&&!live(x).contains(live(label||owner)));
  if(!label||!value||!hint)return;
  const text=()=>read(live(hint)),score=()=>numbers(read(live(value)));
  const click=i=>all()[i].click();
  const codes=await probeKeyCodes(win);
  const actions=buttons.map(({r},i)=>{
    const label=labels[i],key=(all()[i].getAttribute('aria-keyshortcuts')||label).match(/^[[(]?([a-z]|\d)(?=\s|$|[\])])/i)?.[1];
    return {id:r.id,key:r.key,label,code:key?(/^\d$/.test(key)?'Alpha'+key:key.toUpperCase()):'' ,op:'',kind:-1};
  });
  const selects=actions.filter(a=>a.code.startsWith('Alpha'));
  const test=actions.findIndex(a=>!a.code);
  if(test<0||selects.length+3!==actions.length)return;
  const invoke=()=>click(test);
  const table=topology(win,invoke,slots);
  if(!table)return;
  function tap(code){
    for(const type of ['keydown','keyup'])view.dispatchEvent(new win.KeyboardEvent(type,{code,key:eventKey(code),bubbles:true,cancelable:true}));
  }
  const available=codes.filter(code=>!actions.some(a=>a.code===nativeKey(code)));
  for(const code of available){
    if(topology(win,()=>tap(code),slots)){actions[test].code=nativeKey(code);break;}
  }
  const assets=pendingAssets(writer,scene,camera);
  const sorted=()=>[...slots.values()].sort((a,b)=>a.number-b.number);
  let pads=sorted(),board=pads[0].pivot.parent,{pairs,preview}=dynamicMap(writer,scene,camera,app,board);
  check(preview&&pads.every((p,i)=>p.pivot.parent===board&&p.number===i+1),'预览与交互场景不对应');
  const grid={preview,actions,stages:[],pieces:[],errors:[fmt(text())],labelKey:label.r.key,valueKey:value.r.key,hintKey:hint.r.key,
    progress:progressData(bar,owner),valueFormat:read(live(value)).replace(/^0/,'{used}').replace(/\d+$/,'{total}'),noCast:[],drifts:[]};
  const originals=new Map([...writer.objects].map(([o,id])=>[id,o]));
  const dynamic=()=>Array.from(pairs).filter(([o,id])=>!o.isLight&&!o.isSprite);
  for(const [o,id] of pairs)if(originals.get(id)?.castShadow&&!o.castShadow)grid.noCast.push(id);
  const style=i=>css(win.getComputedStyle(all()[i]));
  grid.normal=style(test);
  actions[test].op='test';
  selects.forEach((a,kind)=>Object.assign(a,{op:'select',kind}));
  const pick=(p,button=0)=>{
    eye.updateMatrixWorld();p.pick.updateWorldMatrix(true,false);
    const ndc=p.pick.getWorldPosition(eye.position.clone()).project(eye),rect=view.getBoundingClientRect();
    view.dispatchEvent(new win.PointerEvent(button<0?'pointermove':'pointerdown',{clientX:rect.x+rect.width*(1+ndc.x)/2,
      clientY:rect.y+rect.height*(1-ndc.y)/2,button:Math.max(0,button),pointerId:1,pointerType:'mouse',bubbles:true,cancelable:true}));
  };
  const model=p=>p.pivot.children.find(o=>o!==p.pick&&o!==p.label&&o!==p.ring);
  const choose=k=>click(actions.indexOf(selects[k]));
  const p=pads[0];
  step(1);
  grid.invalid=tint(p.ring.material);grid.empty=tint(pads[1].ring.material);grid.labelY=p.label.position.y;
  const series=Array.from(pairs).filter(([o])=>o.isSprite).map(([o,node])=>({o,node,x:[]}));
  const pulse=[];
  for(let i=0;i<=160;i++){
    if(i%40===0)for(const d of series)d.x.push(d.o.position.x);
    pulse.push(p.ring.material.opacity);step(1);
  }
  grid.drifts=fitDrifts(series,.15);
  const frequency=Math.acos((pulse[3]-pulse[2]+pulse[1]-pulse[0])/(2*(pulse[2]-pulse[1])))*20;
  if(Number.isFinite(frequency)){
    grid.blinkBase=Math.min(...pulse);grid.blinkRange=Math.max(...pulse)-grid.blinkBase;grid.blinkRate=frequency;
  }
  choose(0);grid.selected=style(actions.indexOf(selects[0]));
  pick(p,-1);check(model(p),'投影未命中可建造点');
  for(const [i,a] of actions.entries())if(!a.op){
    click(i);
    if(!model(p)){a.op='remove';grid.removeHint=text();click(i);}
    else a.op='rotate';
  }
  const turn=actions.findIndex(a=>a.op==='rotate');
  check(turn>=0&&grid.removeHint,'未验证拆除和旋转');
  const spin=()=>click(turn);
  // Return to the original orientation via a clean restart.
  function reset(){
    const before=new Set(win.__threeUnityScenes.map(r=>r.scene));
    app.renderer.render=render;
    try{el.click();step(1);}finally{app.renderer.render=()=>{};}
    app=win.__threeUnityScenes.find(r=>!before.has(r.scene)&&r.camera?.isPerspectiveCamera&&r.renderer?.domElement===view);
    check(app,'无法重置');
    eye=app.camera;app.renderer.render=()=>{};step(1);
    refresh();
  }
  function refresh(){
    slots=findSlots(app.scene);pads=sorted();board=pads[0].pivot.parent;
    pairs=dynamicMap(writer,scene,camera,app,board).pairs;
  }
  const missing=grid.errors[0];
  function detectPieces(){
    const pad=pads[0],data=[...slots].find(([,s])=>s===pad)[0],graph=topology(win,invoke,slots);
    for(let k=0;k<selects.length;k++){
      choose(k);
      const piece={variants:[]};
      let angle;
      for(let i=0;i<12;i++){
        choose(k);
        const hint=text();
        if(i===0){
          pick(pad,-1);
          check(model(pad),'缺少预览件');
          piece.ghost=assets.save(model(pad),assets.parent,true);
        }
        pick(pad);
        check(score()[0]===1&&model(pad),'未生成可编辑件');
        const rotation=rot(model(pad).quaternion);
        if(i===0){
          piece.template=assets.save(model(pad),assets.parent,true);piece.placed=fmt(text());
          grid.placedY=pad.label.position.y;
          step(1);grid.hover=tint(pad.ring.material);
          pick(pads[1],-1);step(1);grid.placed=tint(pad.ring.material);
        }
        const ports=graph.portAt(data),signature=JSON.stringify(ports);
        if(!angle)angle=signature;
        else if(signature===angle){pick(pad,2);break;}
        piece.variants.push({rotation,ports,hint});
        pick(pad,2);grid.removed=fmt(text());spin();
      }
      check(piece.variants.length>=2&&piece.variants.length<12,'未找到可重复的旋转周期');
      grid.pieces.push(piece);
    }
    grid.turns=grid.pieces[0].variants.length;
    check(grid.pieces.every(x=>x.variants.length===grid.turns),'旋转周期不统一');
    const heights=grid.pieces.flatMap(x=>x.variants.flatMap(v=>v.ports.map(p=>p.height)));
    const delta=Math.min(...heights.flatMap(a=>heights.map(b=>Math.abs(a-b))).filter(x=>x>1e-5));
    grid.tolerance=Number.isFinite(delta)?delta/100:1e-5;
  }
  reset();detectPieces();
  const checkKey=(code,key)=>view.dispatchEvent(new win.KeyboardEvent('keydown',{bubbles:true,cancelable:true,code,key}));
  for(const a of actions){
    if(a.op==='test')continue;
    const code=a.code.startsWith('Alpha')?'Digit'+a.code.slice(5):'Key'+a.code;
    checkKey(code,code.slice(-1).toLowerCase());
    view.dispatchEvent(new win.KeyboardEvent('keyup',{bubbles:true,code,key:code.slice(-1).toLowerCase()}));
    if(a.op==='select')check(text()===grid.pieces[a.kind].variants[0].hint,'数字键不对应按钮');
    if(a.op==='rotate')check(text()===grid.pieces.at(-1).variants[1].hint,'旋转键不对应按钮');
    if(a.op==='remove')check(text()===grid.removeHint,'快捷键不对应拆除');
  }
  // Get failure messages by making controlled edits at the first frontier.
  reset();
  const first=table.nodes.find(x=>x.number===1),start=table.nodes.find(x=>x.start);
  const back=v=>v.ports.find(o=>o.dx===start.x-first.x&&o.dz===start.z-first.z);
  const failures=[missing];
  for(let k=0;k<grid.pieces.length;k++){
    for(const v of grid.pieces[k].variants){
      choose(k);pick(pads[0]);invoke();
      const edge=back(v);
      if(!edge)failures[1]=fmt(text());
      else if(Math.abs(first.y+edge.height-start.y)>grid.tolerance)failures[2]=fmt(text());
      else if(numbers(text())[0]===1)failures[3]=fmt(text());
      pick(pads[0],2);spin();
    }
  }
  grid.errors=Array.from({length:4},(_,i)=>failures[i]||missing);
  const initialLights=new Map(),initialEmissions=new Map(),moving=new Set();
  const againCandidates=controls.filter(x=>x.r.kind==='button'&&!shown(live(x))&&!buttons.includes(x));
  const again=()=>againCandidates.find(x=>shown(live(x)));
  let ticks=0;
  function makeStage(){
    const brief=text(),title=read(live(label)),budget=score()[1],refs=new Map();
    check(score()[0]===0&&budget>0&&budget<=pads.length,'无法确认限额');
    const root=assets.save(board,assets.parent,true,refs);
    const graph=topology(win,invoke,slots);
    check(graph,'无法确认后续阶段');
    for(const node of graph.nodes)if(node.number){
      const {pick,ring,label}=pads[node.number-1];
      Object.assign(node,{pickId:refs.get(pick),ringId:refs.get(ring),labelId:refs.get(label),radius:pick.geometry.parameters.radius});
    }
    const s={root,nodes:graph.nodes,label:title,budget,brief,routes:[],hints:[],initial:[],lights:[],emissions:[]};
    for(const [o,id] of pairs){
      if(o.isLight){
        const light={node:id,color:o.color.toArray(),intensity:o.intensity,range:o.distance||0,decay:o.decay||0};
        if(!grid.stages.length)initialLights.set(id,light);
        if(JSON.stringify(initialLights.get(id))!==JSON.stringify(light)){
          if(!grid.stages[0].lights.some(l=>l.node===id))grid.stages[0].lights.push(initialLights.get(id));
          s.lights.push(light);
        }
      }
      if(o.material?.emissive&&originals.get(id)?.material?.emissive){
        const em={node:id,color:rawEmission(o.material)};
        if(!grid.stages.length)initialEmissions.set(id,em);
        if(!equal(initialEmissions.get(id).color,em.color)){
          if(!grid.stages[0].emissions.some(l=>l.node===id))grid.stages[0].emissions.push(initialEmissions.get(id));
          s.emissions.push(em);
        }
      }
    }
    for(const [o,id] of dynamic()){
      const ref=originals.get(id);
      if(!id||moving.has(id)||ref&&!equal(pose(o),pose(ref)))s.initial.push(kv(o,id));
    }
    for(let k=0;k<selects.length;k++){
      choose(k);
      for(let r=0;r<grid.turns;r++){s.hints.push(text());spin();}
    }
    if(budget<pads.length){
      choose(0);
      for(let i=0;i<=budget;i++)pick(pads[i]);
      check(score()[0]===budget,'超出限额仍可放置');
      grid.limit=text();
      for(let i=0;i<budget;i++)pick(pads[i],2);
    }
    return {s,refs};
  }
  function applySolution(solution){
    let angle=0;
    for(const {number,kind,turn} of solution.choices){
      choose(kind);
      while(angle!==turn){spin();angle=(angle+1)%grid.turns;}
      pick(pads[number-1]);
    }
    check(score()[0]===solution.choices.length,'未能放置全部候选件');
    invoke();
    check(score()[0]===0,'原始规则拒绝候选路径');
  }
  function through(index){
    reset();ticks=1;
    for(let i=0;i<index;i++){
      const previous=grid.stages[i];
      applySolution(previous.candidates[0]);
      const n=previous.routes[0].frames;step(n);ticks+=n;
      check(all().length===1,'无法复现前一阶段');
      click(0);step(1);ticks++;refresh();
    }
  }
  function sampleRoute(s,refs,solution){
    const watched=dynamic().map(([o,node])=>({o,node,base:pose(o),initial:kv(o,node)}));
    const local=new Map();
    if(refs.has(board)){
      board.traverse(o=>{if(refs.has(o))local.set(o,refs.get(o));});
    }else{
      // A new run has different object identities but the hierarchy is
      // verified by structural position, not the sequence of generated ids.
      const originals=[...refs.keys()];
      let j=0;board.traverse(o=>{const orig=originals[j++];check(orig?.type===o.type,'阶段重建结构不一致');local.set(o,refs.get(orig));});
    }
    const before=new Set();board.traverse(o=>before.add(o));
    applySolution(solution);
    board.traverse(o=>before.add(o));
    s.walkLabel=read(live(label));
    const route={path:solution.path,events:[],frames:0,tracks:[],startTime:ticks/40};
    let last=null,target=null;
    const focus=[],look=eye.lookAt;
    const snap=i=>{
      focus.push(...(target||[0,0,0]));
      const hint=text(),count=score()[0];
      if(last!==hint||route.events.at(-1)?.count!==count){
        const event={frame:i,hint,count};
        board.traverse(o=>{
          if(!before.has(o)&&local.has(o.parent))event.show=assets.save(o,local.get(o.parent),true);
          before.add(o);
        });
        route.events.push(event);last=hint;
      }
      for(const track of watched){
        const v=pose(track.o);
        if(!track.samples&&!equal(track.base,v)){
          track.samples=[];
          for(let j=0;j<i;j++)track.samples.push(...track.base);
        }
        if(track.samples)track.samples.push(...v.map(n=>+n.toFixed(7)));
      }
    };
    snap(0);
    try{
      eye.lookAt=function(x,y,z){
        target=x?.isVector3?xyz(x):[x,y,-z];
        return look.apply(this,arguments);
      };
      for(let i=1;i<=2400;i++){
        step(1);ticks++;snap(i);
        if(i===1)grid.walkingAlpha=pads[0].label.material.opacity;
        if(again()||all().length===1){route.frames=i;break;}
      }
    }finally{eye.lookAt=look;}
    check(route.frames>0,'未观察到关卡结束');
    for(const {node,samples,initial} of watched)if(samples){
      moving.add(node);
      if(!s.initial.some(t=>t.node===node))s.initial.push(initial);
      route.tracks.push({node,samples,focus:!node&&target?focus:undefined});
    }
    check(route.tracks.length,'有效路径没有运动');
    s.routes.push(route);
  }
  for(let index=0;index<12;index++){
    through(index);
    const {s,refs}=makeStage();
    const solutions=pathsFor(s.nodes,grid.pieces,s.budget,grid.tolerance);
    check(solutions.length>0,'无法生成可复测的有效路径');
    s.candidates=solutions;grid.stages.push(s);
    for(const [i,solution] of solutions.entries()){
      if(i)through(index);
      sampleRoute(s,refs,solution);
    }
    const done=again();
    if(done){
      const panel=controls.find(x=>x.r.key===done.r.parent);
      const winPanel=panelData(live(done),read,[],-1);
      check(winPanel&&panel,'未找到可编辑结算面板');
      Object.assign(grid,{again:done.r.id,againKey:done.r.key,panel:panel.r.key,overlay:panel.r.parent,win:winPanel});
      break;
    }
    const next=all()[0],b=next.getBoundingClientRect(),h=host.parentElement.getBoundingClientRect();
    s.next={...actions[0],code:'',label:read(next),op:'next',x:(b.x-h.x)/h.width,y:(b.y-h.y)/h.height,w:b.width/h.width,h:b.height/h.height};
    for(const code of codes){
      tap(code);
      if(all().length===actions.length&&!all().includes(next)){s.next.code=nativeKey(code);break;}
    }
  }
  check(grid.win,'未确认最终结算');
  for(const s of grid.stages)delete s.candidates;
  await assets.commit();
  return {profile:{...profile,grid,keys:actions.filter(a=>a.code).map(a=>({code:a.code})),clocks:[]},motion:[]};
}
