// glTF Hermite derivatives are in value units per second, as are Unity
// Keyframe tangents. Normalized cubic quaternions need interpolation probes.
const dot=(a,b)=>a.reduce((n,x,i)=>n+x*b[i],0);
function unit(q){
  const length=Math.hypot(...q);
  if(!(length>1e-10))throw Error('四元数长度为零');
  return q.map(v=>v/length);
}
const delta=(a,b)=>1-Math.min(1,Math.abs(dot(a,b)));
// Keep angular error below 0.025 degrees at the probes. Check both nlerp
// (component curves) and spherical interpolation (native quaternion curves).
const angularError=1-Math.cos(.025*Math.PI/360);
function splitRotation(a,b,sample){
  const cosine=dot(a,b),end=cosine<0?b.map(x=>-x):b;
  const theta=Math.acos(Math.min(1,Math.abs(cosine)));
  for(const t of [.5,.25,.75]){
    const actual=sample(t);
    const linear=unit(a.map((x,i)=>x*(1-t)+end[i]*t));
    if(delta(actual,linear)>angularError)return true;
    if(theta>.0001){
      const l=Math.sin((1-t)*theta)/Math.sin(theta),r=Math.sin(t*theta)/Math.sin(theta);
      if(delta(actual,a.map((x,i)=>x*l+end[i]*r))>angularError)return true;
    }
  }
  return false;
}

export function clipCurve(three,track,property,stride,component=''){
  const quat=property==='quaternion',shape=property==='morphTargetInfluences';
  const mode=track.getInterpolation(),step=mode===three.InterpolateDiscrete;
  const spline=track.createInterpolant.isInterpolantFactoryMethodGLTFCubicSpline===true;
  const exact=spline&&!quat;
  const limit=shape?Math.floor(1000000/stride):120000;
  const source=track.times,raw=track.values;
  if(!source.length||source.length>limit||!(stride>0))throw Error('轨道超过采样限制');
  if(spline&&raw.length!==source.length*stride*3)throw Error('三次样条关键帧长度无效');
  const times=[],values=[],incoming=[],outgoing=[],indices=[];
  for(let i=0;i<source.length;i++){
    const t=Math.fround(source[i]);
    if(!Number.isFinite(t)||i&&source[i]<source[i-1])throw Error('动画时间无效或逆序');
    // Unity time is single-precision. The final coincident source key wins.
    if(i&&t===Math.fround(source[i-1]))indices[indices.length-1]=i;
    else indices.push(i);
  }
  const scale=Array.from({length:stride},(_,i)=>shape?100:
    property==='position'&&(component?component==='z':i===2)||quat&&i<2?-1:1);
  function converted(v){
    if(v.length!==stride)throw Error('关键帧维度不支持');
    const out=scale.map((factor,i)=>v[i]*factor);
    if(!out.every(Number.isFinite))throw Error('关键帧数值无效');
    return quat?unit(out):out;
  }
  function store(time,v){
    const t=Math.fround(time),n=times.length;
    if(n&&t<=times[n-1])throw Error('相邻关键帧时间不可区分');
    if(n>=limit)throw Error('轨道超过采样限制');
    if(quat&&n&&dot(values.slice(-4),v)<0)v=v.map(x=>-x);
    // Eliminate interior plateau keys only. Preserve both ends, including
    // the last authored time, and do not remove independent Hermite handles.
    if(!exact&&n>=2&&v.every((x,i)=>values[(n-1)*stride+i]===x&&values[(n-2)*stride+i]===x)){
      times[n-1]=t;return;
    }
    times.push(t);
    for(const x of v)values.push(x);
  }
  const slice=(i,k)=>converted(raw.subarray?raw.subarray((3*i+k)*stride,(3*i+k+1)*stride):
    raw.slice((3*i+k)*stride,(3*i+k+1)*stride));
  if(exact){
    for(const i of indices){
      store(source[i],slice(i,1));
      for(const x of slice(i,0))incoming.push(x);
      for(const x of slice(i,2))outgoing.push(x);
    }
    return {step:false,times,values,incoming,outgoing};
  }
  const sampler=track.createInterpolant(new Float32Array(stride));
  const read=t=>converted(sampler.evaluate(t));
  let count=0;
  function segment(t,a,end,b,depth=0){
    if(++count>2*limit)throw Error('轨道超过采样限制');
    const middle=(t+end)/2;
    if(!step&&(quat||mode!==three.InterpolateLinear)&&Math.fround(t)<Math.fround(middle)&&Math.fround(middle)<Math.fround(end)){
      let mid;
      const probe=s=>s===.5?(mid??=read(middle)):read(t+(end-t)*s);
      const split=quat?splitRotation(a,b,probe):[.5,.25,.75].some(s=>
        probe(s).some((x,i)=>Math.abs(x-a[i]*(1-s)-b[i]*s)>(shape?.01:.0001)*Math.max(1,shape?1:Math.abs(x))));
      if(split){
        if(depth>=16)throw Error('插值不连续或曲率过高');
        const c=probe(.5);
        segment(t,a,middle,c,depth+1);segment(middle,c,end,b,depth+1);return;
      }
    }
    store(end,b);
  }
  let time=source[indices[0]],last=read(time);store(time,last);
  for(let i=1;i<indices.length;i++){
    const next=source[indices[i]],v=read(next);
    segment(time,last,next,v);time=next;last=v;
  }
  return {step,times,values};
}
