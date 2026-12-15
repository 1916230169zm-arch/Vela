import assert from 'node:assert/strict';
import {test} from 'node:test';
import {nativeWater,waterBathymetry,surfDepth,shoreTravel} from '../src/capture/native-water.mjs';
import {nativeMaterialExtras} from '../src/capture/native-render.mjs';

class Attribute {
  constructor(array,itemSize){this.array=array;this.itemSize=itemSize;}
}
const T={BufferAttribute:Attribute};
const source={geometry:{},matrixWorld:{elements:[1,0,0,0,0,1,0,0,0,0,1,0,12,4,-9,1]}};
const mesh=()=>({
  attributes:{position:new Attribute(new Float32Array([-1,0,0,0,0,0,1,0,0]),3)},
  setAttribute(name,data){this.attributes[name]=data;}
});
const water=(coast={})=>nativeWater({isWaterMaterial:true,
  waterSurface:{shore:{amplitude:.3,period:5,gamma:.6,...coast}}});

test('water uniforms preserve authored roller, decay and sharpness across serialization',()=>{
  const params={shore:{period:7,amplitude:.11,runup:{value:1.5},curl:.4,variation:.67,breakSpan:{value:.08}},
    foamSharpness:{value:3.2},fft:{foamDecay:{value:.23}}};
  const m={isWaterMaterial:true,waterSurface:params};
  const result=nativeMaterialExtras(m,{options:{},warn(){}}).nativeSurface.water;
  const captured=JSON.parse(JSON.stringify(result));
  assert.deepEqual(captured.roller,[1.5,.4,.67,.08]);
  assert.deepEqual(captured.foamProfile,[3.2,.23]);
  assert.equal(water({enabled:{value:0}}).roller,undefined);
  assert.equal(water({period:0}).roller,undefined);
  assert.equal(params.shore.runup.value,1.5);
});

test('water optics preserve coefficient units and use the active local wind only',()=>{
  const m={isWaterMaterial:true,params:{indexOfRefraction:{value:1.36},backscatter:{value:.042}},
    waterSurface:{fft:{local:{windSpeed:{value:11}},swell:{windSpeed:19}}}};
  const record=nativeMaterialExtras(m,{options:{},warn(){}}).nativeSurface.water;
  assert.deepEqual(JSON.parse(JSON.stringify(record)).optics,[1.36,.042,11]);
  assert.deepEqual(nativeWater({isWater:true,ior:1,backscatter:0,windSpeed:0}).optics,[1,0,0]);
  assert.deepEqual(nativeWater({isWater:true,ior:Infinity,backscatterRatio:NaN,windSpeed:-5}).optics,[4/3,0,0]);
  assert.deepEqual(nativeWater({isWater:true,ior:.2,backscatter:1.5,windSpeed:12}).optics,[1,1,12]);
});

test('zero and malformed material controls are distinguished and kept finite',()=>{
  assert.deepEqual(water({runup:-1,curl:Infinity,variation:2,breakSpan:-1}).roller,[0,0,1,0]);
  assert.deepEqual(nativeWater({isWater:true,foamSharpness:0,foamDecay:{value:0}}).foamProfile,[0,0]);
  assert.deepEqual(nativeWater({isWater:true,foamSharpness:NaN,foamDecay:Infinity}).foamProfile,[1,1]);
  assert.equal(nativeWater({waterSurface:{shore:{period:5,amplitude:.3}}}),undefined);
});

test('wave timing follows the depth limit for different slopes and authored breaker ratios',()=>{
  for(const slope of [.06,.18,.4]){
    const field={heightAt:x=>3+slope*(x-12)};
    const out=mesh();
    assert.ok(waterBathymetry(out,source,water(),field,T));
    const {uv,uv1}=out.attributes;
    assert.equal(uv.array[2],1);
    assert.equal(uv.array[3],0);
    assert.ok(uv.array[1]>0&&uv.array[5]<0);
    assert.equal(uv1.array[2],1);
    assert.ok(waterBathymetry(out,source,water({gamma:.8}),field,T));
    assert.ok(out.attributes.uv.array[3]>0);
  }
});

test('invalid column data and flat or absent fields cannot initialize a surf front',()=>{
  const out=mesh();
  for(const field of [{heightAt:()=>0},{heightAt:()=>-1e100},null]){
    assert.equal(waterBathymetry(out,source,water(),field,T),false);
  }
  for(const invalid of [[1,1,0],[NaN,1,1],[-1,1,1],[1,0,1]]){
    assert.equal(waterBathymetry(out,source,{shore:invalid},{heightAt:x=>x},T),false);
  }
  assert.deepEqual(Object.keys(out.attributes),['position']);
});

test('shoaling intersects the depth limit using only active offshore bands',()=>{
  const w=water(),d=2*w.shore[1]/w.shore[2];
  assert.equal(surfDepth(w),d);
  assert.equal(surfDepth({...w,length:100,swell:[150,0,0]}),d);
  for(const wavelength of [8,16,32,48]){
    const short={...w,length:4,amplitude:.3,swell:[wavelength,.2,0]};
    const db=surfDepth(short);
    assert.ok(db>d);
    assert.ok(Math.abs(db*w.shore[2]-2*w.shore[1]*(wavelength/(4*db))**.25)<1e-7);
    assert.equal(surfDepth({...w,length:wavelength,amplitude:.3}),db);
  }
  assert.equal(surfDepth({...w,length:1e9,amplitude:.2}),d*16**.2);
});

test('arrival time switches sign at shoaling depth on reflected shore gradients',()=>{
  const w={...water(),length:28,amplitude:.15},db=surfDepth(w);
  for(const slope of [-.11,.11]){
    const out=mesh(),field={heightAt:x=>4-db+slope*(x-12)};
    assert.ok(waterBathymetry(out,source,w,field,T));
    const {uv,uv1}=out.attributes;
    assert.ok(Math.abs(uv.array[3])<1e-5);
    assert.ok(uv.array[1]*slope>0&&uv.array[5]*slope<0);
    assert.equal(uv1.array[2],Math.sign(slope));
  }
});

test('travel time integrates monotone shoals and ignores disjoint or unavailable contours',()=>{
  for(const depth of [-.3,.55,1.8]){
    const slope=.08,d=1,film=.3,axis=(depth-d)/slope;
    const travel=sample=>shoreTravel(depth,d,film,slope,sample);
    const t=travel();
    assert.ok(Math.abs(travel(x=>depth-x*slope)-t)<1e-8);
    const flatter=travel(x=>depth-x*slope*(1-.1*x/axis));
    assert.ok(Math.sign(flatter)===Math.sign(depth-d)&&Math.abs(flatter)>Math.abs(t));
    for(const invalid of [()=>NaN,()=>{throw Error('outside grid')},x=>depth+x*slope,x=>depth-3*x*slope]){
      assert.equal(travel(invalid),t);
    }
  }
  assert.equal(shoreTravel(1,1,.2,.08,()=>{throw Error('at limit')}),0);
});
