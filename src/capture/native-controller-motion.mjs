// Identify a running input controller by its registered listeners, frame calls and
// bound Three nodes. Sample the author's actual update method and actual callbacks.
// A held key is exported only when paired simulations from the same state diverge.
const sleep=ms=>new Promise(done=>setTimeout(done,ms));
const round=x=>Math.round(x*1e6)/1e6;
const length=v=>Math.hypot(...v);
const minus=(a,b)=>a.map((v,i)=>v-b[i]);
const scale=(a,k)=>a.map(v=>v*k);
const dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const delayStep=1/30, sampleEvery=4,step=sampleEvery*delayStep;
function axis(T,a,b){
  const q=new T.Quaternion().fromArray(a).invert().multiply(new T.Quaternion().fromArray(b)).normalize();
  if(q.w<0)q.set(-q.x,-q.y,-q.z,-q.w);
  const n=Math.hypot(q.x,q.y,q.z);
  return n<1e-8?[0,0,0]:scale([q.x,q.y,q.z],2*Math.atan2(n,q.w)/n);
}
function props(o){
  try{return Object.values(Object.getOwnPropertyDescriptors(o)).filter(d=>'value'in d).map(d=>d.value);}
  catch{return [];}
}
function binds(owner,nodes,depth=0){
  if(!owner || typeof owner!=='object' || depth>2 || owner===window || owner.nodeType || owner.isWebGLRenderer ||
     owner.isScene || Array.isArray(owner) || ArrayBuffer.isView(owner))return false;
  if(owner.isObject3D)return nodes.has(owner);
  return props(owner).some(v=>binds(v,nodes,depth+1));
}
function pose(o){return {p:o.position.toArray(),q:o.quaternion.toArray()};}
function poses(nodes){return nodes.map(pose);}
function moved(T,a,b){return length(minus(a.p,b.p))>1e-5 || length(axis(T,a.q,b.q))>1e-5;}
function checkpoint(owner,nodes){
  const seen=new Set(), restores=[];
  for(const o of nodes){
    const p=o.position.clone(),q=o.quaternion.clone(),s=o.scale.clone(),show=o.visible;
    const manualMatrix=o.matrixAutoUpdate===false?o.matrix.clone():null;
    restores.push(()=>{
      o.position.copy(p);o.quaternion.copy(q);o.scale.copy(s);o.visible=show;
      if(manualMatrix){o.matrix.copy(manualMatrix);o.matrixWorldNeedsUpdate=true;}else o.updateMatrix();
    });
  }
  function scan(o,depth){
    if(!o || typeof o!=='object'||seen.has(o)||depth>5||seen.size>4096||o===window||o.nodeType||o.isObject3D||o.isBufferGeometry||
       o.isMaterial||o.isTexture||o.isWebGLRenderer||o.isWebGPURenderer||ArrayBuffer.isView(o))return;
    seen.add(o);
    if(o.isVector2||o.isVector3||o.isVector4||o.isQuaternion||o.isMatrix4||o.isEuler||o.isColor){
      const old=o.clone();restores.push(()=>o.copy(old));return;
    }
    if(o instanceof Set || o instanceof Map){const entries=[...o];restores.push(()=>{o.clear();for(const v of entries)o instanceof Map?o.set(...v):o.add(v);});return;}
    // Large data arrays normally describe track constraints, collision shapes or
    // scenery. Input dictionaries, smoothing accumulators and ordinary rig fields
    // are restored, including properties created on the first key press.
    if(Array.isArray(o)&&o.length>128)return;
    const desc=Object.getOwnPropertyDescriptors(o), keys=Object.keys(desc);
    if(keys.length>256)return;
    const list=keys.filter(k=>desc[k].writable&&'value'in desc[k]);
    // A controller may store its animation phase in a closure. Only invoke
    // simple, matched scalar getters/setters that expose the same storage.
    for(const d of Object.values(desc)){
      if(typeof d.get!=='function' || typeof d.set!=='function')continue;
      const get=/\{\s*return\s+([\w$]+(?:\.[\w$]+)*)\s*;?\s*\}$/.exec(String(d.get));
      const set=/\(\s*([\w$]+)\s*\)\s*\{\s*([\w$]+(?:\.[\w$]+)*)\s*=\s*([\w$]+)\s*;?\s*\}$/.exec(String(d.set));
      if(!get || !set || get[1]!==set[2] || set[1]!==set[3])continue;
      try{
        const value=d.get.call(o);
        if(Number.isFinite(value) || typeof value==='boolean')restores.push(()=>d.set.call(o,value));
      }catch{}
    }
    restores.push(()=>{
      for(const k of Object.keys(o))if(!Object.hasOwn(desc,k))delete o[k];
      for(const k of list)if(o[k]!==desc[k].value)o[k]=desc[k].value;
    });
    for(const k of list)scan(desc[k].value,depth+1);
  }
  scan(owner,0);
  const included=new Set(nodes),roots=nodes.filter(o=>!included.has(o.parent));
  return ()=>{
    for(const restore of restores)restore();
    for(const root of roots)root.updateWorldMatrix(true,true);
  };
}
async function observeOwners(writer){
  const nodes=writer.objects, ctx=writer.options.context;
  const map=window.__threeUnityMotionOwners||new Map();
  const candidates=[];
  for(const [owner,registrations] of map){
    if(owner.isOrbitControls || writer.options.orbitCameras?.get(owner.object)===owner || !binds(owner,nodes))continue;
    const methods=[], guards=[];
    for(let proto=owner;proto && proto!==Object.prototype;proto=Object.getPrototypeOf(proto)){
      for(const [name,d] of Object.entries(Object.getOwnPropertyDescriptors(proto))){
        if(name==='constructor'||!/^(\w+)$/.test(name)||typeof d.value!=='function'||methods.some(m=>m.name===name))continue;
        if(!/^(?:update|tick|step|animate|frame|simulate|advance|move|loop)(?:$|[A-Z_])/i.test(name))continue;
        const fn=d.value, prior=Object.getOwnPropertyDescriptor(owner,name),samples=[];
        try{
          owner[name]=function(...args){if(samples.length<16 && args.every(v=>typeof v==='boolean'||Number.isFinite(v)))samples.push({args,t:performance.now()/1000});return fn.apply(this,args);};
          if(owner[name]===fn)continue;
          guards.push(()=>prior?Object.defineProperty(owner,name,prior):delete owner[name]);methods.push({name,fn,samples});
        }catch{}
      }
    }
    if(methods.length)candidates.push({owner,registrations,methods,guards});
  }
  if(!candidates.length)return [];
  try{
    for(let i=0;i<18;i++){
      await sleep(45);
      if(candidates.every(c=>c.methods.some(m=>m.samples.length>=3)))break;
    }
  }finally{for(const c of candidates)for(const guard of c.guards.reverse())guard();}
  return candidates.map(c=>{
    const method=c.methods.filter(m=>m.samples.length>=2).sort((a,b)=>Number(b.name==='update')-Number(a.name==='update') || b.samples.length-a.samples.length)[0];
    return method?{...c,method}:null;
  }).filter(Boolean);
}
function progression(method){
  const samples=method.samples,first=samples[0],last=samples[samples.length-1], elapsed=last.t-first.t;
  const params=last.args.map((v,i)=>{
    if(typeof v==='boolean')return ()=>v;
    const delta=v-first.args[i], max=Math.max(...samples.map(s=>Math.abs(s.args[i])));
    if(max<=.26 && max>1e-6)return dt=>dt;
    if(elapsed>0 && delta>0 && (delta/elapsed>.18 && delta/elapsed<3 || delta/elapsed>180 && delta/elapsed<3000)){
      const rate=delta/elapsed>20?1000:1;return (dt,t)=>v+t*rate;
    }
    return ()=>v;
  });
  return (owner,i)=>method.fn.apply(owner,params.map(fn=>fn(delayStep,i*delayStep)));
}
function keyInputs(c){
  if(!c.registrations.some(e=>e.type==='keydown'))return [];
  const sources=[String(c.owner.constructor),String(c.method.fn),...c.registrations.map(x=>String(x.listener))].join('\n');
  const keys=new Set(sources.match(/\b(?:Arrow(?:Up|Down|Left|Right)|Key[A-Z]|Digit[0-9]|Shift(?:Left|Right)|Control(?:Left|Right)|Space|Enter)\b/g)||[]);
  for(const m of sources.matchAll(/(?:\bkey\s*={2,3}\s*|\bcase\s+)["']([A-Za-z ])["']/g))keys.add(m[1]===' '?'Space':'Key'+m[1].toUpperCase());
  // Dynamically populated key maps do not necessarily expose their labels inside
  // the class body. Probe physical letters and arrow keys; only measured ones survive.
  if(!keys.size)for(const k of [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map(v=>'Key'+v).concat(['Space','ArrowUp','ArrowDown','ArrowLeft','ArrowRight']))keys.add(k);
  return [...keys].slice(0,48);
}
function invokeInput(c,type,spec){
  for(const r of c.registrations.filter(r=>r.type===type)){
    const k=type.startsWith('key'), w=type==='wheel',Ctor=k?KeyboardEvent:w?WheelEvent:type.startsWith('pointer')?PointerEvent:MouseEvent;
    const evt=new Ctor(type,{...spec,bubbles:true,cancelable:true});
    for(const name of ['target','currentTarget'])Object.defineProperty(evt,name,{value:r.target});
    const old=[];
    if(!k && !w && r.target instanceof Element){
      for(const name of ['setPointerCapture','releasePointerCapture','requestPointerLock','focus']){
        const own=Object.getOwnPropertyDescriptor(r.target,name);
        try{Object.defineProperty(r.target,name,{configurable:true,value:()=>{}});old.push(()=>own?Object.defineProperty(r.target,name,own):delete r.target[name]);}catch{}
      }
    }
    try{if(typeof r.listener==='function')r.listener.call(r.target,evt);else r.listener.handleEvent(evt);}
    finally{for(const restore of old)restore();}
  }
}
function input(c,name,on,amount=1,button=0){
  if(name==='Wheel'){
    if(on)invokeInput(c,'wheel',{deltaY:amount,deltaMode:0,clientX:500,clientY:300});return;
  }
  if(name.startsWith('Drag')||name.startsWith('Move')){
    const prefix=c.registrations.some(r=>r.type==='pointerdown')?'pointer':'mouse',x=500,y=300;
    const data={button,buttons:1<<button,pointerId:1,pointerType:'mouse',isPrimary:true,clientX:x,clientY:y};
    const dx=name.endsWith('X')?amount:0,dy=name.endsWith('Y')?amount:0;
    if(on){if(name.startsWith('Drag'))invokeInput(c,prefix+'down',data);invokeInput(c,prefix+'move',{...data,clientX:x+dx,clientY:y+dy,movementX:dx,movementY:dy});}
    else if(name.startsWith('Drag'))invokeInput(c,prefix+'up',{...data,buttons:0});return;
  }
  const key=name.startsWith('Key')?name.slice(3).toLowerCase():name.startsWith('Digit')?name.slice(5):name==='Space'?' ':name;
  invokeInput(c,on?'keydown':'keyup',{key,code:name});
}
function beginSourceControl(c,writer){
  const lockMethods=[];
  for(let p=c.owner;p&&p!==Object.prototype;p=Object.getPrototypeOf(p)){
    for(const [name,d] of Object.entries(Object.getOwnPropertyDescriptors(p)))
      if(name!=='constructor'&&typeof d.value==='function'&&String(d.value).includes('requestPointerLock'))lockMethods.push(name);
  }
  const button=(window.__threeUnityClickActions||[]).find(r=>{
    if(!writer.options.controlKeys.has(r.target)||!r.target.matches('button,[role=button],input[type=button]')||
       r.target.closest('a[href],form')||r.target.disabled||!r.target.getClientRects().length)return false;
    const body=String(r.listener);
    return body.includes('requestPointerLock')||lockMethods.some(name=>body.includes('.'+name+'('));
  });
  if(!button)return;
  const proto=Element.prototype,prior=Object.getOwnPropertyDescriptor(proto,'requestPointerLock');
  const priorLock=Object.getOwnPropertyDescriptor(document,'pointerLockElement');
  let target;
  try{
    Object.defineProperty(proto,'requestPointerLock',{configurable:true,value:function(){target=this;return Promise.resolve();}});
    Object.defineProperty(document,'pointerLockElement',{configurable:true,get:()=>target||null});
    button.target.click();
    if(target){c.startControl=writer.options.controlKeys.get(button.target);c.locked=true;}
  }catch{}
  return ()=>{
    if(prior)Object.defineProperty(proto,'requestPointerLock',prior);else delete proto.requestPointerLock;
    if(priorLock)Object.defineProperty(document,'pointerLockElement',priorLock);else delete document.pointerLockElement;
  };
}
function timeResponse(displacement,speed,time){
  if(!speed || displacement/speed>=time-.02)return 0;
  const aim=Math.max(0,displacement/speed);
  let lo=0,hi=2;
  for(let i=0;i<16;i++){
    const t=(lo+hi)*.5;
    if(time-t*(1-Math.exp(-time/t))>aim)lo=t;else hi=t;
  }
  return round((lo+hi)*.5);
}
function calibrate(c,writer,nodes){
  const T=writer.T,run=progression(c.method),restore=checkpoint(c.owner,nodes),initial=poses(nodes);
  const all=nodes.map((_,i)=>i);
  const candidates=keyInputs(c);
  if(c.registrations.some(r=>/^(?:pointer|mouse)move$/.test(r.type)))candidates.push(...(c.locked?['MoveX','MoveY']:['DragX','DragY']));
  if(c.registrations.some(r=>r.type==='wheel'))candidates.push('Wheel');
  const duration=4, frames=Math.round(duration/delayStep),controls=[];
  const path=new Set(),active=new Set();
  const cameraIndices=all.filter(i=>nodes[i].isCamera);
  const isPointer=name=>name && /^(Drag|Move|Wheel)/.test(name);
  const play=(label,modifier,turn=0)=>{
    restore();
    const ptr=isPointer(label),amount=ptr?(label==='Wheel'?90:36):1;
    if(turn){input(c,c.locked?'MoveX':'DragX',true,turn);run(c.owner,0);input(c,c.locked?'MoveX':'DragX',false,turn);}
    if(modifier)input(c,modifier,true);
    if(label)input(c,label,true,amount);
    let mid,early,onset;
    const curve=cameraIndices.map(i=>[...nodes[i].position.toArray()]);
    try{
      for(let i=1;i<=frames;i++){
        run(c.owner,i);if(i===frames-30)mid=poses(nodes);if(i===15)early=poses(nodes);if(i===8)onset=poses(nodes);
        for(let j=0;j<cameraIndices.length;j++)curve[j].push(...nodes[cameraIndices[j]].position.toArray());
      }
      return {end:poses(nodes),mid,early,onset,curve,amount};
    }finally{if(label)input(c,label,false,amount);if(modifier)input(c,modifier,false);}
  };
  try{
    play(null);play(null);
    const neutral=play(null),repeat=play(null);
    const positionNoise=all.map(i=>length(minus(neutral.end[i].p,repeat.end[i].p)));
    const rotationNoise=all.map(i=>length(axis(T,neutral.end[i].q,repeat.end[i].q)));
    const stable=all.filter(i=>positionNoise[i]<Math.max(.04,.06*length(minus(initial[i].p,neutral.end[i].p))) && rotationNoise[i]<.04);
    const dynamic=stable.filter(i=>moved(T,initial[i],neutral.end[i]));
    for(const i of dynamic)active.add(i);
    // Character and camera translations are long-range reference points. Animated
    // child bones must not be interpreted as independent driving axes.
    for(const i of dynamic)if(!nodes[i].isBone && !nodes[i].isLight && length(minus(neutral.end[i].p,neutral.mid[i].p))>.12)path.add(i);
    // Oscillating local parts of a moving assembly change phase when the user
    // changes speed. Applying that difference as a velocity detaches the part.
    const movingParents=new Set([...path].map(i=>nodes[i]));
    const attachments=new Set(dynamic.filter(i=>{
      if(nodes[i].isCamera)return false;
      for(let p=nodes[i].parent;p;p=p.parent)if(movingParents.has(p))return true;
      return false;
    }));
    for(const i of attachments)path.delete(i);
    for(const name of candidates){
      const sample=play(name),ptr=isPointer(name);
      const differences=stable.filter(i=>!nodes[i].isBone && !nodes[i].isLight && (ptr||!attachments.has(i)) &&
        (length(minus(sample.end[i].p,neutral.end[i].p))>Math.max(.002,positionNoise[i]*3) ||
         length(axis(T,neutral.end[i].q,sample.end[i].q))>Math.max(.0005,rotationNoise[i]*3)));
      for(let j=0;j<cameraIndices.length && !ptr;j++){
        const i=cameraIndices[j];
        if(!stable.includes(i)||differences.includes(i))continue;
        const diff=sample.curve[j].map((v,k)=>v-neutral.curve[j][k]);
        const noise=Math.max(positionNoise[i],.002),peak=Math.max(...diff.map(Math.abs));
        if(peak<Math.max(.025,6*noise) || length(diff.slice(-3))>peak*.08)continue;
        let last=diff.length/3-1;
        while(last>1 && Math.hypot(...diff.slice((last-1)*3,last*3))<peak*.002)last--;
        const pSamples=diff.slice(0,(last+1)*3).map(round);pSamples.splice(-3,3,0,0,0);
        controls.push({input:name,mode:'pulse',response:0,sampleStep:delayStep,tracks:[{node:writer.objects.get(nodes[i]),pSamples}]});active.add(i);
      }
      if(!differences.length)continue;
      for(const i of differences)active.add(i);
      const gain=[];
      if(!ptr)for(const i of differences.filter(n=>path.has(n))){
        const a=minus(neutral.end[i].p,neutral.mid[i].p),b=minus(sample.end[i].p,sample.mid[i].p),den=dot(a,a);
        const ratio=dot(a,b)/den;
        if(Math.abs(ratio-1)>.08 && length(minus(b,scale(a,ratio))) < Math.max(.15,.20*length(b)))gain.push(ratio-1);
      }
      const rate=gain.length?gain.sort((a,b)=>a-b)[Math.floor(gain.length/2)]:0;
      const groups=new Map();
      const group=(mode)=>{
        if(!groups.has(mode))groups.set(mode,{input:name,mode,response:0,pathRate:0,tracks:[]});
        return groups.get(mode);
      };
      if(rate)group('velocity').pathRate=round(Math.max(-8,Math.min(8,rate)));
      for(const i of differences){
        const start=neutral.end[i],end=sample.end[i],p=minus(end.p,start.p),r=axis(T,start.q,end.q);
        let v=minus(minus(end.p,sample.mid[i].p),minus(start.p,neutral.mid[i].p));
        let heading=false,earlyVelocity=false;
        if(!ptr&&!rate&&nodes[i].isCamera&&!path.has(i)&&candidates.some(k=>k.endsWith('X')&&isPointer(k))){
          const d=minus(sample.early[i].p,neutral.early[i].p);
          if(Math.hypot(d[0],d[2])>.08){
            const rotated=play(name,null,100),d2=minus(rotated.early[i].p,neutral.early[i].p);
            const direction=q=>new T.Vector3(0,0,-1).applyQuaternion(new T.Quaternion().fromArray(q)).toArray();
            const angle=(a,b)=>Math.atan2(a[2]*b[0]-a[0]*b[2],a[0]*b[0]+a[2]*b[2]);
            const turn=angle(direction(sample.early[i].q),direction(rotated.early[i].q));
            heading=Math.abs(turn)>.035&&Math.abs(angle(d,d2)-turn)<.12;
            if(heading){
              const on=minus(sample.onset[i].p,neutral.onset[i].p);
              const near=scale(minus(d,on),30/7);
              if(Math.hypot(v[0],v[2])<Math.hypot(near[0],near[2])*.6){v=near;earlyVelocity=true;}
              if(Math.abs(v[1])<Math.hypot(v[0],v[2])*.15)v[1]=0;
            }
          }
        }
        if(!ptr&&rate&&path.has(i)){
          const base=minus(start.p,neutral.mid[i].p),norm=dot(base,base);
          if(norm>1e-8){
            const earlyDistance=minus(sample.early[i].p,neutral.early[i].p);
            group('velocity').response=timeResponse(dot(earlyDistance,base)/norm,rate,.5);
            const correction=scale(base,dot(v,base)/norm),shift=scale(base,dot(p,base)/norm);
            for(let j=0;j<3;j++){v[j]-=correction[j];p[j]-=shift[j];}
          }
        }
        const id=writer.objects.get(nodes[i]);
        if(ptr){
          const effect={node:id,p:scale(p,1/sample.amount).map(round),r:scale(r,1/sample.amount).map(round)};
          if(name.startsWith('Drag') && nodes[i].isCamera && length(r)>.01 && length(p)>.03){
            const n=new T.Vector3(...scale(r,1/length(r))).applyQuaternion(new T.Quaternion().fromArray(start.q)).toArray();
            const perp=cross(n,p),k=.5/Math.tan(length(r)*.5);
            effect.pivot=start.p.map((x,j)=>round(x+p[j]*.5+perp[j]*k));
          }
          group('impulse').tracks.push(effect);
        }else{
          if(length(v)>.04 || (!rate&&length(p)>.002)){
            const persistent=length(v)>.04 && length(v)>length(p)*.1;
            const g=group(persistent?'velocity':'offset');
            const entry={node:id,p:(persistent?v:p).map(round)};
            if(heading&&persistent)entry.headingNode=id;
            if(earlyVelocity)entry.earlyVelocity=true;
            g.tracks.push(entry);
            if(persistent&&!rate){
              const norm=dot(v,v),early=minus(sample.early[i].p,neutral.early[i].p);
              g.response=timeResponse(dot(early,v)/norm,1,.5);
            }
          }
          if(length(r)>.007 && !rate)group('offset').tracks.push({node:id,r:r.map(round)});
        }
      }
      for(const g of groups.values())if(g.pathRate || g.tracks.length)controls.push(g);
      if(!ptr&&!rate)for(const mod of candidates.filter(k=>/^(Shift|Control|Alt)(Left|Right)$/.test(k)&&k!==name)){
        const base=groups.get('velocity');if(!base?.tracks.some(e=>e.p))continue;
        const combined=play(name,mod),changed=[];
        for(const e of base.tracks.filter(e=>e.p)){
          const i=nodes.findIndex(n=>writer.objects.get(n)===e.node);
          const speed=s=>e.earlyVelocity?scale(minus(s.early[i].p,s.onset[i].p),30/7):minus(s.end[i].p,s.mid[i].p);
          const diff=minus(speed(combined),speed(sample));
          if(e.headingNode&&e.p[1]===0)diff[1]=0;
          const gain=dot(diff,e.p)/dot(e.p,e.p);
          if(Math.abs(gain)>.15 && length(minus(diff,scale(e.p,gain)))<length(e.p)*.17)
            changed.push({...e,p:diff.map(round)});
        }
        if(changed.length)controls.push({input:name,modifier:mod,mode:'velocity',response:base.response,pathRate:0,tracks:changed});
      }
    }
    // A scene-level keyboard listener may call a controller's public pose setter.
    // Prove it resets different starting positions to the same destination.
    const methods=new Set();
    for(let p=Object.getPrototypeOf(c.owner);p&&p!==Object.prototype;p=Object.getPrototypeOf(p))
      for(const [k,d] of Object.entries(Object.getOwnPropertyDescriptors(p)))if(k!=='constructor'&&typeof d.value==='function')methods.add(k);
    const globalKeys=(window.__threeUnityGlobalKeyActions||[]).filter(r=>{
      const body=String(r.listener);
      return r.type==='keydown'&&[...methods].some(k=>body.includes('.'+k+'('))&&!/(?:location\s*[.=]|\bfetch\s*\(|\.submit\s*\()/i.test(body);
    });
    const driver=controls.find(v=>!v.modifier&&v.mode==='velocity'&&v.tracks.some(t=>t.p)&&!v.input.startsWith('Arrow'))?.input;
    if(driver&&globalKeys.length){
      const globalC={...c,registrations:globalKeys};
      const codes=new Set(keyInputs(globalC));
      if(globalKeys.some(r=>/\[\s*\w+\.code\s*\]/.test(String(r.listener))))for(let j=0;j<=9;j++)codes.add('Digit'+j);
      const shot=(key,frames)=>{
        restore();input(c,driver,true);
        for(let n=1;n<=frames;n++)run(c.owner,n);
        input(c,driver,false);
        // Wait out velocity smoothing and head bob. A teleport can preserve
        // residual gait offsets even when its absolute destination is fixed.
        for(let n=1;n<=60;n++)run(c.owner,frames+n);
        const before=cameraIndices.map(i=>pose(nodes[i]));
        input(globalC,key,true);const after=cameraIndices.map(i=>pose(nodes[i]));input(globalC,key,false);
        return {before,after};
      };
      for(const key of codes){
        const a=shot(key,6),b=shot(key,18),effects=[];
        for(let j=0;j<cameraIndices.length;j++){
          const i=cameraIndices[j];
          if(length(minus(a.before[j].p,b.before[j].p))<.02 || length(minus(a.after[j].p,b.after[j].p))>.02 ||
             length(minus(b.before[j].p,b.after[j].p))<.02 || length(axis(T,a.after[j].q,b.after[j].q))>.002)continue;
          effects.push({node:writer.objects.get(nodes[i]),absoluteP:a.after[j].p.map(round),absoluteQ:a.after[j].q.map(round)});active.add(i);
        }
        if(effects.length)controls.push({input:key,mode:'pose',response:0,tracks:effects});
      }
    }
    restore();
    if(!active.size)return null;
    const ids=[...active].slice(0,128);
    const tracks=ids.map(i=>({node:writer.objects.get(nodes[i]),p:[],q:[]}));
    const stride=attachments.size&&ids.length<=48?2:sampleEvery;
    const contacts=(writer.contactInputs||[]).filter(({hit})=>tracks.some(t=>t.node===hit.node))
      .map(({surface,hit,uniform})=>({surface,node:hit.node,property:hit.property,uniform,samples:[]}));
    const take=()=>{
      ids.forEach((id,j)=>{const o=nodes[id],t=tracks[j];t.p.push(...o.position.toArray().map(round));t.q.push(...o.quaternion.toArray().map(round));});
      for(const record of contacts)record.samples.push(round(record.uniform.value?.z));
    };
    const pathRef=[...path].sort((a,b)=>Number(nodes[b].isCamera)-Number(nodes[a].isCamera))[0];
    let travelled=0,previous=pathRef==null?null:nodes[pathRef].position.clone(),maxDelta=0,wrap='hold';
    const budget=performance.now()+18000;
    take();
    const maxFrames=pathRef==null?(dynamic.length?30*30:sampleEvery):30*360;
    for(let i=1;i<=maxFrames;i++){
      run(c.owner,i);
      if(i%stride)continue;
      if(previous){
        const pos=nodes[pathRef].position,dist=pos.distanceTo(previous);
        if(i>120 && travelled>8 && dist>Math.max(6,10*maxDelta) && dist>travelled*.35){wrap='loop';break;}
        maxDelta=Math.max(maxDelta,dist);travelled+=dist;previous.copy(pos);
      }
      take();
      if(performance.now()>budget)break;
    }
    const count=tracks[0].p.length/3;
    if(count<2)return null;
    // The initial uniform may belong to a later rendering frame than the
    // restored transforms. Accept only a changing controller-owned signal.
    const contactTracks=[];
    for(const {surface,node,property,samples} of contacts){
      if(!samples.every(x=>x>=0&&x<=1)||samples.length<4)continue;
      samples[0]=samples[1];
      if(Math.max(...samples)-Math.min(...samples)>.0001)contactTracks.push({surface,node,property,samples});
    }
    for(const t of tracks){
      const varying=(a,n)=>a.some((v,i)=>Math.abs(v-a[i%n])>.000003);
      if(!varying(t.p,3))t.p=[];
      if(!varying(t.q,4))t.q=[];
    }
    // A constant property still takes its value from the editable Unity Transform.
    // Shift the first sample to the exact authoring pose used to create that Transform.
    for(let j=0;j<tracks.length;j++){
      const t=tracks[j],orig=initial[ids[j]],node=writer.nodes[Number(t.node.slice(1))];
      const p=new T.Vector3(),q=new T.Quaternion();new T.Matrix4().fromArray(node.matrix).decompose(p,q,new T.Vector3());
      const shift=minus(p.toArray(),orig.p);
      for(let k=0;k<t.p.length;k++)t.p[k]=round(t.p[k]+shift[k%3]);
      const orient=q.clone().multiply(new T.Quaternion().fromArray(orig.q).invert()),current=new T.Quaternion();
      for(let k=0;k<t.q.length;k+=4){current.fromArray(t.q,k).premultiply(orient).normalize().toArray(t.q,k);}
      for(const g of controls)for(const e of g.tracks)if(e.node===t.node && e.pivot)e.pivot=e.pivot.map((v,k)=>v+shift[k]);
    }
    if(c.startControl)for(const control of controls)control.gate=c.startControl;
    return {version:1,step:stride*delayStep,duration:(count-1)*stride*delayStep,wrap,tracks,controls,contactTracks,startControl:c.startControl,lockPointerOnStart:!!c.locked,
      calibration:nodes.map((o,i)=>o.isCamera?{node:writer.objects.get(o),pNoise:positionNoise[i],rNoise:rotationNoise[i],travel:length(minus(initial[i].p,neutral.end[i].p)),bound:props(c.owner).includes(o)}:null).filter(Boolean)};
  }finally{restore();}
}
function alternateInputMode(c,writer,nodes,base){
  if(base.duration>step*1.1 || !base.controls.some(b=>b.mode==='velocity'))return;
  const fields=Object.keys(c.owner).filter(k=>typeof c.owner[k]==='boolean');
  if(!fields.length)return;
  const restore=checkpoint(c.owner,nodes);
  try{
    for(const key of keyInputs(c)){
      const before=fields.map(k=>c.owner[k]);
      input(c,key,true);input(c,key,false);
      const flipped=fields.filter((k,i)=>c.owner[k]!==before[i]);
      if(flipped.length){
        input(c,key,true);input(c,key,false);
        if(fields.every((k,i)=>c.owner[k]===before[i])){
          restore();input(c,key,true);input(c,key,false);
          const other=calibrate(c,writer,nodes);
          if(other&&other.duration<=step*1.1){
            const signature=b=>[b.input,b.modifier||'',b.mode].join('|');
            const variants=new Map(other.controls.filter(b=>b.input!==key).map(b=>[signature(b),b]));
            const keep=[];
            for(const binding of base.controls){
              if(binding.input===key)continue;
              const sig=signature(binding),v=variants.get(sig);
              if(v&&JSON.stringify(v.tracks)===JSON.stringify(binding.tracks)){variants.delete(sig);keep.push(binding);continue;}
              keep.push({...binding,toggleKey:key,toggleOn:false});
            }
            if(variants.size || keep.some(b=>b.toggleKey)){
              base.controls=keep.concat([...variants.values()].map(b=>({...b,toggleKey:key,toggleOn:true})));
              const known=new Set(base.tracks.map(t=>t.node));
              for(const t of other.tracks)if(!known.has(t.node))base.tracks.push({node:t.node,p:[],q:[]});
              return;
            }
          }
        }
      }
      restore();
    }
  }finally{restore();}
}
// Keep the actual source controller state and clock before asynchronous mesh and
// texture export. Independent per-node offsets from later phases break rig joints.
export async function rememberMotionStart(writer,scene,camera){
  const objects=new Set();scene.traverse(o=>objects.add(o));if(camera)objects.add(camera);
  if(!objects.size || objects.size>6000 || !window.__threeUnityMotionOwners?.size)return;
  const candidates=await observeOwners({...writer,objects});
  const nodes=[...objects];
  writer.motionStarts=new Map(candidates.map(c=>[c.owner,{method:c.method,nodes,restore:checkpoint(c.owner,nodes)}]));
}
export async function captureControllerMotion(writer){
  const nodes=[...writer.objects.keys()].filter(o=>!o.__threeUnityNativeActions?.length);
  if(!nodes.length || nodes.length>6000)return;
  for(const c of await observeOwners(writer)){
    let leave,restoreLive;
    try{
      leave=beginSourceControl(c,writer);
      const start=writer.motionStarts?.get(c.owner);
      if(start && !c.startControl && start.method.name===c.method.name){
        restoreLive=checkpoint(c.owner,start.nodes);
        start.restore();c.method=start.method;
      }
      const result=calibrate(c,writer,nodes);
      if(!result)continue;
      alternateInputMode(c,writer,nodes,result);
      restoreLive?.();restoreLive=null;
      await writer.options.write('native-motion.json',new Blob([JSON.stringify(result)],{type:'application/json'}));
      writer.warn('连续运动由原作逐帧更新和输入对照采样生成。轨迹、按键和拖拽响应可在 Unity 中编辑；偏离轨迹时的碰撞与动态环境需另行核对。');
      return {tracks:result.tracks.length,seconds:result.duration,controls:result.controls.map(c=>c.input)};
    }catch(e){writer.warn('连续运动的源控制器采样未完成：'+e.message);}
    finally{restoreLive?.();leave?.();}
  }
}
