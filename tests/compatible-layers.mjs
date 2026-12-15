import test from 'node:test';
import assert from 'node:assert/strict';
import {arrayPlan,splitIndices,prepareLayers} from '../src/capture/native-compatible-layers.mjs';
import {detailLayer,applyDetail,detailNormal} from '../src/capture/native-compatible-detail.mjs';
import {groundRadiance} from '../src/capture/native-compatible-world.mjs';

class BufferAttribute{
  constructor(array,itemSize){Object.assign(this,{array,itemSize,count:array.length/itemSize});}
}
class BufferGeometry{
  constructor(){this.attributes={};this.groups=[];}
  setAttribute(k,v){this.attributes[k]=v;}
  setIndex(v){this.index=v;}
}
class Texture{constructor(image){this.image=image;}}
const T={Texture,BufferGeometry,BufferAttribute,MeshStandardMaterial:class{}};
test('a second rotated texture contributes to the same albedo mip chain only when supported',()=>{
  const texture={isTexture:true,dimension:'2d',format:'rgba8unorm',
    image:{width:32,height:32,data:Uint8Array.from({length:4096},(_,i)=>i%4===2?Math.floor(i/4)%32*8:100)}};
  const m={modules:[{code:'fn F(u:vec2f)->vec4f{return textureSample(input,linearRepeat,u);}',bindings:{input:{texture}}}],
    surface:'let p=s.P; let grid=p.xz; let x=F(grid/4.); let y=F((mat2x2f(0.,1.,-1.,0.)*(grid))/1.5+.2);'+
      'let base=min(x.g,.9);let detail=min(y.b,.8);coat=coat*((base-.5)*.2+1.)*((detail-.3)*.21+1.);'+
      'let color=mix(other,coat,weight);'};
  const layer=detailLayer(m);
  assert.equal(layer.fine.b,3);
  const g=new BufferGeometry();
  for(const k of ['position','color'])g.setAttribute(k,new BufferAttribute(new Float32Array([1,1,1]),3));
  const map=applyDetail(T,g,layer);
  assert.ok(new Set(map.image.data.filter((x,i)=>i%4===0)).size>5);
  for(const src of [m.surface.replace('grid))/','other))/'),m.surface.replace('-1.,0.','-.1,0.'),m.surface.replace('min(y','min(unrelated')])
    assert.equal(detailLayer({...m,surface:src}).fine,undefined);
});
test('world-space harmonic and elevation mixture require authored signals and retain a repeatable normal',()=>{
  const image={width:64,height:64,data:new Uint8Array(64*64*4).fill(100)};
  const texture={isTexture:true,dimension:'2d',format:'rgba8unorm',image};
  const code='fn fetch(u:vec2f)->vec4f{return textureSample(src,tileRepeat,u);}'+
    'fn band(q:vec2f,y:f32)->vec2f{return vec2f(smoothstep(.3,0.,y),0.0);}';
  const m={modules:[{code,bindings:{src:{texture}}}],uniforms:{amount:{value:.65}},
    surface:'let pos=f.P; let uv=pos.xz; let y=pos.y; let c=fetch(uv/2.0);let d=min(c.g,.92);'+
      'clay=clay*((d-.42)*.25+1.);let axis=frame.windDir;let phi=dot(uv,axis)*(6.283185/.25)+c.b*2.;'+
      'let pulse=pow(sin(phi)*.5+.5,1.2);clay=clay*((pulse-.48)*.22*k+1.);'+
      'let small=pulse*.01*k;let z=d*.008+small;let albedo=mix(base,clay,portion);'+
      'let damp=smoothstep(3.0,.4,y+c.b*.2)*portion*mix(.25,.48,area);'+
      'let response=band(uv,y);let wet=sat(response.x);let influence=max(wet,damp);'+
      'let tint=saturateColor(albedo*mat.amount,1.1);albedo=mix(albedo,tint,influence);'+
      'result.albedo=albedo;let adjusted=perturbNormal(p,n,z,1.);result.normal=adjusted;'};
  const layer=detailLayer(m,[0,1]);
  const variable={...m,surface:m.surface.replace('let pulse=',
    'let aa=1.-smoothstep(.3,1.8,fwidth(phi));let k=aa*smoothstep(.9,1.6,y);let pulse=')+
    'r=mix(r,mix(.39,.12,wet),influence);last=r;out.roughness=last;'};
  const filtered=detailLayer(variable,[0,1]);
  assert.deepEqual(filtered.ripple.envelope,[.9,1.6,.3,1.8]);
  assert.deepEqual(filtered.elevation.finish,[0,.3,.39,.12]);
  assert.equal(detailLayer({...variable,surface:variable.surface.replace('fwidth(phi)','fwidth(y)')},[0,1]).ripple.envelope,undefined);
  assert.equal(detailLayer({...variable,surface:variable.surface.replace('out.roughness','out.opacity')},[0,1]).elevation.finish,undefined);
  assert.equal(layer.ripple.z,8);
  assert.deepEqual(layer.elevation.saturated,[.3,0]);
  const g=new BufferGeometry();
  g.setAttribute('position',new BufferAttribute(Float32Array.of(0,0,0,0,4,0),3));
  g.setAttribute('color',new BufferAttribute(new Float32Array(6).fill(.4),3));
  const map=applyDetail(T,g,layer);
  const colors=g.attributes.color.array;
  assert.ok(Math.abs(colors[0]/colors[3]-.65)<1e-6);
  assert.ok(map.image.data[0]!==map.image.data[4*64*4]);
  const norm=detailNormal(T,layer,map).image.data;
  assert.ok(norm[1]!==norm[4*64+1]);
  assert.equal(detailLayer(m,[0,0]).ripple,undefined);
  assert.equal(detailLayer({...m,uniforms:{}}).elevation,undefined);
  assert.equal(detailLayer({...m,surface:m.surface.replace('pos.y','pos.x')}).elevation,undefined);
});
test('diffuse bounce integrates an indexed floor, subtracting the ambient baseline',()=>{
  const patch={index:[],position:[],normal:[],color:[],scale:1};
  for(let row=0;row<=40;row++)for(let col=0;col<=40;col++){
    const i=row*41+col;
    patch.position.push((col-20)/4,0,(row-20)/4);
    patch.color.push(.4,.5,.1);patch.normal.push(0,1,0);
    if(row<40&&col<40)patch.index.push(i,i+1,i+41,i+41,i+1,i+42);
  }
  const light=y=>groundRadiance(patch,[0,1,0],[0,y,0],[.2,.2,.2]);
  const hit=light(3);
  assert.ok(Math.abs(hit[0]-.2)<1e-6&&Math.abs(hit[1]-.3)<1e-6&&hit[2]===0);
  assert.equal(light(-1),undefined);
  patch.index.length=6;
  assert.equal(light(1),undefined);
});
const source=(views=[])=>({
  vertex:'result.outputSlot=input.stamp;',lit:true,side:'double',
  surface:'let category=round(p.v.outputSlot);let q=p.uv;let part=i32(category-7.0);'+
    'let pix=textureSampleGrad(colors,pointRepeat,q,part,gx,gy);let shaded=pix.rgb*c;surface.albedo=shaded;',
  bindings:{colors:{texture:{isTexture:true,dimension:'2d-array',depth:3,gpu:{
    width:4,height:4,depthOrArrayLayers:3,sampleCount:1,mipLevelCount:1,format:'rgba8unorm-srgb',
    dimension:'2d',usage:4,createView(v){views.push(v);return v;}
  }}}}
});
function mesh(){
  const g=new BufferGeometry();
  g.setAttribute('position',new BufferAttribute(new Float32Array(27),3));
  g.setAttribute('uv',new BufferAttribute(new Float32Array(18),2));
  g.setAttribute('stamp',new BufferAttribute(Float32Array.of(8,8,8,9,9,9,-1,-1,-1),1));
  g.setIndex(new BufferAttribute(Uint32Array.of(0,2,1,4,5,3,7,8,6),1));
  return g;
}
test('array lookup preserves index winding, selector bias, unknown faces and the source buffer',()=>{
  const plan=arrayPlan(source()),g=mesh();
  assert.equal(plan.source,'stamp');
  const parts=splitIndices(g,plan);
  assert.deepEqual(parts.get(8).indices,[0,2,1]);
  assert.equal(parts.get(8).layer,1);
  assert.equal(parts.get(9).layer,2);
  assert.deepEqual(parts.get(null).indices,[7,8,6]);
  g.attributes.stamp.array[0]=8.1;
  assert.equal(splitIndices(g,plan),undefined);
  assert.equal(g.groups.length,0);
  const m=source();
  assert.equal(arrayPlan({...m,vertex:''}),undefined);
  assert.equal(arrayPlan({...m,surface:m.surface.replace('pix.rgb','other.rgb')}),undefined);
  assert.equal(arrayPlan({...m,surface:m.surface.replace('part=i32','part=u32')}),undefined);
});
test('one isolated 2D view per referenced slice, shared by source meshes',async()=>{
  globalThis.GPUMapMode={READ:1};
  globalThis.GPUBufferUsage={STORAGE:1,COPY_SRC:2,COPY_DST:4,MAP_READ:8};
  const views=[],material=source(views);
  const objects=[mesh(),mesh()].map(geometry=>({isMesh:true,geometry,material}));
  const device={pushErrorScope(){},popErrorScope(){},queue:{submit(){}},
    createShaderModule(){},createComputePipeline(){return {getBindGroupLayout(){}};},
    createBuffer({size}){return {mapAsync(){},getMappedRange(){return new ArrayBuffer(size);},unmap(){},destroy(){}};},
    createBindGroup(){},createCommandEncoder(){return {copyBufferToBuffer(){},finish(){},
      beginComputePass(){return {setPipeline(){},setBindGroup(){},dispatchWorkgroups(){},end(){}};}};}
  };
  const split=new WeakMap(),stats={materials:0,gpuTextures:0};
  await prepareLayers(T,{traverse:f=>objects.forEach(f)},device,()=>true,split,stats,{warn:assert.fail});
  assert.equal(stats.arrayLayers,2);
  assert.equal(stats.arrayMeshes,2);
  assert.equal(split.get(objects[0]).materials[0],split.get(objects[1]).materials[0]);
  assert.equal(split.get(objects[0]).materials[2],material);
  assert.deepEqual(views.map(v=>[v.dimension,v.baseArrayLayer,v.arrayLayerCount]),[['2d',1,1],['2d',2,1]]);
  assert.equal(split.get(objects[0]).geometry.groups.length,3);
  assert.equal(objects[0].geometry.groups.length,0);
});
test('a second channel can modulate colour, height with an explicit normal consumer produces wrapped relief',()=>{
  const data=Uint8Array.of(0,0,0,0,0,180,0,10,0,150,0,170,0,60,0,0,0,230,0,120,0,160,0,95);
  const texture={isTexture:true,dimension:'2d',format:'rgba8unorm',image:{data,width:3,height:2}};
  const m={modules:[{code:'fn pick(u:vec2f)->vec4f{return textureSample(src,tileRepeat,u);}',bindings:{src:{texture}}}],
    surface:'let p=i.P;let t=p.xz;let b=pick(t/1.5);let d=min(b.y,0.9);mud=mud*((b.a-0.5)*0.2+1.0);'+
    'mud=mud*((d-0.45)*0.3+1.0);out.albedo=mix(c,mud,k);let h=(d*0.01+other);'+
    'z=mix(z,h,k);outN=perturbNormal(q,n,z,1.0);s.normal=outN;'};
  const layer=detailLayer(m);
  assert.equal(layer.relief,.01);assert.equal(layer.secondary.channel,3);
  const g=new BufferGeometry();
  g.setAttribute('position',new BufferAttribute(Float32Array.of(0,0,0),3));
  g.setAttribute('color',new BufferAttribute(Float32Array.of(.5,.5,.5),3));
  const map=applyDetail(T,g,layer),normal=detailNormal(T,layer,map);
  assert.equal(normal.wrapS,1000);
  assert.ok(normal.image.data.some((v,i)=>!(i%4)&&v!==128));
  assert.equal(detailLayer({...m,surface:m.surface.replace('perturbNormal','spare')}).relief,undefined);
});
