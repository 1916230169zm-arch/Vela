// node tests/motion.mjs [path-to-another-checkout]
// Evaluates the real encoder. Sampling here mirrors the exported time
// fields; this test does not replace a Unity playback check.
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {test} from 'node:test';
const source='src/capture/native-autonomous-motion.mjs';
const {encodeAutonomousMotion,observeAutonomousMotion}=await import(process.argv[2]
  ? pathToFileURL(resolve(process.argv[2],source)) : new URL('../'+source,import.meta.url));

function sampled(seconds,rate,animate){
  const times=Array.from({length:seconds*rate+1},(_,i)=>i/rate);
  const frames=times.map((t,i)=>{
    const {x=0,y=0,angle=0,sign=1,opacity=1,visible=true}=animate(t,i);
    return [x,y,0,0,sign*Math.sin(angle/2),0,sign*Math.cos(angle/2),1,1,1,
      0,0,0,0,0,0,0,0,0,Number(visible),1,1,1,opacity];
  });
  return {object:{},node:'n1',times,frames};
}
function encode(animate,{live=true,fixed=true,authored}={}){
  const samples=live?[sampled(14,24,animate)]:[];
  if(fixed)samples.extended=[sampled(112,30,animate)];
  const tracks=encodeAutonomousMotion(samples,{options:{},authoredClipProperties:authored});
  return Object.fromEntries(tracks.map(t=>[t.property,t]));
}
function scalar(track,t,axis=0){
  if(track.rate)return Math.max(0,t-(track.delay||0))*track.rate[axis];
  const {times,values,mode,loopStart=0}=track,length=times.at(-1);
  const stride=values.length/times.length;
  if(t>=length)t=mode==='loop'?loopStart+(t-loopStart)%(length-loopStart):length;
  const j=Math.max(1,times.findIndex(s=>s>=t));
  const a=values[(j-1)*stride+axis],b=values[j*stride+axis];
  return a+(b-a)*(t-times[j-1])/(times[j]-times[j-1]);
}
function near(actual,expected,tolerance=1e-5){
  assert.ok(Math.abs(actual-expected)<tolerance,actual+' differs from '+expected);
}
test('stepped observation waits for late activity and preserves the quiet intro',async()=>{
  let now=0;
  const write=values=>({toArray:(a,i)=>a.set(values(),i)});
  const object={position:write(()=>[Math.max(0,now-9),0,0]),
    quaternion:write(()=>[0,0,0,1]),scale:write(()=>[1,1,1]),visible:true};
  const writer={objects:new Map([[object,'n1']]),options:{}};
  const recorded=await observeAutonomousMotion(writer,()=>now,async()=>{now+=1/30;});
  const [track]=encodeAutonomousMotion(recorded,writer);
  assert.equal(track?.mode,'linearRate');
  for(const t of [3,9,10,19,43])near(scalar(track,t),Math.max(0,t-9),.001);
});
test('delayed, signed spin survives quaternion sign flips and hundreds of turns',()=>{
  for(const rate of [-3.5,2]){
    const delay=9.137;
    const {quaternion}=encode((t,i)=>({angle:rate*Math.max(0,t-delay),sign:i%3?1:-1}),{live:false});
    assert.equal(quaternion?.mode,'rotationRate');
    for(const t of [0,9,9.14,14,45,112,550])near(scalar(quaternion,t,1),rate*Math.max(0,t-delay));
  }
});
test('delayed oscillation keeps moving after both sample windows',()=>{
  const trajectory=t=>({y:.62+.5*Math.sin(Math.max(t-9.25,0)*Math.PI/2)});
  const {position}=encode(trajectory,{live:false});
  assert.equal(position?.mode,'loop');
  assert.ok(position.times.length<150,'only the intro and a traversal should remain');
  for(let t=0;t<160;t+=.071)near(scalar(position,t,1),trajectory(t).y,.0003);
});
test('a long one-shot reaches its end and stays there after 14 seconds',()=>{
  const {position,opacity}=encode(t=>({x:Math.min(t,22),opacity:Math.min(t/18,1)}));
  assert.equal(position?.mode,'hold');
  assert.equal(opacity?.mode,'hold');
  for(const t of [12,20,23,114,200])near(scalar(position,t),Math.min(t,22));
});
test('a continuously accelerating non-returning track cannot wrap to an unrelated pose',()=>{
  const {position}=encode(t=>({x:t*t}),{fixed:false});
  assert.equal(position.mode,'hold');
  near(scalar(position,14.001),196);
});
test('an off-grid forward seam preserves direction and speed',()=>{
  const curve=t=>({x:Math.sin(2*Math.PI*t/8.519)});
  const {position}=encode(curve,{fixed:false});
  assert.equal(position.mode,'loop');
  const before=scalar(position,13.99),after=scalar(position,14.01);
  near(after-before,curve(14.01).x-curve(13.99).x,.0007);
  for(const t of [21,30,40])near(scalar(position,t),curve(t).x,.001);
});
test('a native clip still owns its property',()=>{
  const tracks=encode(t=>({x:Math.sin(t),angle:t}),{authored:{get:()=>new Set(['position'])}});
  assert.equal(tracks.position,undefined);
  assert.equal(tracks.quaternion.mode,'rotationRate');
});
const waveAt=({base,terms},t)=>terms.reduce((x,p)=>x+p.a*Math.cos(t*p.w)+p.b*Math.sin(t*p.w),base);
test('a slow wave with an incomplete last cycle retains amplitude and phase',()=>{
  const path=t=>({x:12+.32*Math.sin(.247*t+.53)});
  const {position}=encode(path);
  assert.equal(position.mode,'harmonic');
  for(let t=0;t<350;t+=.79)near(waveAt(position.axes[0],t),path(t).x,1e-5);
});
test('single-axis swings across pi retain direction and sub-frame motion',()=>{
  const path=(t,i)=>({angle:3.08+.63*Math.cos(16.51*t+.47),sign:i%7?1:-1});
  const {quaternion:q}=encode(path);
  assert.equal(q.mode,'harmonic');
  for(let t=0;t<160;t+=.129)near(path(0).angle+q.spinAxis[1]*waveAt(q.wave,t),path(t).angle,.0001);
});
test('a finite damped swing is not promoted to perpetual angular motion',()=>{
  const {quaternion:q}=encode(t=>({angle:t<25?Math.exp(-t*.25)*Math.cos(3*t):0}));
  assert.equal(q.mode,'hold');
});
test('irregular paths use the complete measured clock when no rate fits',()=>{
  const path=t=>({x:t*.22+Math.cos(t*.371),y:Math.sin(t*t*.005)});
  const {position:p}=encode(path);
  assert.equal(p.mode,'hold');assert.equal(p.times.at(-1),112);
  for(const t of [0,15,36,77,100])near(scalar(p,t),path(t).x);
});
test('off-grid visibility pulses use sparse state changes and physical time',()=>{
  const period=3.381;
  const {visibility:v}=encode(t=>({visible:(t+.4)%period<1.05}));
  assert.equal(v.mode,'loop');
  assert.ok(v.times.length<=5);
  near(v.times.at(-1)-v.loopStart||v.times.at(-1),period,.001);
});
test('a recycled moving element only cuts while hidden, without interpolating resets',()=>{
  const path=t=>{
    const u=(t*.077+.3)%1;
    return {x:Math.sin(.79*t),y:2-3*u,visible:u<.76,angle:.2*t+.45*Math.cos(t*.721)};
  };
  const {position:p,quaternion:q}=encode(path);
  assert.equal(p.mode,'loop');
  assert.equal(q.loopStart,p.loopStart);
  assert.ok(!path(p.loopStart).visible&&!path(p.times.at(-1)).visible);
  assert.ok(p.steps.length>=3);
  for(const step of p.steps)assert.ok(p.values[3*(step+1)+1]-p.values[3*step+1]>2.5);
});
test('a child with short bursts and moving phases remains in step with its parent',()=>{
  const parent=sampled(112,30,t=>({x:Math.max(0,(t%13)-7)}));
  const child=sampled(112,30,t=>({angle:t%13>6&&t%13<11?.4*Math.cos(t*11.23):0}));
  child.node='n2';child.object.parent=parent.object;
  const observations=[];observations.extended=[parent,child];
  const tracks=encodeAutonomousMotion(observations,{objects:new Map([[parent.object,parent.node]]),options:{}});
  const q=tracks.find(t=>t.node===child.node);
  assert.equal(q.mode,'loop');
  const cycles=(q.times.at(-1)-q.loopStart)/13;
  near(cycles,Math.round(cycles));assert.ok(cycles>=2);
});

function extendedEncode(path){
  const primary=sampled(112,30,path),long=sampled(224,30,path);
  primary.extension={times:long.times,frames:long.frames.slice(primary.times.length).map(f=>f.slice(0,7).concat(f[19]))};
  const input=[sampled(14,24,path)];input.extended=[primary];
  return Object.fromEntries(encodeAutonomousMotion(input,{options:{}}).map(t=>[t.property,t]));
}
test('continued trajectories preserve the primary keys and bound interpolation error after thinning',()=>{
  const path=t=>({x:.033*t+.52*Math.sin(.47*t),y:1.9*Math.cos(.22*t),angle:.8*Math.sin(.32*t)+.003*t});
  const {position:p,quaternion:q}=extendedEncode(path);
  for(const track of [p,q]){
    assert.ok(track.times.at(-1)>=168);
    assert.ok(track.times.length<4300);
    assert.ok(track.times.every((t,i)=>!i||t>track.times[i-1]));
    assert.equal(track.times[3360],112);
  }
  for(const t of [0,20,45,60,90,110,112,120,150,175,201]){
    near(scalar(p,t),path(t).x,t<=112?1e-6:.002);
    const angle=2*Math.atan2(scalar(q,t,1),scalar(q,t,3));
    near(angle,path(t).angle,t<=112?2e-6:.0015);
  }
});
test('optional suffix preserves hidden reset barriers and leaves verified waves alone',()=>{
  const path=t=>({x:Math.sin(.51*t),y:4-4*((t*.085+.1)%1),visible:(t*.085+.1)%1<.8,angle:.3*Math.sin(3*t)});
  const {position:p,quaternion:q}=extendedEncode(path);
  assert.equal(q.mode,'harmonic');assert.equal(q.times.length,2);
  assert.ok(p.times.at(-1)>168);
  assert.ok(!path(p.times.at(-1)).visible&&!path(p.loopStart).visible);
  assert.ok(p.steps.length>10);
  for(const step of p.steps){
    near(p.times[step+1]-p.times[step],1/30);
    assert.ok(p.values[3*(step+1)+1]-p.values[3*step+1]>3);
  }
});
