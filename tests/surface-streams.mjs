import test from 'node:test';
import assert from 'node:assert/strict';
import {chunkLightingPatch,proceduralLayout} from '../src/capture/native-lambert-patch.mjs';
import {buildInstanceProgram} from '../src/capture/native-instance-programs.mjs';
const lib={
  vertexShader:'void main(){\n#include <begin_vertex>\n#include <project_vertex>\n}',
  fragmentShader:'void main(){\n#include <normal_fragment_maps>\n#include <opaque_fragment>\n}'
};
function example(){
  const writer={T:{ShaderLib:{lambert:lib}},options:{context:{scene:{traverseVisible:fn=>fn({isDirectionalLight:true})}}}};
  const obj={isMesh:true,receiveShadow:true,geometry:{attributes:{position:{count:3},normal:{count:3}}},
    material:{opacity:1,clone(){return {...this}},isMeshLambertMaterial:true,emissiveIntensity:1,
      color:{toArray:()=>[1,1,1]},emissive:{toArray:()=>[0,0,0]},onBeforeCompile(shader){
        shader.vertexShader='flat varying vec3 tint;\n'+shader.vertexShader.replace('#include <begin_vertex>',
          '#include <begin_vertex>\ntransformed.x*=0.7; tint=position;');
        shader.fragmentShader='flat varying vec3 tint;\n'+shader.fragmentShader.replace('#include <opaque_fragment>',
          'gl_FragColor=vec4(outgoingLight*tint,1.);');
      }}};
  return {writer,obj};
}
test('custom Lambert vertex injection keeps authored position and handles flat interpolators',()=>{
  const {writer,obj}=example();
  const m=chunkLightingPatch(writer,obj);
  assert.match(m.vertexShader,/vec3 transformed=position;/);
  assert.match(m.fragmentShader,/tuAttenuation/);
  const stages=[];
  const compiler={compileGLSL(code){stages.push(code);return new Uint32Array([1,2]);}};
  buildInstanceProgram(compiler,writer,{material:m,litPatch:true,geometry:obj.geometry},
    {position:{count:9},index:{count:3},customInstances:1},{},()=>{},true);
  assert.match(stages[0],/flat out vec3 tint/);
  assert.match(stages[1],/flat in vec3 tint/);
});
test('custom projection requires both exact unchanged chunk boundaries',()=>{
  const {writer,obj}=example(),m=obj.material;
  const initial=m.onBeforeCompile;
  m.onBeforeCompile=s=>{initial(s);s.vertexShader=s.vertexShader.replace('#include <project_vertex>',
    'vec4 v=modelViewMatrix*vec4(transformed,1.0); v.xy+=uv; gl_Position=projectionMatrix*v;');};
  assert.match(chunkLightingPatch(writer,obj).vertexShader,/v.xy\+=uv/);
  const two=m.onBeforeCompile;
  m.onBeforeCompile=s=>{two(s);s.vertexShader+='\nvoid main(){}';};
  assert.equal(chunkLightingPatch(writer,obj),undefined);
  m.onBeforeCompile=initial; obj.isSkinnedMesh=true;
  assert.equal(chunkLightingPatch(writer,obj),undefined);
});
test('procedural streams require matching packed scalar counts, channels, and divisors',()=>{
  const make=(channel,itemSize)=>({channel,itemSize,meshPerAttribute:1,values:{count:100000*itemSize}});
  const a=make(1,3),b=make(2,1);
  assert.equal(proceduralLayout([a,b],100000,4),'31');
  for(const streams of [[b,a],[a,a],[a,{...b,meshPerAttribute:0}],[{...a,values:{count:5}}],[a,{...b,itemSize:0}]]){
    assert.equal(proceduralLayout(streams,100000,4),undefined);
  }
  assert.equal(proceduralLayout([a],9,4),undefined);
});