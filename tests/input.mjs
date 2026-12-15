// node --test tests/input.mjs
// Exercise the real control-effect probe with snapshots taken at equal intervals.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {observeControlChanges} from '../src/capture/native-control-effects.mjs';

function snapshot(time,{x=0,angle=0,sign=1,visible=true,lightX=0,intensity=1,color=[1,1,1],direction=[0,-1,0]}={}){
  return {
    time,w:1920,cssWidth:1920,ui:new Map(),
    poses:new Map([['object',{p:[x,0,0],q:[0,sign*Math.sin(angle/2),0,sign*Math.cos(angle/2)],visible}]]),
    lights:new Map([['lamp',{node:'lamp',type:'SpotLight',position:[lightX,1,0],direction,intensity,color}]])
  };
}
function probe(samples){
  return observeControlChanges(...samples.map((s,i)=>snapshot(100*i,s)));
}

test('a position jump preserves an independently spinning object',()=>{
  const {jumps}=probe([{}, {angle:.1}, {angle:.2,x:4}, {angle:.3,x:4}]);
  assert.equal(jumps.length,1);
  assert.equal(jumps[0].setPosition,true);
  assert.equal(jumps[0].setRotation,false);
  assert.equal(jumps[0].p[0],4);
});

test('a rotation change preserves translation and respects quaternion signs',()=>{
  const {jumps}=probe([{}, {x:.1}, {x:.2,angle:.8}, {x:.3,angle:.8}]);
  assert.equal(jumps.length,1);
  assert.equal(jumps[0].setPosition,false);
  assert.equal(jumps[0].setRotation,true);
  assert.equal(jumps[0].q[1],-Math.sin(.4));
  assert.deepEqual(probe([{}, {}, {sign:-1}, {}]).jumps,[]);
});

test('constant motion is not a click, changing visibility is',()=>{
  const {jumps,visibility}=probe([0,1,2,3].map(i=>({x:i,angle:.3*i,visible:i<2})));
  assert.deepEqual(jumps,[]);
  assert.deepEqual(visibility,[{node:'object',visible:false}]);
});

test('a brightness change does not freeze an animated light path',()=>{
  const {lights}=probe([0,1,2,3].map(i=>({lightX:i,intensity:i<2?1:2})));
  assert.equal(lights.length,1);
  assert.equal(lights[0].setIntensity,true);
  assert.equal(lights[0].setPosition,false);
  assert.equal(lights[0].setColor,false);
  assert.equal(lights[0].setDirection,false);
});

test('color and aim can change together without overriding light power',()=>{
  const change={color:[1,.5,.2],direction:[1,0,0]};
  const {lights}=probe([{}, {}, change,change]);
  assert.equal(lights.length,1);
  assert.equal(lights[0].setColor,true);
  assert.equal(lights[0].setDirection,true);
  assert.equal(lights[0].setIntensity,false);
  assert.equal(lights[0].setPosition,false);
});
