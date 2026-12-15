import test from 'node:test';
import assert from 'node:assert/strict';
import {linkedColorKeys} from '../src/capture/native-composite.mjs';

function linked(){
  const root={output:{}};
  const target={},halo={};
  const primary={inputs:[{texture:root.output}],output:target,material:{}};
  const overlay={inputs:[{texture:halo}],output:target,material:{blending:2,transparent:true}};
  const pass={colorKey:'baseImage',material:{fragmentShader:
    'vec4 a = texture2D(baseImage,uv); vec4 r = texture(mip,uv); vec3 y=mix(a.rgb,r.rgb,max(a.a,r.a));'},
    inputs:[{key:'baseImage',texture:root.output},{key:'mip',texture:target},{key:'b',texture:halo}],passes:[primary,overlay]};
  return {root,pass,overlay,primary};
}
test('resolve an alpha mixed colour sibling with additive writes on top',()=>{
  const {root,pass,overlay}=linked();
  assert.deepEqual([...linkedColorKeys(root,pass)],['baseImage','mip']);
  overlay.material.transparent=false;
  assert.deepEqual([...linkedColorKeys(root,pass)],['baseImage']);
});
test('unrelated texture sources, overwritten images and additive-only channels are not the colour input',()=>{
  const {root,pass,primary}=linked();
  primary.inputs[0].texture={};
  assert.deepEqual([...linkedColorKeys(root,pass)],['baseImage']);
  primary.inputs[0].texture=root.output;
  pass.material.fragmentShader=pass.material.fragmentShader.replace('mix(a.rgb,r.rgb,max(a.a,r.a))','a.rgb+r.rgb');
  assert.deepEqual([...linkedColorKeys(root,pass)],['baseImage']);
});