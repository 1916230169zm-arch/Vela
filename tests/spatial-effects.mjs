import test from 'node:test';
import assert from 'node:assert/strict';
import {ambientControls,spatialControls} from '../src/capture/native-composite.mjs';

test('ambient shading requires active depth sampling, an occlusion term and bounded parameters',()=>{
  const scene={passes:[{radius:{value:.6},thickness:1,intensity:1.5,source:'let horizon = textureLoad(depth,coord,0);'}]};
  assert.deepEqual(ambientControls(scene),{radius:.6,thickness:1,strength:1.5});
  for(const x of [{enabled:false},{source:'// horizon\n textureLoad(depth,coord,0)'},{intensity:Infinity},{radius:-1},{thickness:0}]){
    assert.equal(ambientControls({passes:[{...scene.passes[0],...x}]}),undefined);
  }
  assert.equal(ambientControls({params:{aoStrength:{value:0}},aoPass:scene.passes[0]}),undefined);
});
test('display controls are consumed by an active expression, without reusing unrelated uniforms',()=>{
  const uniforms={uSharpen:.3,filmGrain:.04,uLevels:16,dither:.5};
  const src='uniform float uSharpen,filmGrain,uLevels,dither; vec3 c=texture(img,p).rgb; c+=(c-avg*.25)*uSharpen; c+=noise(gl_FragCoord.xy)*filmGrain; c+=bayer(p)*dither/uLevels; c=floor(c*uLevels+.5)/uLevels;';
  const read=fragmentShader=>spatialControls({uniforms,material:{fragmentShader}});
  assert.deepEqual(read(src),{sharpen:.3,grain:.04,levels:16,dither:.5});
  assert.equal(read('uniform float uSharpen,filmGrain,uLevels,dither; // '+src),undefined);
  assert.equal(read('float col=filmGrain+uSharpen;'),undefined);
});
