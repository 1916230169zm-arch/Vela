// Recover a bounded planar controller from input/output traces. Do not
// inspect script variables, mutate the actor, or teleport for calibration.
import {probeKeyCodes,eventKey} from './native-probe-keys.mjs';
import {openControlProbe,closeControlProbe,preserveProbeStorage,matchNodes} from './native-control-effects.mjs';

const wrap=a=>Math.atan2(Math.sin(a),Math.cos(a));
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const dist=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);
const planar=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);
const median=a=>a.sort((a,b)=>a-b)[a.length>>1];
const state=r=>({...r,vx:0,vz:0,vy:0});
const axes=['x','z'];
const normalize=n=>Math.abs(n)<1e-8?0:n;

// Reference integration for replay validation. Unity runs the same model
// on the measured fixed tick independently of display frame frequency.
export function stepCharacter(p,s,x,z,jump){
  const dt=p.step, active=!!(x||z);
  const gain=active?p.driveBlend:p.stopBlend;
  const delta=dt*(active?p.acceleration:p.braking);
  const desired=p.speed/(p.normalize?Math.max(1,Math.hypot(x,z)):1);
  const dx=x*desired-s.vx,dz=z*desired-s.vz;
  const k=gain||Math.min(1,delta/(Math.hypot(dx,dz)||1));
  s.vx+=p.perAxis&&!gain?clamp(dx,-delta,delta):dx*k;
  s.vz+=p.perAxis&&!gain?clamp(dz,-delta,delta):dz*k;
  if(p.faceVelocity){x=s.vx;z=s.vz;}
  if(p.turn&&Math.hypot(x,z)>1e-5)s.yaw=wrap(Math.atan2(x,z)+p.heading);
  const a=s.x+dt*s.vx,b=s.z+dt*s.vz;
  s.x=clamp(a,p.minX,p.maxX);s.z=clamp(b,p.minZ,p.maxZ);
  if(p.clearEdge&&s.x!==a)s.vx=0;
  if(p.clearEdge&&s.z!==b)s.vz=0;
  if(jump&&s.y<=p.ground+1e-6)s.vy=p.lift;
  s.vy-=dt*p.gravity;s.y+=s.vy*dt;
  if(s.y<=p.ground){s.y=p.ground;s.vy=0;}
  if(p.follow){
    s.cx+=(s.x+p.offsetX-s.cx)*p.follow;
    s.cz+=(s.z+p.offsetZ-s.cz)*p.follow;
    s.cy+=((p.followY?s.y:p.ground)+p.offsetY-s.cy)*p.follow;
    if(p.lookAt){
      s.azimuth=Math.atan2(s.x-s.cx,s.z-s.cz);
      s.pitch=Math.atan2(s.cy-(p.focusY?s.y:p.ground)-p.focusHeight,Math.hypot(s.x-s.cx,s.z-s.cz));
    }
  }
}

// Each trial starts at rest. Collect an entire press, release and stop;
// data from diagonal and reversing chords is reserved for validation.
export function measureCharacter({codes,key,frame,read,step=.02}){
  const start=read(),runs=[],keys=[];
  let budget=7800;
  function trial(parts,edge=false){
    const rows=[read()],inputs=[];
    const record=(held,first)=>{
      if(--budget<0)throw Error('角色输入采样超过预算');
      frame(1);const next=read();rows.push(next);inputs.push({held,first});
      return next;
    };
    for(const [held,count] of parts){
      let quiet=0;
      try{
        for(const c of held)key(c,true);
        for(let i=0;i<count;i++){
          const a=rows.at(-1),b=record(held,i===0);
          quiet=dist(a,b)<1e-8?quiet+1:0;
          if(edge&&quiet>=6)break;
        }
      }finally{for(const c of held)key(c,false);}
      if(edge&&quiet<6)return;
    }
    const release=rows.length-1;
    let quiet=0;
    for(let i=0;i<150;i++){
      const a=rows.at(-1),b=record([],false);
      quiet=dist(a,b)<1e-7&&Math.abs(b.y-start.y)<1e-6?quiet+1:0;
      if(quiet>=4)break;
    }
    if(quiet<4)return;
    const r={rows,inputs,release};
    runs.push(r);return r;
  }
  for(const code of codes){
    const r=trial([[[code],18]]);
    if(!r)return;
    const a=r.rows[0],b=r.rows.at(-1),dx=b.x-a.x,dz=b.z-a.z;
    if(Math.abs(dx)>.0001&&Math.abs(dz)>.0001)return;
    if(planar(a,b)>.001){
      keys.push({code,x:Math.abs(dx)>.0001?Math.sign(dx):0,z:Math.abs(dz)>.0001?Math.sign(dz):0});
    }else if(r.rows.some(v=>v.y-a.y>.01)){
      keys.push({code,jump:true,x:0,z:0});
    }
  }
  const jump=keys.find(k=>k.jump);
  const p={step,keys,ground:start.y,offsetX:start.cx-start.x,offsetY:start.cy-start.y,offsetZ:start.cz-start.z,
    lift:0,gravity:0,heading:0,follow:0};
  if(jump){
    const [a,b,c]=runs[codes.indexOf(jump.code)].rows;
    p.gravity=(2*b.y-a.y-c.y)/(step*step);
    p.lift=(b.y-a.y)/step+p.gravity*step;
    if(!(p.gravity>0&&p.lift>0))return;
  }
  // Reversing from a verified stop distinguishes a level boundary from
  // a short scripted displacement. Require both sides on both axes.
  const long=[];
  for(const axis of axes){
    const pos=keys.find(k=>k[axis]===1),neg=keys.find(k=>k[axis]===-1);
    if(!pos||!neg)return;
    for(const move of [pos,neg,pos]){
      const r=trial([[[move.code],360]],true);
      if(!r)return;
      const edge=(move===pos?'max':'min')+axis.toUpperCase(),end=r.rows.at(-1);
      if(edge in p&&Math.abs(p[edge]-end[axis])>.0002)return;
      p[edge]=end[axis];
      if(planar(end,r.rows[0])>.001)long.push({...r,move});
    }
  }
  if(long.length<4)return;
  const v=(r,i)=>planar(r.rows[i],r.rows[i-1])/step;
  const best=long.reduce((a,b)=>a.release>b.release?a:b);
  const speed=Math.max(...long.flatMap(r=>r.rows.slice(1).map((_,i)=>v(r,i+1))));
  if(!(speed>.01&&best.release>=12&&Number.isFinite(speed)))return;
  p.speed=speed;
  const first=v(best,1),second=v(best,2);
  p.acceleration=first/step;
  p.driveBlend=Math.abs(second-Math.min(speed,first*2))>.0001?first/speed:0;
  const stop=runs.slice(0,codes.length).find(r=>v(r,r.release)>.15*speed&&
    r.rows[r.release].x>p.minX+1e-5&&r.rows[r.release].x<p.maxX-1e-5&&
    r.rows[r.release].z>p.minZ+1e-5&&r.rows[r.release].z<p.maxZ-1e-5);
  if(!stop)return;
  const a=v(stop,stop.release),b=v(stop,stop.release+1),c=v(stop,stop.release+2);
  p.braking=(a-b)/step;
  p.stopBlend=b<1e-7?1:Math.abs(c-Math.max(0,2*b-a))>.0001?1-b/a:0;
  if(!(p.braking>0&&first>0))return;
  const rows=runs.flatMap(r=>r.rows);
  p.turn=rows.some(r=>Math.abs(wrap(r.yaw-start.yaw))>.002);
  if(p.turn)p.heading=wrap(best.rows.at(-1).yaw-Math.atan2(best.move.x,best.move.z));
  const ratios=[];
  for(const r of runs)for(let i=1;i<r.rows.length;i++){
    const prev=r.rows[i-1],now=r.rows[i];
    for(const [key,offset] of [['x',p.offsetX],['z',p.offsetZ]]){
      const diff=now[key]+offset-prev['c'+key];
      if(Math.abs(diff)>.001)ratios.push((now['c'+key]-prev['c'+key])/diff);
    }
  }
  p.follow=normalize(median(ratios)||0);
  if(p.follow<0||p.follow>1.00001)return;
  p.followY=rows.some(r=>Math.abs(r.cy-start.cy)>.0001);
  p.lookAt=rows.some(r=>Math.abs(wrap(r.azimuth-start.azimuth))>.0001||Math.abs(r.pitch-start.pitch)>.0001);
  p.focusHeight=p.offsetY-Math.tan(start.pitch)*Math.hypot(p.offsetX,p.offsetZ);
  if(p.lookAt&&!p.follow)return;
  const left=keys.find(k=>k.x<0).code,back=keys.find(k=>k.z<0).code;
  const right=keys.find(k=>k.x>0).code,front=keys.find(k=>k.z>0).code;
  // Hold at an edge, reverse without coasting, then try a diagonal,
  // a moving jump, an airborne second tap and conflicting directions.
  if(!trial([[[right,front],10],[[left,back],18],[[left],7],[[right],6]]))return;
  if(jump&&!trial([[[back,jump.code],5],[[back],3],[[jump.code],2]]))return;
  if(!trial([[[left,right],10],[[front],13],[[back],12]]))return;
  const map=new Map(keys.map(k=>[k.code,k]));
  for(const run of runs)for(const input of run.inputs){
    const down=input.held.map(code=>map.get(code)).filter(Boolean);
    input.x=Math.sign(down.reduce((sum,k)=>sum+k.x,0));
    input.z=Math.sign(down.reduce((sum,k)=>sum+k.z,0));
    input.jump=input.first&&down.some(k=>k.jump);
  }
  function agrees(){
    for(const {inputs,rows} of runs){
      const s=state(rows[0]);
      for(let i=0;i<inputs.length;i++){
        const {x,z,jump}=inputs[i],r=rows[i+1];
        stepCharacter(p,s,x,z,jump);
        if(!(dist(s,r)<.007&&Math.abs(wrap(s.yaw-r.yaw))<.01&&
          Math.hypot(s.cx-r.cx,s.cy-r.cy,s.cz-r.cz)<.014&&
          Math.abs(wrap(s.azimuth-r.azimuth))<.009&&Math.abs(s.pitch-r.pitch)<.009))return false;
      }
    }
    return true;
  }
  for(const normalize of [true,false])for(const perAxis of [true,false])
    for(const clearEdge of [true,false])for(const faceVelocity of p.turn?[false,true]:[false])
      for(const focusY of p.lookAt&&jump?[true,false]:[false]){
        Object.assign(p,{normalize,perAxis,clearEdge,faceVelocity,focusY});
        if(agrees())return p;
      }
}

export async function characterMotion(writer,scene,camera,observed=[],activated){
  if(activated?.win&&activated?.app){
    const {probeActivatedCharacter,bindFollowers}=await import('./native-responsive-character.mjs');
    const restore=preserveProbeStorage();
    try{
      const responsive=await probeActivatedCharacter(writer,scene,camera,activated);
      if(!responsive)return;
      const {node,cameraNode,firstPerson}=responsive;
      if(writer.actions.some(a=>a.node===node||a.node===cameraNode)){
        writer.warn('角色或视角已有直接输入绑定，未同时安装新的移动控制器。');return;
      }
      await writer.options.write('native-motion.json',JSON.stringify({version:1,step:1/60,duration:0,
        wrap:'hold',tracks:[],controls:[],character:{node,cameraNode,responsive}}));
      const controls=[...new Set([...responsive.keys,...responsive.modifiers||[],responsive.jump,
        ...responsive.actions||[]].map(k=>k?.code).filter(Boolean))];
      const attachments=bindFollowers(writer,responsive);
      const joints=responsive.stride?.joints?.length||0;
      writer.warn('已验证激活后局部移动和反向输入。地形碰撞、场景边界、菜单流程与未验证的动作需另行核对。');
      return {cameraNode,characterNode:node,controls,tracks:1+joints,seconds:responsive.stride?.period||0,
        character:true,firstPerson,joints,attachments,follow:!!responsive.follow,look:!!responsive.lookX,jump:!!responsive.jump,
        actionCount:responsive.actions?.length||0,jumpJoints:responsive.jump?.clip?.joints?.length||0,
        obstacles:responsive.walkArea?.walls?.length||0,grounded:!!responsive.walkArea?.surface};
    }finally{restore();}
  }
  if(!window.__threeUnityKeyboard&&!window.onkeydown&&!document.onkeydown)return;
  if(writer.hasOrbit||!camera?.isPerspectiveCamera||camera.parent&&!camera.parent.isScene||writer.objects.size>2500)return;
  const cameraNode=writer.objects.get(camera);
  if(!cameraNode||writer.authoredClipProperties?.has(camera))return;
  const excluded=new Set([...observed,...(observed.extended||[])].map(t=>t.node));
  if(excluded.has(cameraNode))return;
  const restore=preserveProbeStorage();
  let probe;
  try{
    probe=await openControlProbe(scene,'canvas',null,[],180,true,true,true);
    const {app,win}=probe,eye=app.camera,view=app.renderer.domElement;
    if(!view?.isConnected||!eye?.isPerspectiveCamera||eye.parent&&!eye.parent.isScene||
       eye.position.distanceTo(camera.position)>.02||eye.quaternion.angleTo(camera.quaternion)>.02)return;
    const codes=(await probeKeyCodes(win)).slice(0,24);
    if(codes.length<4)return;
    const original=new Map([...writer.objects].map(([o,id])=>[id,o]));
    const roots=matchNodes(writer,scene,camera,app).filter(([o,id])=>o?.visible&&o.parent===app.scene&&
      (o.isGroup||o.isMesh)&&!excluded.has(id)&&!writer.authoredClipProperties?.has(original.get(id))&&
      o.position.distanceTo(original.get(id).position)<.0001);
    if(!roots.length)return;
    let time=win.performance.now();
    const step=.02,deadline=performance.now()+6000;
    function frame(n){
      // The caller's real clock is independent from the disposable frame.
      if(performance.now()>deadline)throw Error('角色复测达到时间上限');
      for(let i=0;i<n;i++)if(!win.__threeUnityStep(time+=step*1000))throw Error('角色测量时钟中断');
    }
    function key(code,down){
      view.dispatchEvent(new win.KeyboardEvent(down?'keydown':'keyup',{bubbles:true,cancelable:true,code,key:eventKey(code)}));
    }
    app.renderer.render=()=>{};
    frame(10);
    const before=roots.map(([o])=>o.position.clone());
    frame(14);
    if(eye.position.distanceTo(camera.position)>.02||eye.quaternion.angleTo(camera.quaternion)>.02)return;
    const stable=roots.filter(([o],i)=>o.position.distanceTo(before[i])<1e-6);
    if(!stable.length)return;
    const responding=new Set();
    for(const code of codes){
      const pre=stable.map(([o])=>o.position.clone());
      try{key(code,true);frame(5);}finally{key(code,false);}
      stable.forEach(([o],i)=>{if(planar(pre[i],o.position)>.0001)responding.add(stable[i]);});
      if(responding.size>1)return;
      frame(3);
    }
    if(responding.size!==1)return;
    const [[body,node]]=[...responding];
    if(writer.actions.some(a=>a.node===node||a.node===cameraNode))return;
    frame(140);
    const d=eye.position.clone();
    function read(){
      const {x,y,z}=body.position,q=body.quaternion;
      if(Math.abs(q.x)+Math.abs(q.z)>.0001)throw Error('角色姿态包含非平面旋转');
      eye.getWorldDirection(d);
      return {x,y,z:-z,yaw:wrap(-2*Math.atan2(q.y,q.w)),cx:eye.position.x,cy:eye.position.y,cz:-eye.position.z,
        azimuth:Math.atan2(d.x,-d.z),pitch:-Math.asin(clamp(d.y,-1,1))};
    }
    const profile=measureCharacter({codes,key,frame,read,step});
    if(!profile)return;
    // Follow offsets assume the unparented camera and actor use a common
    // coordinate basis. Never mix transformed scene and camera spaces.
    if(profile.follow&&!eye.parent){
      app.scene.updateMatrixWorld(true);
      if(app.scene.matrixWorld.elements.some((v,i)=>Math.abs(v-(i%5===0?1:0))>1e-5))return;
    }
    Object.assign(profile,{node,cameraNode});
    const controls=profile.keys.map(k=>k.code);
    await writer.options.write('native-motion.json',JSON.stringify({version:1,step,duration:0,wrap:'hold',tracks:[],controls:[],character:profile}));
    writer.warn('已复测角色平面移动、矩形边界与相机响应。其他地形、交互事件及未测组合键需核对。');
    return {cameraNode,characterNode:node,tracks:1,seconds:0,controls,character:true};
  }finally{if(probe)closeControlProbe(probe.frame);restore();}
}
