import test from 'node:test';
import assert from 'node:assert/strict';
import {compatibleWorld} from '../src/capture/native-compatible-world.mjs';
import {terrainSurface} from '../src/capture/native-terrain.mjs';
import {surfaceBindings,surfacePalette,prepareCompatibleTextures} from '../src/capture/native-compatible-colors.mjs';

class BufferAttribute{
  constructor(array,itemSize){this.array=array;this.itemSize=itemSize;this.count=array.length/itemSize;}
}
class BufferGeometry{
  attributes={};
  setAttribute(k,v){this.attributes[k]=v;}
  setIndex(v){this.index=v;}
}
class Color{
  setRGB(...c){this.data=c;}
}
class Material{
  color=new Color();emissive=new Color();vertexColors=false;userData={};
  roughness=1;metalness=0;opacity=1;
}
class Light{
  constructor(a,b,c){this.intensity=c??b;}
  position={set(){return this;},normalize(){return this;},multiplyScalar(){}};
  color=new Color();groundColor=new Color();
  updateMatrixWorld(){}
}
const T={BufferGeometry,BufferAttribute,MeshStandardMaterial:Material,DirectionalLight:Light,AmbientLight:Light,HemisphereLight:Light};
const material=()=>({isMaterial:true,lit:true,side:'front',color:[1,1,1],vertex:'v.worldPos.y = findHeight(xz);',
  surface:'var clay = mix(vec3f(.7,.3,.1),vec3f(.9,.5,.3),noise);',
  modules:[{code:'const groundColor: vec3<f32> = vec3<f32>(.2, .3, 0.1); const strata_bright: vec3f = vec3f(.1,.2,.3);'}]});
function heightField(){
  const heights=Float32Array.from({length:16},(_,k)=>k%4+2*Math.floor(k/4));
  return {res:4,texel:1,origin:-.5,heightAt(x,z){return x+z*2;},heights,
    clayMask:Uint8Array.of(255,...Array(15).fill(0)),strata:Float32Array.of(0,1,...Array(14).fill(0))};
}
function patch(){
  return {isInstancedBufferGeometry:true,instanceCount:2,
    attributes:{
      position:new BufferAttribute(new Float32Array([0,0,0,1,0,0,0,0,1,1,0,1]),3),
      tile:{isInstancedBufferAttribute:true,...new BufferAttribute(new Float32Array([0,0,1,0,1,0,2,1]),4)}
    },index:new BufferAttribute(new Uint32Array([0,2,1,1,2,3]),1)};
}
function near(actual,expected){assert.ok(Math.abs(actual-expected)<1e-6,actual+' != '+expected);}
test('custom grids blend matching mask and WGSL palette data without modifying a shared material',()=>{
  const obj={geometry:patch(),material:material()};
  const graph=compatibleWorld(T,{heightField:heightField()},{warn:assert.fail});
  const plain=graph.material(obj.material);
  const colored=graph.material(obj.material,obj);
  assert.equal(plain.vertexColors,false);
  assert.equal(colored.vertexColors,true);
  const g=graph.geometry(obj);
  assert.equal(graph.stats.terrainColors,1);
  const colors=g.attributes.color.array,normals=g.attributes.normal.array;
  near(colors[0],.8);near(colors[3],.1);near(colors[6],.2);
  near(normals[0],-1/Math.sqrt(6));near(normals[2],-2/Math.sqrt(6));
  assert.deepEqual(normals.slice(3,6),normals.slice(12,15));
  assert.equal(obj.material.vertexColors,undefined);
  assert.equal(obj.geometry.attributes.color,undefined);
});
test('colour masks support explicit palettes, sub-texel interpolation and normalized overlap',()=>{
  const f=heightField(),g=new BufferGeometry();
  const v=new Float32Array([.5,0,0,1,0,0]);
  g.setAttribute('position',new BufferAttribute(v,3));
  f.baseColor=[0,0,0];f.palette={clay:[1,0,0],strata:[0,1,0]};
  f.clayMask[1]=255;
  assert.ok(terrainSurface(f,{surface:''},g,T));
  const rgb=g.attributes.color.array;
  near(rgb[0],2/3);near(rgb[1],1/3);near(rgb[3],.5);near(rgb[4],.5);
});
test('an unambiguous mix endpoint may identify an otherwise unrelated weight channel',()=>{
  const f=heightField(),g=new BufferGeometry();
  g.setAttribute('position',new BufferAttribute(new Float32Array([0,0,0]),3));
  f.baseColor=[0,0,0];
  const surface='let ochre=vec3f(.8,.1,.2); var layer=mix(layer,ochre,clayWeight);';
  assert.equal(terrainSurface(f,{surface},g,T),true);
  near(g.attributes.color.array[0],.8);
  const ambiguous=surface+' layer=mix(layer,other,clayWeight);';
  assert.equal(terrainSurface(f,{surface:ambiguous},g,T),false);
});
test('generic colour attributes require verifiable data flow or known colour semantics',()=>{
  const graph=compatibleWorld(T,{},{});
  const m={...material(),attributes:{payload:'vec3f'},vertex:'o.custom=v.payload;',surface:'s.albedo=in.values.custom;'};
  const payload={itemSize:3,count:5},at={position:{count:5},payload};
  assert.equal(graph.vertexColor({material:m},at),payload);
  m.surface='s.albedo=in.values.custom*detail;';
  assert.equal(graph.vertexColor({material:m},at),undefined);
  m.surface='s.albedo=in.values.custom; s.albedo+=diffuse;';
  assert.equal(graph.vertexColor({material:m},at),undefined);
});
test('bad layout, mismatched, invalid or unrelated scalar fields never become colour layers',()=>{
  for(const mutate of [
    f=>{f.heightAt=(x,z)=>2*x+z;},
    f=>{f.origin=Infinity;},
    f=>{f.strata[0]=Number.NaN;},
    f=>{f.clayMask=new Uint8Array(15);f.strata=null;},
    (f,m)=>{m.surface='// var clay = vec3f(0,0,0);\n var clayNormal = vec3f(.5,.5,1);';m.modules=[];f.baseColor=[1,1,1];}
  ]){
    const f=heightField(),m=material(),g=new BufferGeometry();
    g.setAttribute('position',new BufferAttribute(new Float32Array([0,0,0]),3));
    mutate(f,m);
    assert.ok(!terrainSurface(f,m,g,T));
    assert.equal(g.attributes.color,undefined);
  }
});
test('simple WGSL assignments preserve literal, scalar and uniform properties, refusing control flow',()=>{
  const graph=compatibleWorld(T,{},{});
  const m={...material(),surface:'s.albedo=mat.pigment; (*s).emissive=vec3f(0,.12,2.5f); s.roughness=.27; s.metalness=0.83f;',
    uniforms:{pigment:{value:[.5,.25,.5]}}};
  const mat=graph.material(m);
  assert.deepEqual(mat.color.data,[.5,.25,.5]);
  assert.deepEqual(mat.emissive.data,[0,.12,2.5]);
  near(mat.roughness,.27);near(mat.metalness,.83);
  for(const surface of ['if(x){s.albedo=mat.pigment;}','s.albedo=mat.pigment; s.albedo*=diffuse;',
    's.albedo=vec3f(-.5,0,.5);','s.albedo=mat.pigment*noise;','// s.albedo=mat.pigment;'])
    assert.deepEqual(graph.material({...m,surface}).color.data,[1,1,1]);
});
function lightProbe(values,nodes=[],shadows){
  const lights=[];
  const atmosphere={rayleighScale:1,mieScale:1,sunDir:[1,1,0],...values};
  const writer={nodes,record(light){lights.push(light);},warn(){}};
  const graph=compatibleWorld(T,{atmosphere,shadows},writer);
  graph.material(material());graph.finish();
  return lights;
}
test('relative atmospheric attenuation responds to elevation and preserves explicit source lighting',()=>{
  const [low,twilight]=lightProbe({sunDir:[1,.1,0]});
  const [high,noon]=lightProbe({sunDir:[0,100,0]});
  assert.ok(low.color.data[0]>low.color.data[2]);
  assert.ok(high.color.data[2]>low.color.data[2]);
  assert.ok(twilight.intensity<noon.intensity);
  const [night,fill]=lightProbe({sunDir:[1,-.5,0]});
  assert.equal(night.intensity,0);assert.equal(fill.intensity,0);
  const [sun,ambient]=lightProbe({sunColor:[1,.3,.1],sunIntensity:2,ambientIntensity:0,ambientColor:[.1,.2,.2]});
  assert.deepEqual(sun.color.data,[1,.3,.1]);assert.equal(sun.intensity,2);assert.equal(ambient.intensity,0);
  assert.deepEqual(lightProbe({},[{kind:'light'}]),[]);
});
test('valid cascade data selects Unity shadows without exporting an artificial single-light projection',()=>{
  const shapes=[{geometry:'one',castShadow:true},{geometry:'two',receiveShadow:true}];
  const settings={splits:[4,30,90]};
  const [light]=lightProbe({},shapes,settings);
  assert.ok(light.castShadow);assert.equal(light.shadow,null);
  for(const invalid of [{splits:[2,1]},{splits:[1,Infinity]},{...settings,enabled:false}])
    assert.ok(!lightProbe({},shapes,invalid)[0].castShadow);
  assert.ok(!lightProbe({},shapes.slice(1),settings)[0].castShadow);
});
test('irradiance and transmittance readback preserve the relative sky and directional power',()=>{
  const atmosphere={rayleighScale:1,mieScale:1,sunDir:[0,1,0],sunIlluminance:[7,6,5],sunTransmittance:[.9,.8,.7],
    skyIrradiance:[.3,.4,.5],groundAlbedo:[.03,.05,.06]};
  for(const hdr of [false,true]){
    const lights=[],writer={compatHDR:hdr,nodes:[],record:l=>lights.push(l),warn(){}};
    const graph=compatibleWorld(T,{atmosphere},writer);
    graph.material(material());graph.finish();
    const [sun,fill]=lights;
    assert.ok(graph.stats.measuredLights);
    near(sun.intensity,hdr?7:Math.PI);
    near(sun.color.data[1],.8*6/7);
    near(fill.intensity*fill.color.data[2]/Math.PI,.5*(hdr?1:Math.PI/7));
  }
});
test('texture slots follow channel use and UV scales with arbitrary identifiers',()=>{
  const image=()=>({texture:{isTexture:true}});
  const bindings={q:image(),b:image(),k:image(),x:image()};
  const surface='let st=in.uv*vec2f(.25,3.)+offset; let c=textureSample(q,linearRepeat,st); s.albedo=c.rgb;'+
    'let r=textureSample(b,pointClamp,in.uv); s.metalness*=r.b; s.roughness=r.g;'+
    'let n=textureSample(k,linearRepeat,in.uv).xyz * 2.0 - 1.0; s.normal=transform(n);';
  const slots=surfaceBindings({surface,bindings});
  assert.deepEqual(slots.map(s=>s.key).sort(),['map','metalnessMap','normalMap','roughnessMap']);
  assert.deepEqual(slots.find(s=>s.key==='map').scale,[.25,3]);
  const conflict=surface+'let d=textureSample(x,linearRepeat,in.uv); s.albedo*=d.rgb;';
  assert.ok(!surfaceBindings({surface:conflict,bindings}).some(s=>s.key==='map'));
  bindings.q.texture.isRenderTargetTexture=true;
  assert.ok(!surfaceBindings({surface,bindings}).some(s=>s.key==='map'));
});
test('albedo palette inference ignores unrelated numerical vectors and uncalled helper modules',()=>{
  const surface='let x=makeAlbedo(in); let y=mix(vec3f(.9,.8,.3),vec3f(.2,.8,.6),seed); s.albedo=x;';
  const modules=[{code:'fn makeAlbedo(p:P) -> vec3f {var c=mix(vec3f(.1,.2,.3),vec3f(.2,.4,.6),t);return c;}'+
    'fn unusedColor(p:P) -> vec3f {return mix(vec3f(1.,1.,1.),vec3f(.9,.9,.9),p.x); }'}];
  const rgb=surfacePalette({surface,modules});
  near(rgb[0],.15);near(rgb[1],.3);near(rgb[2],.45);
  assert.equal(surfacePalette({surface}),undefined);
});
test('GPU 2D recovery reads an image once and releases only temporary buffers',async t=>{
  const globalNames=['GPUBufferUsage','GPUMapMode'];
  const originals=globalNames.map(n=>Object.getOwnPropertyDescriptor(globalThis,n));
  t.after(()=>globalNames.forEach((key,i)=>{if(originals[i])Object.defineProperty(globalThis,key,originals[i]);else delete globalThis[key];}));
  globalThis.GPUBufferUsage={STORAGE:128,COPY_SRC:4,COPY_DST:8,MAP_READ:1};
  globalThis.GPUMapMode={READ:1};
  let reads=0,destroyed=0;
  const pass={setPipeline(){},setBindGroup(){},dispatchWorkgroups(){},end(){}};
  const device={pushErrorScope(){},popErrorScope(){},createShaderModule:({code})=>({code}),
    createComputePipeline:()=>({getBindGroupLayout(){}}),createBindGroup(){},
    createBuffer:({size})=>({mapAsync(){reads++;},getMappedRange(){return new ArrayBuffer(size);},unmap(){},destroy(){destroyed++;}}),
    createCommandEncoder:()=>({beginComputePass:()=>pass,copyBufferToBuffer(){},finish(){}}),queue:{submit(){}}};
  const texture={isTexture:true,gpu:{dimension:'2d',usage:4,format:'rgba8unorm',width:8,height:4,depthOrArrayLayers:1,sampleCount:1,mipLevelCount:1,createView(){}}};
  const first={surface:'s.albedo=textureSample(binding,linearRepeat,in.uv).rgb;',bindings:{binding:{texture}}};
  const second={...first};
  const scene={traverse:fn=>fn({material:[first,second],geometry:{attributes:{uv:{}}}})};
  const prepared=new WeakMap(),stats={gpuTextures:0};
  const constructors={Texture:class{constructor(image){this.image=image;}}};
  await prepareCompatibleTextures(constructors,scene,device,()=>true,prepared,stats,{warn:assert.fail});
  assert.equal(stats.gpuTextures,1);assert.equal(reads,1);assert.equal(destroyed,2);
  assert.equal(prepared.get(first).map.image,prepared.get(second).map.image);
  assert.equal(prepared.get(first).map.wrapS,1000);
  assert.equal(prepared.get(first).map.colorSpace,'srgb');
  assert.equal(prepared.get(first).map.flipY,false);
});
