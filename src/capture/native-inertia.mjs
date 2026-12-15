import {matchNodes} from './native-control-effects.mjs';
import {panelData} from './native-collection.mjs';
import {progressData} from './native-course.mjs';

const rate=40, dt=1/rate;
const requireTest=(value,why)=>{if(!value)throw Error(why);};
const near=(a,b,tol=1e-6)=>Math.abs(a-b)<tol;
const round=x=>Math.round(x*1e6)/1e6;
const pos=p=>[p.x,p.y,-p.z],rot=q=>[-q.x,-q.y,q.z,q.w];
function bindReset(vector,reset){
  const seen=new Set(),proto=vector.constructor.prototype,old=new Map();
  try{
    for(const key of ['set','fromArray']){
      const fn=proto[key];
      old.set(key,fn);
      proto[key]=function(...args){
        if(seen.size<2048)seen.add(this);
        return fn.apply(this,args);
      };
    }
    reset();
  }finally{for(const [key,fn] of old)proto[key]=fn;}
  return [...seen];
}

// A periodic scale must fit the complete sampled sequence, including extrema.
function pulse(nodes,step,elapsed){
  const paths=nodes.filter(([o])=>o?.scale&&o.scale.x===o.scale.y).map(([o,id])=>({o,id,y:[]}));
  for(let i=0;i<96;i++){for(const p of paths)p.y.push(p.o.scale.x);step(1);}
  for(const {o,id,y} of paths){
    if(o.scale.x!==o.scale.y||o.scale.y!==o.scale.z||Math.max(...y)-Math.min(...y)<.001)continue;
    const d=y.slice(1).map((v,i)=>v-y[i]);
    let xx=0,xy=0;
    for(let i=1;i<d.length-1;i++){xx+=2*d[i]**2;xy+=d[i]*(d[i-1]+d[i+1]);}
    const w=Math.acos(xy/xx);
    if(!(w>.005&&w<2))continue;
    const base=(y[0]+y[2]-2*y[1]*Math.cos(w))/(2-2*Math.cos(w));
    const a=y[0]-base,b=(y[1]-base-a*Math.cos(w))/Math.sin(w);
    if(y.every((s,i)=>near(s,base+a*Math.cos(w*i)+b*Math.sin(w*i))))
      return {pulseNode:id,pulse:[base,Math.hypot(a,b),w*rate,Math.atan2(a,b)-elapsed*w]};
  }
}

function measure({body,pivot,input,step,reset,resetCode,refs,radius,candidates,movement}){
  const start=body.position.clone();
  const state=refs.filter(v=>near(v.x,start.x)&&near(v.y,start.z));
  const idle=refs.filter(v=>!v.x&&!v.y);
  requireTest(state.length&&idle.length>=2,'没有独立的平面状态');
  function move(code,n=1,brake=''){
    if(brake)input(brake,true);
    input(code,true);
    try{step(n);}finally{input(code,false);if(brake)input(brake,false);}
  }
  // Derive the calibration axis from the measured displacement.
  const positive=movement.find(code=>{
    reset();move(code);
    return body.position.x>start.x+1e-7&&near(body.position.z,start.z)&&pivot.rotation.z<0;
  });
  requireTest(positive,'未找到正向水平输入');
  reset();
  function sample(){
    const x=body.position.x;
    move(positive);
    return {d:body.position.x-x,a:-pivot.rotation.z};
  }
  const first=sample(),v=first.d/dt;
  const point=state.find(p=>near(p.x,body.position.x));
  const speed=idle.find(p=>near(p.x,v)&&!p.y);
  const second=sample(),q=second.a/first.a-1,damp=second.d/first.d-1-q;
  const tilt=idle.find(p=>p!==speed&&near(p.x,1-q*q)&&!p.y);
  requireTest(point&&speed&&tilt&&first.d>0&&first.a>0&&q>0&&q<1&&damp>0&&damp<1,'加速度模型不匹配');
  const acceleration=round(v/((1-q)*dt*damp)),angle=round(first.a/(1-q));
  const at=(x,z,vx=0,vz=0)=>{point.set(x,z);speed.set(vx,vz);tilt.set(0,0);step(1);};
  const origin=()=>at(start.x,start.z);
  const keys=[];
  for(const code of movement){
    origin();
    const initial=body.quaternion.clone();
    move(code);
    const dx=body.position.x-start.x,dz=body.position.z-start.z;
    const right=Math.round(dx/first.d),forward=-Math.round(dz/first.d);
    if(!right&&!forward)continue;
    requireTest(near(dx,right*first.d)&&near(dz,-forward*first.d)&&Math.abs(right)+Math.abs(forward)===1
      &&near(pivot.rotation.z,-right*first.a)&&near(pivot.rotation.x,-forward*first.a)
      &&near(initial.angleTo(body.quaternion),first.d/radius),'倾斜方向或滚动半径不匹配');
    keys.push({code:code.replace('Key',''),right,forward});
  }
  requireTest(new Set(keys.map(k=>[k.right,k.forward].join())).size===4,'缺少双向按键');
  const key=k=>k.code.length===1?'Key'+k.code:k.code;
  const axis=(x,z)=>key(keys.find(k=>k.right===x&&k.forward===-z));
  let stopDamp=damp,brakeCode='';
  for(const code of candidates.filter(c=>c!==resetCode&&!keys.some(k=>key(k)===c)).slice(0,12)){
    origin();move(positive,1,code);
    const measured=speed.x/v*damp;
    if(measured>0&&measured<damp-1e-6){stopDamp=measured;brakeCode=code;break;}
  }
  requireTest(stopDamp>0&&stopDamp<=damp+1e-6,'阻尼测量失败');
  origin();
  let x=start.x,z=start.z,vx=0,vz=0,tx=0,tz=0;
  for(const [a,b,brake,n] of [[1,-1,false,9],[0,0,true,5],[-1,1,true,7],[0,0,false,12]]){
    const held=[a&&axis(a,0),b&&axis(0,b),brake&&brakeCode].filter(Boolean);
    try{
      for(const code of held)input(code,true);
      for(let i=0;i<n;i++){
        tx=tx*q+a*(1-q);tz=tz*q+b*(1-q);
        vx=(vx+tx*acceleration*dt)*(brake?stopDamp:damp);vz=(vz+tz*acceleration*dt)*(brake?stopDamp:damp);
        x+=vx*dt;z+=vz*dt;step(1);
        requireTest(near(body.position.x,x)&&near(body.position.z,z)&&near(pivot.rotation.x,tz*angle)
          &&near(pivot.rotation.z,-tx*angle),'转向、持续运动或制动未通过复测');
      }
    }finally{for(const code of held)input(code,false);}
  }
  reset();
  requireTest(body.position.distanceTo(start)<1e-6&&!speed.length()&&!tilt.length(),'复位行为不一致');
  return {at,damp,point,speed,keys,model:{rate,angle,radius,reset:resetCode,brake:brakeCode,
    smoothing:round(-Math.log(q)*rate),acceleration,damping:round(-Math.log(damp)*rate),braking:round(-Math.log(stopDamp)*rate)}};
}

function bounds(mesh){
  const g=mesh.geometry;
  if(!g||!mesh.visible||mesh.children.length||!near(Math.abs(mesh.quaternion.w),1))return;
  if(!g.boundingBox)g.computeBoundingBox();
  const {min,max}=g.boundingBox,s=mesh.scale,p=mesh.position;
  if(!near(min.x,-max.x)||!near(min.z,-max.z))return;
  const width=round((max.x-min.x)*s.x),depth=round((max.z-min.z)*s.z);
  return {width,depth,x:p.x,z:p.z,top:p.y+max.y*s.y,bottom:p.y+min.y*s.y};
}

function boundary(test,high){
  let low=0;
  requireTest(!test(high)&&test(0),'没有找到可复测的边界');
  for(let i=0;i<22;i++){
    const x=(low+high)/2;
    if(test(x))low=x;else high=x;
  }
  return round((low+high)/2);
}

// Nothing is added to the writer until the isolated scene has completed,
// including the terminal UI. Reuse source textures, even across stage resets.
async function appendStages(writer,camera,stages,snapshots,pivotNode,materials){
  const textures=writer.textures.length;
  const save=(mesh,parent)=>{
    mesh.updateMatrix();
    if(materials.has(mesh.material))mesh.material=materials.get(mesh.material);
    return writer.record(mesh,parent,camera).id;
  };
  for(let i=0;i<stages.length;i++){
    const stage=stages[i],{copy,active}=snapshots[i];
    if(i){
      copy.visible=false;
      copy.name=copy.name||'Stage '+(i+1);
      stage.node=save(copy,pivotNode);
      const ids=copy.children.map(mesh=>save(mesh,stage.node));
      for(const item of [...stage.pads,...stage.walls,...stage.switches])item.node=ids[item.node];
    }
    for(const [j,mesh] of active.entries()){
      mesh.visible=false;
      stage.switches[j].activeNode=save(mesh,stage.node);
    }
    await writer.bin.flush();
  }
  if(writer.textures.length>textures)await writer.writeTextures(textures);
}

// Classify by verified motion and physical responses. No title, DOM class,
// asset name, level count, key path through a level or source text is required.
export async function probeInertia({writer,scene,camera,app,eye,profile,shownNow,read,live,input,step,tick,controls,shown,win,candidates,movement}){
  const pairs=matchNodes(writer,scene,camera,app).filter(([o])=>o);
  const ids=new Map(pairs);
  const bodies=pairs.filter(([o])=>o.isGroup&&o.parent?.isGroup&&o.position.y>0&&
    o.children.some(m=>m.geometry?.type==='SphereGeometry'&&m.position.length()<1e-6&&near(m.geometry.parameters.radius,o.position.y)));
  if(bodies.length!==1)return;
  const [body,node]=bodies[0],pivot=body.parent,radius=body.position.y;
  const vector=pairs.map(([o])=>o.material?.normalScale||o.material?.map?.offset||o.shadow?.mapSize).find(v=>v?.isVector2);
  const groups=pivot.children.filter(g=>g!==body&&g.isGroup&&g.children.length&&ids.has(g));
  if(!vector||!ids.has(pivot)||groups.length<2||!near(pivot.quaternion.w,1))return;
  const children=groups.map(g=>g.children.slice()),start=pos(body.position),rotation=rot(body.quaternion);
  let refs=[];
  const tap=code=>{input(code,true);input(code,false);};
  const resetCode=candidates.filter(c=>!movement.includes(c)).slice(0,16).find(code=>{
    refs=bindReset(vector,()=>tap(code));
    return refs.length>=3&&groups.some((g,i)=>g.children.length&&g.children.every((m,j)=>m!==children[i][j]));
  });
  requireTest(resetCode,'未验证重建及状态复位快捷键');
  const reset=()=>tap(resetCode);
  const tables=groups.filter((g,i)=>g.children.length===children[i].length&&g.children.every((m,j)=>m.isMesh&&m!==children[i][j]));
  requireTest(tables.length===1&&tables[0].position.length()<1e-6&&near(tables[0].quaternion.w,1),'无法唯一识别重建的平面');
  const table=tables[0],initial=children[groups.indexOf(table)];
  const materialMap=new Map(),originals=new Map([...writer.objects].map(([o,id])=>[id,o]));
  for(const m of initial){
    const orig=originals.get(ids.get(m));
    requireTest(orig?.isMesh&&orig.material?.type===m.material.type&&orig.geometry.type===m.geometry.type,'初始几何顺序不一致');
    materialMap.set(m.material,orig.material);
  }
  const goals=groups.filter(g=>g!==table&&Math.abs(g.position.y)<radius&&g.children.some(m=>m.geometry?.parameters?.radius));
  requireTest(goals.length===1,'目标不唯一');
  const goal=goals[0],pulseData=pulse(pairs,step,5);
  const {at,damp,speed,keys,model}=measure({body,pivot,input,step,reset,resetCode,refs,radius,candidates,movement});
  Object.assign(model,pulseData,{pivotNode:ids.get(pivot),goalNode:ids.get(goal),stages:[]});
  const labels=shownNow.filter(x=>x.r.kind==='label'&&read(live(x)));
  const buttons=controls.filter(x=>x.r.kind==='button'&&!shown(live(x)));
  const bar=[...win.document.querySelectorAll('progress')].find(shown);
  const parent=bar&&controls.find(x=>live(x)===bar.parentElement);
  if(parent)model.progress=progressData(bar,parent);
  const labelsBefore=labels.map(x=>read(live(x)));
  const supports=()=>table.children.map(bounds).filter(b=>b&&Math.abs(b.top)<.001&&b.bottom<-radius*.1);
  const inside=(x,z)=>supports().some(b=>Math.abs(x-b.x)<b.width/2&&Math.abs(z-b.z)<b.depth/2);
  requireTest(inside(start[0],-start[2]),'起点不在承托面上');
  const outside=Math.max(...supports().map(b=>b.x+b.width/2))+radius*3;
  function drop(refine=false){
    const heights=[];
    at(outside,-start[2]);
    for(let i=0;i<200;i++){
      if(refine&&i===model.drop.length){
        for(let k=1;k<=251;k++){
          const y=body.position.y;
          tick(.1);
          if(near(body.position.x,start[0])&&near(body.position.y,start[1])){
            model.dropTime=round(i*dt+(k-.5)*.0001);
            model.dropEnd=y;
            return heights;
          }
        }
        throw Error('跌落计时随帧率变化');
      }
      step(1);
      if(near(body.position.x,start[0])&&near(body.position.y,start[1]))return heights;
      heights.push(body.position.y);
    }
    throw Error('离开承托面后没有复位');
  }
  model.drop=drop();
  const hint=labels.find((x,i)=>read(live(x))!==labelsBefore[i]);
  requireTest(hint&&model.drop.length>1&&model.drop.at(-1)<0,'未测到跌落反馈');
  const raw=()=>read(live(hint)),base=labelsBefore[labels.indexOf(hint)],first=raw();
  const nextDrop=drop(true),second=raw();
  requireTest(nextDrop.length===model.drop.length&&nextDrop.every((v,i)=>near(v,model.drop[i]))&&first.startsWith(base)&&
    first.slice(base.length).replace(/\b1\b/,'2')===second.slice(base.length)&&first!==second,'计数或跌落曲线不一致');
  const suffix=second.slice(base.length),fallSuffix=suffix.replace(/\b2\b/,'{count}');
  const message=()=>raw().endsWith(suffix)?raw().slice(0,-suffix.length):raw();
  const blocked=(x,z)=>{
    at(x,z,1);
    if(speed.x<0&&near(body.position.x,x)){
      const r=round(-speed.x/damp);
      requireTest(r>0&&r<=1&&near(model.rebound??r,r),'回弹系数不稳定');
      model.rebound=r;
      return true;
    }
    requireTest(near(speed.x,damp),'速度未按已识别的阻尼变化');
    return false;
  };
  const snapshots=[];
  for(let index=0;index<16;index++){
    reset();
    const current=pos(body.position),gx=goal.position.x,gz=goal.position.z;
    const stage={node:ids.get(table),start:current,goal:pos(goal.position),pads:[],walls:[],switches:[],
      progress:bar?bar.value/bar.max:0,labels:labels.map(x=>({key:x.r.key,text:x===hint?message():read(live(x))})),
      hints:[],hintKey:hint.r.key,fallSuffix};
    const layout=table.children.map(bounds);
    requireTest(layout.length<2048&&table.children.every(m=>m.isMesh&&!m.children.length),'阶段超出平面模型边界');
    const nodeId=i=>index?i:ids.get(initial[i]);
    const candidates=[];
    for(const [i,b] of layout.entries()){
      if(!b)continue;
      const {width,depth,top,bottom}=b;
      if(Math.abs(top)<.001&&bottom<-radius*.1)stage.pads.push({node:nodeId(i),width,depth});
      if(top>radius*.5&&bottom<radius*.1&&bottom>-radius*.1)candidates.push(i);
    }
    for(const i of candidates.sort((a,b)=>layout[b].width*layout[b].depth-layout[a].width*layout[a].depth)){
      const {width,depth,x,z}=layout[i];
      if(!inside(x,z)||!blocked(x,z))continue;
      const high=radius*2;
      const horizontal=inside(x-width/2-high,z);
      const test=d=>horizontal?blocked(x-width/2-d-dt*damp,z):blocked(x,z-depth/2-d);
      if(!horizontal&&!inside(x,z-depth/2-high))continue;
      if(test(high)||!test(0))continue;
      const m=boundary(test,high);
      if(model.margin!=null&&!near(model.margin,m,2e-5))continue;
      model.margin??=m;
      stage.walls.push({node:nodeId(i),width,depth,gate:false,i});
    }
    requireTest(stage.pads.length&&inside(gx,gz)&&inside(current[0],-current[2]),'未识别起点或终点承托面');
    // Locate radial state transitions by material identity and a real HUD
    // change. Recreate the geometry after each successful positive test.
    const marks=[];
    for(let i=0;i<layout.length;i++){
      const p=table.children[i].position;
      if(!(p.y>0&&p.y<radius*.5&&inside(p.x,p.z))||marks.some(m=>near(p.x,m.x)&&near(p.z,m.z)))continue;
      const x=p.x,z=p.z;
      if(!table.children[i].geometry.parameters?.radius&&!table.children[i].geometry.parameters?.radiusTop)continue;
      const detect=d=>{
        const mesh=table.children[i],mat=mesh.material,msg=message();
        at(x+d,z);
        const hit=mat!==mesh.material&&msg!==message();
        reset();
        return hit;
      };
      if(!detect(0))continue;
      const high=radius*2;
      requireTest(inside(x+high,z),'无法测量开关半径');
      const range=boundary(detect,high);
      marks.push({i,x,z,range});
    }
    function activate(){
      for(const m of marks)at(m.x,m.z);
    }
    const finishAt=d=>{
      reset();activate();
      const msg=message();
      at(gx+d,gz);
      return message()!==msg&&near(body.position.x,gx)&&near(body.position.z,gz);
    };
    requireTest(inside(gx+radius*2,gz),'终点邻域不可测量');
    stage.distance=boundary(finishAt,radius*2);
    reset();
    const active=[],copy=table.clone();
    for(const mark of marks){
      const mesh=table.children[mark.i],mat=mesh.material;
      at(mark.x,mark.z);
      requireTest(mesh.material!==mat,'未能复现响应材质');
      active.push(mesh.clone());
      stage.switches.push({node:nodeId(mark.i),range:mark.range});
      stage.hints.push(message());
    }
    for(const wall of stage.walls){
      const mesh=table.children[wall.i],b=layout[wall.i];
      if(!near(mesh.position.y,copy.children[wall.i].position.y)){
        const lower=[mesh.position.y];
        for(let n=0;n<240;n++){
          step(1);
          if(near(mesh.position.y,lower.at(-1)))break;
          lower.push(mesh.position.y);
        }
        requireTest(marks.length&&lower.length<241&&!blocked(b.x,b.z),'活动挡板未开放');
        wall.gate=true;wall.lower=lower;
      }else requireTest(blocked(b.x,b.z),'固定障碍未通过复测');
      delete wall.i;
    }
    snapshots.push({copy,active});model.stages.push(stage);
    const last=table.children[0];
    at(gx,gz);
    stage.completed=message();
    const heights=[];
    let again;
    for(let n=0;n<240;n++){
      if(model.sink&&n===model.sink.length){
        for(let k=1;k<=251;k++){
          const y=body.position.y;
          tick(.1);
          if(table.children[0]!==last||buttons.some(x=>shown(live(x)))){
            const end=round(n*dt+(k-.5)*.0001);
            requireTest(near(model.sinkTime??end,end,.0002),'切换计时不一致');
            model.sinkTime=end;model.sinkEnd=y;break;
          }
        }
      }else step(1);
      again=buttons.find(x=>shown(live(x)));
      if(again||table.children[0]!==last)break;
      heights.push(body.position.y);
    }
    requireTest(heights.length>0&&heights.length<240&&(!model.sink||
      heights.length===model.sink.length&&heights.every((v,i)=>near(model.sink[i],v))),'终点过渡不一致');
    model.sink=heights;
    if(again){
      const panel=controls.find(x=>x.r.key===again.r.parent),cover=controls.find(x=>x.r.key===panel?.r.parent);
      const winPanel=panelData(live(again),read,[],2);
      requireTest(cover&&panel&&winPanel,'无法提取结算面板');
      Object.assign(model,{again:again.r.id,againKey:again.r.key,panel:panel.r.key,overlay:cover.r.key,win:winPanel});
      break;
    }
  }
  requireTest(model.win&&model.margin!=null&&model.rebound!=null,'没有检测到完整的关卡终点或障碍');
  try{await appendStages(writer,camera,model.stages,snapshots,ids.get(pivot),materialMap);}
  catch(e){e.committing=true;throw e;}
  const actor={node,position:start,rotation,camera:pos(eye.position),look:rot(eye.quaternion),fov:eye.fov,
    lines:[],timers:[],joints:[],streams:[],inertia:model};
  return {profile:{...profile,keys,actor,clocks:[]},motion:[]};
}
