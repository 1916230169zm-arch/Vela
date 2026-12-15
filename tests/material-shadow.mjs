// node tests/material-shadow.mjs
// Exercise the real mesh sampler against deterministic GPU readbacks.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {bakeInstanceVertices} from '../src/capture/native-render.mjs';

const matrix={copy(){}};
class Disposable {dispose(){}}
const T={
  Scene:class {children=[];add(o){this.children.push(o);}},
  Color:class {},BufferGeometry:class extends Disposable {setAttribute(){}},
  BufferAttribute:class {},Points:class {matrix=matrix;layers={enableAll(){}};},
  WebGLRenderTarget:Disposable
};
function sample({receives=true,secondSun=false,invalid=false}={}){
  const original={isMeshLambertMaterial:true,vertexColors:true,clone:()=>new Disposable()};
  const attr={itemSize:3,count:3,array:new Float32Array(9)};
  const geometry={attributes:{position:attr,normal:attr,color:attr}};
  const mesh={isMesh:true,receiveShadow:receives,geometry,material:original};
  const entry={depthWrite:true,nativeSurface:{}};
  const sun={isLight:true,isDirectionalLight:true,castShadow:true,shadow:{map:{}},intensity:2,
    color:{r:1,g:1,b:1,toArray:()=>[1,1,1]},clone(){return {...this,matrix};}};
  const scene={traverseVisible(fn){
    fn(sun);fn({...sun,isDirectionalLight:false,isAmbientLight:true,castShadow:false,intensity:1});
    if(secondSun)fn({...sun,castShadow:false});
  }};
  let probe;
  const powers=[];
  const renderer={
    capabilities:{isWebGL2:true,maxTextureSize:128},extensions:{has:()=>true},
    getRenderTarget(){},getClearColor(){},getClearAlpha(){},getScissorTest(){},
    setRenderTarget(){},setScissorTest(){},setClearColor(){},clear(){},
    shadowMap:{autoUpdate:true,needsUpdate:true},
    render(world){probe=world.children[0];powers.push(probe.intensity);},
    readRenderTargetPixels(_t,_x,_y,_w,_h,pixels){
      // The back-facing vertex sees only fill in both captures.
      pixels.set([.125,.25,.5,1, .25+probe.intensity/2,.5+probe.intensity/4,.125,1, .5,.25,.125,1]);
      if(invalid&&!probe.intensity)pixels[0]=NaN;
    }
  };
  const writer={T,bakedVertexColors:new WeakMap(),warn(){},
    options:{context:{renderer,scene,camera:{},customMaterials:new Set([original])}}};
  assert.equal(bakeInstanceVertices(original,mesh,writer,entry),true);
  assert.equal(sun.intensity,2);
  assert.equal(probe.intensity,2);
  assert.notEqual(probe,sun);
  assert.deepEqual(renderer.shadowMap,{autoUpdate:true,needsUpdate:true});
  return {entry,powers,full:writer.bakedVertexColors.get(original).get(geometry),
    shadow:writer.bakedShadowColors?.get(original)?.get(geometry)};
}

test('capture independent RGB endpoints without darkening fill or clipping HDR',()=>{
  const {entry,powers,full,shadow}=sample();
  assert.deepEqual(powers,[2,0]);
  assert.equal(entry.nativeSurface.shadowResponse,true);
  assert.deepEqual([...shadow],[.125,.25,.5,.25,.5,.125,.5,.25,.125]);
  assert.deepEqual([...full],[.125,.25,.5,1.25,1,.125,.5,.25,.125]);
});
test('invalid second response preserves full-light colors and fallback',()=>{
  const {entry,powers,full,shadow}=sample({invalid:true});
  assert.deepEqual(powers,[2,0]);
  assert.equal(shadow,undefined);
  assert.equal(entry.nativeSurface.shadowResponse,undefined);
  assert.equal(entry.shadowFraction,2/3);
  assert.equal(full[3],1.25);
});
test('skip additional sampling on ambiguous rigs or non-receivers',()=>{
  for(const settings of [{receives:false},{secondSun:true}]){
    const {powers,shadow}=sample(settings);
    assert.deepEqual(powers,[2]);
    assert.equal(shadow,undefined);
  }
});
