import {test} from 'node:test';
import assert from 'node:assert/strict';
import {encodeMatrixMotion} from '../src/capture/native-autonomous-motion.mjs';

// Three affine columns and a translation. Include a reflected transform,
// two different scales, nonuniform speed and a non-axis-aligned trajectory.
function affine(phase,offset){
  const angle=phase+.28*Math.sin(phase),s=Math.sin(angle),c=Math.cos(angle);
  return [1.3*c,1.3*s,0,s,-c,0,0,0,.9+.15*Math.sin(phase),
    offset+2*c,.8*Math.cos(phase*2),-1.2*s];
}
const periods=[3.8371,5.21937,8.8936];
const pose=(t,i)=>i<periods.length?affine(2*Math.PI*t/periods[i]+.47*i,3*i):affine(0,14);
const record=(rate,seconds=50)=>Array.from({length:rate*seconds+1},(_,j)=>
  Float32Array.from([0,1,2,3].flatMap(i=>pose(j/rate,i))));
function sample({data,cycles},time,slot){
  const width=cycles.length*4,last=data.length/width-1;
  const phase=time/cycles[slot*3]-cycles[slot*3+1];
  const x=(phase-Math.floor(phase))*last/cycles[slot*3+2];
  const j=Math.min(last-1,Math.floor(x)),start=j*width+12*slot;
  return Array.from(data.subarray(start,start+12),(a,k)=>a+(data[start+width+k]-a)*(x-j));
}
for(const rate of [10,30])test('independent matrix clocks preserve slots and phase at '+rate+' Hz',()=>{
  const frames=record(rate),motion=encodeMatrixMotion(frames,rate);
  assert.equal(motion.loop,true);
  assert.equal(motion.cycles?.length,12);
  assert.ok(motion.data.length<frames.length*frames[0].length*.3);
  for(let i=0;i<4;i++){
    if(i<3)assert.ok(Math.abs(motion.cycles[i*3]-periods[i])<.00002);
    for(const t of [-.001,.001,5.13,50.001,73.143,175.92,314.103]){
      const expected=pose(t,i),actual=sample(motion,t,i);
      assert.ok(actual.every((v,k)=>Math.abs(v-expected[k])<.006),i+' at '+t);
    }
    const start=sample(motion,0,i),before=sample(motion,-1e-6,i);
    assert.ok(before.every((v,k)=>Math.abs(v-start[k])<.00001));
  }
});
test('reject a changing slot, a drift, and a single missing pose without reordering the draw',()=>{
  for(const edit of [
    (f,i)=>{f[10]+=i*.00001;},
    (f,i)=>{if(i===374)f.fill(0,12,24);},
    (f,i)=>{if(i>302)f[14]=.1;}
  ]){
    const frames=record(10);
    frames.forEach(edit);
    const motion=encodeMatrixMotion(frames,10);
    assert.equal(motion.cycles,undefined);
    assert.ok(motion.unverified);
    assert.equal(motion.data.length,frames.length*frames[0].length);
  }
});
test('an observed one-shot ends once even with several moving slots',()=>{
  const f=record(10,10);
  for(let i=35;i<f.length;i++)f[i]=f[34];
  const once=encodeMatrixMotion(f,10);
  assert.equal(once.loop,false);
  assert.equal(once.data.length,35*48);
  assert.deepEqual(once.data.slice(-48),f.at(-1));
  assert.equal(encodeMatrixMotion(f,10,true).loop,true);
});
test('retain an exact common cycle including recurring long rests',()=>{
  const frames=Array.from({length:241},(_,i)=>Float32Array.from(affine(Math.min(i%60,20)*.1,0)));
  const result=encodeMatrixMotion(frames,10);
  assert.equal(result.loop,true);
  assert.equal(result.data.length,61*12);
});
