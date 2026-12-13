// Observe local transforms while the source's own event loop runs, before any UI or
// keyboard probes. Record only channels which actually change. Deferred input and
// explicit mixer/action channels retain ownership of their respective transforms.
import {fitHarmonics,fitComponents} from './native-harmonics.mjs';
const width = 24;
const sampleSeconds = 1 / 24;
const movingObservationSeconds = 14;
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

export async function observeAutonomousMotion(writer, clock = () => performance.now() / 1000, sleep = wait) {
  const candidates = [...writer.objects].filter(([object]) => object.matrixAutoUpdate !== false &&
    !writer.options.orbitCameras?.get(object) && !(object.isCamera && object.parent && !writer.objects.has(object.parent)));
  if (!candidates.length || writer.options.context?.navigationPage) return [];
  const baseline = new Float64Array(candidates.length * width), current = new Float64Array(width);
  const instances=new Map(candidates.filter(([o])=>o.isInstancedMesh&&o.instanceMatrix.count>0)
    .map(([o])=>[o,{version:o.instanceMatrix.version,count:o.count}]));
  candidates.forEach(([object], i) => read(object, baseline, i * width));
  const tracks = new Map(), initialTime = clock();
  let previousTime = 0, overflow = false;
  // Static scenes get a short probe. Once motion is observed extend the window so
  // we can distinguish a uniform rate, a repeating trajectory and a finite sample.
  for (;;) {
    await sleep(1000 * sampleSeconds);
    const time = clock() - initialTime;
    for (let i = 0; i < candidates.length; i++) {
      const [object, node] = candidates[i], offset = i * width;
      current.fill(0,10);
      read(object, current, 0);
      let track = tracks.get(i);
      if (!track) {
        if (!current.some((n,j) => Math.abs(n - baseline[offset+j]) > 1e-6)) continue;
        if (tracks.size >= 512) { overflow = true; continue; }
        const initial = Array.from(baseline.subarray(offset, offset+width));
        track = {object, node, times: [0], frames: [initial]};
        if (previousTime > 0) { track.times.push(previousTime); track.frames.push(initial); }
        tracks.set(i, track);
      }
      track.times.push(time); track.frames.push(Array.from(current));
    }
    previousTime = time;
    if (time >= (tracks.size ? movingObservationSeconds : staticObservationSeconds)) break;
  }
  if (overflow) writer.warn('自动运动物体超过单场景 512 个采样目标，剩余节点未烘焙。');
  const observed=[...tracks.values()];
  const dynamic=new Set([...instances].filter(([o,initial])=>o.instanceMatrix.version!==initial.version||o.count!==initial.count).map(([o])=>o));
  if(sleep===wait&&(dynamic.size||(!overflow&&observed.some(t=>!t.object.isCamera&&!t.object.isBone)))){
    const extended=await repeatProbe(writer,candidates,dynamic);
    if(extended)observed.extended=extended;
  }
  return observed;
}

// Replay a second, same-origin instance. Run its own callbacks at a fixed
// cadence without drawing pixels. Never advance the capture page or its input.
async function repeatProbe(writer,candidates,dynamic){
  const ctx=writer.options.context;
  if(!ctx?.renderer||ctx.activatedControl||candidates.length>12000)return;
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
    for(let frame=1;frame<=(longReplay?6840:3360);frame++){
      if(!win.__threeUnityStep(frame*(1000/30)))return;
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
        if(performance.now()-start>(longReplay?11500:6500))break;
        await wait(0);
      }
    }
    animation.finish();
    return tracks;
  }catch(e){writer.warn('固定步长运动采样失败：'+e.message);return null;}
  finally{
    closeControlProbe(frame);
    restore();
  }
}

import {independentCycles} from './native-instance-cycles.mjs';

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
      const lag=exactRepeat(frames,false);
      const n=lag?lag+1:frames.length;
      const packed=new Float32Array(n*first.length);
      for(let i=0;i<n;i++)packed.set(frames[i],i*first.length);
      entry.instanceMotion=writer.bin.array(packed);
      entry.instanceSampleRate=rate;
      entry.instanceLoop=true;
      if(!lag)writer.warn('部分实例未测得完整周期，将向前重复采样段，循环接缝可能不连续。');
    }
  }};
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
function settledPeriod(values,rotation){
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
  for(let lag=6;lag*2<=last;lag++){
    if(error(last,last-lag)>epsilon||error(last,last-2*lag)>epsilon)continue;
    let consistent=true,excursion=0;
    for(let i=0;i<=lag;i++){
      if(error(last-i,last-lag-i)>epsilon){consistent=false;break;}
      excursion=Math.max(excursion,error(last-i,last));
    }
    if(consistent&&excursion>span*.1)return lag;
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
// For an irregular but sustained sample, repeat the forward-moving portion
// with the closest return position and velocity. Never mirror its time axis.
function forwardSegment(values){
  const last=values.length-1;
  let best=Infinity,first=0;
  const end=values[last],velocity=end.map((x,k)=>x-values[last-1][k]);
  for(let i=0;i<last*.75;i++){
    const v=values[i],next=values[i+1];
    let cost=0;
    for(let k=0;k<end.length;k++)cost+=(end[k]-v[k])**2+3*(velocity[k]-next[k]+v[k])**2;
    if(cost<best){best=cost;first=i;}
  }
  return first;
}

// Remove interior samples of a hold or straight uniform segment without
// altering queue times. Keep rotations sampled so their turn direction and
// complete revolutions remain unambiguous to Quaternion.Slerp.
function trimKeys(track){
  const n=track.times?.length;
  if(!n||n<4||track.steps?.length||track.property==='visibility')return track;
  const w=track.values.length/n;
  const times=[],values=[],v=track.values;
  for(let i=0;i<n;i++){
    let keep=i===0||i===n-1||track.times[i]===track.loopStart;
    if(!keep){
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
    if(keep){times.push(track.times[i]);for(let k=0;k<w;k++)values.push(v[i*w+k]);}
  }
  track.times=times;track.values=values;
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
function model(times,values,rotation) {
  const first=values[0], last=values.at(-1), duration=times.at(-1);
  const amplitude=Math.max(...values.map(v=>distance(first,v)));
  if(amplitude<1e-6)return;
  // Source frames and wall-clock observations can differ by one frame. Reject a
  // velocity estimate when interior observations depart from the fitted path.
  const tolerance=Math.max(2e-5,.035*amplitude);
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
  return sustained?{mode:'loop',sampledLoop:true,loopStart:round(times[forwardSegment(values)])}:{mode:'hold'};
}

export function encodeAutonomousMotion(observations,writer) {
  const tracks=[];
  const repeated=new Map();
  // Manifest node order is parent-first, even for a pivot that starts moving
  // after its children. Resolve verified parent circuits before mounted parts.
  const ordered=Array.from(observations.extended||[]).sort((a,b)=>Number(a.node.slice(1))-Number(b.node.slice(1)));
  for(const {node,object,times,frames,instanceDriver} of ordered){
    if(times.length<300||frames.some(frame=>frame.some(x=>!Number.isFinite(x))))continue;
    if(object.isCamera){
      if(!object.__threeUnityNativeActions?.length&&!writer.authoredClipProperties?.has(object))
        for(const track of orbitTracks(node,times,frames))repeated.set(node+'/'+track.property,track);
      continue;
    }
    for(const [property,start,count] of properties){
      if(start>=10&&start<19&&!(object.isDirectionalLight||object.isPointLight||object.isSpotLight))continue;
      if(property==='quaternion'&&object.isLight&&object.target)continue;
      if(object.__threeUnityNativeActions?.some(a=>a.property===(property==='quaternion'?'rotation':property) || (property==='position'&&a.property==='translation') || (property==='visibility'&&a.property==='visible')))continue;
      if(writer.authoredClipProperties?.get(object)?.has(property))continue;
      const values=frames.map(frame=>frame.slice(start,start+count));
      if((property==='position'||property==='scale'||property==='power'||property==='radiance'||property==='tint') &&
         times.length>=720 && !writer.options?.orbitCameras?.get(object)){
        // Fit sparse, sustained oscillations against the replay clock. A
        // repeated sample window of two unrelated frequencies drifts out of
        // phase even when the transform nearly matches at the loop seam.
        const axes=fitComponents(times,values);
        if(axes){
          repeated.set(node+'/'+property,{node,property,mode:'harmonic',axes,absolute:true,
            decay:object.isLight?object.decay:undefined,
            times:[0,times.at(-1)],values:[...values[0],...values.at(-1)]});
          continue;
        }
      }
      if(property==='quaternion'){
        const unit=relativeRotation(values[0],closeQuaternion(values[0],values[1]));
        if(Math.hypot(...unit.slice(0,3))>1e-5&&values.every((v,i)=>{
          const prediction=multiply(values[0],powRotation(unit,i));
          return distance(prediction,closeQuaternion(prediction,v))<1e-4;
        })){
          const radians=2*Math.atan2(Math.hypot(...unit.slice(0,3)),unit[3]);
          const rate=unit.slice(0,3).map(x=>round(x*radians/Math.sin(radians*.5)/times[1]));
          repeated.set(node+'/'+property,{node,property,mode:'rotationRate',rate,baseRotation:values[0]});
          continue;
        }
      }
      // Prefer the fundamental over a nearly aligned multiple (for example,
      // ten 5.11 s cycles line up with the sampling grid at 51.1 seconds).
      const wrapped=(property==='position'||property==='scale')&&wrappedPeriod(times,values);
      const exact=!wrapped&&exactRepeat(values,property==='quaternion');
      const period=wrapped||times[exact];
      if(!period){
        // Use the fixed-clock observation for non-periodic material curves
        // as well. A finite fade must hold, sustained flicker runs forward.
        if(start<20&&(!instanceDriver||start>=10))continue;
        const rotating=property==='quaternion',last=times.length-1;
        if(rotating)for(let j=1;j<=last;j++)values[j]=closeQuaternion(values[j-1],values[j]);
        let first=-1,final=-1;
        for(let j=1;j<=last;j++)if(distance(values[j-1],values[j])>1e-6){if(first<0)first=j;final=j;}
        if(first<0)continue;
        const increment=rotating&&incrementalCycle(values,times,repeated.get(writer.objects?.get(object.parent)+'/position'));
        const settled=increment?.lag||settledPeriod(values,rotating);
        const finite=!settled&&(final<last*.75||final-first<4);
        const loopStart=settled?last-settled:finite?0:forwardSegment(values);
        const track={node,property,mode:finite?'hold':'loop',absolute:true,loopStart:times[loopStart],
          sampledLoop:!finite&&!settled,loopTurn:increment?.turn,times,values:values.flat().map(round)};
        if(track.sampledLoop&&property==='opacity'&&times.length>=720){
          const curve=fitHarmonics(times,values.map(v=>v[0]));
          if(curve){track.wave=curve;track.sampledLoop=false;}
        }
        repeated.set(node+'/'+property,track);
        continue;
      }
      const lag=exact||times.findIndex(t=>t>=period);
      const steps=[];
      const travel=values.slice(1,lag).concat([values[0]]).map((v,i)=>distance(values[i],v));
      const median=travel.filter(x=>x>1e-6).sort((a,b)=>a-b);
      const typical=median[Math.floor(median.length*.6)]||0;
      const extent=Math.max(...values.slice(0,lag).map(v=>distance(values[0],v)));
      if(property==='position'||property==='scale')for(let i=0;i<lag;i++)
        if(travel[i]>Math.max(typical*6,extent*.5))steps.push(i);
      const track={node,property,mode:'loop',period:round(period),absolute:true,steps,
        times:times.slice(0,lag).concat(round(period)),values:values.slice(0,lag).concat([values[0]]).flat().map(round)};
      repeated.set(node+'/'+property,track);
    }
  }
  for(const track of repeated.values())tracks.push(trimKeys(track));
  for(const {node,object,times,frames} of observations) {
    if(times.length<4 || frames.some(frame=>frame.some(x=>!Number.isFinite(x))))continue;
    for(const [property,start,count] of properties) {
      if(repeated.has(node+'/'+property))continue;
      if(start===19||start>=10&&start<19&&!(object.isDirectionalLight||object.isPointLight||object.isSpotLight))continue;
      if(property==='quaternion'&&object.isLight&&object.target)continue;
      if(object.__threeUnityNativeActions?.some(a=>a.property===(property==='quaternion'?'rotation':property) || (property==='position' && a.property==='translation')))continue;
      if(writer.authoredClipProperties?.get(object)?.has(property))continue;
      const values=frames.map(frame=>frame.slice(start,start+count));
      if(property==='quaternion')for(let i=1;i<values.length;i++) values[i]=closeQuaternion(values[i-1],values[i]);
      const motion=model(times,values,property==='quaternion');
      if(!motion)continue;
      // Never extrapolate intensity, colour or a normalized direction forever.
      if(start>=10&&motion.mode==='linearRate'){motion.mode='loop';motion.sampledLoop=true;delete motion.rate;}
      const track={node,property,...motion};
      if(!motion.rate){
        const length=motion.period||times.at(-1), n=times.findIndex(t=>t>=length);
        track.times=times.slice(0,n).map(round).concat(round(length));
        const last=motion.period?values[0]:values[n];
        track.values=values.slice(0,n).concat([last]).flat().map(round);
      }
      tracks.push(track);
    }
  }
  return tracks;
}
