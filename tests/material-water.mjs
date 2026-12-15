import assert from 'node:assert/strict';
import {test} from 'node:test';
import {expandWaterGrid,expandLodGrid,nativeWater,waterBathymetry} from '../src/capture/native-water.mjs';
import {nativeMaterialExtras} from '../src/capture/native-render.mjs';

class BufferAttribute{
  constructor(array,itemSize){this.array=array;this.itemSize=itemSize;this.count=array.length/itemSize;}
}
class BufferGeometry{
  attributes={};
  setAttribute(k,a){this.attributes[k]=a;}
  setIndex(i){this.index=i;}
}
const T={BufferAttribute,BufferGeometry};
const grid=()=>({
  isInstancedBufferGeometry:true,instanceCount:2,
  attributes:{
    position:new BufferAttribute(new Float32Array([0,0,0,1,0,0,0,0,1,1,0,1]),3),
    arbitrary:{isInstancedBufferAttribute:true,...new BufferAttribute(new Float32Array([0,0,3,0,3,0,6,1]),4)}
  },index:new BufferAttribute(new Uint32Array([0,2,1,1,2,3]),1)
});
test('an explicit water interface is required and translated GLSL takes priority',()=>{
  for(const m of [{name:'water',transparent:true},{isWaterMaterial:true,isShaderMaterial:true},{}])assert.equal(nativeWater(m),undefined);
  const p=nativeWater({isWater:true,params:{windSpeed:9,windDirection:155,foamIntensity:{value:.85},roughness:.2}});
  assert.ok(p.length>0&&p.amplitude>0);
  assert.deepEqual([p.direction,p.foam,p.roughness],[155,.85,.2]);
  const n=nativeMaterialExtras({userData:{velaWater:p}},{options:{},warn(){}});
  assert.equal(n.nativeSurface.water,p);
});
test('capture the physical grid without changing indexed source geometry',()=>{
  const geometry=grid(),obj={geometry,material:{isWaterMaterial:true}};
  const out=expandWaterGrid(obj,T);
  assert.deepEqual([...out.attributes.position.array.slice(-3)],[9,0,6]);
  assert.deepEqual([...out.index.array.slice(6)],[4,6,5,5,6,7]);
  assert.equal(geometry.attributes.position.count,4);
  const raised=expandLodGrid(geometry,T,(x,z)=>x-z);
  assert.deepEqual([...raised.attributes.position.array.slice(-3)],[9,3,6]);
});
test('ambiguous, nonplanar, non-quadtree and invalid data decline conversion',()=>{
  for(const mutate of [
    g=>g.attributes.second=g.attributes.arbitrary,
    g=>g.attributes.position.array[4]=1,
    g=>g.attributes.arbitrary.array[6]=4,
    g=>g.attributes.arbitrary.array[2]=NaN,
    g=>g.index.array[1]=20,
    g=>g.instanceCount=5000000
  ]){
    const g=grid();mutate(g);assert.equal(expandLodGrid(g,T),undefined);
  }
});

test('transition quadrants can inherit a parent morph level at half width',()=>{
  const g=grid();g.attributes.arbitrary.array[6]=3;
  const out=expandLodGrid(g,T);
  assert.deepEqual([...out.attributes.position.array.slice(-3)],[6,0,3]);
  g.attributes.arbitrary.array[6]=1.5;
  assert.equal(expandLodGrid(g,T),undefined);
});

test('water exposes an independent moving swell direction, authored period and slope',()=>{
  const local={windSpeed:5,windDirection:30,scale:.25};
  const swell={peakPeriod:7,waveHeight:.5,windDirection:-70,scale:.36};
  const surface={fft:{local,swell},amplitude:{value:2},slopeScale:{value:0},foamCoverage:.6};
  const m={isWaterMaterial:true,waterSurface:surface,params:{waveHeight:1,foamIntensity:.5}};
  const v=nativeWater(m);
  assert.equal(v.amplitude,1);
  assert.equal(v.direction,30);
  assert.equal(v.foam,.3);
  assert.equal(v.slopeScale,0);
  assert.deepEqual(v.swell,[9.81*7*7/(2*Math.PI),.6,-70]);
  assert.deepEqual(nativeMaterialExtras(m,{options:{},warn(){}}).nativeSurface.water.swell,v.swell);
  surface.amplitude.value=0;
  assert.equal(nativeWater(m).swell,undefined);
  assert.equal(nativeWater(m).amplitude,0);
  assert.equal(swell.waveHeight,.5);
});

test('invalid swell and numeric swell factors cannot create a second oscillator',()=>{
  for(const swell of [1,{windSpeed:Infinity},{windSpeed:4,scale:-1},{waveHeight:1}])
    assert.equal(nativeWater({isWater:true,waterSurface:{fft:{swell}}}).swell,undefined);
});
test('bathymetry and breaking follow the sampled terrain plane and authored shore parameters',()=>{
  const matrixWorld={elements:[1,0,0,0,0,1,0,0,0,0,1,0,10,1,30,1]};
  const shore={amplitude:{value:.47},period:6,gamma:.71,turbidity:.3};
  const material={isWater:true,waterSurface:{shore,foamScale:.16}};
  const w=nativeWater(material),obj={matrixWorld,geometry:grid(),material};
  assert.deepEqual(w.shore,[6,.47,.71,.3]);
  assert.equal(w.foamScale,.16);
  const field={heightAt:(x,z)=>(x-10)*.1+(z-30)*.2};
  const geometry=expandWaterGrid(obj,T);
  assert.ok(waterBathymetry(geometry,obj,w,field,T));
  const {uv,uv1}=geometry.attributes;
  assert.equal(uv.count,geometry.attributes.position.count);
  assert.equal(uv.array[0],1);
  assert.ok(uv.array[1]>uv.array[3]);
  assert.ok(Math.abs(uv1.array[0]-1/Math.sqrt(5))<1e-6);
  assert.ok(Math.abs(uv1.array[1]+2/Math.sqrt(5))<1e-6);
  assert.equal(obj.geometry.attributes.uv,undefined);
  shore.enabled=false;
  assert.equal(nativeWater(material).shore,undefined);
  assert.equal(waterBathymetry(obj.geometry,obj,w,field,T),false);
  assert.equal(waterBathymetry(geometry,obj,w,{heightAt:()=>NaN},T),false);
  matrixWorld.elements[1]=.25;
  assert.equal(waterBathymetry(geometry,obj,w,field,T),false);
});
