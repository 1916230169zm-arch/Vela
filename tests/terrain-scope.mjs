import test from 'node:test';
import assert from 'node:assert/strict';
import {terrainSurface} from '../src/capture/native-terrain.mjs';

const T={BufferAttribute:class {constructor(array){this.array=array;}}};
const moduleCode=`
  const A:vec3<f32>=vec3<f32>(.2,.4,.6);
  const B:vec3f=vec3f(.6,.8,1.);
  const ice_unrelated:vec3f=vec3f(.9,.9,.9);
  struct Sample { value:vec3f }
  fn pigment(k:f32)->Sample {
    let v=mix(A,B,.25);
    var o: Sample;
    o.value=v;
    return o;
  }
  fn unused()->vec3f { let v=vec3f(1.,0.,0.); return v; }
`;
const shader=`
  let uv=input.worldPos;
  let alt=uv.y;
  let axis=input.normal;
  let rise=1.0-axis.y;
  let packs=getMaps(uv.xz);
  let smear=packs.z*smoothstep(-2.,2.,alt);
  let detail=packs.y;
  var result=vec3f(0.);
  if (input.flag) {
    let v=vec3f(0.,1.,0.);
    result=v;
  } else {
    let rate=saturate(smoothstep(3.,7.,alt+(detail-.5)*4.)+smoothstep(.2,.8,rise)+smear*.8);
    let x=pigment(detail);
    let lo=x.value*((detail-.5)*.4+1.);
    let t=mix(vec3f(.2,0.,.4),vec3f(.6,.4,.4),detail);
    let hi=mix(vec3f(.8,.4,0.),t,.5);
    var tone=mix(lo,hi,rate);
    let iceMask=packs.x;
    let v=vec3f(.1,.2,.3);
    tone=mix(tone,v,iceMask);
    result=tone;
  }
  out.albedo=result;
`;

function read({surface=shader,code=moduleCode,h=()=>1,values={},position=[1,1],layer}={}){
  const field={res:5,texel:1,origin:-.5,heightAt:h,heights:Float32Array.from({length:25},(_,i)=>h(i%5,Math.floor(i/5))),
    smear:new Uint8Array(25),ice:new Uint8Array(25),...values};
  const [x,z]=position;
  const g={attributes:{position:{array:[x,h(x,z),z]}},setAttribute(k,v){this.attributes[k]=v;}};
  const ok=terrainSurface(field,{surface,modules:[{code}]},g,T,layer);
  if(ok)return Array.from(g.attributes.color.array);
}
const low=[.3,.5,.7],high=[.6,.3,.2];
function expect(c,target){
  assert.ok(c);
  for(let j=0;j<3;j++)assert.ok(Math.abs(c[j]-target[j])<1e-6,String(c)+' vs '+target);
}
const between=t=>low.map((x,i)=>x+(high[i]-x)*t);
test('macro tint resolves only world-projected taps from the verified texture sampler',()=>{
  const surface=shader.replace('let detail=packs.y;',`
    let screen=uv.xz;
    let broad=sample1((mat2x2f(1.,0.,0.,1.)*(screen))/20.).w;
    let thin=sample1((mat2x2f(0.,1.,-1.,0.)*(screen))/9.).y;
    let detail=broad*.25+thin*.75;`);
  const layer={fn:'sample1',uv:'screen',period:2,image:{width:4,height:4,data:new Uint8Array(64).fill(255)}};
  expect(read({surface,h:()=>5,layer}),high);
  assert.equal(layer.macroResolved,true);
  expect(read({surface:surface.replace('thin=sample1','thin=unknown'),h:()=>5,layer}),between(.5));
  expect(read({surface:surface.replace('screen=uv.xz','screen=uv.xy'),h:()=>5,layer}),between(.5));
});
test('authored smoothstep on a coverage channel replaces raw linear splat weights',()=>{
  const surface=shader.replace('iceMask=packs.x','iceMask=smoothstep(.1,.4,packs.x)');
  expect(read({surface,values:{ice:new Uint8Array(25).fill(140)}}),[.1,.2,.3]);
  expect(read({surface,values:{ice:new Uint8Array(25).fill(5)}}),low);
});
test('traces lexical branches, struct output and nested mix without merging unrelated variables',()=>{
  expect(read(),low);
  expect(read({h:()=>5}),between(.5));
  expect(read({h:()=>9}),high);
  expect(read({values:{ice:new Uint8Array(25).fill(255)}}),[.1,.2,.3]);
  expect(read({values:{ice:new Uint8Array(25).fill(255),palette:{ice:[.9,.2,.3]}}}),[.9,.2,.3]);
});
test('slope uses source lattice normals and gated channels use their own range',()=>{
  expect(read({h:x=>x*Math.sqrt(3)}),between(.5));
  expect(read({h:x=>x*6,position:[0,0]}),high);
  expect(read({h:()=>0,values:{smear:new Uint16Array(25).fill(65535)}}),between(.4));
  expect(read({h:()=>-3,values:{smear:new Uint16Array(25).fill(65535)}}),low);
  expect(read({h:()=>6,values:{smear:new Float32Array(25).fill(.5)}}),high);
});
test('variable names, colours and author thresholds are not fixed',()=>{
  const surface=shader.replaceAll('smear','sweep').replaceAll('tone','choice').replace(/\brate\b/g,'k0')
    .replace('3.,7.','11.,15.').replace('input.worldPos','input.position');
  const values={sweep:new Uint8Array(25).fill(0)};
  expect(read({surface,values,h:()=>13}),between(.5));
  expect(read({surface,values,h:()=>9,code:moduleCode.replace('.2,.4,.6','.6,.8,1.')}),[.6,.8,1.]);
});
test('unreachable blends, conflicting writes, unknown axes, ambiguous helpers and absent masks fall back',()=>{
  const checks=[
    {surface:shader.replace('out.albedo=result;','out.albedo=unknown;')},
    {surface:shader+'out.albedo=unknown;'},
    {surface:shader.replace('uv.y','uv.x')},
    {surface:shader.replace('input.normal','input.wind')},
    {surface:shader.replace('detail-.5','detail-.1')},
    {surface:shader.replace('tone=mix(tone,v,iceMask);','tone=v;')},
    {code:moduleCode+moduleCode},
    {values:{smear:undefined}},
    {values:{smear:new Float32Array(25).fill(NaN)}}
  ];
  for(const options of checks)assert.equal(read(options),undefined);
});
test('explicit field data has priority over shader approximations',()=>{
  expect(read({h:()=>8,values:{baseColor:[.2,.3,.4],palette:{ice:[1,1,1]}}}),[.2,.3,.4]);
});
test('an overlay assigned with its mask can recover a tinted helper result',()=>{
  const surface=shader.replace('let iceMask=packs.x;','var iceMask=0.;')
    .replace('let v=vec3f(.1,.2,.3);',`var v=vec3f(.2);
      if (packs.x>0.) {
        let tmp=pigment(1.);
        let tint=tmp.value*vec3f(.5,1.,.25);
        v=mix(tint,vec3f(.2,.1,.1),.5);
        iceMask=packs.x;
      }`);
  expect(read({surface,values:{ice:new Uint8Array(25).fill(255)}}),[.175,.3,.1375]);
});
test('direct output and clamp support common elevation and inclination forms',()=>{
  const surface=`
    let aa=vec3f(.3,.5,.7);
    let bb=vec3f(.6,.3,.2);
    let tilt=1.-vertex.normal.y;
    (*surface).baseColor=mix(aa,bb,clamp(smoothstep(-2.,4.,vertex.position.y)+smoothstep(.1,.3,tilt),0.,1.));`;
  expect(read({surface}),between(.5));
  expect(read({surface,h:x=>2*x}),high);
  assert.equal(read({surface:surface.replace('0.,1.));','0.,.8));')}),undefined);
});
test('decoded upward normals must reconstruct both components of the same sample',()=>{
  const surface=shader.replace('let axis=input.normal;',`
    let pair=samplePair(uv.xz);
    let axis=normalize(vec3f(pair.x, sqrt(max(1.-pair.x*pair.x-pair.y*pair.y,.01)), pair.y));`);
  expect(read({surface,h:x=>Math.sqrt(3)*x}),between(.5));
  assert.equal(read({surface:surface.replace(')), pair.y',')), other.y')}),undefined);
});
