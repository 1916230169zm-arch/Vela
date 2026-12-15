import test from 'node:test';
import assert from 'node:assert/strict';
import {detailLayer,applyDetail} from '../src/capture/native-compatible-detail.mjs';
import {surfaceBindings,unpackNormal} from '../src/capture/native-compatible-colors.mjs';
import {cloudLayer} from '../src/capture/native-gpu-environment.mjs';

test('reconstruct a bounded scalar terrain tint from a tiled packed channel without mutating source texels',()=>{
  const data=new Uint8Array(16);data[5]=255;
  const texture={isTexture:true,dimension:'2d',format:'rgba8unorm',image:{data,width:2,height:2}};
  const m={
    modules:[{bindings:{pack:{texture}}},{code:'fn lookup(st:vec2f)->vec4f{return textureSample(pack,linearRepeat,st);}'}],
    surface:'let point=q.worldPosition; let plane=point.xz; let p=lookup(plane/4.0); let v=min(p.g,0.8);'+
      ' loam=loam*((v-0.4)*0.4+1.0); result.color=mix(other,loam,weight);'
  };
  const layer=detailLayer(m);
  assert.equal(layer.period,4);assert.equal(layer.channel,1);assert.ok(Math.abs(layer.peak-1.16)<1e-6);
  class Texture{constructor(image){this.image=image;}}
  class BufferAttribute{constructor(array,itemSize){Object.assign(this,{array,itemSize,count:array.length/itemSize});}}
  const mesh={attributes:{position:new BufferAttribute(new Float32Array([-3,0,10]),3),
    color:new BufferAttribute(new Float32Array([.5,.4,.2]),3)},setAttribute(k,v){this.attributes[k]=v;}};
  const map=applyDetail({Texture,BufferAttribute},mesh,layer);
  assert.deepEqual([...mesh.attributes.uv.array],[-.75,2.5]);
  assert.ok(Math.abs(mesh.attributes.color.array[0]-.58)<1e-6);
  assert.ok(map.image.data[0]<map.image.data[4]);
  assert.equal(map.image.data[4],255);
  assert.equal(data[4],0);
  assert.equal(detailLayer({...m,surface:m.surface.replace('point.xz','point.xy')}),undefined);
  assert.equal(detailLayer({...m,surface:m.surface.replace('loam,weight','other,weight')}),undefined);
  assert.equal(applyDetail({Texture,BufferAttribute},mesh,layer),undefined);
});

test('packed slope decoding needs a matching WGSL decoder and UV provenance',()=>{
  const m={
    modules:[{code:'fn convert(v:vec4f)->vec2f{let x=v.rg*2-1;return x/sqrt(max(1-dot(x,x),0.03));}'}],
    bindings:{base:{texture:{isTexture:true}},extra:{texture:{isTexture:true}}},
    surface:'let t=q.uv; let c=textureSample(base,s,t); let bump=textureSample(extra,s,t);'+
      ' dst.albedo=c.rgb;dst.normal=apply(convert(bump));'
  };
  assert.equal(surfaceBindings(m).find(s=>s.key==='normalMap').xyNormal,true);
  assert.equal(surfaceBindings({...m,modules:[]}).length,1);
  assert.equal(surfaceBindings({...m,surface:m.surface.replace('extra,s,t','extra,s,z')}).length,1);
  const encoded={width:2,height:1,data:Uint8Array.of(128,127,0,37,255,255,100,0)};
  assert.deepEqual([...unpackNormal(encoded).data],[128,127,255,255,255,255,128,255]);
  assert.equal(encoded.data[3],37);
});

test('cloud drift requires matching transmittance projection and corroborated frame displacement',()=>{
  const panorama={gpu:{}};
  const clouds={panorama,settingsBlock:{fields:{shell:{value:[400,200,1,.6]},wind:[.6,.8]}},
    frameBlock:{fields:{clock:[50,1,.02],wind:[3,4],windDelta:[.06,.08]}},
    panoKernel:{bindings:{specs:{outTex:{storageTexture:panorama}}},
      source:'let h=point.y*point.y*1.770796-0.20;let angle=point.x*6.2831853;'+
        'let ray=vec3f(cos(h)*cos(angle),sin(h),cos(h)*sin(angle));textureStore(outTex,px,vec4f(o.rgb,1-o.alpha));'}};
  assert.deepEqual(cloudLayer(clouds).flow,[.006,-.008]);
  assert.equal(cloudLayer({...clouds,panorama:{gpu:{}}}),undefined);
  clouds.frameBlock.fields.wind=[-3,4];
  assert.equal(cloudLayer(clouds),undefined);
  clouds.frameBlock.fields.wind=[3,4];
  clouds.panoKernel.source=clouds.panoKernel.source.replace('1-o.alpha','o.alpha');
  assert.equal(cloudLayer(clouds),undefined);
});
