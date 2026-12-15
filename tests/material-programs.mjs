// node --test tests/material-programs.mjs
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {nativeMaterialExtras} from '../src/capture/native-render.mjs';
import {buildInstanceProgram,materialPrograms} from '../src/capture/native-instance-programs.mjs';
import {cycleReflection} from '../src/capture/native-light-cycle.mjs';

test('a reflection-like name cannot promote depth, cube or ambiguous attachments',()=>{
  const data={isRenderTargetTexture:true,image:{width:32}};
  const uniforms={mirror:{value:data},transform:{value:{isMatrix4:true,determinant:()=>1}}};
  const writer={options:{context:{camera:{},compiledUniforms:{get:()=>uniforms}}}};
  const obj={isMesh:true,material:{isMeshStandardMaterial:true}};
  for(const flag of ['isDepthTexture','isCubeTexture']){
    uniforms.mirror.value={...data,[flag]:true};
    assert.equal(cycleReflection(writer,obj),undefined);
  }
  uniforms.mirror.value=data;
  uniforms.other={value:{...data}};
  assert.equal(cycleReflection(writer,obj),undefined);
});

function harness(){
  const saved=[],stages={},binds=[],reads=[];
  const gl={
    READ_FRAMEBUFFER:1,READ_FRAMEBUFFER_BINDING:2,FRAMEBUFFER_COMPLETE:3,NO_ERROR:0,TEXTURE_CUBE_MAP_POSITIVE_X:10,
    getParameter:()=> 'previous',createFramebuffer:()=> 'temporary',deleteFramebuffer(){},
    bindFramebuffer(_,value){binds.push(value);},
    framebufferTexture2D(_target,_attach,face){reads.push(face);},
    checkFramebufferStatus:()=>3,getError:()=>0,
    readPixels(x,y,width,height,layout,type,out){for(let i=0;i<out.length;i++)out[i]=i+1;}
  };
  const renderer={properties:{get:()=>({__webglTexture:{}})},getContext:()=>gl,domElement:{width:640,height:360}};
  const writer={
    options:{context:{renderer}},T:{FloatType:1015,HalfFloatType:1016,UnsignedByteType:1009,RedFormat:1028},
    objects:new Map(),warn(){},texture:t=>t?.path,
    bin:{array(data){saved.push(data.slice());return {offset:saved.length-1,count:data.length};}}
  };
  const calls=[];
  const compiler={compileGLSL(code,stage){calls.push(stage);stages[stage]=code;return new Uint32Array(2);}};
  function run(uniforms,fragmentShader,defines={},cache){
    const m={uniforms,defines,isShaderMaterial:true,vertexShader:'void main(){gl_Position=vec4(position,1.);}',fragmentShader,depthWrite:true};
    const obj={isMesh:true,material:m,geometry:{attributes:{}}};
    const geom={position:{count:9},index:{count:3},customInstances:1};
    return buildInstanceProgram(compiler,writer,obj,geom,{},null,true,null,cache);
  }
  return {run,writer,stages,saved,binds,reads,gl,calls};
}

test('equivalent shaders share a path while node-specific inputs stay independent',()=>{
  const programs=[],registry=materialPrograms(programs);
  const shader={vertex:'A',fragment:'B',depthWrite:true,side:1};
  const input=(v,file)=>[{label:'value',property:'_U0',size:1,value:[v]},
                        {label:'image',property:'_Tex1',size:0,dimension:'2D',texture:file}];
  const a=input(1,'a.png'),b=input(2,'b.png');
  const path=registry.register('n1',shader,a);
  assert.equal(registry.register('n2',{...shader},b),path);
  assert.equal(programs.length,1);
  assert.equal(programs[0].uniforms[0].value,undefined);
  assert.equal(programs[0].uniforms[1].texture,undefined);
  assert.deepEqual([a[0].value,b[0].value,a[1].texture,b[1].texture],[[1],[2],'a.png','b.png']);
  for(const delta of [{vertex:'C'},{fragment:'D'},{depthWrite:false},{side:0},{litPatch:true},{renderOrder:1}])
    assert.notEqual(registry.register('n'+(1+programs.length),{...shader,...delta},b),path);
  for(const delta of [{dimension:'Cube'},{shadowSlot:1},{depth:true},{buffer:'scene'},{label:'other'},{property:'_Tex2'}])
    assert.notEqual(registry.register('n'+(1+programs.length),shader,[b[0],{...b[1],...delta}]),path);
});

test('identical GLSL stages compile once per capture, changed fragments recompile',()=>{
  const {run,calls}=harness(),{stages}=materialPrograms([]);
  const source='uniform float alpha;void main(){gl_FragColor=vec4(alpha);}';
  run({alpha:{value:1}},source,{},stages);
  run({alpha:{value:.25}},source,{},stages);
  run({alpha:{value:.25}},source.replace('vec4(alpha)','vec4(1.-alpha)'),{},stages);
  assert.deepEqual(calls,['vertex','fragment','fragment']);
  run({alpha:{value:.25}},source,{},materialPrograms([]).stages);
  assert.deepEqual(calls.slice(3),['vertex','fragment']);
});

test('volume samples retain layer order and integer words, sharing one captured buffer',()=>{
  const {run,stages,saved}=harness();
  const data=new Uint16Array(32);
  for(let i=0;i<data.length;i++)data[i]=0x3800+i;
  const value={isTexture:true,isData3DTexture:true,image:{width:2,height:2,depth:2,data},wrapR:1002,flipY:true,type:1016};
  const source='uniform sampler3D tableField;void main(){gl_FragColor=texture(tableField,vec3(.5));}';
  const {uniforms:[u]}=run({tableField:{value}},source);
  run({tableField:{value}},source);
  assert.equal(saved.length,1);
  assert.deepEqual([u.dimension,u.width,u.height,u.layers,u.format,u.wrapR],['3D',2,2,2,'rgba16f',1002]);
  const words=new Uint16Array(saved[0].buffer);
  assert.deepEqual([words[0],words[8],words[16],words[24]],[data[8],data[0],data[24],data[16]]);
  assert.match(stages.fragment,/uniform sampler3D tuTex0/);
});

test('ordinary color attachments are sampled as textures, never inferred as camera depth',()=>{
  const {run,binds,saved}=harness();
  const value={isTexture:true,isRenderTargetTexture:true,image:{width:2,height:2},format:1028,type:1015};
  const source='uniform sampler2D field;void main(){gl_FragColor=textureLod(field,vec2(.5),0.);}';
  const {uniforms:[u],needsDepth}=run({field:{value}},source);
  run({field:{value}},source);
  assert.deepEqual([u.format,needsDepth,saved.length],['r32f',false,1]);
  assert.deepEqual([...new Float32Array(saved[0].buffer)],[1,5,9,13]);
  assert.deepEqual(binds,['temporary','previous']);
});

test('cube faces preserve API order and clean up even if readback fails',()=>{
  const {run,reads,binds,gl}=harness();
  const value={isTexture:true,isCubeTexture:true,image:Array.from({length:6},()=>({width:2,height:2})),type:1009};
  const source='uniform samplerCube faces;void main(){gl_FragColor=textureCube(faces,vec3(0.,1.,0.));}';
  const {uniforms:[u]}=run({faces:{value}},source);
  assert.equal(u.dimension,'Cube');
  assert.deepEqual(reads,[10,11,12,13,14,15]);
  gl.getError=()=>1;
  assert.throws(()=>run({faces:{value:{...value}}},source),/读取颜色附件失败/);
  assert.deepEqual(binds,['temporary','previous','temporary','previous']);
});

test('fallback albedo uses actual fragment sampling and color space',()=>{
  const {writer}=harness();
  const surface=(key,other)=>nativeMaterialExtras({
    isShaderMaterial:true,fragmentShader:'void main(){gl_FragColor=texture('+key+',sampleUV)*texture(dataField,sampleUV);}',
    uniforms:{[key]:{value:{isTexture:true,colorSpace:'srgb',path:'albedo.png'}},dataField:{value:other}}
  },writer).nativeSurface;
  assert.equal(surface('paintLayer',{isTexture:true,path:'rough.png'}).albedo,'albedo.png');
  assert.equal(surface('arbitrary42',{isTexture:true,isRenderTargetTexture:true}).albedo,'albedo.png');
});

test('uniform values determine whether screen size is live',()=>{
  const {run,stages}=harness();
  const source='uniform vec2 resolution,dimensions;void main(){gl_FragColor=vec4(resolution,dimensions);}';
  const {uniforms}=run({resolution:{value:{isVector2:true,x:40,y:40}},dimensions:{value:{isVector2:true,x:640,y:360}}},source);
  assert.equal(uniforms[0].label,'resolution');
  assert.match(stages.fragment,/#define dimensions tuBlock.tuScreen.xy/);
});

function roughFixture(){
  const vertexShader='#include <common>\nvoid main(){\n#include <begin_vertex>\n gl_Position=vec4(transformed,1.);\n}';
  const fragmentShader='#include <common>\nvoid main(){\n#include <map_fragment>\n gl_FragColor=diffuseColor;\n}';
  const lib={vertexShader,fragmentShader,uniforms:{}};
  const albedo={path:'base.png',isTexture:true,matrix:{toArray:()=>[3,0,0,0,7,0,0,0,1]}};
  const mat={isMeshStandardMaterial:true,map:albedo,side:0,opacity:1,roughness:.82,metalness:0,
    color:{toArray:()=>[.93,.9,.7]},emissive:{toArray:()=>[0,0,0]},emissiveIntensity:1,
    clone(){return {...this};},onBeforeCompile(s){
      s.vertexShader=s.vertexShader.replace('#include <common>','#include <common>\nattribute vec2 stripe; varying vec2 vStripe;')
        .replace('#include <begin_vertex>','#include <begin_vertex>\nvStripe=stripe;');
      s.fragmentShader=s.fragmentShader.replace('#include <common>','#include <common>\nvarying vec2 vStripe; uniform sampler2D ink;')
        .replace('#include <map_fragment>','#include <map_fragment>\ndiffuseColor.rgb*=texture2D(ink,vStripe).rgb+fwidth(vStripe.x);');
      s.uniforms.ink={value:{...albedo,path:'ink.png'}};
    }};
  const lights=[{isLight:true,isDirectionalLight:true,intensity:1,castShadow:true},
    {isLight:true,isAmbientLight:true,matrixWorld:{elements:[0,0,0]},intensity:.25,color:{toArray:()=>[1,1,1]}}];
  const a={count:3,itemSize:3};
  const obj={material:mat,receiveShadow:true,isMesh:true,geometry:{attributes:{position:a,normal:a,uv:{count:3,itemSize:2},stripe:{count:3,itemSize:2}}}};
  const writer={T:{ShaderLib:{standard:lib}},options:{context:{scene:{traverseVisible:f=>lights.forEach(f)}}},
    objects:new Map(),bin:{array:v=>v},texture:t=>t.path};
  return {writer,obj,lights};
}
test('preserve a retained albedo injection, texture matrix, custom attributes and live shadow',async()=>{
  const {standardMapPatch}=await import('../src/capture/native-lambert-patch.mjs');
  const {writer,obj}=roughFixture(),material=standardMapPatch(writer,obj);
  assert(material);assert.deepEqual(material.uniforms.tuMapMatrix.value,[3,0,0,0,7,0,0,0,1]);
  const stages={};
  const compiled=buildInstanceProgram({compileGLSL(source,stage){stages[stage]=source;return new Uint32Array(1);}},
    writer,{...obj,material,litPatch:true},{customInstances:1,position:{count:9},index:{count:3}},{},()=>[0,1],false);
  assert(compiled.composite);
  assert.deepEqual(compiled.streams.map(s=>s.name),['stripe']);
  assert.deepEqual(compiled.uniforms.map(t=>t.texture).filter(Boolean).sort(),['base.png','ink.png']);
  assert.match(stages.fragment,/tuBlock\.tuAttenuation/);
  assert.match(stages.fragment,/fwidth\(vStripe\.x\)/);
  assert.match(stages.vertex,/tuLighting=tuFill/);
  for(const edit of [o=>o.material.normalMap={},o=>o.material.metalness=.8,o=>o.material.transparent=true,
    o=>o.material.onBeforeCompile=s=>s.fragmentShader+='extra']){
    const x=roughFixture();edit(x.obj);assert.equal(standardMapPatch(x.writer,x.obj),undefined);
  }
});

test('a procedural color injection has no dependency on a base texture or UV',async()=>{
  const {standardMapPatch}=await import('../src/capture/native-lambert-patch.mjs');
  const {writer,obj}=roughFixture();
  writer.T.ShaderLib.standard.fragmentShader=writer.T.ShaderLib.standard.fragmentShader.replace('map_fragment','color_fragment');
  delete obj.geometry.attributes.uv;
  delete obj.material.map;
  obj.material.flatShading=true;
  obj.material.vertexColors=true;
  obj.geometry.attributes.color={count:3,itemSize:3};
  obj.material.onBeforeCompile=s=>{
    s.vertexShader=s.vertexShader.replace('<common>','<common>\nvarying vec3 pos;').replace('<begin_vertex>','<begin_vertex>\npos=(modelMatrix*vec4(transformed,1.)).xyz;');
    s.fragmentShader=s.fragmentShader.replace('<common>','<common>\nvarying vec3 pos;').replace('<color_fragment>','<color_fragment>\ndiffuseColor.rgb*=.5+.5*sin(floor(pos));');
  };
  const shader=standardMapPatch(writer,obj);
  assert.ok(shader.fragmentShader.includes('floor(pos)'));
  assert.ok(!shader.fragmentShader.includes('tuAlbedo'));
  assert.ok(shader.fragmentShader.indexOf('rgb*=tuPaint')<shader.fragmentShader.indexOf('floor(pos)'));
  assert.match(shader.fragmentShader,/dot\(face,v\).*?\s+vec3 tuN=n;\s+vec3 tuFill=/);
  assert.ok(!shader.vertexShader.includes('tuFill'));
  const compiled=buildInstanceProgram({compileGLSL(){return new Uint32Array(1);}},writer,{...obj,material:shader},{position:{count:9},index:{count:3}},{},null,false);
  assert.ok(compiled);
  const valid=obj.material.onBeforeCompile;
  obj.material.onBeforeCompile=s=>{valid(s);s.fragmentShader=s.fragmentShader.replace('floor(pos)','vec3(vMapUv,1.)')};
  assert.equal(standardMapPatch(writer,obj),undefined);
});

test('linear offscreen foreground keeps radiance and undoes parent scale before view shading',()=>{
  const {writer}=roughFixture();
  const stages={},compiler={compileGLSL(s,k){stages[k]=s;return new Uint32Array(1);}};
  const obj={isMesh:true,geometry:{attributes:{}},material:{uniforms:{},isShaderMaterial:true,vertexShader:
    'varying vec3 sampleEye;void main(){vec4 mv=modelViewMatrix*vec4(position,1.);sampleEye=mv.xyz;gl_Position=projectionMatrix*mv;}',
    fragmentShader:'varying vec3 sampleEye;void main(){gl_FragColor=vec4(normalize(sampleEye),1.);}'}};
  const compile=()=>buildInstanceProgram(compiler,writer,obj,{customInstances:1,position:{count:9},index:{count:3}},{},null,false);
  assert(!compile().composite);
  writer.options.context.linearTarget=true;
  writer.foregroundProjections=new WeakMap([[obj,{x:2,y:1.25}]]);
  assert(compile().composite);
  assert.match(stages.vertex,/#define modelViewMatrix \(mat4\(0\.5,0,0,0,0,0\.8/);
  assert.match(stages.vertex,/#define projectionMatrix \(tuBlock\.tuProjection\*mat4\(2,0,0,0,0,1\.25/);
});

test('non-PBR texture slots preserve point filtering, wrap and anisotropy',()=>{
  const {writer}=roughFixture();
  const input={isTexture:true,path:'t.png',minFilter:1003,magFilter:1003,wrapS:1000,wrapT:1002,
    generateMipmaps:false,anisotropy:4,matrix:{toArray:()=>[1,0,0,0,1,0,0,0,1]}};
  for(const type of ['isMeshBasicMaterial','isMeshLambertMaterial','isMeshPhongMaterial','isSpriteMaterial']){
    const {nativeSurface}=nativeMaterialExtras({[type]:true,map:input},writer);
    assert.deepEqual(nativeSurface.sampling[0],{path:'t.png',min:1003,mag:1003,mips:false,wrapS:1000,wrapT:1002,anisotropy:4,dataMap:false});
  }
});
