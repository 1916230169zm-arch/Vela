import {test} from 'node:test';
import assert from 'node:assert/strict';
import {clipCurve} from '../src/capture/native-clip-curves.mjs';
import {writeNativeClips} from '../src/capture/native-clips.mjs';

const three={InterpolateDiscrete:1,InterpolateLinear:2};
function sampled(times,fn,mode=2){
  return {times,getInterpolation:()=>mode,createInterpolant:()=>({evaluate:fn})};
}
function cubic(times,values){
  const track=sampled(times,()=>assert.fail('Hermite keys should not be baked'),undefined);
  track.values=Float32Array.from(values);
  track.createInterpolant.isInterpolantFactoryMethodGLTFCubicSpline=true;
  return track;
}
const axis=angle=>[Math.sin(angle/2),0,0,Math.cos(angle/2)];
const unit=a=>a.map(v=>v/Math.hypot(...a));
const dot=(a,b)=>a.reduce((v,x,i)=>v+x*b[i],0);
function checkError(curve,angle){
  const q=i=>curve.values.slice(4*i,4*i+4);
  for(let i=1;i<curve.times.length;i++){
    const a=q(i-1),b=q(i);
    assert.ok(dot(a,b)>=0);
    assert.ok(Math.abs(Math.hypot(...b)-1)<1e-10);
    for(let k=0;k<15;k++){
      const t=k/15,time=curve.times[i-1]*(1-t)+curve.times[i]*t;
      const expected=axis(-angle(time));
      const actual=unit(a.map((x,j)=>x*(1-t)+b[j]*t));
      const error=2*Math.acos(Math.min(1,Math.abs(dot(expected,actual))));
      assert.ok(error<.00055,'rotation error '+error);
    }
  }
}
test('quaternion sign and length are continuous across equivalent representations',()=>{
  const angle=t=>t*.2;
  const tr=sampled([0,.5,1,1.5],t=>axis(angle(t)).map(q=>q*(t>.4&&t<1.2?-2:3)));
  const c=clipCurve(three,tr,'quaternion',4);
  assert.equal(c.times.length,4);
  checkError(c,angle);
});
test('fast curved rotations are sampled between authored keys even below one frame',()=>{
  const angle=t=>Math.sin(150*t)*1.7;
  const track=sampled([0,.02],t=>axis(angle(t)),undefined);
  const c=clipCurve(three,track,'quaternion',4);
  assert.ok(c.times.length>2);checkError(c,angle);
});
test('native Hermite position keys retain mirrored values and signed in/out derivatives',()=>{
  const track=cubic([0,2],[1,2,3,4,5,6,7,8,9,-1,-2,-3,-4,-5,-6,-7,-8,-9]);
  const c=clipCurve(three,track,'position',3);
  assert.deepEqual(c.times,[0,2]);assert.deepEqual(c.values,[4,5,-6,-4,-5,6]);
  assert.deepEqual(c.incoming,[1,2,-3,-1,-2,3]);
  assert.deepEqual(c.outgoing,[7,8,-9,-7,-8,9]);
  const scalar=clipCurve(three,cubic([0],[2,3,4]),'position',1,'z');
  assert.deepEqual(scalar.values,[-3]);assert.deepEqual(scalar.outgoing,[-4]);
});
test('morph spline channels use percentage tangents and independent values',async()=>{
  const tr=cubic([0,1],[0,0,.25,.5,1,-1,2,4,1,0,0,0]);
  tr.name='face.morphTargetInfluences';
  const root={animations:[{name:'face',duration:1,tracks:[tr]}],traverse(f){f(this);}};
  const types={...three,PropertyBinding:{parseTrackName:()=>({propertyName:'morphTargetInfluences'}),findNode:()=>root}};
  let result;
  const writer={objects:new Map([[root,'node']]),morphs:new Map([[root,{shapes:[{name:'A'},{name:'B'}]}]]),
    warn:assert.fail,options:{write:(_path,data)=>result=JSON.parse(data)}};
  const previous=globalThis.window;
  try{
    globalThis.window={};await writeNativeClips(types,root,writer);
    const [a,b]=result.clips[0].tracks;
    assert.deepEqual(a.values,[25,100]);assert.deepEqual(b.values,[50,0]);
    assert.deepEqual(a.incoming,[0,200]);assert.deepEqual(b.outgoing,[-100,0]);
  }finally{if(previous===undefined)delete globalThis.window;else globalThis.window=previous;}
});
test('coincident and plateau keys preserve transition boundaries, duration and discrete mode',()=>{
  const tr=sampled([0,0,.1,.2,.2,.3,.4,.5],t=>[t<.3?1:2],1);
  const c=clipCurve(three,tr,'scale',1,'x');
  assert.deepEqual(c.times,[0,.2,.3,.5].map(Math.fround));assert.equal(c.step,true);
  assert.deepEqual(c.values,[1,1,2,2]);
});
test('invalid time, zero quaternions and malformed tangents fail locally',()=>{
  assert.throws(()=>clipCurve(three,sampled([1,0],()=>[0]),'position',1,'x'));
  assert.throws(()=>clipCurve(three,sampled([0],()=>[0,0,0,0]),'quaternion',4));
  assert.throws(()=>clipCurve(three,cubic([0,1],[1,2]),'morphTargetInfluences',1));
  assert.throws(()=>clipCurve(three,cubic([0],[1,2,NaN]),'position',1,'x'));
});
