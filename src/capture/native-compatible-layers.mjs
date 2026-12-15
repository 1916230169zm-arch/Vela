import {compatiblePixels,mappedTexture} from './native-compatible-colors.mjs';

// A per-face integral varying can select a slice of a sampled 2D array.
// Prove the route from a vertex attribute through the fragment index and
// colour assignment. No shader source is executed or evaluated here.
const clean=s=>s.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,' ');
function varying(vertex,key){
  const writes=[...vertex.matchAll(new RegExp('\\b\\w+\\.'+key+'\\s*=\\s*\\w+\\.(\\w+)\\s*;','g'))];
  return writes.length===1?writes[0][1]:undefined;
}
function binding(m,key){
  const t=m.bindings[key]?.texture;
  if(t?.isTexture&&!t.isRenderTargetTexture&&t.dimension==='2d-array'&&t.gpu?.depthOrArrayLayers===t.depth&&
    Number.isSafeInteger(t.depth)&&t.depth>0&&t.depth<=256)return t;
}
function resultName(body,type){
  const writes=[...body.matchAll(new RegExp('\\.'+type+'\\s*=\\s*(\\w+)\\s*;','g'))];
  return writes.length===1?writes[0][1]:undefined;
}
// An auxiliary UV can address an alpha decal over a constant base. Only
// accept an exclusive interval covering a single integral selector value.
function decal(m,vertex,body,selector,out){
  const uv2=new Map();
  for(const [,uv,v] of body.matchAll(/\blet\s+(\w+)\s*=\s*\w+\.\w+\.(\w+)\s*;/g)){
    const attr=varying(vertex,v);
    if(attr)uv2.set(uv,attr);
  }
  const result=[];
  const reads=/\blet\s+(\w+)\s*=\s*textureSample(?:Grad|Level)\s*\(\s*(\w+)\s*,\s*(\w+)\s*,\s*(\w+)\s*,\s*0\s*,[^;]+;\s*if\s*\(\s*(\w+)\s*>\s*(-?[\d.]+)\s*\)\s*\{([^{}]+)\}/g;
  for(const hit of body.matchAll(reads)){
    const [,id,name,sampler,uv,key,lower,branch]=hit;
    const texture=binding(m,name);
    if(!texture||texture.depth!==1||key!==selector||!uv2.has(uv)||!/-srgb$/.test(texture.gpu.format))continue;
    const prefix=body.slice(0,hit.index).trimEnd();
    const guards=[...prefix.matchAll(new RegExp('else\\s+if\\s*\\(\\s*'+selector+'\\s*>\\s*(-?[\\d.]+)','g'))];
    const prev=guards.at(-2),arm=guards.at(-1);
    if(!prev||!arm||!prefix.endsWith('{')||prefix.slice(arm.index).split('{').length!==2||
       !(Number(arm[1])<=Number(lower))||!(Number(prev[1])>Number(lower)))continue;
    const value=Math.floor(Number(lower))+1;
    if(!Number.isSafeInteger(value)||value!==Math.floor(Number(prev[1])))continue;
    const color=branch.match(/\blet\s+(\w+)\s*=\s*mix\s*\(\s*vec3f\s*\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)/);
    const alpha=branch.match(new RegExp('\\blet\\s+(\\w+)\\s*=\\s*'+id+'\\.a\\b'));
    if(!color||!alpha)continue;
    const blend=branch.match(new RegExp('\\b'+out+'\\s*=\\s*mix\\s*\\(\\s*'+color[1]+'\\s*,\\s*'+id+'\\.rgb\\s*\\*\\s*([\\d.]+)\\s*,\\s*'+alpha[1]+'\\s*\\)'));
    const baseColor=color.slice(2).map(Number);
    if(!blend||![...baseColor,Number(blend[1])].every(n=>n>=0&&n<=1))continue;
    result.push({base:value,uv:uv2.get(uv),map:{texture,sampler},baseColor,gain:Number(blend[1])});
  }
  if(result.length===1)return result[0];
}
function composite(image,set){
  const data=image.data;
  const toLinear=Float32Array.from({length:256},(_,i)=>i<=10?i/3294.6:((i/255+.055)/1.055)**2.4);
  for(let i=0;i<data.length;i+=4){
    const a=data[i+3]/255;
    for(let c=0;c<3;c++){
      const y=toLinear[data[i+c]]*set.gain*a+set.baseColor[c]*(1-a);
      data[i+c]=Math.round(255*(y<=.0031308?y*12.92:1.055*y**(1/2.4)-.055));
    }
    data[i+3]=255;
  }
}
export function arrayPlan(m){
  if(!m?.bindings||typeof m.surface!=='string'||typeof m.vertex!=='string'||m.surface.length>131072||
     m.vertex.length>32768||!Object.values(m.bindings).some(b=>b?.texture?.dimension==='2d-array'))return;
  const body=clean(m.surface),vertex=clean(m.vertex);
  const out=resultName(body,'albedo'),rough=resultName(body,'roughness'),metal=resultName(body,'metalness');
  if(!out)return;
  const reads=[...body.matchAll(/\blet\s+(\w+)\s*=\s*round\s*\(\s*\w+\.\w+\.(\w+)\s*\)\s*;/g)];
  if(reads.length!==1)return;
  const [,selector,v]=reads[0],source=varying(vertex,v);
  if(!source)return;
  const uvs=new Set(Array.from(body.matchAll(/\blet\s+(\w+)\s*=\s*\w+\.uv\s*;/g),m=>m[1]));
  const samples=/\b(\w+)\s*=\s*textureSample(?:Grad|Level)?\s*\(\s*(\w+)\s*,\s*(\w+)\s*,\s*(\w+)\s*,\s*(\w+)\s*(?:,[^;]*)?\)\s*;/g;
  const index=new RegExp('\\blet\\s+(\\w+)\\s*=\\s*i32\\s*\\(\\s*'+selector+'\\s*(?:-\\s*(\\d+)(?:\\.0+)?f?)?\\s*\\)\\s*;','g');
  const sets=[];
  for(const match of body.matchAll(index)){
    const base=Number(match[2]||0);
    if(!Number.isSafeInteger(base)||base>65535)continue;
    const start=match.index+match[0].length;
    const block=body.slice(start,start+2048).split(/[{}]/)[0];
    const set={base};
    for(const [,id,key,sampler,uv,layer] of block.matchAll(samples)){
      if(!uvs.has(uv)||layer!==match[1])continue;
      const texture=binding(m,key);
      if(!texture)continue;
      const slot={texture,sampler};
      const used=expr=>new RegExp('\\b'+expr).test(body);
      if(used(out+'\\s*=\\s*'+id+'\\.rgb\\s*[*;]')&&/-srgb$/.test(texture.gpu.format)){
        if(set.map)return;
        set.map=slot;
      }
      if(rough&&used(rough+'\\s*=\\s*'+id+'\\.g\\s*;'))set.roughnessMap=slot;
      if(metal&&used(metal+'\\s*=\\s*'+id+'\\.b\\s*;'))set.metalnessMap=slot;
      if(resultName(body,'normal')&&used(id+'\\.xyz\\s*\\*\\s*2(?:\\.0+)?\\s*-\\s*1(?:\\.0+)?\\s*;'))set.normalMap=slot;
    }
    if(set.map)sets.push(set);
  }
  if(!sets.length||sets.length>8)return;
  const overlay=decal(m,vertex,body,selector,out);
  if(overlay)sets.push(overlay);
  sets.sort((a,b)=>a.base-b.base);
  if(sets.some((s,i)=>i&&s.base<sets[i-1].base+sets[i-1].map.texture.depth))return;
  return {source,sets};
}

// Preserve every triangle, including unmatched branches. Opaque geometry
// permits grouping by slice without changing transparency ordering.
export function splitIndices(g,plan){
  const attr=g?.attributes,stream=attr?.[plan.source],n=attr?.position?.count;
  if(!stream?.array||stream.itemSize!==1||stream.count!==n||stream.normalized||
    stream.isInstancedBufferAttribute||stream.isInterleavedBufferAttribute||attr?.uv?.count!==n||
    g.isInstancedBufferGeometry||g.groups?.length||Object.keys(g.morphAttributes??{}).length)return;
  const idx=g.index?.array,count=g.index?.count??n;
  if(!Number.isSafeInteger(count)||count>3000000||count%3||g.drawRange?.start>0||
     g.drawRange?.count<count||(g.index&&(!idx||g.index.itemSize!==1||g.index.isInterleavedBufferAttribute)))return;
  const batches=new Map();
  for(let i=0;i<count;i+=3){
    const a=idx?idx[i]:i,b=idx?idx[i+1]:i+1,c=idx?idx[i+2]:i+2;
    const value=stream.array[a];
    if(!Number.isSafeInteger(value)||value!==stream.array[b]||value!==stream.array[c])return;
    const set=plan.sets.find(s=>value>=s.base&&value<s.base+s.map.texture.depth);
    const key=set?value:null;
    if(!batches.has(key))batches.set(key,{set,layer:set?value-set.base:0,indices:[]});
    batches.get(key).indices.push(a,b,c);
    if(batches.size>48)return;
  }
  if(batches.size&&[...batches.values()].some(b=>b.set))return batches;
}

export async function prepareLayers(T,scene,device,compatible,split,stats,writer){
  if(!device||!scene?.traverse||!T?.BufferGeometry||!T?.MeshStandardMaterial||!T?.Texture)return;
  const objects=[],plans=new WeakMap(),variants=new WeakMap();
  scene.traverse(obj=>{
    const m=obj.material;
    if(!obj.isMesh||obj.isSkinnedMesh||obj.isInstancedMesh||!compatible(m)||!m.lit||m.transparent||
       m.alphaTest>0||m.visible===false||!m.bindings)return;
    if(!plans.has(m))plans.set(m,arrayPlan(m));
    const plan=plans.get(m);
    if(plan)objects.push({obj,m,plan});
  });
  let remaining=48*1024*1024,reads=0;
  for(const {obj,m,plan} of objects){
    try{
      const batches=splitIndices(obj.geometry,plan);
      if(!batches)continue;
      if(!variants.has(m))variants.set(m,new Map());
      const cache=variants.get(m);
      const g=new T.BufferGeometry();
      g.name=obj.geometry.name;
      for(const [key,value] of Object.entries(obj.geometry.attributes))g.setAttribute(key,value);
      const index=new Uint32Array(obj.geometry.index?.count??obj.geometry.attributes.position.count);
      const materials=[];
      let offset=0;
      for(const [key,{set,layer,indices}] of batches){
        const extra=set?.uv&&g.attributes[set.uv];
        const usable=!set?.uv||(extra?.itemSize===2&&extra.count===g.attributes.uv.count&&extra.array&&
          !extra.isInterleavedBufferAttribute&&!extra.normalized&&g.attributes.uv.array&&!g.attributes.uv.isInterleavedBufferAttribute);
        if(set&&usable&&!cache.has(key)){
          const material=new T.MeshStandardMaterial();
          material.name=(m.name||'Surface')+' ['+key+']';
          material.side={front:0,back:1,double:2}[m.side];
          material.vertexColors=!set.uv&&!!m.vertexColors;
          for(const prop of ['depthTest','depthWrite','colorWrite','metalness','roughness'])
            if(m[prop]!=null)material[prop]=m[prop];
          const decoded=new Map();
          for(const field of ['map','normalMap','roughnessMap','metalnessMap']){
            const slot=set[field];
            if(!slot||slot.texture.depth!==set.map.texture.depth)continue;
            const texture=slot.texture;
            if(!decoded.has(texture)){
              const gpu=texture.gpu;
              // Favour base colour and readable atlas content. Auxiliary
              // maps use one coarser mip to leave room for later groups.
              const limit=set.uv?1024:field==='map'?512:256;
              const level=Math.min(gpu.mipLevelCount-1,Math.max(0,Math.ceil(Math.log2(Math.max(gpu.width,gpu.height)/limit))));
              const size=Math.max(1,gpu.width>>level)*Math.max(1,gpu.height>>level)*4;
              if(size>remaining||reads++>=72)break;
              remaining-=size;
              const pixels=await compatiblePixels(device,texture,field==='map',!!set.uv,layer,limit);
              if(!pixels)break;
              if(set.uv)composite(pixels,set);
              decoded.set(texture,mappedTexture(T,pixels,{...slot,key:field}));
              stats.gpuTextures++;
            }
            material[field]=decoded.get(texture);
            if(field==='roughnessMap')material.roughness=1;
            if(field==='metalnessMap')material.metalness=1;
          }
          if(material.map){
            cache.set(key,material);
            stats.materials++;
            stats.arrayLayers=(stats.arrayLayers||0)+1;
          }
        }
        const material=usable&&cache.get(key)||m;
        if(material!==m&&extra){
          const uv=new Float32Array(g.attributes.uv.array);
          for(const i of indices){uv[2*i]=extra.array[2*i];uv[2*i+1]=extra.array[2*i+1];}
          g.setAttribute('uv',new T.BufferAttribute(uv,2));
          stats.arrayDecals=(stats.arrayDecals||0)+1;
        }
        if(!materials.includes(material))materials.push(material);
        g.groups.push({start:offset,count:indices.length,materialIndex:materials.indexOf(material)});
        index.set(indices,offset);offset+=indices.length;
      }
      if(materials.every(mat=>mat===m))continue;
      g.setIndex(new T.BufferAttribute(index,1));
      split.set(obj,{geometry:g,materials});
      stats.arrayMeshes=(stats.arrayMeshes||0)+1;
    }catch(e){writer.warn?.('纹理数组无法按层导出，保留基础材质。'+String(e?.message??'').slice(0,140));}
  }
}
