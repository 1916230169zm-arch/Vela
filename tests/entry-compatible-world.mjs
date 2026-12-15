import assert from 'node:assert/strict';
import test from 'node:test';
import {entryIntent} from '../src/capture/native-entry-flow.mjs';
import {compatibleWorld} from '../src/capture/native-compatible-world.mjs';

test('startup needs explicit entry semantics in short prompts',()=>{
  for(const t of ['Press any key','Click to explore','按任意鍵','点击开始探索','Press enter to play','Tap to begin'])assert.ok(entryIntent(t),t);
  for(const t of ['Escape','Reserve seat','Start date','开始日期','click to save','press F to open','a'.repeat(120)+'click to start'])assert.ok(!entryIntent(t),t);
});

class Material{
  constructor(){
    this.color={setRGB:(...rgb)=>this.rgb=rgb};
    this.emissive={setRGB:(...rgb)=>this.glow=rgb};
    this.vertexColors=false;this.userData={};this.roughness=1;this.name='';this.opacity=1;
  }
}
const T={MeshStandardMaterial:Material,MeshBasicMaterial:Material};
const compatible=()=>({isMaterial:true,lit:true,side:'double',surface:'',vertex:'',
  color:{r:.01,g:.5,b:1},emissive:[0,1,.25],roughness:.42,opacity:.7,vertexColors:true});
test('compatible shader graph exports the authored data without injecting into the source object',()=>{
  const w=compatibleWorld(T,{},{}),m=Object.freeze(compatible());
  const p=w.material(m);assert.equal(w.material(m),p);
  assert.deepEqual(p.rgb,[.01,.5,1]);assert.deepEqual(p.glow,[0,1,.25]);assert.equal(p.side,2);
  assert.equal(p.opacity,.7);assert.equal(p.roughness,.42);assert.equal(p.vertexColors,true);
  assert.equal(w.stats.materials,1);assert.equal(m.userData,undefined);
});
test('shader source, labels and unrelated properties alone never imply water or a custom graph',()=>{
  const w=compatibleWorld(T,{},{}),m={...compatible(),name:'ocean water sea',isShaderMaterial:true};
  assert.equal(w.material(m),m);assert.equal(w.material({...m,isShaderMaterial:false}).userData.velaWater,undefined);
  const z={...compatible(),isWaterMaterial:true,params:{windSpeed:4}};
  assert.ok(w.material(z).userData.velaWater.amplitude>0);
  const standard={isMaterial:true,type:'MeshStandardMaterial',side:0};
  assert.equal(w.material(standard),standard);
});
test('only a unique, read, per-vertex tint stream is used',()=>{
  const w=compatibleWorld(T,{},{}),material={...compatible(),attributes:{tint:'vec3f'},vertex:'o.value = v.tint;'};
  const attr={itemSize:3,count:3},at={position:{count:3},tint:attr};
  assert.equal(w.vertexColor({material},at),attr);
  attr.isInstancedBufferAttribute=true;
  assert.equal(w.vertexColor({material},at),undefined);
  attr.isInstancedBufferAttribute=false;material.vertex='v.normal = v.position;';
  assert.equal(w.vertexColor({material},at),undefined);
});
test('a hidden water surface or an unevaluated grid never forces a camera layer',()=>{
  const w=compatibleWorld(T,{},{}),material={...compatible(),isWaterMaterial:true};
  assert.equal(!!w.waterPass({material,visible:false}),false);
  assert.equal(!!w.waterPass({material,geometry:{instanceCount:0}}),false);
  assert.equal(!!w.waterPass({material,geometry:{instanceCount:2}}),false);
});
