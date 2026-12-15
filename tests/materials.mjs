// node tests/materials.mjs
// Exercise the real material exporter and its Unity template contract.
// These checks do not render a frame or require a browser.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {nativeMaterialExtras} from '../src/capture/native-render.mjs';

const identity=[1,0,0,0,1,0,0,0,1];
function texture(matrix=identity,settings={}){
  return {isTexture:true,matrix:{toArray:()=>matrix.slice()},...settings};
}
function capture(slots){
  const warnings=[];
  // Deliberately deduplicate every source image to the same asset.
  const writer={options:{},texture:()=> 'textures/t0.png',warn:message=>warnings.push(message)};
  const {nativeSurface}=nativeMaterialExtras({isMeshStandardMaterial:true,...slots},writer);
  return {surface:JSON.parse(JSON.stringify(nativeSurface)),warnings};
}

test('six UV transforms survive image deduplication and manifest serialization',()=>{
  const slots=['map','normalMap','roughnessMap','metalnessMap','emissiveMap','alphaMap'];
  const fields=['baseUV','normalUV','roughUV','metalUV','glowUV','alphaUV'];
  const inputs=slots.map((_,k)=>texture([0,k+1,0,-1-k,0,0,k/8,-k/8,1],{
    channel:k%2,flipY:k%2===0,wrapS:1000+k%3,wrapT:1002-k%3
  }));
  const {surface,warnings}=capture(Object.fromEntries(slots.map((name,k)=>[name,inputs[k]])));
  assert.deepEqual(warnings,[]);
  for(const path of ['normal','roughMap','metalMap','glowMap','alphaMap'])
    assert.equal(surface[path],'textures/t0.png');
  for(const [k,field] of fields.entries()){
    const t=inputs[k];
    assert.deepEqual(surface[field],{matrix:t.matrix.toArray().map(n=>n||0),channel:t.channel,
      flip:!t.flipY,wrapS:t.wrapS,wrapT:t.wrapT});
  }
});

test('respect automatic and authored matrices and report unsupported channels',()=>{
  const updated=[2,0,0,0,3,0,.2,.7,1];
  const {surface,warnings}=capture({
    map:texture(identity,{matrixAutoUpdate:true,updateMatrix(){this.matrix=texture(updated).matrix;}}),
    normalMap:texture(identity,{matrixAutoUpdate:false,updateMatrix(){assert.fail('manual matrix changed');}}),
    metalnessMap:texture(identity,{channel:3}),
    emissiveMap:texture([NaN,...identity.slice(1)]),
    alphaMap:texture(identity,{isRenderTargetTexture:true})
  });
  assert.deepEqual(surface.baseUV.matrix,updated);
  assert.deepEqual(surface.normalUV.matrix,identity);
  assert.equal(surface.metalUV.channel,0);
  assert.equal(surface.glowUV,undefined);
  assert.equal(surface.alphaMap,undefined);
  assert.equal(warnings.length,2);
});

function template(file){
  return readFileSync(new URL('../src/capture-unity/'+file+'.txt',import.meta.url),'utf8');
}
test('UV bindings agree between editable materials, depth and both surface shaders',()=>{
  const binder=template('Editor/NativeSceneMaterials.cs');
  const shadow=template('NativeShadow.shader');
  assert.match(shadow,/_BaseU\.w>1\.5\?v\.uv1:v\.uv/);
  assert.match(shadow,/_OpacityU\.w>1\.5\?v\.uv1:v\.uv/);
  for(const file of ['NativeSurface.shader','NativeSrpSurface.shader']){
    const shader=template(file);
    for(const prefix of ['Base','Normal','Rough','Metal','Emission','Opacity']){
      assert.ok(binder.includes(',"_'+prefix+'",p.'));
      for(const row of ['U','V'])assert.ok(shader.includes('_'+prefix+row+'("'));
      if(prefix!=='Base'&&prefix!=='Opacity'){
        assert.ok(shader.includes('_'+prefix+'Map_ST'));
        assert.ok(shader.includes('_'+prefix+'Wrap.xy'));
      }
    }
    assert.match(shader,/sampler3D _EnvironmentProbe;/);
    assert.match(shader,/probeRadiance\(ray,/);
    assert.match(shader,/_HasEnvironmentProbe>\.5/);
  }
});
