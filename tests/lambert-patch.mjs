// node tests/lambert-patch.mjs
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {lambertPatch} from '../src/capture/native-lambert-patch.mjs';
import {buildInstanceProgram} from '../src/capture/native-instance-programs.mjs';

const project='#include <project_vertex>';
const outgoing='vec3 outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + totalEmissiveRadiance;';
export function fixture(){
  const lib={vertexShader:'void main(){\n vec3 transformed=position;\n '+project+'\n}',
    fragmentShader:'void main(){\n '+outgoing+'\n #include <opaque_fragment>\n}',uniforms:{}};
  const material={isMeshLambertMaterial:true,vertexColors:true,side:2,defines:{OSCILLATE:1},
    color:{toArray:()=>[.2,.4,.8]},emissive:{toArray:()=>[.1,.2,.3]},emissiveIntensity:2,
    clone(){return {...this};},
    onBeforeCompile(s){
      s.uniforms.elapsedTime={value:1};
      s.vertexShader='uniform float elapsedTime; varying float vBand;\n'+s.vertexShader.replace(project,
        'vBand=sin(position.x);\n#ifdef OSCILLATE\ntransformed.y+=vBand*cos(elapsedTime);\n#endif\n'+project);
      s.fragmentShader='varying float vBand;\n'+s.fragmentShader.replace(outgoing,
        'vec3 outgoingLight=reflectedLight.directDiffuse+totalEmissiveRadiance*vBand;');
    }};
  const a={count:3,itemSize:3};
  const geometry={attributes:{position:a,normal:a,color:a}};
  const obj={isMesh:true,geometry,material,receiveShadow:true};
  const writer={T:{ShaderLib:{lambert:lib}},options:{context:{}},
    objects:new Map([[{isDirectionalLight:true},'sun']]),
    bakedVertexColors:new WeakMap([[material,new WeakMap([[geometry,new Float32Array(9)]])]])};
  return {writer,obj};
}

test('rebuild motion and direct lighting without mutating the source material',()=>{
  const {writer,obj}=fixture(),before=JSON.stringify(obj.material);
  const m=lambertPatch(writer,obj);
  assert.ok(m?.isShaderMaterial);
  assert.equal(before,JSON.stringify(obj.material));
  assert.deepEqual(m.uniforms.tuLambertEmission.value,[.2,.4,.6]);
  assert.match(m.fragmentShader,/gl_FrontFacing/);
  assert.match(m.fragmentShader,/tuBlock\.tuAttenuation/);
  const stages={};
  const compiler={compileGLSL(source,stage){stages[stage]=source;return new Uint32Array(1);}};
  const spec={customInstances:1,position:{count:9},index:{count:3}};
  const compiled=buildInstanceProgram(compiler,writer,{...obj,material:m,litPatch:true},spec,{},null,false);
  assert.ok(compiled.animated&&compiled.composite);
  assert.deepEqual(compiled.timeLabels,['elapsedTime']);
  assert.match(stages.vertex,/#define OSCILLATE 1/);
  assert.match(stages.vertex,/out float vBand/);
  assert.match(stages.fragment,/in float vBand/);
  assert.match(stages.fragment,/vec4 tuSunVector; vec4 tuSunColor; float tuAttenuation;/);
  assert.doesNotMatch(stages.fragment,/#define normal /);
});

test('keep the baked fallback for unknown edits, unbound inputs or ambiguous lighting',()=>{
  for(const alter of [
    (w,o)=>{w.objects.set({isDirectionalLight:true},'two');},
    (w,o)=>{o.geometry.attributes.uv={count:3};},
    (w,o)=>{o.material.transparent=true;},
    (w,o)=>{w.bakedVertexColors.delete(o.material);},
    (w,o)=>{o.material.onBeforeCompile=s=>{throw Error('unsupported hook');};},
    (w,o)=>{const hook=o.material.onBeforeCompile;o.material.onBeforeCompile=s=>{hook(s);s.fragmentShader+='extra';};},
    (w,o)=>{const hook=o.material.onBeforeCompile;o.material.onBeforeCompile=s=>{hook(s);delete s.uniforms.elapsedTime;};},
    (w,o)=>{const hook=o.material.onBeforeCompile;o.material.onBeforeCompile=s=>{hook(s);
      s.fragmentShader=s.fragmentShader.replace('directDiffuse','indirectDiffuse');};}
  ]){
    const {writer,obj}=fixture();
    alter(writer,obj);
    assert.equal(lambertPatch(writer,obj),undefined);
  }
});
