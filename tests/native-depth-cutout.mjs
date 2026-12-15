import {test} from 'node:test';
import assert from 'node:assert/strict';
import {depthBoundary} from '../src/capture/native-lambert-patch.mjs';

const vs='void main() {\n#include <begin_vertex>\n#include <project_vertex>\n}';
const fs='void main() {\n  gl_FragColor=vec4(1.);\n}';
const writer={T:{ShaderLib:{depth:{vertexShader:vs,fragmentShader:fs}}},options:{context:{}}};
const v={body:'vec3 transformed=position;'},base='float gap=length(point);';
const obj={castShadow:true,geometry:{isInstancedBufferGeometry:true},customDepthMaterial:{
  isMeshDepthMaterial:true,clone:()=>({}),onBeforeCompile(s){
    s.vertexShader=s.vertexShader.replace('#include <begin_vertex>',v.body);
    s.fragmentShader=s.fragmentShader.replace('void main() {','void main() {'+base+' if(gap > 0.72) discard;');
  }
}};
const f={body:base+' float edge=fwidth(gap);'};
test('custom shadow cutout retains its own source threshold',()=>{
  assert.equal(depthBoundary(writer,obj,v,f),'gap>0.72');
});
test('different field, projection, unsupported alpha and missing caster use fallback',()=>{
  assert.equal(depthBoundary(writer,obj,v,{body:f.body.replace('length','dot')}),undefined);
  assert.equal(depthBoundary(writer,obj,{...v,projection:'gl_Position=x;'},f),undefined);
  assert.equal(depthBoundary(writer,{...obj,customDepthMaterial:{...obj.customDepthMaterial,alphaTest:.1}},v,f),undefined);
  assert.equal(depthBoundary(writer,{...obj,castShadow:false},v,f),undefined);
});
