import {matchNodes} from './native-control-effects.mjs';
import {probeCourse} from './native-course.mjs';
const pos=p=>[p.x,p.y,-p.z],rot=q=>[-q.x,-q.y,q.z,q.w];
const diff=(a,b)=>Math.hypot(...a.map((x,i)=>x-b[i]));
const median=a=>a.sort((x,y)=>x-y)[Math.floor(a.length/2)];

// A quantized loop drifts when an oscillation takes a non-integral number
// of frames. Verify a single-axis sinusoid against the whole measured run.
function harmonic(samples,start){
  const axes=[0,1,2].filter(i=>samples.some(q=>Math.abs(q[i])>1e-6));
  if(axes.length!==1||samples.some(q=>q[3]<.1))return;
  const axis=axes[0],x=samples.map(q=>2*Math.atan2(q[axis],q[3])),d=x.slice(1).map((v,i)=>v-x[i]);
  let xy=0,xx=0;
  for(let i=1;i+1<d.length;i++){xx+=2*d[i]*d[i];xy+=d[i]*(d[i+1]+d[i-1]);}
  const w=Math.acos(xy/xx);
  if(!(w>.03&&w<2.5))return;
  const base=(x[0]+x[2]-2*Math.cos(w)*x[1])/(2-2*Math.cos(w));
  const a=x[0]-base,b=(x[1]-base-a*Math.cos(w))/Math.sin(w);
  if(x.some((v,i)=>Math.abs(v-base-a*Math.cos(w*i)-b*Math.sin(w*i))>1e-5))return;
  return {axis,base,frequency:w*40,phase:Math.atan2(a,b)-start*w,amplitude:Math.hypot(a,b)};
}

// Repeated parallel line segments often move by one common offset, with
// an independent wrap for each segment. Derive displacement and span from
// a first observation and verify every vertex in a later interval.
function lineFlow(job){
  const {node,frames}=job;
  if(frames.length<40)return;
  const base=frames[0],delta=(i,j)=>[0,1,2].map(k=>frames[i][j+k]-frames[i-1][j+k]);
  const velocity=[0,1,2].map(k=>median(frames.slice(1,17).map((_,i)=>delta(i+1,0)[k])));
  const speed=Math.hypot(...velocity);
  if(speed<1e-5)return;
  const axis=velocity.map(x=>x/speed);
  const along=v=>v.reduce((s,x,k)=>s+x*axis[k],0);
  const span=[],ends=[];
  for(let i=1;i<frames.length;i++)for(let j=0;j<base.length;j+=6){
    const d=delta(i,j),e=along(d);
    if(diff(d,delta(i,j+3))>1e-4||diff(d,axis.map(x=>x*e))>1e-4)return;
    if(Math.abs(e-speed)<1e-4)continue;
    if(e>=0)return;
    span.push(speed-e);
    ends.push(frames[i].slice(j,j+3));
  }
  if(span.length<base.length/6)return;
  const length=median(span);
  if(span.some(x=>Math.abs(x-length)>1e-3))return;
  const k=axis.map(Math.abs).indexOf(Math.max(...axis.map(Math.abs)));
  const edge=ends.map(v=>v[k]).sort((a,b)=>(a-b)*Math.sign(axis[k]));
  if(Math.abs(edge.at(-1)-edge[0])>speed+1e-3)return;
  const step=velocity[k]*40,spanAxis=length*Math.abs(axis[k]);
  const rounded=x=>Math.round(x*1e5)/1e5;
  const boundary=(edge[0]+edge.at(-1)-velocity[k])*.5;
  // A sampled line starting exactly at the reset plane resolves the
  // ambiguity of the last partial step. Retain the measured span too.
  const reset=job.reset||base;
  const start=Array.from({length:reset.length/6},(_,i)=>reset[6*i+k])
    .sort((a,b)=>Math.sign(step)*(a-b))[0];
  const anchor=Math.abs(start-boundary)<Math.abs(velocity[k])*.025?start:boundary;
  return {node,velocity:pos({x:velocity[0]*40,y:velocity[1]*40,z:velocity[2]*40}),period:length/(speed*40),
    axis:k,edge:anchor*(k===2?-1:1),speed:rounded(step)*(k===2?-1:1),span:rounded(spanAxis)};
}

// Confirm reversible, constant-speed movement on a single transform under
// a fixed post-start camera. Reject autonomous objects, drift and inertia.
export function probeActor({writer,scene,camera,app,eye,profile,shownNow,read,live,input,step,fresh,controls,shown,candidates,movement}){
  const matches=matchNodes(writer,scene,camera,app);
  const nodes=matches.filter(([o])=>!o.isCamera&&!o.isLight&&!o.isScene&&o.visible&&o.parent?.visible).slice(0,1024);
  if(nodes.length===0)return;
  const p0=eye.position.clone(),q0=eye.quaternion.clone();
  eye.updateWorldMatrix(true,false);
  const world=eye.matrixWorld.clone(),fov=eye.fov;
  let stationary=true;
  const snapshot=()=>nodes.map(([o])=>o.position.clone());
  const a=snapshot(), dts=.025;
  const labels=shownNow.filter(x=>x.r.kind==='label'&&live(x)&&/\d/.test(read(live(x))));
  const readings=labels.map(l=>[read(live(l))]);
  let ticks=0;
  const lines=matches.filter(([o])=>o.isLineSegments&&o.geometry.attributes.position?.itemSize===3&&
    o.geometry.attributes.position.count<=2048&&!o.geometry.index).slice(0,4)
    .map(([o,node])=>({node,attr:o.geometry.attributes.position,frames:[]}));
  function sample(){
    step(1);ticks++;
    eye.updateWorldMatrix(true,false);
    if(Math.abs(eye.fov-fov)>.001||world.elements.some((v,i)=>Math.abs(eye.matrixWorld.elements[i]-v)>.0001))stationary=false;
    labels.forEach((l,i)=>readings[i].push(read(live(l))));
    if(ticks<=64)for(const l of lines)l.frames.push(Array.from(l.attr.array));
  }
  const clocks=[];
  for(const [o,node,uniforms] of matches)for(const u of uniforms||[]){
    const value=o.material?.uniforms?.[u.label];
    if(u.size===1&&Number.isFinite(value?.value))clocks.push({node,property:u.property,value,initial:value.value});
  }
  const run=n=>{for(let i=0;i<n;i++)sample();};
  run(4);
  for(const c of clocks)c.rate=(c.value.value-c.initial)/(.025*4);
  const first=snapshot();
  const tracks=nodes.map(([o,node],i)=>({o,node,i,keys:[],origin:first[i],rotation:rot(o.quaternion),
    stable:first[i].distanceTo(a[i])<1e-6}));
  for(const code of movement){
    const pre=snapshot();
    input(code,true);run(3);const mid=snapshot();run(3);const last=snapshot();input(code,false);
    const headings=nodes.map(([o])=>rot(o.quaternion));
    run(2);
    for(const item of tracks){
      const {o,i}=item, v=last[i].clone().sub(pre[i]);
      if(o.position.distanceTo(last[i])>1e-5||Math.abs(v.y)>.0001||
        mid[i].distanceTo(pre[i].clone().lerp(last[i],.5))>1e-5)item.stable=false;
      if(v.length()<1e-5)continue;
      v.multiplyScalar(1/(6*dts));
      item.keys.push({code:code.replace(/^Key/,''),right:v.x,forward:-v.z,heading:headings[i]});
    }
  }
  if(!stationary||eye.position.distanceTo(p0)>1e-4||eye.quaternion.angleTo(q0)>.001)return;
  const valid=tracks.filter(t=>t.stable&&t.keys.length>=4&&t.origin.distanceTo(t.o.position)<.0001&&
    t.keys.every(k=>t.keys.some(l=>Math.hypot(k.forward+l.forward,k.right+l.right)<.0001))&&
    t.keys.some(k=>Math.abs(k.right)>.01)&&t.keys.some(k=>Math.abs(k.forward)>.01));
  if(valid.length!==1)return;
  const {o,node,origin,rotation,keys}=valid[0];
  profile.keys=keys;
  profile.clocks=clocks.filter(c=>Math.abs(c.rate)>.001&&Math.abs(c.value.value-c.initial-c.rate*ticks*dts)<.0001)
    .map(c=>({node:c.node,property:c.property,rate:c.rate,initial:c.initial-c.rate*5*dts}));
  const actor=profile.actor={node,position:pos(origin),rotation,camera:pos(p0),look:rot(q0),fov:eye.fov,
    lines:lines.map(lineFlow).filter(Boolean),timers:[]};
  run(44);
  for(let i=0;i<labels.length;i++){
    const seq=readings[i],digits=s=>s.match(/\d+/g)?.map(Number)||[];
    const start=digits(seq[0]);
    if(seq.some(s=>s.replace(/\d+/g,'#')!==seq[0].replace(/\d+/g,'#')))continue;
    for(let n=0;n<start.length;n++){
      const change=seq.findIndex(s=>digits(s)[n]!==start[n]);
      if(change<=0||change>40||start[n]<2||digits(seq.at(-1))[n]>start[n]-2)continue;
      const offset=(change+5)*dts;
      if(!seq.every((s,j)=>Math.abs((j-change)*dts-Math.round((j-change)*dts))<.055||
         digits(s)[n]===start[n]-Math.max(0,1+Math.floor((j-change)*dts))))continue;
      actor.timers.push({key:labels[i].r.key,format:seq[0],index:n,delay:offset,amount:start[n]});
    }
  }
  const joint=tracks.filter(t=>t.o!==o&&t.stable&&t.o.parent===o).slice(0,48);
  const stride=keys[0].code.length===1?'Key'+keys[0].code:keys[0].code;
  input(stride,true);
  const poses=[];
  for(let j=0;j<40;j++){step(1);poses.push(joint.map(t=>rot(t.o.quaternion)));}
  input(stride,false);step(1);
  actor.joints=[];
  for(let i=0;i<joint.length;i++){
    const samples=poses.map(row=>row[i]);
    if(!samples.some(q=>diff(q,samples[0])>.005))continue;
    let lag=0,error=.1;
    for(let l=4;l<=samples.length/2;l++){
      const cost=Math.max(...samples.slice(l).map((q,j)=>diff(q,samples[j])));
      if(cost<error){lag=l;error=cost;}
    }
    if(lag)actor.joints.push({node:joint[i].node,idle:rot(joint[i].o.quaternion),period:lag*dts,
      poses:samples.slice(0,lag).flat(),...harmonic(samples,ticks+6)});
  }
  // Clamp bounds must be stable over a second push and reversible. Never
  // use a collision along just one direction as a global travel rectangle.
  try{
    if(lines.length&&actor.lines.length){
      const reset=new Map(fresh().filter(([o])=>o).map(([o,id])=>[id,o]));
      for(const line of lines){
        const values=reset.get(line.node)?.geometry?.attributes?.position?.array;
        if(values?.length===line.frames[0].length)line.reset=Array.from(values);
      }
      actor.lines=lines.map(lineFlow).filter(Boolean);
    }
    const liveStreams=matches.flatMap(([obj,id])=>{
      if(!obj.isInstancedMesh||obj.count>2048)return [];
      const prog=writer.nodes[+id.slice(1)]?.program;
      return (prog?.streams||[]).filter(s=>s.name&&s.meshPerAttribute===1&&s.itemSize===1)
        .map(s=>({node:id,name:s.name,channel:s.channel,count:obj.count}));
    }).slice(0,4);
    if(liveStreams.length){
      // Compare a neutral run against a run with input. Only sample animated
      // scalar channels that agree across independent starts and controls.
      const record=move=>{
        const lookup=new Map(fresh().map(([o,id])=>[id,o]));
        const data=liveStreams.map(s=>({...s,times:[],values:[],attr:lookup.get(s.node)?.geometry?.attributes[s.name]}));
        for(let i=0;i<=640;i++){
          if(i===2&&move)input(stride,true);
          if(i===9&&move)input(stride,false);
          if(i)step(1);
          for(const d of data){
            if(!d.attr||d.attr.count!==d.count||d.values.length>65536)continue;
            const seq=d.values,prev=seq.length-d.count;
            let change=prev<0;
            for(let j=0;j<d.count&&!change;j++)change=seq[prev+j]!==d.attr.getX(j);
            if(!change)continue;
            d.times.push(i*dts);
            for(let j=0;j<d.count;j++)seq.push(d.attr.getX(j));
          }
        }
        return data;
      };
      const first=record(false),next=record(true);
      actor.streams=[];
      for(const [i,d] of first.entries()){
        const b=next[i];let n=0;
        while(n<d.times.length&&n<b.times.length&&d.times[n]===b.times[n]&&
          d.values.slice(n*d.count,(n+1)*d.count).every((v,j)=>Number.isFinite(v)&&v===b.values[n*d.count+j]))n++;
        if(n>=3)actor.streams.push({...liveStreams[i],times:d.times.slice(0,n),values:d.values.slice(0,n*d.count)});
      }
    }
    const ends={}, directions=keys.filter((k,i)=>k.right*k.forward===0&&
      keys.findIndex(j=>k.right===j.right&&k.forward===j.forward)===i).slice(0,4);
    const reset=()=>{
      const target=fresh().find(x=>x[1]===node)?.[0];
      if(!target||target.position.distanceTo(origin)>1e-4)throw Error('initial pose changed');
      return target;
    };
    const keyOf=k=>k.code.length===1?'Key'+k.code:k.code;
    for(const k of directions){
      const target=reset(),axis=k.right?'x':'z', speed=k.right||-k.forward;
      const key=keyOf(k);
      input(key,true);
      let edge=origin[axis];
      for(let i=0;i<80;i++){
        step(1);
        if(Math.abs(edge-target.position[axis])<1e-5)break;
        edge=target.position[axis];
      }
      step(4);input(key,false);
      if(Math.abs(edge-target.position[axis])>1e-5||(edge-origin[axis])*speed<=0)continue;
      const back=directions.find(b=>b.right===-k.right&&b.forward===-k.forward);
      if(!back)continue;
      input(keyOf(back),true);step(2);input(keyOf(back),false);
      if(Math.abs(edge-target.position[axis]-2*dts*speed)<1e-4)ends[axis+(speed>0?'Hi':'Lo')]=edge;
    }
    if(['x','z'].every(k=>ends[k+'Lo']<origin[k]&&ends[k+'Hi']>origin[k])){
      actor.min=[ends.xLo,-ends.zHi];actor.max=[ends.xHi,-ends.zLo];
    }
    // A key tap can cause a bounded burst in the last walking direction.
    // Require constant speed, a stop, and reproducible retrigger time.
    const burst=(k,code)=>{
      const target=reset(),axis=k.right?'x':'z', speed=k.right||-k.forward;
      const key=keyOf(k);
      input(key,true);step(1);input(key,false);
      const tap=()=>{input(code,true);input(code,false);};
      const advance=()=>{
        const p=target.position.clone();
        step(1);
        const delta=target.position.clone().sub(p);
        if(Math.abs(delta.y)+Math.abs(delta[axis==='x'?'z':'x'])>1e-5)throw Error('non-planar impulse');
        return delta[axis]/dts*Math.sign(speed);
      };
      tap();const rate=advance();
      if(!(rate>Math.abs(speed)*1.05))return;
      let length=1;
      while(length<24){
        const v=advance();
        if(Math.abs(v)<1e-5)break;
        if(Math.abs(v-rate)>1e-4)return;
        length++;
      }
      if(length>=24||length<2||Math.abs(advance())>1e-5)return;
      const opposite=directions.find(b=>b.right===-k.right&&b.forward===-k.forward);
      if(!opposite)return;
      input(keyOf(opposite),true);step(1);input(keyOf(opposite),false);
      for(let j=length+3;j<=160;j++){
        tap();const v=advance();
        if(Math.abs(v+rate)<1e-4)return {code,rate,duration:length*dts,cooldown:j*dts};
        if(Math.abs(v)>1e-5)return;
      }
    };
    if(directions.length===4){
      let first;
      for(const code of candidates.filter(c=>!keys.some(k=>keyOf(k)===c)).slice(0,12)){
        first=burst(directions[0],code);
        if(first)break;
      }
      if(first){
        const other=burst(directions.find(k=>!!k.right!==!!directions[0].right),first.code);
        if(other&&Math.abs(first.rate-other.rate)<1e-4&&first.cooldown===other.cooldown&&first.duration===other.duration){
          const p=reset();
          input(first.code,true);input(first.code,false);step(2);
          const v=p.position.clone().sub(origin);
          if(Math.abs(v.length()-first.rate*2*dts)<.0001&&Math.abs(v.y)<1e-6){
            v.normalize();first.initial=[v.x,-v.z];
          }
          actor.burst=first;
        }
      }
    }
  }catch(e){writer.warn('角色移动边界或连续按键未能重复验证，保留已测位移。'+e.message);}
  if(actor.streams?.length){
    try{probeCourse({actor,shownNow,read,live,input,step,fresh,controls,shown});}
    catch(e){writer.warn('未确认限时交互规则。'+e.message);}
    if(!actor.course||actor.streams.length>1)writer.warn('逐实例属性只保留多次输入下相同的有限时间片段，后续受操作影响的变化需核对。');
  }
  return {profile,motion:[]};
}
