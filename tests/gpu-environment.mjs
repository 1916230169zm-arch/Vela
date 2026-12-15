import test from 'node:test';
import assert from 'node:assert/strict';
import {environmentCube,encodeRadiance,fittedDisplay,fittedColor,buildDisplay,exposureMeter} from '../src/capture/native-gpu-environment.mjs';
import {layerSelector,separateLayerTint} from '../src/capture/native-compatible-colors.mjs';
import {readFileSync} from 'node:fs';
import {tracePostPasses,compilePostPasses} from '../src/capture/native-post-chain.mjs';

test('environment requires a complete, sampleable and explicitly typed cube',()=>{
  const gpu={createView(){},sampleCount:1,width:256,height:256,depthOrArrayLayers:6,usage:4,format:'rgba16float'};
  const wrap=g=>({environment:{source:{gpu:g,dimension:'cube'}}});
  assert.equal(environmentCube(wrap(gpu)),gpu);
  assert.equal(environmentCube({sky:{texture:{isCubeTexture:true,gpu}}}),gpu);
  for(const change of [{usage:2},{depthOrArrayLayers:1},{height:128},{format:'depth24plus'},{sampleCount:4}])
    assert.equal(environmentCube(wrap({...gpu,...change})),undefined);
  assert.equal(environmentCube({environment:{source:{gpu,dimension:'2d-array'}}}),undefined);
});
function gpuMeter(){
  const exposure={gpu:{}};
  const source='@compute fn run(){let c=textureLoad(pic,uv,0);let L=log2(max(gray(c),1e-5));'+
    'let w=max(1.0-length(p*vec2f(1.2,1.3))*1.5,0.2);let v=select(r,pow(r,0.7),r>1.0);'+
    'let blend=1.0-exp(-frame.delta*speed);gain[0]=exp2(mix(log2(old),log2(v),blend));}';
  return {exposure,autoExposure:{enabled:{value:1},ref:.31,min:.5,max:4,up:1.3,down:.9},
    pass:{source,bindings:{specs:{gain:{storage:exposure,access:'read_write'}}}}};
}
test('meter parameters come from the compute pass driving the measured buffer',()=>{
  const post=gpuMeter();
  assert.deepEqual(exposureMeter(post,.75),{initial:.75,reference:.31,low:.5,high:4,rise:1.3,fall:.9,power:.7,
    weight:[1.2,1.3,1.5,.2]});
  post.pass.bindings=post.pass.bindings.specs;
  assert.ok(exposureMeter(post,1));
  for(const mutate of [
    p=>p.autoExposure.enabled.value=0,p=>p.autoExposure.min=2,p=>p.autoExposure.max=NaN,p=>p.autoExposure.up=0,
    p=>p.pass.bindings.specs.gain.access='read',p=>p.pass.bindings.specs.gain.storage={gpu:{}},
    p=>p.pass.source='//'+p.pass.source,p=>p.pass.source=p.pass.source.replace('log2(old)','old'),
    p=>p.pass.source=p.pass.source.replace('gain[0]','other[0]'),p=>p.pass.enabled=false
  ]){
    const p=gpuMeter();mutate(p);
    assert.equal(exposureMeter(p,1),undefined);
  }
});
test('GPU history uses two small passes after existing passes and never reads back to CPU',()=>{
  const src=readFileSync(new URL('../src/capture-unity/NativeComposite.cs.txt',import.meta.url),'utf8');
  const shader=readFileSync(new URL('../src/capture-unity/NativeComposite.shader.txt',import.meta.url),'utf8');
  assert.match(src,/adaptiveExposure&&Application.isPlaying/);
  assert.match(src,/Layer\(16,12\)/);
  assert.match(src,/FreeGain\(ref previousGain\);FreeGain\(ref nextGain\)/);
  const meter=src.match(/^        void MeterImage\([^)]*\)\s*\{[\s\S]*?^        \}/m)?.[0];
  assert.ok(meter);
  assert.doesNotMatch(meter,/ReadPixels|GetPixels|AsyncGPUReadback/);
  assert.match(meter,/Graphics\.Blit\(source,luminance,runtime,6\);[\s\S]*Graphics\.Blit\(luminance,nextGain,runtime,7\);/);
  assert.deepEqual([...shader.matchAll(/#pragma fragment (\w+)/g)].map(m=>m[1]).slice(6,8),['logMeter','adaptMeter']);
  assert.match(shader,/initial=_MeterRange\.y/);
  assert.match(shader,/gain\/initial\),reference/);
  assert.match(shader,/_GainPrimed>\.5\?previous\.y/);
  assert.match(src,/"_GainPrimed",history\?1:0/);
});
test('channel calibration permits at most two initial readbacks before the curve exists, never during regular frame rendering',()=>{
  const src=readFileSync(new URL('../src/capture-unity/NativeComposite.cs.txt',import.meta.url),'utf8');
  const match=src.match(/^        void MatchChannels\([^)]*\)\s*\{[\s\S]*?^        \}/m)?.[0];
  assert.ok(match);
  const bootstrap=match.match(/^            if\(!channelMap&&attempts<2&&source\.width>=160&&source\.height>=90\)\{\s*attempts\+\+;[\s\S]*?^            \}/m)?.[0];
  assert.ok(bootstrap);
  assert.match(bootstrap,/probe\.ReadPixels\(new Rect\(0,0,160,90\)[^;]*;[\s\S]*probe\.GetPixels32\(\)[\s\S]*channelMap=new Texture2D\(/);
  assert.equal(bootstrap.match(/\.ReadPixels\(/g)?.length,1);
  assert.equal(bootstrap.match(/\.GetPixels32\(/g)?.length,1);
  assert.doesNotMatch(bootstrap,/AsyncGPUReadback/);
  assert.doesNotMatch(src.replace(bootstrap,''),/ReadPixels|GetPixels|AsyncGPUReadback/);
  const disabled=src.match(/^        void OnDisable\([^)]*\)\s*\{[\s\S]*?^        \}/m)?.[0];
  assert.ok(disabled);
  assert.doesNotMatch(src.replace(disabled,''),/\battempts\s*(?:=|--|-=)/);
});
test('calibrated exposure preserves the initial value and reacts reciprocally to light',()=>{
  for(const initial of [.25,.62,1,1.4,4])for(const power of [.5,.8,1]){
    const reference=.36*(initial>1?Math.pow(initial,1/power):initial);
    const target=light=>reference/light>1?Math.pow(reference/light,power):reference/light;
    assert.ok(Math.abs(target(.36)/initial-1)<1e-6);
    assert.ok(target(.12)>initial&&target(.72)<initial);
  }
});
test('independent tint masks retain unselected vertex values and do not mutate shared streams',()=>{
  const m={vertex:'out.payload=input.surface;out.pass=input.pigment;',
    surface:'let a=input.data.payload; let b=input.data.pass; let opacity=a.z; let active=step(.2,opacity);'+
      'let t=textureSample(px,s,uv); let raw=mix(b,vec3f(1.),active); let top=mix(b,b*.9,f); out.albedo=mix(t.rgb*raw,top,active);'};
  const selector=layerSelector(m,'pigment');
  assert.deepEqual(selector,{source:'surface',channel:2,threshold:.2});
  const tint={count:2,itemSize:3,array:new Float32Array([.5,.5,.5,.25,.25,.25])};
  const at={surface:{count:2,itemSize:3,array:new Float32Array([0,0,0,0,0,1])}};
  const T={BufferAttribute:class{constructor(data){this.array=data;}}};
  const map={image:{width:1,height:1,data:Uint8Array.of(128,170,255,255)},colorSpace:'srgb'};
  const output=separateLayerTint(T,selector,at,tint,map);
  assert.deepEqual([...output.array.slice(0,3)],[.5,.5,.5]);
  assert.equal(tint.array[3],.25);
  assert.ok(output.array[3]>output.array[4]&&output.array[4]>output.array[5]);
  assert.equal(layerSelector({...m,vertex:''},'pigment'),undefined);
  assert.equal(layerSelector({...m,surface:m.surface.replace('step','custom')},'pigment'),undefined);
  assert.equal(separateLayerTint(T,selector,at,tint,{...map,colorSpace:''}),undefined);
});

test('panorama uses one shared linear scale, preserves exposure ratios and rejects an empty cube',()=>{
  const {scale,rgba}=encodeRadiance([.5,1,2,0,4,0,-1,0]);
  assert.equal(scale,4);
  assert.deepEqual([...rgba],[99,137,188,255,255,0,0,255]);
  assert.equal(encodeRadiance([0,0,0,1]),undefined);
  assert.equal(encodeRadiance([NaN,1,1,1]),undefined);
  assert.equal(encodeRadiance([2,4,2,0],2).scale,2);
});

const src='fn displayXYZ ( c:vec3f, exp:f32 )-> vec3f {return c*0.59719*1.60475 / 0.6;} '+
  'fn fit(){let x=0.0245786+0.983729+0.238081;} ';
const app=s=>({settings:{exposure:.64},post:{params:{saturation:{value:1.18},contrast:NaN},outputPass:{code:s}}});
test('film response is gated by actual execution, not a name or a comment',()=>{
  assert.equal(fittedDisplay(app(src)),undefined);
  assert.equal(fittedDisplay(app(src+'// displayXYZ(c,2.)')),undefined);
  assert.equal(fittedDisplay(app('fn ACES(){} ACES();')),undefined);
  const p=fittedDisplay(app(src+'fn output(){displayXYZ(c*grade.saturation,etc);}'));
  assert.equal(p.saturation,1.18);
  assert.equal(p.contrast,1);
  assert.equal(p.exposure,.64);
  const result=buildDisplay({bin:{array:v=>v}},p);
  assert.equal(result.samples.length,33**3*4);
  assert.deepEqual(Array.from(result.samples.slice(0,4)),[0,0,0,255]);
  assert.ok(result.samples.at(-2)>245);
  const red=fittedColor(.8,.1,.05,p);
  assert.ok(red[0]>red[1]&&red[1]>red[2]);
  const y=fittedColor(.25,.25,.25,p)[1];
  assert.ok(y>0&&y<fittedColor(.25,.25,.25,{...p,adaptation:2})[1]);
});

test('single HDR display pass preserves the source pyramid, validates depth and strips output location only',()=>{
  const surface={isRenderTargetTexture:true,image:{width:1280,height:720},generateMipmaps:true};
  const depth={isDepthTexture:true},view={};
  const source='uniform sampler2D A, Z; in vec2 v; layout(location = 0) out vec4 pixel; void main(){ pixel=pow(textureLod(A,v,2.0)+textureLod(Z,v,0.),vec4(1./2.2)); }';
  const mat={isShaderMaterial:true,vertexShader:'out vec2 v;void main(){v=uv;gl_Position=vec4(position.xy,0.,1.);}',fragmentShader:source};
  const context={linearTarget:true,colorComposite:{material:mat,uniforms:{A:surface,Z:depth},passes:[],colorKey:'A'},
    offscreenViews:new Map([[surface,view],[depth,view]])};
  const writer={options:{context}};
  assert.equal(tracePostPasses(context).chain.length,1);
  const camera={projectionMatrix:{elements:[1,0,0,0,0,1]},matrixWorld:{clone:()=>({multiply:()=>null})}};
  const programs=compilePostPasses(null,writer,camera,null,(_compiler,_writer,obj)=>{
    assert.equal(obj.postGraph.get(depth),'depth');
    assert.equal(obj.postGraph.get(surface),'color');
    assert.ok(!obj.material.fragmentShader.includes('layout('));
    return {uniforms:[]};
  });
  assert.equal(programs.length,1);
  assert.equal(writer.postPasses[0].sourceMips,true);
  context.linearTarget=false;
  assert.equal(tracePostPasses(context),undefined);
  context.linearTarget=true;
  context.offscreenViews.delete(depth);
  assert.equal(tracePostPasses(context),undefined);
});
test('cosine integration uses only the sky-facing hemisphere',async()=>{
  const {skyDiffuse}=await import('../src/capture/native-gpu-environment.mjs');
  const image=new Float32Array(4*8*4);
  for(let i=0;i<32;i++)image.set(i<16?[2,3,4,1]:[100,100,100,1],4*i);
  const c=skyDiffuse(image,8,4);
  assert.ok(c.every((v,i)=>Math.abs(v-i-2)<1e-6));
  assert.equal(skyDiffuse(image,8,8),undefined);
});
