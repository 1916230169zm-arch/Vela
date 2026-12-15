import test from 'node:test';
import assert from 'node:assert/strict';
import {tracePreGrade,compilePostPasses} from '../src/capture/native-post-chain.mjs';
import {fitScreenGain} from '../src/capture/native-composite.mjs';
import {projectedDomain,facetedNormals,canSampleFacets} from '../src/capture/native-render.mjs';

function pass(){
  const camera={projectionMatrix:{elements:[1,0,0,0,0,1]},matrixWorld:{clone:()=>({multiply(){return this;}})}};
  const view={camera},image={width:200,height:100};
  const a={isRenderTargetTexture:true,image},b={isDepthTexture:true};
  const material={isShaderMaterial:true,
    vertexShader:'varying vec2 p;void main(){p=uv;gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader:'uniform sampler2D a,b; varying vec2 p;void main(){gl_FragColor=texture2D(a,p)*texture2D(b,p).x;}'};
  return {camera,offscreenViews:new Map([[a,view],[b,view]]),colorComposite:{
    material,output:{image:{...image}},colorKey:'a',uniforms:{a,b}
  }};
}
test('a depth-aware intermediate retains its separate display transform',()=>{
  const context=pass(),writer={options:{context},preDisplayStage:true};
  const programs=compilePostPasses(null,writer,context.camera,null,(_c,_w,draw,_g,_eye,_f,hdr)=>{
    assert.equal(hdr,true);
    assert.match(draw.material.fragmentShader,/tuBeforeGrade/);
    assert.deepEqual(Array.from(draw.postGraph.values()),['color','depth']);
    return {uniforms:[]};
  });
  assert.equal(programs.length,1);
  assert.equal(writer.postPasses[0].beforeGrade,true);
});
test('reject a mismatched depth draw, downscale, blending, and an unknown third texture',()=>{
  for(const change of [
    x=>x.offscreenViews.set(x.colorComposite.uniforms.b,{camera:x.camera}),
    x=>x.colorComposite.output.image.width--,
    x=>x.colorComposite.material.transparent=true,
    x=>x.colorComposite.material.fragmentShader+='uniform sampler2D c; vec4 f(){return texture2D(c,p);}'
  ]){
    const x=pass();change(x);assert.equal(tracePreGrade(x),undefined);
  }
});
test('screen attenuation requires consistent neutral probes in all channels',()=>{
  const fields=[80,150].map((v,i)=>Array.from({length:432},(_,j)=>j<48?v*.6:v));
  const gain=fitScreenGain(fields);
  assert.equal(gain.length,144);
  assert.ok(Math.abs(gain[0]-.6)<1e-6);
  assert.equal(gain[71],1);
  fields[1][2]=130;
  assert.equal(fitScreenGain(fields),undefined);
  assert.equal(fitScreenGain([Array(432).fill(90),Array(432).fill(140)]),undefined);
});
class Attribute{
  constructor(data){this.data=data;this.count=data.length;}
  getX(i){return this.data[i][0];}getY(i){return this.data[i][1];}getZ(i){return this.data[i][2];}
}
class Vec{
  fromBufferAttribute(a,i){[this.x,this.y,this.z]=a.data[i];return this;}
  dot(v){return this.x*v.x+this.y*v.y+this.z*v.z;}
  sub(v){this.x-=v.x;this.y-=v.y;this.z-=v.z;return this;}
  cross(v){const {x,y,z}=this;this.x=y*v.z-z*v.y;this.y=z*v.x-x*v.z;this.z=x*v.y-y*v.x;return this;}
  lengthSq(){return this.dot(this);}
  normalize(){const n=Math.sqrt(this.lengthSq());this.x/=n;this.y/=n;this.z/=n;return this;}
}
const T={BufferAttribute:Attribute,Vector3:Vec};
function mesh(coords){
  return {attributes:{position:new Attribute(coords)},computeBoundingBox(){},
    boundingBox:{min:{toArray:()=>[0,0,0]},max:{toArray:()=>[1,1,1]}}};
}
test('a projection must retain area on every nondegenerate triangle',()=>{
  const flat=[[0,0,0],[0,0,1],[1,0,0]];
  assert.ok(projectedDomain(mesh(flat),T));
  assert.ok(projectedDomain(mesh([...flat,[0,0,0],[0,0,0],[0,1,0]]),T));
  assert.equal(projectedDomain(mesh([...flat,[0,0,0],[1,0,0],[0,1,0]]),T),null);
});
test('retain live specular lighting for metallic and glossy faceted materials',()=>{
  const plain={isMeshStandardMaterial:true,metalness:0,roughness:.8};
  assert.ok(canSampleFacets(plain));
  assert.equal(canSampleFacets({...plain,metalness:.01}),false);
  assert.equal(canSampleFacets({...plain,roughness:.4}),false);
  assert.equal(canSampleFacets({...plain,isMeshPhysicalMaterial:true}),false);
});
test('faceted lighting accepts true face normals and refuses smoothed or reversed normals',()=>{
  const g=mesh([[0,0,0],[0,0,1],[1,0,0]]);
  g.attributes.normal=new Attribute(Array(3).fill([0,1,0]));
  assert.equal(facetedNormals(g,T),true);
  for(const v of [[0,.8,.6],[0,-1,0]]){
    g.attributes.normal.data[2]=v;
    assert.equal(facetedNormals(g,T),false);
  }
});