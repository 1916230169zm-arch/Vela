import {test} from 'node:test';
import assert from 'node:assert/strict';
import {nativeWater,surfDepth,waterBathymetry} from '../src/capture/native-water.mjs';

const source={geometry:{},matrixWorld:{elements:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]}};
const T={BufferAttribute:class{constructor(array,itemSize){Object.assign(this,{array,itemSize});}}};

// Create a strip along the direction of increasing bed height. Each
// requested water depth is sampled on the same continuous incline.
function sample(height,gamma,runup,depths){
  const w=nativeWater({isWater:true,waterSurface:{shore:{amplitude:height,gamma,period:6,runup}}});
  const positions=depths(surfDepth(w)).flatMap(depth=>[-depth*8,0,0]);
  const out={attributes:{position:{array:positions}},setAttribute(k,a){this.attributes[k]=a;}};
  assert.ok(waterBathymetry(out,source,w,{heightAt:x=>x/8},T));
  return [out.attributes.uv.array,out.attributes.uv1.array];
}

test('incident gradients extend to the physical breaker contour at small breaking ratios',()=>{
  for(const h of [.05,.31,.8]){
    const [uv,dir]=sample(h,.06,1,d=>[d*.5,d,d*1.25]);
    assert.deepEqual([dir[0],dir[2],dir[4]],[1,1,1]);
    assert.ok(uv[1]<0&&Math.abs(uv[3])<1e-5&&uv[5]>0);
  }
});

test('deep samples retain optical depth but skip unobservable gradients and travel time',()=>{
  const [uv,dir]=sample(.5,1,1,d=>[d,d*2.5,d*5]);
  assert.deepEqual([dir[0],dir[2],dir[4]],[1,1,0]);
  assert.equal(uv[4],5);
  assert.equal(uv[5],0);
});

test('dry-side directions cover the full two-sided envelope of an amplified run-up',()=>{
  const h=.2;
  for(const runup of [0,1,3]){
    const [uv,dir]=sample(h,.75,runup,d=>[d,-5*h]);
    assert.equal(dir[2],runup===3?1:0);
    assert.equal(uv[2],-1);
  }
});
