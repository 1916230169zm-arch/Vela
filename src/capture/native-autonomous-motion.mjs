// Observe local transforms while the source's own event loop runs, before any UI or
// keyboard probes. Record only channels which actually change. Deferred input and
// explicit mixer/action channels retain ownership of their respective transforms.
import {fitHarmonics,fitComponents} from './native-harmonics.mjs';
const width = 24;
const sampleSeconds = 1 / 24;
const movingObservationSeconds = 14;
const replayFrames=3360;
// A timer can start a scene after the first render. If the renderer keeps
// drawing a still frame, also check the isolated animation clock below.
const staticObservationSeconds = .85;
const properties = [['position', 0, 3], ['quaternion', 3, 4], ['scale', 7, 3],
  ['radiance',10,3],['aim',13,3],['power',16,3],['visibility',19,1],
  ['tint',20,3],['opacity',23,1]];
const round = n => Math.round(n * 1e6) / 1e6;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function read(object, buffer, offset) {
  object.position.toArray(buffer, offset);
  object.quaternion.toArray(buffer, offset + 3);
  object.scale.toArray(buffer, offset + 7);
  buffer[offset+19]=object.visible?1:0;
  const mat=object.material;
  // Record scalar animation independently of transform motion. Preserve the
  // linear colour, including values over one used by additive bloom sources.
  if(mat?.isMaterial&&!object.isInstancedMesh&&!mat.isShaderMaterial){
    if(mat.color?.isColor)mat.color.toArray(buffer,offset+20);
    buffer[offset+23]=mat.opacity;
  }
  if(object.isLight){
    object.color.toArray(buffer,offset+10);
    if(object.target)object.target.getWorldPosition(object.position.clone()).sub(object.getWorldPosition(object.position.clone())).normalize().toArray(buffer,offset+13);
    buffer[offset+16]=object.intensity;
  }
}

// Preserve additional crowd motion without retaining 24-value frames per
// object. Allocate only changed transform channels. Use doubles to retain
// small displacements from large world coordinates. The extra budget is
// fixed regardless of the number of scene nodes or the probe duration.
function crowdSampler(){
  const times=[0],channels=new Map(),capacity=448;
  let remaining=24*1024*1024,missed=false;
  return {
    tick(time){if(times.length<=capacity)times.push(time);},
    record(object,node,baseline,offset,current){
      const frame=times.length-1;
      if(frame>=capacity||object.isCamera||object.isBone||object.isLight){missed=true;return;}
      for(const [property,start,count] of properties){
        if(start>=10)break;
        const key=node+'/'+property;
        let channel=channels.get(key);
        if(!channel){
          let changing=false;
          for(let k=0;k<count;k++)if(Math.abs(current[start+k]-baseline[offset+start+k])>1e-6)changing=true;
          if(!changing)continue;
          if(remaining<capacity*count*8){missed=true;continue;}
          const data=new Float64Array(capacity*count);
          remaining-=data.byteLength;
          for(let i=0;i<frame*count;i++)data[i]=baseline[offset+start+i%count];
          channel={object,node,property,count,data};
          channels.set(key,channel);
        }
        for(let k=0;k<count;k++)channel.data[frame*count+k]=current[start+k];
      }
      for(let k=19;k<width;k++)if(Math.abs(current[k]-baseline[offset+k])>1e-6)missed=true;
    },
    finish(writer){
      const verified=[];
      if(times.length<=capacity&&times.length>=24&&times.at(-1)>=1){
        for(const {object,node,property,count,data} of channels.values()){
          if(!data.every(Number.isFinite))continue;
          const rotation=property==='quaternion';
          const values=times.map((_,i)=>Array.from(data.subarray(i*count,i*count+count)));
          if(rotation)for(let i=1;i<values.length;i++)values[i]=closeQuaternion(values[i-1],values[i]);
          const motion=model(times,values,rotation,true,true);
          if(motion?.rate)verified.push({object,track:{node,property,...motion}});
        }
      }
      if(missed||verified.length<channels.size)writer.warn('密集运动超出逐帧采样预算，附加目标中仅保留经验证的持续匀速运动。');
      return verified;
    }
  };
}

export async function observeAutonomousMotion(writer, clock = () => performance.now() / 1000, sleep = wait) {
  const candidates = [...writer.objects].filter(([object]) => object.matrixAutoUpdate !== false &&
    !writer.options.orbitCameras?.get(object) && !(object.isCamera && object.parent && !writer.objects.has(object.parent)));
  if (!candidates.length || writer.options.context?.navigationPage) return [];
  const baseline = new Float64Array(candidates.length * width), current = new Float64Array(width);
  const instances=new Map(candidates.filter(([o])=>o.isInstancedMesh&&o.instanceMatrix.count>0)
    .map(([o])=>[o,{version:o.instanceMatrix.version,count:o.count}]));
  candidates.forEach(([object], i) => read(object, baseline, i * width));
  const info=writer.options.context?.renderer?.info;
  const drawCount=()=>info?.render?.frame??info?.frame;
  const tracks = new Map(), initialTime = clock(), initialDraw = drawCount();
  const extra=crowdSampler(),crowd=new Set();
  let previousTime = 0, overflow = false;
  // Static scenes get a short probe. Once motion is observed extend the window so
  // we can distinguish a uniform rate, a repeating trajectory and a finite sample.
  for (;;) {
    await sleep(1000 * sampleSeconds);
    const time = clock() - initialTime;
    extra.tick(time);
    for (let i = 0; i < candidates.length; i++) {
      const [object, node] = candidates[i], offset = i * width;
      current.fill(0,10);
      read(object, current, 0);
      let track = tracks.get(i);
      if (!track) {
        if (!crowd.has(i)&&!current.some((n,j) => Math.abs(n - baseline[offset+j]) > 1e-6)) continue;
        if (tracks.size >= 512) {
          overflow=true;crowd.add(i);
          extra.record(object,node,baseline,offset,current);
          continue;
        }
        const initial = Array.from(baseline.subarray(offset, offset+width));
        track = {object, node, times: [0], frames: [initial]};
        if (previousTime > 0) { track.times.push(previousTime); track.frames.push(initial); }
        tracks.set(i, track);
      }
      track.times.push(time); track.frames.push(Array.from(current));
    }
    previousTime = time;
    // Bound the live interval in a game already entered through a gesture.
    // Long recordings can reach combat/cutscenes before the input trial.
    const limit=writer.options.context?.activationSteps?.length&&sleep===wait?2:movingObservationSeconds;
    if (time >= (tracks.size || sleep!==wait ? limit : staticObservationSeconds)) break;
  }
  const observed=[...tracks.values()];
  if(overflow)observed.crowd=extra.finish(writer);
  const dynamic=new Set([...instances].filter(([o,initial])=>o.instanceMatrix.version!==initial.version||o.count!==initial.count).map(([o])=>o));
  const stillDrawing=!tracks.size && (drawCount()!==initialDraw||
    globalThis.__threeUnityPendingAnimationTimer?.());
  if(sleep===wait&&(stillDrawing||dynamic.size||(!overflow&&observed.some(t=>!t.object.isCamera&&!t.object.isBone)))){
    const extended=await repeatProbe(writer,candidates,dynamic);
    if(extended)observed.extended=extended;
  }
  return observed;
}

// Small, bounded scenes can finish the same fixed-frame replay on a busy
// machine. Leave a hard wall-clock limit for slow or stalled callbacks.
// Continuations are still limited by the original track and frame caps.
export function sampleWindow(count,rigged){
  if(rigged)return {primary:20000,continuation:0};
  if(count>900)return {primary:6500,continuation:0};
  return {primary:16000,continuation:28000};
}

// Replay a second, same-origin instance. Run its own callbacks at a fixed
// cadence without drawing pixels. Never advance the capture page or its input.
async function repeatProbe(writer,candidates,dynamic){
  const ctx=writer.options.context;
  if(!ctx?.renderer||ctx.activatedControl||ctx.singleWorldProbe||candidates.length>12000)return;
  const scene=candidates.find(([o])=>o.isScene)?.[0];
  if(!scene)return;
  const {closeControlProbe,preserveProbeStorage}=await import('./native-control-effects.mjs');
  const restore=preserveProbeStorage();
  const frame=document.createElement('iframe');
  frame.name='three-native-motion-probe';
  frame.setAttribute('sandbox','allow-scripts allow-same-origin');
  frame.setAttribute('aria-hidden','true');
  frame.style.cssText='position:fixed;inset:0;border:0;z-index:-2147483647;pointer-events:none;width:'+innerWidth+'px;height:'+innerHeight+'px';
  frame.src=location.href;
  try{
    document.body.append(frame);
    const win=frame.contentWindow;
    let app;
    for(let i=0;i<60&&!app;i++){
      await wait(80);
      const list=win.__threeUnityScenes;
      if(!list)continue;
      win.__threeUnityStep?.(0);
      app=list.find(c=>c.renderer&&c.camera&&c.scene?.type===scene.type&&c.scene.children.length===scene.children.length);
    }
    if(!app)return;
    if(ctx.camera&&app.camera.type!==ctx.camera.type)return;
    const pairs=[];
    const addresses=new Map([[scene,[]]]);
    function address(o){
      if(addresses.has(o))return addresses.get(o);
      if(!o.parent)return;
      const parent=address(o.parent);
      if(!parent)return;
      const path=parent.concat(o.parent.children.indexOf(o));
      addresses.set(o,path);
      return path;
    }
    for(const [object,node] of candidates){
      if(object.isCamera){
        if(object===ctx.camera&&!object.parent&&app.camera&&!app.camera.parent)pairs.push({object,node,copy:app.camera});
        continue;
      }
      if(object.isBone||object.isScene)continue;
      const path=writer.controlPaths?.get(object)??address(object);
      if(!path)continue;
      const copy=path.reduce((o,i)=>o?.children[i],app.scene);
      if(copy?.type!==object.type||copy.name!==object.name||copy.children.length!==object.children.length)continue;
      pairs.push({object,node,copy});
    }
    if(!pairs.length)return;
    for(const item of win.__threeUnityScenes||[])if(item.renderer)item.renderer.render=()=>{};
    const animation=matrixSampler(writer,pairs,dynamic,win);
    const start=performance.now();
    const current=new Float64Array(width);
    for(const p of pairs){
      const frame=new Float64Array(width);read(p.copy,frame,0);
      p.initial=frame;
    }
    const times=[0],tracks=[];
    // Check two traversals of long routes. Cap wall time and retained data.
    const longReplay=animation.rigged && pairs.length<=750;
    const everyFrame=!animation.rigged&&pairs.length<=900;
    const budget=sampleWindow(pairs.length,longReplay);
    let ended=0;
    for(let frame=1;frame<=(longReplay?6840:replayFrames);frame++){
      // A finite RAF loop may stop scheduling itself. Preserve the action
      // already witnessed, with enough stationary samples to establish a hold.
      if(!ended&&!win.__threeUnityStep(frame*(1000/30))){
        if(!tracks.length&&!dynamic.size)return;
        ended=frame;
      }
      if(ended&&times.length>=300&&frame-ended>36)break;
      animation.sample(frame);
      if(!everyFrame&&frame%3!==0)continue;
      times.push(frame/30);
      for(const p of pairs){
        current.fill(0,10);
        read(p.copy,current,0);
        if(!p.frames){
          let changed=false;
          for(let j=0;j<width;j++)if(Math.abs(current[j]-p.initial[j])>1e-6){changed=true;break;}
          if(!changed)continue;
          if(tracks.length>=(longReplay?320:192)){p.unsampled=true;continue;}
          p.frames=Array(times.length-1).fill(Array.from(p.initial));
          p.times=times;tracks.push(p);
        }
        p.frames.push(Array.from(current));
      }
      if(frame%180===0){
        if(performance.now()-start>budget.primary){
          writer.warn('固定步长动画采样已达到时间上限，较长运动可能只有部分轨迹。');
          break;
        }
        await wait(0);
      }
    }
    animation.finish();
    // Keep the primary window unchanged for the validated rate and cycle
    // models. Spend unused replay capacity only on active transforms.
    // Keep the original 192-target sample bound independent of machine speed.
    if(!ended&&everyFrame&&!dynamic.size&&times.length===replayFrames+1&&
       performance.now()-start<budget.primary){
      const active=tracks.filter(p=>!p.object.isCamera&&p.frames.slice(replayFrames/2)
        .some(f=>f.some((x,j)=>j<7&&Math.abs(x-p.frames[replayFrames/2][j])>1e-6)));
      if(active.length&&active.length+tracks.length<=192){
        const more=active.map(()=>[]),extraTimes=[];
        try{
          for(let frame=replayFrames+1;frame<=2*replayFrames;frame++){
            if(!win.__threeUnityStep(frame*(1000/30)))break;
            for(let i=0;i<active.length;i++){
              const o=active[i].copy;
              o.position.toArray(current,0);o.quaternion.toArray(current,3);
              // A continuation has only position, quaternion and visibility.
              current[7]=o.visible?1:0;
              more[i].push(Array.from(current.subarray(0,8)));
            }
            extraTimes.push(frame/30);
            if(frame%60===0){
              if(performance.now()-start>=budget.continuation)break;
              await wait(0);
            }
          }
          if(extraTimes.length>=replayFrames/2){
            const extendedTimes=times.concat(extraTimes);
            for(let i=0;i<active.length;i++)if(more[i].every(f=>f.every(Number.isFinite))){
              active[i].extension={times:extendedTimes,frames:more[i]};
            }
          }
        }catch(e){writer.warn('附加运动采样中止，保留已验证的基础窗口。'+e.message);}
      }
    }
    return tracks;
  }catch(e){writer.warn('固定步长运动采样失败：'+e.message);return null;}
  finally{
    closeControlProbe(frame);
    restore();
  }
}

import {independentCycles} from './native-instance-cycles.mjs';
import {fitMatrixCycles,terminalMatrixFrame} from './native-matrix-motion.mjs';

// InstancedMesh updates are not Object3D transforms. Keep the affine rows of
// each live instance, bounded across all draws, in the ordinary binary stream.
function matrixSampler(writer,pairs,dynamic,win){
  const draws=[];
  let size=0;
  for(const {copy,node,object} of pairs){
    if(!dynamic.has(object)||!copy.isInstancedMesh)continue;
    const entry=writer.nodes.find(n=>n.id===node),count=entry?.instances?.count;
    if(count==null||copy.instanceMatrix.count!==object.instanceMatrix.count)continue;
    const capacity=copy.instanceMatrix.count;
    if(size+capacity>24000){writer.warn('活动实例矩阵数量超出采样预算，部分实例保留初始姿态。');continue;}
    draws.push({copy,entry,count,frames:[]});size+=capacity;
  }
  // Trace only the isolated replay's Matrix4 operations. Verify a full batch
  // writes world * constant for every instance, and check the result throughout
  // the probe. This retains editable pivots instead of a large per-frame stream.
  if(draws.length){
    const matrices=new Map(pairs.map(p=>[p.copy.matrixWorld,p]));
    const arrays=new Map(draws.map(d=>[d.copy.instanceMatrix.array,d]));
    const proto=Object.getPrototypeOf(draws[0].copy.matrix);
    const multiply=proto.multiplyMatrices,write=proto.toArray,info=new WeakMap();
    if(multiply&&write)try{
      proto.multiplyMatrices=function(a,b){
        const p=matrices.get(a);
        if(p&&b!==this)info.set(this,{p,local:b.elements.slice()});else info.delete(this);
        return multiply.call(this,a,b);
      };
      proto.toArray=function(dst,offset=0){
        const draw=arrays.get(dst),origin=draw&&info.get(this);
        if(draw&&origin&&offset%16===0&&offset>=0&&offset<draw.count*16){
          (draw.bindings??=[])[offset/16]=origin;
        }
        return write.apply(this,arguments);
      };
      win.__threeUnityStep(0);
    }finally{proto.multiplyMatrices=multiply;proto.toArray=write;}
  }
  const scratch=new writer.T.Matrix4(),local=new writer.T.Matrix4();
  function validate(d){
    if(d.copy.count!==d.count||d.bindings?.length!==d.count)return false;
    const raw=d.copy.instanceMatrix.array;
    for(let i=0;i<d.count;i++){
      const item=d.bindings[i];
      if(!item)return false;
      const e=scratch.multiplyMatrices(item.p.copy.matrixWorld,local.fromArray(item.local)).elements;
      for(let k=0;k<16;k++)if(!(Math.abs(e[k]-raw[i*16+k])<=1e-5*Math.max(1,Math.abs(e[k]))))return false;
    }
    return true;
  }
  for(const d of draws)if(validate(d))d.verified=true;
  const rigged=draws.some(d=>d.verified);
  const rate=!rigged&&size<=1000?30:10;
  const limit=Math.min(112*rate+1,Math.floor(48*1024*1024/(48*size)));
  let tick=0;
  function sample(index=0){
    if(index%(30/rate))return;
    tick++;
    for(const d of draws){
      if(d.verified&&tick%6===1&&!validate(d))d.verified=false;
      if(d.invalid||d.frames.length>=limit)continue;
      const n=d.copy.count;
      if(!Number.isInteger(n)||n<0||n>d.copy.instanceMatrix.count){d.invalid=true;continue;}
      if(n!==d.count){d.variable=true;d.verified=false;}
      const src=d.copy.instanceMatrix.array,frame=new Float32Array(12*n);
      for(let i=0,k=0;i<n*16;i+=4){
        frame[k++]=src[i];frame[k++]=src[i+1];frame[k++]=src[i+2];
      }
      d.frames.push(frame);
    }
  }
  sample();
  return {sample,rigged,finish(){
    for(const d of draws){
      const {entry,frames,invalid}=d;
      if(invalid||frames.length<10)continue;
      const width=Math.max(...frames.map(f=>f.length));
      if(!width)continue;
      // Compact particle pools can reshuffle their active prefix at every
      // update. Zero affine rows hide inactive slots, without stale particles
      // or interpolated streaks between two unrelated slots.
      if(d.variable)for(let i=0;i<frames.length;i++)if(frames[i].length!==width){
        const padded=new Float32Array(width);
        padded.set(frames[i]);frames[i]=padded;
      }
      const first=frames[0];
      let changed=false,valid=true;
      for(const frame of frames)for(let i=0;i<frame.length;i++){
        if(!Number.isFinite(frame[i]))valid=false;
        if(Math.abs(frame[i]-first[i])>1e-5)changed=true;
      }
      if(!changed||!valid)continue;
      if(d.variable){
        // A compacted instance index is not a stable object identifier. Only
        // replace it when every particle has an unambiguous local-space track.
        const cycles=!d.copy.instanceColor&&!entry.program&&independentCycles(frames,rate);
        if(cycles?.length){
          const count=cycles.length,matrices=new Float32Array(count*16);
          const packed=new Float32Array(count*cycles[0].data.length);
          for(let i=0;i<count;i++){
            const {data}=cycles[i];
            for(let k=0;k<data.length;k+=12)packed.set(data.subarray(k,k+12),k*count+i*12);
            for(let j=0;j<first.length;j+=12){
              if(first[j+9]!==data[9]||first[j+11]!==data[11])continue;
              for(let c=0;c<4;c++)for(let r=0;r<3;r++)matrices[i*16+c*4+r]=first[j+c*3+r];
              break;
            }
            matrices[i*16+15]=1;
          }
          entry.instances=writer.bin.array(matrices);entry.instances.count=count;
          entry.instanceMotion=writer.bin.array(packed);
          entry.instanceCycles=cycles.flatMap(c=>[c.period,c.start,c.end]);
          entry.instanceLoop=true;
          writer.instances+=count-d.count;
          continue;
        }
        const count=width/12,matrices=new Float32Array(count*16);
        for(let i=0;i<count;i++){
          for(let c=0;c<4;c++)for(let r=0;r<3;r++)matrices[i*16+c*4+r]=first[i*12+c*3+r];
          matrices[i*16+15]=1;
        }
        entry.instances=writer.bin.array(matrices);
        entry.instances.count=count;
        if(d.copy.instanceColor)entry.instanceColors=writer.bin.array(d.copy.instanceColor.array.slice(0,count*3));
        writer.instances+=count-d.count;
        entry.instanceStep=true;
      }
      if(d.verified&&validate(d)){
        const byCopy=new Map(pairs.map(p=>[p.copy,p])),drivers=new Set();
        for(const {p} of d.bindings)for(let o=p.copy;o&&byCopy.has(o);o=o.parent)drivers.add(byCopy.get(o));
        if(![...drivers].some(p=>p.unsampled)&&[...drivers].some(p=>p.frames?.length>=300)){
          for(const p of drivers)p.instanceDriver=true;
          entry.instanceDrivers=[...drivers].map(p=>p.node);
          entry.instancePivots=d.bindings.map(b=>b.p.node);
          entry.instanceLocals=writer.bin.array(new Float32Array(d.bindings.flatMap(b=>b.local)));
          continue;
        }
      }
      const motion=encodeMatrixMotion(frames,rate,d.variable);
      entry.instanceMotion=writer.bin.array(motion.data);
      entry.instanceSampleRate=rate;
      entry.instanceLoop=motion.loop;
      if(motion.cycles)entry.instanceCycles=motion.cycles;
      if(motion.unverified)writer.warn('部分实例未测得完整周期，将向前重复采样段，循环接缝可能不连续。');
    }
  }};
}

export function encodeMatrixMotion(frames,rate,variable=false){
  // A packed pool can replace the occupant of any slot. Its per-particle
  // reconstruction is handled above using independently verified anchors.
  const end=variable?undefined:terminalMatrixFrame(frames,rate);
  const lag=end==null?exactRepeat(frames,false):undefined;
  if(!variable&&end==null&&!lag){
    const fit=fitMatrixCycles(frames,rate);
    if(fit)return {...fit,loop:true};
  }
  const n=(end??lag??(frames.length-1))+1,width=frames[0].length;
  const data=new Float32Array(n*width);
  for(let i=0;i<n;i++)data.set(frames[i],i*width);
  return {data,loop:end==null,unverified:end==null&&!lag};
}

// Require every observation in the overlap to match, including stops and
// instant jumps. A lone motion followed by a long hold cannot pass this test.
function exactRepeat(values,rotation){
  const n=values.length;
  const delta=(a,b)=>{
    let sum=0,sign=rotation&&dot(a,b)<0?-1:1;
    for(let i=0;i<a.length;i++){const d=a[i]-b[i]*sign;sum+=d*d;}
    return sum;
  };
  let span=0,peak=0;
  for(let i=1;i<n;i++){
    const d=delta(values[i],values[0]);
    if(d>span){span=d;peak=i;}
  }
  if(span<1e-10)return;
  const epsilon=span*1e-6;
  for(let lag=7;lag*2<n;lag++){
    if(delta(values[0],values[lag])>epsilon||delta(values[peak%lag],values[peak])>epsilon)continue;
    let matches=true;
    for(let i=lag;i<n;i++)if(delta(values[i-lag],values[i])>epsilon){matches=false;break;}
    if(matches)return lag;
  }
}

// A wrapped, constant-speed component (e.g. a particle's height or scale)
// gives a sub-frame period even if the reset falls between sampling ticks.
// Validate other components across all cycles before sharing its interval.
function wrappedPeriod(times,values){
  for(let axis=0;axis<values[0].length;axis++){
    const steps=values.slice(1).map((v,i)=>v[axis]-values[i][axis]);
    const stride=steps.slice().sort((a,b)=>a-b)[steps.length>>1];
    if(Math.abs(stride)<1e-6)continue;
    const jumps=steps.filter(d=>d/stride< -9);
    if(jumps.length<3)continue;
    const jump=jumps.reduce((a,b)=>a+b,0)/jumps.length;
    const tolerance=Math.abs(stride)*.0001;
    if(steps.some(d=>Math.min(Math.abs(d-stride),Math.abs(d-jump))>tolerance))continue;
    const period=(1-jump/stride)*times[1];
    let valid=true;
    for(let k=0;k<values[0].length&&valid;k++){
      const range=values.map(v=>v[k]),span=Math.max(...range)-Math.min(...range);
      if(span<1e-6)continue;
      for(let i=0;times[i]+period<=times.at(-1);i++){
        const t=times[i]+period,j=Math.floor(t/times[1]);
        if(steps[j]/stride<0)continue;
        if(Math.abs(sampleAt(times,values,t)[k]-values[i][k])>.02*span){valid=false;break;}
      }
    }
    if(valid)return period;
  }
}

// Rising and falling edges share the same clock but have separate phases.
// Fit all intervals, including the last, rather than quantising the period
// to one frame. Reject skipped pulses, delayed starts and early stops.
function pulsePeriod(times,frames){
  const edges=[[],[]],last=frames.length-1;
  for(let i=1;i<=last;i++){
    if(frames[i][19]!==0&&frames[i][19]!==1)return;
    if(frames[i][19]!==frames[i-1][19])edges[frames[i][19]].push(i);
  }
  let low=6,high=Infinity;
  for(const changes of edges){
    if(changes.length<3||changes.length>last/6+1)return;
    // An edge first seen in frame k happened in (k-1,k]. Intersect
    // constraints from all pairs, not just the two most distant samples.
    for(let i=0;i<changes.length;i++){
      for(let j=0;j<i;j++){
        low=Math.max(low,(changes[i]-changes[j]-1)/(i-j));
        high=Math.min(high,(changes[i]-changes[j]+1)/(i-j));
        if(low>=high)return;
      }
    }
  }
  const lag=(low+high)/2,transitions=[];
  for(let state=0;state<2;state++){
    const changes=edges[state],phase=changes.map((t,i)=>t-i*lag);
    const start=(Math.max(...phase)-1+Math.min(...phase))/2;
    if(start<0||start>lag||start+lag*changes.length<=last)return;
    transitions.push({time:start*times[1],state});
  }
  transitions.sort((a,b)=>a.time-b.time);
  if(transitions[0].state===frames[0][19])return;
  return {period:lag*times[1],transitions};
}

// A repeating visibility gate is a candidate, never proof that the rest
// of the transform repeats. Check each traversal against the first one,
// allowing at most one sample of timing uncertainty at a discontinuity.
function followsPulse(times,values,period){
  const lag=period/times[1],n=values.length;
  let extent=0;
  for(const v of values)extent=Math.max(extent,distance(v,values[0]));
  if(extent<1e-6)return false;
  const epsilon=extent*.003;
  for(let i=0;i<lag;i++){
    for(let t=i+lag;t<n-1;t+=lag){
      const k=Math.floor(t),a=values[k],b=values[k+1],v=values[i];
      if(distance(v,lerp(a,b,t-k))<=epsilon)continue;
      const j=Math.round(t);
      if(distance(v,values[j])<=epsilon)continue;
      const left=values[j-1],right=values[Math.min(n-1,j+1)];
      if(distance(v,values[j])>Math.max(distance(left,values[j]),distance(right,values[j]))+epsilon)return false;
      if(Math.min(distance(v,left),distance(v,right),distance(v,values[j]))>extent*.06)return false;
    }
  }
  return true;
}

// A reset must not interpolate a mesh across the entire path in one frame.
// Keep both neighboring keys, and flag only isolated, large jumps.
function discontinuities(values,rotation){
  const steps=[],travel=[];
  let extent=0;
  const diff=(a,b)=>distance(a,rotation?closeQuaternion(a,b):b);
  for(let i=1;i<values.length;i++){
    extent=Math.max(extent,diff(values[0],values[i]));
    travel.push(diff(values[i-1],values[i]));
  }
  for(let i=0;i<travel.length;i++){
    if(travel[i]>Math.max(.4*extent,6*(travel[i-1]||0),6*(travel[i+1]||0),1e-6))steps.push(i);
  }
  return steps;
}

// A camera can ease into a steady orbit whose duration is longer than the
// sampling window. Only extrapolate a common, verified rigid rotation of its
// position and orientation. Preserve the actual startup section independently.
function orbitTracks(node,times,frames){
  if(times.at(-1)<50)return [];
  const start=times.findIndex(t=>t>=10),last=frames.length-1;
  const q=i=>frames[i].slice(3,7),p=i=>frames[i].slice(0,3);
  const base=q(start),conj=[-base[0],-base[1],-base[2],base[3]];
  const step=multiply(closeQuaternion(base,q(start+1)),conj);
  const sine=Math.hypot(...step.slice(0,3));
  if(sine<.0005||sine>.05)return [];
  const radians=2*Math.atan2(sine,step[3]),period=times[1]*2*Math.PI/radians;
  if(period>420||period<20)return [];
  const axis=step.slice(0,3).map(x=>x/sine);
  const offset=Math.round(period*.125/times[1]);
  if(start+offset>=last)return [];
  const a=p(start),b=p(start+offset),d=b.map((x,i)=>x-a[i]);
  if(Math.hypot(...d)<.01)return [];
  const [x,y,z]=axis;
  const cross=[y*d[2]-z*d[1],z*d[0]-x*d[2],x*d[1]-y*d[0]];
  const center=a.map((v,i)=>v+.5*(d[i]+cross[i]/Math.tan(offset*radians/2)));
  const vector=a.map((v,i)=>v-center[i]).concat(0);
  const tolerance=Math.max(.0001,Math.hypot(...vector)*.0005);
  const at=n=>{
    const r=powRotation(step,n);
    const v=multiply(multiply(r,vector),[-r[0],-r[1],-r[2],r[3]]);
    return [center.map((c,i)=>c+v[i]),multiply(r,base)];
  };
  for(let i=start;i<=last;i++){
    const [position,rotation]=at(i-start);
    if(distance(p(i),position)>tolerance||distance(q(i),closeQuaternion(q(i),rotation))>.0003)return [];
  }
  const intro=times.slice(0,start),count=360;
  const samples=Array.from({length:count+1},(_,i)=>at(i*period/(count*times[1])));
  return ['position','quaternion'].map((property,k)=>({
    node,property,mode:'loop',absolute:true,period:round(period),loopStart:times[start],
    times:intro.concat(samples.map((_,i)=>round(times[start]+i*period/count))),
    values:intro.map((_,i)=>k?q(i):p(i)).concat(samples.map(v=>v[k])).flat().map(round)
  }));
}

function distance(a,b) { return Math.hypot(...a.map((x,i) => x-b[i])); }
// Routes with queues, staggered launches or other startup transients can settle
// into a repeating orbit only after the first traversal. Match two complete
// passes at the end, requiring both motion and agreement at every timestep.
function settledPeriod(values,rotation,final){
  const last=values.length-1;
  if(last<80)return 0;
  function error(i,j){
    const a=values[i],b=values[j],sign=rotation&&dot(a,b)<0?-1:1;
    let sum=0;
    for(let k=0;k<a.length;k++)sum+=(a[k]-sign*b[k])**2;
    return sum;
  }
  let span=0;
  for(let i=0;i<last;i++)span=Math.max(span,error(i,last));
  if(span<1e-10)return 0;
  const epsilon=span*1e-5;
  // Lags confined to the last stationary stretch have no excursion.
  for(let lag=Math.max(6,last-final+1);lag*2<=last;lag++){
    if(error(last,last-lag)>epsilon||error(last,last-2*lag)>epsilon)continue;
    let consistent=true,excursion=0;
    for(let i=0;i<=lag;i++){
      if(error(last-i,last-lag-i)>epsilon){consistent=false;break;}
      excursion=Math.max(excursion,error(last-i,last));
    }
    if(consistent&&excursion>span*.1){
      // Keep the introduction and one traversal of the steady suffix. A
      // delayed loop should not store dozens of identical rotations.
      let start=last-2*lag;
      while(start>0&&error(start-1,start-1+lag)<=epsilon)start--;
      return {lag,start};
    }
  }
  return 0;
}
// A rotating component mounted on a moving parent may advance by a fraction
// of a turn per circuit. Verify a single local rotation maps *every* sample of
// one traversal onto the next, including stops, before carrying it forward.
function incrementalCycle(values,times,parent){
  if(!parent||parent.sampledLoop||parent.mode!=='loop')return;
  const last=times.length-1,period=parent.times.at(-1)-(parent.loopStart||0);
  const lag=Math.round(period/times[1]);
  if(lag<6||lag*2>last||Math.abs(period-times[lag])>.00001)return;
  const increment=relativeRotation(values[last-lag],closeQuaternion(values[last-lag],values[last]));
  for(let i=last-lag;i<=last;i++){
    const expect=multiply(values[i-lag],increment);
    if(distance(values[i],closeQuaternion(values[i],expect))>.00005)return;
  }
  return {lag,turn:increment};
}

// Some emitters recycle an invisible object at the start of each pulse,
// while its lateral motion or spin uses another clock. Retain multiple
// complete passes. A cut is only safe when the resets are observed at
// every reappearance and both ends of the cut are hidden.
function hiddenWindow(times,frames,pulse){
  if(!pulse)return;
  const visible=i=>frames[i][19]??frames[i][7];
  const positions=frames.map(f=>f.slice(0,3));
  const resets=discontinuities(positions,false);
  if(resets.length<3||resets.some(i=>visible(i)||!visible(i+1)))return;
  for(let i=1;i<frames.length;i++)if(visible(i)&&!visible(i-1)&&!resets.includes(i-1))return;
  const last=times.length-1,dt=times[1];
  for(let end=last-1;end>last*.75;end--){
    if(visible(end-1)||visible(end)||visible(end+1))continue;
    const start=times[end]-Math.floor((times[end]-2*dt)/pulse)*pulse;
    const i=Math.round(start/dt);
    if(times[end]-start>=2*pulse-1e-6&&!visible(i-1)&&!visible(i)&&!visible(i+1))
      return {start:round(start),end};
  }
}

// A compound route can revisit the same pose without repeating every
// sample. Search for a *shared* cut in position and rotation, comparing
// direction and speed as well as pose. When a parent has an established
// route, restrict cuts to complete traversals of that route.
function routeWindow(times,channels,anchor){
  const last=times.length-1;
  if(times[last]<20||!channels.length)return;
  const period=anchor?.mode==='loop'&&!anchor.sampledLoop?anchor.times.at(-1)-(anchor.loopStart||0):0;
  const lag=Math.round(period/times[1]);
  if(period&&(lag<6||2*lag>last||Math.abs(times[lag]-period)>1e-5))return;
  if(!period&&channels.length<2)return;
  for(const channel of channels){
    const {values,rotating}=channel;
    let span=0;
    const activity=[0,0,0,0];
    for(let i=1;i<=last;i++){
      const v=values[i];
      span=Math.max(span,distance(values[0],rotating?closeQuaternion(values[0],v):v));
      activity[Math.min(3,Math.floor(i*4/last))]+=distance(values[i-1],v);
    }
    if(span<1e-6||activity.some(a=>a<span*.12)||(!period&&channel.stopped))return;
    channel.span=span;
  }
  let best=Infinity,cut;
  // Bounded work even with thousands of samples: test at most 64 endings.
  const stride=Math.max(1,Math.ceil(last*.25/64));
  for(let end=last;end>last*.75;end-=stride){
    const earliest=Math.ceil((anchor?.loopStart||0)/times[1]);
    const begin=lag?end-Math.floor((end-earliest)/lag)*lag:0;
    for(let i=begin;i<end*.55;i+=lag||1){
      let score=0;
      for(const {values,rotating,span} of channels){
        const a=values[i],b=values[end],sign=rotating&&dot(a,b)<0?-1:1;
        let gap=0,speed=0,error=0;
        for(let k=0;k<a.length;k++){
          const outgoing=values[i+1][k]-a[k],incoming=sign*(b[k]-values[end-1][k]);
          gap+=(a[k]-sign*b[k])**2;
          speed+=incoming*incoming;
          error+=(outgoing-incoming)**2;
        }
        if(gap>Math.min(span*span*.000064,speed*.25+span*span*.000004)||
           error>speed*.25+span*span*.000001){score=Infinity;break;}
        score+=(gap+error)/(span*span);
      }
      if(score<best){best=score;cut={start:times[i],end};}
      if(!score)return cut;
    }
  }
  return cut;
}
// Project the end onto earlier intervals, allowing a sub-frame return.
// Both the pose and its time derivative must agree. A "best" interval
// without those guarantees can teleport a monotone, non-periodic motion.
function forwardSegment(times,values,rotation){
  const last=values.length-1,end=values[last],dt=times[last]-times[last-1];
  if(!(dt>0))return;
  const velocity=end.map((x,k)=>(x-values[last-1][k])/dt),speed=Math.hypot(...velocity);
  if(speed<1e-7)return;
  let best=Infinity,first;
  for(let i=0;i<last*.75;i++){
    const span=times[i+1]-times[i];
    if(!(span>0))continue;
    // q and -q describe the same orientation. Flip both endpoints together.
    const sign=rotation&&dot(values[i],end)<0?-1:1;
    const step=values[i+1].map((x,k)=>sign*(x-values[i][k]));
    const error=distance(velocity,step.map(x=>x/span))/speed;
    if(error>.5)continue;
    const offset=end.map((x,k)=>x-sign*values[i][k]);
    const alpha=Math.max(0,Math.min(1,dot(offset,step)/dot(step,step)));
    const gap=distance(offset,step.map(x=>x*alpha))/(dt*speed);
    if(gap>.35)continue;
    const cost=gap*gap+error*error;
    if(cost<best){best=cost;first=round(times[i]+alpha*span);}
  }
  return first;
}

// Remove interior samples of a hold or straight uniform segment without
// altering queue times. Keep rotations sampled so their turn direction and
// complete revolutions remain unambiguous to Quaternion.Slerp.
function trimKeys(track){
  const n=track.times?.length;
  if(!n||n<4)return track;
  const w=track.values.length/n;
  const times=[],values=[],v=track.values;
  const barriers=new Set(track.steps),steps=[];
  for(let i=0;i<n;i++){
    let keep=i===0||i===n-1||track.times[i]===track.loopStart||barriers.has(i)||barriers.has(i-1);
    // Visibility is a step function. A single transition key is enough
    // regardless of how long the object remains in that state.
    if(track.property==='visibility')keep||=v[i]!==v[i-1];
    else if(!keep){
      const dt=track.times[i+1]-track.times[i-1];
      const blend=dt>0?(track.times[i]-track.times[i-1])/dt:0;
      for(let k=0;k<w;k++){
        const j=i*w+k;
        if(w===4?v[j]!==v[j-w]||v[j]!==v[j+w]:
           Math.abs(v[j]-v[j-w]-(v[j+w]-v[j-w])*blend)>1e-10){
          keep=true;break;
        }
      }
    }
    if(barriers.has(i))steps.push(times.length);
    if(keep){times.push(track.times[i]);for(let k=0;k<w;k++)values.push(v[i*w+k]);}
  }
  if(barriers.size)track.steps=steps;
  track.times=times;track.values=values;
  return track;
}

// Reduce only the optional continuation, never the original measured
// window. Validate each omitted pose against the interpolation used by
// Unity. Split into small independent blocks to bound worst-case work.
function thinContinuation(track,until){
  const {times,values}=track,last=times.length-1,w=values.length/times.length;
  const first=times.findIndex(t=>t>=until);
  if(first<0||first>=last-1)return track;
  const required=new Uint8Array(last+1);
  required.fill(1,0,first+1);required[last]=1;
  for(const i of track.steps||[])required[i]=required[i+1]=1;
  if(track.loopStart>=until){
    const i=times.findIndex(t=>t>=track.loopStart);
    required[i]=required[i-1]=1;
  }
  // Chord distance of 0.0007 corresponds to about 0.08 degrees.
  let tolerance=.0007;
  if(w===3){
    let extent=0;
    for(let i=first;i<=last;i++)for(let k=0;k<w;k++)
      extent=Math.max(extent,Math.abs(values[i*w+k]-values[first*w+k]));
    tolerance=Math.max(1e-6,extent*.00025);
  }
  function split(a,b){
    if(b-a<2)return;
    let angle=0,norm=1;
    if(w===4){
      let cosine=0;
      for(let k=0;k<w;k++)cosine+=values[a*w+k]*values[b*w+k];
      if(cosine<0){
        const mid=(a+b)>>1;required[mid]=1;
        split(a,mid);split(mid,b);return;
      }
      if(cosine<.9995){angle=Math.acos(cosine);norm=1/Math.sin(angle);}
    }
    let worst=tolerance*tolerance,index=-1;
    for(let i=a+1;i<b;i++){
      const t=(times[i]-times[a])/(times[b]-times[a]);
      const x=angle?Math.sin((1-t)*angle)*norm:1-t,y=angle?Math.sin(t*angle)*norm:t;
      let error=0;
      for(let k=0;k<w;k++)error+=(values[a*w+k]*x+values[b*w+k]*y-values[i*w+k])**2;
      if(error>worst){worst=error;index=i;}
    }
    if(index>=0){required[index]=1;split(a,index);split(index,b);}
  }
  let begin=first;
  for(let i=first+1;i<=last;i++)if(required[i]||i-begin>=32){
    required[i]=1;split(begin,i);begin=i;
  }
  const steps=new Set(track.steps);
  track.times=[];track.values=[];track.steps=[];
  for(let i=0;i<=last;i++)if(required[i]){
    if(steps.has(i))track.steps.push(track.times.length);
    track.times.push(times[i]);
    for(let k=0;k<w;k++)track.values.push(values[i*w+k]);
  }
  return track;
}
const lerp = (a,b,t) => a.map((x,i) => x+(b[i]-x)*t);
const dot = (a,b) => a.reduce((sum,x,i) => sum+x*b[i],0);
function multiply(a,b) {
  const [x,y,z,w]=a, [i,j,k,r]=b;
  return [w*i+x*r+y*k-z*j, w*j-x*k+y*r+z*i, w*k+x*j-y*i+z*r, w*r-x*i-y*j-z*k];
}
function powRotation(q,t) {
  const s=Math.hypot(q[0],q[1],q[2]);
  if(s<1e-12) return [0,0,0,1];
  const angle=t*Math.atan2(s,q[3]);
  return [q[0]/s*Math.sin(angle),q[1]/s*Math.sin(angle),q[2]/s*Math.sin(angle),Math.cos(angle)];
}
function relativeRotation(a,b) { return multiply([-a[0],-a[1],-a[2],a[3]], b); }
function closeQuaternion(a,b) { return dot(a,b)<0 ? b.map(x=>-x) : b; }
function sampleAt(times, values, t) {
  let lo=0, hi=times.length-1;
  while(hi-lo>1){
    const mid=(hi+lo)>>>1;
    if(times[mid]<=t)lo=mid;else hi=mid;
  }
  const i=lo;
  return lerp(values[i],values[i+1],(t-times[i])/(times[i+1]-times[i]));
}
function model(times,values,rotation,allowIntro=true,ratesOnly=false) {
  const first=values[0], last=values.at(-1), duration=times.at(-1);
  const amplitude=Math.max(...values.map(v=>distance(first,v)));
  if(amplitude<1e-6)return;
  // Preserve a stationary intro once, even if another channel on the same
  // object has been moving since frame zero. Recurrence is tested on the
  // active portion only. Do not extrapolate from just a few late frames.
  const begin=values.findIndex(v=>distance(first,v)>1e-6)-1;
  if(allowIntro&&begin>0&&times[begin]>.1&&times.length-begin>=12&&duration-times[begin]>=1){
    const delay=times[begin],active=times.slice(begin).map(t=>t-delay);
    const tail=model(active,values.slice(begin),rotation,false,ratesOnly);
    if(tail?.rate)return {...tail,delay:round(delay)};
    if(tail?.period)return {...tail,loopStart:round(delay)};
    if(tail?.sampledLoop)return {...tail,loopStart:round(delay+tail.loopStart)};
  }
  // Source frames and wall-clock observations can differ by one frame. Reject a
  // velocity estimate when interior observations depart from the fitted path.
  const tolerance=Math.max(2e-5,.035*amplitude);
  if(ratesOnly){
    // Reject terminal holds, including ones shorter than the general
    // live fit tolerance. Do not extrapolate a plateau indefinitely.
    const earlier=times.findIndex(t=>t>=duration-.25);
    if(earlier<0||earlier>=times.length-1||distance(last,values[earlier])<1e-6)return;
  }
  if(rotation) {
    // Fit using consecutive local rotations, keeping each measured arc short
    // by accumulating signed increments. This also supports multiple full turns.
    const increments=values.slice(1).map((v,i)=>relativeRotation(values[i],closeQuaternion(values[i],v)));
    const vector=[0,0,0];
    for(const increment of increments) {
      const magnitude=Math.hypot(...increment.slice(0,3));
      if(magnitude<1e-12)continue;
      const radians=2*Math.atan2(magnitude,increment[3]);
      for(let a=0;a<3;a++)vector[a]+=increment[a]*radians/magnitude;
    }
    const radians=Math.hypot(...vector);
    if(radians>1e-6) {
      const unit=[...vector.map(x=>x/radians*Math.sin(.5)),Math.cos(.5)];
      const fits=times.every((t,i)=>{
        const predicted=multiply(first,powRotation(unit,radians*t/duration));
        return distance(predicted,closeQuaternion(predicted,values[i]))<=Math.max(.005,tolerance);
      });
      if(fits)return {mode:'rotationRate',rate:vector.map(x=>round(x/duration))};
    }
  } else if(times.every((t,i)=>distance(values[i],lerp(first,last,t/duration))<=tolerance)) {
    return {mode:'linearRate',rate:last.map((x,i)=>round((x-first[i])/duration))};
  }
  if(ratesOnly)return;
  // Require agreement across the entire overlapping part of two cycles. Compare
  // interior extrema as well so a short quiet segment cannot masquerade as a loop.
  let period=0, minError=Infinity, inside=0, excursion=0;
  for(let p=.25;p<=duration*.5;p+=.0125) {
    // Adjacent frames on a very long path can be close without completing a
    // cycle. The candidate interval must cover the full observed excursion.
    while(inside<times.length && times[inside]<=p){
      excursion=Math.max(excursion,distance(first,values[inside]));inside++;
    }
    if(excursion<amplitude*.85)continue;
    let maximum=0, squared=0, count=0;
    for(let i=0;i<times.length && times[i]+p<=duration;i++) {
      const predicted=sampleAt(times,values,times[i]+p);
      const error=distance(values[i],rotation?closeQuaternion(values[i],predicted):predicted);
      maximum=Math.max(maximum,error); squared+=error*error;count++;
      if(maximum>tolerance*1.75)break;
    }
    const rms=Math.sqrt(squared/Math.max(1,count));
    if(maximum<=tolerance*1.75 && rms<=tolerance && rms<minError*.85) {minError=rms;period=p;}
  }
  if(period)return {mode:'loop',period:round(period)};
  // Procedural motion can mix several periods, change phase or reverse at
  // irregular intervals. Keep an active measured trajectory bounded in Unity.
  // Reject stationary tails, converging tweens and sparsely triggered events.
  const windows=Array(5).fill(0), activeFrames=Array(5).fill(0), samples=Array(5).fill(0);
  for(let i=1;i<times.length;i++){
    const w=Math.min(4,Math.floor(5*times[i]/duration));
    const d=distance(values[i-1],values[i]);
    windows[w]+=d;samples[w]++;
    if(d>Math.max(1e-8,amplitude*.00005))activeFrames[w]++;
  }
  const sustained=windows.every((d,w)=>d>amplitude*.013 && activeFrames[w]>=2) &&
    windows[4]>.12*Math.max(...windows) && activeFrames[4]>=samples[4]*.08;
  const loopStart=sustained?forwardSegment(times,values,rotation):undefined;
  return loopStart!=null?{mode:'loop',sampledLoop:true,loopStart}:{mode:'hold'};
}

// A fixed clock lets us recover the fraction of the first moving frame
// after a delay. Validate every later orientation before extrapolating,
// including multiple turns and either quaternion representation.
function fixedSpin(times,values){
  const base=values[0],first=values.findIndex(v=>distance(base,closeQuaternion(base,v))>1e-6);
  if(first<1||times.at(-1)-times[first]<1||times.length-first<12)return;
  const q=values[first],delta=relativeRotation(q,closeQuaternion(q,values[first+1]));
  const sine=Math.hypot(...delta.slice(0,3));
  if(sine<1e-6)return;
  const angle=2*Math.atan2(sine,delta[3]);
  const step=times[first+1]-times[first];
  const initial=relativeRotation(base,closeQuaternion(base,q));
  const elapsed=step*2*Math.atan2(Math.hypot(...initial.slice(0,3)),initial[3])/angle;
  const delay=Math.max(0,times[first]-elapsed);
  if(delay<times[first-1]-1e-5)return;
  for(let i=first;i<times.length;i++){
    const predicted=multiply(base,powRotation(delta,(times[i]-delay)/step));
    if(distance(predicted,closeQuaternion(predicted,values[i]))>1e-4)return;
  }
  const rate=delta.slice(0,3).map(x=>round(x*angle/sine/step));
  return {mode:'rotationRate',rate,baseRotation:base,delay:round(delay)};
}

// Convert a verified one-axis oscillation into a continuous angular wave.
// The axis lives in the initial pose's local coordinates. Sign changes of
// equivalent quaternions and crossings of ±pi must not reverse the swing.
function angularWave(times,values){
  if(times.length<720)return;
  const base=values[0],angles=[0];
  let axis;
  for(let i=1;i<values.length;i++){
    const q=relativeRotation(base,values[i]),v=q.slice(0,3),s=Math.hypot(...v);
    if(!axis&&s>1e-5)axis=v.map(x=>x/s);
    if(!axis){angles.push(0);continue;}
    const projected=dot(axis,v);
    if(s*s-projected*projected>1e-10)return;
    const previous=angles.at(-1),angle=2*Math.atan2(projected,q[3]);
    angles.push(angle+2*Math.PI*Math.round((previous-angle)/(2*Math.PI)));
  }
  if(!axis)return;
  const wave=fitHarmonics(times,angles,{bounded:false});
  if(wave)return {mode:'harmonic',wave,spinAxis:axis,absolute:true,
    times:[0,times.at(-1)],values:[...base,...values.at(-1)]};
}

// Skip constant channels before allocating nested samples or fitting clocks.
function channelChanged(frames,start,count){
  const first=frames[0];
  for(let i=1;i<frames.length;i++)for(let k=start;k<start+count;k++)
    if(frames[i][k]!==first[k])return true;
  return false;
}
export function encodeAutonomousMotion(observations,writer) {
  const tracks=[];
  const repeated=new Map();
  const continuations=new Map();
  const liveNodes=new Map(observations.map(t=>[t.node,t.times.at(-1)]));
  // Manifest node order is parent-first, even for a pivot that starts moving
  // after its children. Resolve verified parent circuits before mounted parts.
  const ordered=Array.from(observations.extended||[]).sort((a,b)=>Number(a.node.slice(1))-Number(b.node.slice(1)));
  for(const {node,object,times,frames,instanceDriver,extension} of ordered){
    if(times.length<300||frames.some(frame=>frame.some(x=>!Number.isFinite(x))))continue;
    if(object.isCamera){
      if(!object.__threeUnityNativeActions?.length&&!writer.authoredClipProperties?.has(object))
        for(const track of orbitTracks(node,times,frames))repeated.set(node+'/'+track.property,track);
      continue;
    }
    const gate=pulsePeriod(times,frames),pulse=gate?.period;
    const hidden=hiddenWindow(times,frames,pulse),route=[];
    const longCut=extension&&hidden?hiddenWindow(extension.times,frames.concat(extension.frames),pulse):null;
    const primaryTimes=times;
    for(const [property,start,count] of properties){
      if(start>=10&&start<19&&!(object.isDirectionalLight||object.isPointLight||object.isSpotLight))continue;
      if(property==='quaternion'&&object.isLight&&object.target)continue;
      if(object.__threeUnityNativeActions?.some(a=>a.property===(property==='quaternion'?'rotation':property) || (property==='position'&&a.property==='translation') || (property==='visibility'&&a.property==='visible')))continue;
      if(writer.authoredClipProperties?.get(object)?.has(property))continue;
      if(!channelChanged(frames,start,count))continue;
      const values=frames.map(frame=>frame.slice(start,start+count));
      if(property==='visibility'&&gate){
        const [first,second]=gate.transitions;
        repeated.set(node+'/'+property,{node,property,mode:'loop',absolute:true,period:pulse,
          times:[0,first.time,second.time,pulse],values:[values[0][0],first.state,second.state,values[0][0]]});
        continue;
      }
      if((property==='position'||property==='scale'||property==='power'||property==='radiance'||property==='tint') &&
         times.length>=720 && !writer.options?.orbitCameras?.get(object)){
        // Fit sparse, sustained oscillations against the replay clock. A
        // repeated sample window of two unrelated frequencies drifts out of
        // phase even when the transform nearly matches at the loop seam.
        const axes=fitComponents(times,values);
        if(axes){
          repeated.set(node+'/'+property,{node,property,mode:'harmonic',axes,absolute:true,
            uniformWave:axes.every(w=>w===axes[0]),
            decay:object.isLight?object.decay:undefined,
            times:[0,times.at(-1)],values:[...values[0],...values.at(-1)]});
          continue;
        }
      }
      if(property==='quaternion'){
        const spin=fixedSpin(times,values)||angularWave(times,values);
        if(spin){
          repeated.set(node+'/'+property,{node,property,...spin});
          continue;
        }
      }
      // Prefer the fundamental over a nearly aligned multiple (for example,
      // ten 5.11 s cycles line up with the sampling grid at 51.1 seconds).
      const wrapped=(property==='position'||property==='scale'||property==='opacity')&&wrappedPeriod(times,values);
      const gated=!wrapped&&pulse&&(property==='position'||property==='scale')&&followsPulse(times,values,pulse);
      const exact=!wrapped&&!gated&&exactRepeat(values,property==='quaternion');
      const period=wrapped||(gated?pulse:times[exact]);
      if(!period){
        const rotating=property==='quaternion';
        let times=primaryTimes,last=times.length-1;
        if(rotating)for(let j=1;j<=last;j++)values[j]=closeQuaternion(values[j-1],values[j]);
        let first=-1,final=-1;
        for(let j=1;j<=last;j++)if(distance(values[j-1],values[j])>1e-6){if(first<0)first=j;final=j;}
        if(first<0)continue;
        const increment=rotating&&incrementalCycle(values,times,repeated.get(writer.objects?.get(object.parent)+'/position'));
        const settled=increment?{lag:increment.lag,start:last-increment.lag}:settledPeriod(values,rotating,final);
        if(!settled&&extension&&start<7&&(!hidden||longCut)){
          times=extension.times;
          for(const frame of extension.frames){
            const next=frame.slice(start,start+count);
            values.push(rotating?closeQuaternion(values[last],next):next);
            last++;
            if(distance(values[last-1],values[last])>1e-6)final=last;
          }
        }
        // A looping motion might not complete even one traversal in the
        // short live observation. Do not throw away the longer replay or
        // mix unrelated time origins across position, scale and rotation.
        const stopped=times[last]-times[final]>=1;
        if(!settled&&!stopped&&start<20&&(!instanceDriver||start>=10)&&liveNodes.has(node)){
          if(times[last]<=liveNodes.get(node))continue;
          // Keep the established rate model for an unbounded straight path.
          if(start<10&&!rotating&&first===1&&values.every((v,i)=>
            distance(v,lerp(values[0],values[last],i/last))<1e-6))continue;
        }
        const loopStart=settled?times[settled.start]:stopped||final-first<4||property==='visibility'?undefined:forwardSegment(times,values,rotating);
        const end=settled?settled.start+settled.lag:last;
        if(settled&&!increment)values[end]=rotating?closeQuaternion(values[end],values[settled.start]):values[settled.start];
        const track={node,property,mode:loopStart==null?'hold':'loop',absolute:true,loopStart:loopStart??0,
          sampledLoop:loopStart!=null&&!settled,loopTurn:increment?.turn,times:times.slice(0,end+1),
          values:values.slice(0,end+1).flat().map(round)};
        if(times!==primaryTimes)continuations.set(track,primaryTimes.at(-1));
        if(property!=='visibility')track.steps=discontinuities(values.slice(0,end+1),rotating);
        if(!settled&&start<10&&final-first>4){
          const cut=start<7&&longCut||hidden;
          if(cut&&first<last*.35&&final>last*.65){
            track.loopStart=cut.start;track.mode='loop';track.sampledLoop=true;
            track.times.length=cut.end+1;track.values.length=(cut.end+1)*count;
            track.steps=track.steps.filter(i=>i<cut.end);
          }else if(!hidden&&start<7)route.push({values,rotating,track,stopped});
        }
        if(!settled&&!stopped&&property==='opacity'&&times.length>=720){
          const curve=fitHarmonics(times,values.map(v=>v[0]));
          if(curve){track.wave=curve;track.mode='loop';track.sampledLoop=false;}
        }
        repeated.set(node+'/'+property,track);
        continue;
      }
      const lag=exact||times.findIndex(t=>round(t)>=round(period));
      const samples=values.slice(0,lag).concat([values[0]]);
      const steps=property==='visibility'?[]:discontinuities(samples,property==='quaternion');
      const track={node,property,mode:'loop',period:round(period),absolute:true,steps,
        times:times.slice(0,lag).concat(round(period)),values:samples.flat().map(round)};
      repeated.set(node+'/'+property,track);
    }
    const anchor=repeated.get(node+'/position');
    const cut=routeWindow(extension?.times||times,route,anchor?.mode==='loop'&&!anchor.sampledLoop?
      anchor:repeated.get(writer.objects?.get(object.parent)+'/position'));
    if(cut)for(const {track,values} of route){
      track.mode='loop';track.loopStart=cut.start;track.sampledLoop=true;
      track.times.length=cut.end+1;track.values.length=(cut.end+1)*values[0].length;
      track.steps=track.steps.filter(i=>i<cut.end);
    }
  }
  for(const track of repeated.values()){
    trimKeys(track);
    if(continuations.has(track))thinContinuation(track,continuations.get(track));
    tracks.push(track);
  }
  for(const {node,object,times,frames} of observations) {
    if(times.length<4 || frames.some(frame=>frame.some(x=>!Number.isFinite(x))))continue;
    for(const [property,start,count] of properties) {
      if(repeated.has(node+'/'+property))continue;
      if(start===19||start>=10&&start<19&&!(object.isDirectionalLight||object.isPointLight||object.isSpotLight))continue;
      if(property==='quaternion'&&object.isLight&&object.target)continue;
      if(object.__threeUnityNativeActions?.some(a=>a.property===(property==='quaternion'?'rotation':property) || (property==='position' && a.property==='translation')))continue;
      if(writer.authoredClipProperties?.get(object)?.has(property))continue;
      if(!channelChanged(frames,start,count))continue;
      const values=frames.map(frame=>frame.slice(start,start+count));
      if(property==='quaternion')for(let i=1;i<values.length;i++) values[i]=closeQuaternion(values[i-1],values[i]);
      const motion=model(times,values,property==='quaternion');
      if(!motion)continue;
      // Never extrapolate intensity, colour or a normalized direction forever.
      if(start>=10&&motion.mode==='linearRate'){motion.mode='hold';delete motion.rate;delete motion.delay;}
      const track={node,property,...motion};
      if(!motion.rate){
        const length=motion.period?round((motion.loopStart||0)+motion.period):times.at(-1);
        let n=times.findIndex(t=>round(t)>=round(length));
        if(n<1)n=times.length-1;
        track.times=times.slice(0,n).map(round).concat(round(length));
        const last=motion.period?values[0]:values[n];
        track.values=values.slice(0,n).concat([last]).flat().map(round);
      }
      tracks.push(track);
    }
  }
  for(const {object,track} of observations.crowd||[]){
    const {node,property}=track;
    if(repeated.has(node+'/'+property)||writer.authoredClipProperties?.get(object)?.has(property))continue;
    if(object.__threeUnityNativeActions?.some(a=>a.property===(property==='quaternion'?'rotation':property)||
       (property==='position'&&a.property==='translation')))continue;
    tracks.push(track);
  }
  return tracks;
}
