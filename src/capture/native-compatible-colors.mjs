// The scene graph may reference GPU-only 2D textures without ImageBitmap or
// CPU pixels. Restrict readback to live material bindings with verifiable
// sampling and channel use. Ignore framebuffer inputs, LUTs and packed masks.
function clean(src){return src.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,' ');}
// Some layered surfaces use a vertex tint *instead* of the texture's
// colour on selected faces. A uniform texture multiplier darkens those
// faces twice. Verify the selector, both varying routes and the independent
// second use of the tint before compensating for average base reflectance.
export function layerSelector(material,key){
  if(!key||!material?.surface||!material.vertex||material.surface.length>131072||material.vertex.length>32768)return;
  const v=clean(material.vertex),f=clean(material.surface);
  if(!/\btextureSample\w*\s*\(/.test(f)||!/\.\s*albedo\s*=/.test(f))return;
  const streams=new Map(),locals=new Map();
  for(const [,varying,input] of v.matchAll(/\b\w+\.(\w+)\s*=\s*\w+\.(\w+)\s*;/g))
    streams.set(varying,streams.has(varying)?null:input);
  for(const [,alias,varying] of f.matchAll(/\b(?:let|var)\s+(\w+)\s*=\s*\w+\.\w+\.(\w+)\s*;/g))
    if(streams.get(varying))locals.set(alias,streams.get(varying));
  const results=[];
  for(const [,tint,mask] of f.matchAll(/\bmix\s*\(\s*(\w+)\s*,\s*vec3f\s*\(\s*[\d.]+f?\s*\)\s*,\s*(\w+)\s*\)/g)){
    if(locals.get(tint)!==key)continue;
    if(!new RegExp('\\bmix\\s*\\(\\s*'+tint+'\\s*,\\s*'+tint+'\\s*\\*').test(f))continue;
    const gate=f.match(new RegExp('\\blet\\s+'+mask+'\\s*=\\s*step\\s*\\(\\s*([\\d.]+)f?\\s*,\\s*(\\w+)\\s*\\)\\s*;'));
    if(!gate||!(+gate[1]>0&&+gate[1]<1))continue;
    const assignment=f.match(new RegExp('\\blet\\s+'+gate[2]+'\\s*=\\s*(\\w+)\\.([xyzwrgba])\\s*;'));
    if(!assignment)continue;
    const source=locals.get(assignment[1]);
    if(!source||source===key)continue;
    results.push({source,channel:'xyzwrgba'.indexOf(assignment[2])%4,threshold:Number(gate[1])});
  }
  if(results.length===1)return results[0];
}
export function separateLayerTint(T,selector,at,tint,map){
  const stream=at[selector.source],image=map?.image;
  if(!image?.data||image.data.length!==image.width*image.height*4||map.colorSpace!=='srgb'||
    !T?.BufferAttribute||!stream?.array||stream.count!==tint.count||stream.isInstancedBufferAttribute||
    stream.itemSize<=selector.channel||stream.normalized||stream.isInterleavedBufferAttribute||
    tint.itemSize!==3||!tint.array||tint.normalized||tint.isInterleavedBufferAttribute)return;
  let number=0;
  const average=[0,0,0];
  const step=Math.max(1,Math.floor(Math.max(image.width,image.height)/64));
  for(let y=step>>1;y<image.height;y+=step)for(let x=step>>1;x<image.width;x+=step){
    const k=4*(y*image.width+x);
    for(let c=0;c<3;c++){
      const v=image.data[k+c]/255;
      average[c]+=v<=.04045?v/12.92:((v+.055)/1.055)**2.4;
    }
    number++;
  }
  if(!number||average.some(v=>v/number<.01))return;
  const gain=average.map(v=>Math.min(8,number/v));
  let result;
  for(let i=0;i<tint.count;i++){
    const value=stream.array[i*stream.itemSize+selector.channel];
    if(!Number.isFinite(value)||value<selector.threshold)continue;
    if(!result)result=new Float32Array(tint.array);
    // Retain the high-frequency grain and allow fractional layer coverage.
    const blend=Math.min(1,value);
    for(let c=0;c<3;c++)result[3*i+c]*=1+(gain[c]-1)*blend;
  }
  if(result)return new T.BufferAttribute(result,3);
}
const numeric='(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][+-]?\\d+)?';
const literal='vec3(?:f|\\s*<\\s*f32\\s*>)\\s*\\(\\s*('+numeric+')f?\\s*,\\s*('+numeric+')f?\\s*,\\s*('+numeric+')f?\\s*\\)';
// A generated material may have no base colour uniform. Recover a neutral
// default only from linear literal mix endpoints feeding its albedo. Track
// assignments and called functions, not arbitrary vectors in a shared module.
export function surfacePalette(m){
  if(typeof m.surface!=='string'||m.surface.length>131072)return;
  const source=clean(m.surface);
  const roots=Array.from(source.matchAll(/\.\s*albedo\s*=\s*([^;]+);/g),match=>match[1]);
  if(!roots.length)return;
  const helpers=new Map();
  if(Array.isArray(m.modules)){
    let budget=524288;
    for(const module of m.modules.slice(0,32)){
      if(typeof module?.code!=='string'||module.code.length>budget)continue;
      budget-=module.code.length;
      const code=clean(module.code);
      for(const part of code.split(/\bfn\s+/).slice(1)){
        const name=part.match(/^(\w+)\s*\([^{};]*\)\s*->\s*vec3(?:f|<f32>)\s*\{/)?.[1];
        if(name&&/(?:albedo|color|colour|tint|palette)/i.test(name))helpers.set(name,part);
      }
    }
  }
  const values=[],visited=new Set(),ends=new RegExp('\\bmix\\s*\\(\\s*'+literal+'\\s*,\\s*'+literal+'\\s*,','g');
  function trace(body,queue){
    const vars=new Map();
    for(const [,key,rhs] of body.matchAll(/\b(\w+)(?:\s*:\s*vec3f)?\s*=(?!=)\s*([^;{}]+);/g)){
      if(!vars.has(key))vars.set(key,[]);
      vars.get(key).push(rhs);
    }
    const seen=new Set();
    for(let i=0;i<queue.length&&i<256;i++){
      const line=queue[i];
      for(const match of line.matchAll(ends)){
        for(const c of [match.slice(1,4),match.slice(4,7)]){
          const rgb=c.map(Number);
          if(rgb.every(n=>n>=0&&n<=1)&&Math.max(...rgb)>0)values.push(rgb);
        }
      }
      for(const [id] of line.matchAll(/\b[A-Za-z_]\w*/g)){
        if(helpers.has(id)&&!visited.has(id)&&visited.size<10){
          visited.add(id);
          const fn=helpers.get(id);
          trace(fn,Array.from(fn.matchAll(/\breturn\s+([^;]+);/g),m=>m[1]));
        }
        if(seen.has(id)||!vars.has(id)||/(normal|slope|tangent|direction|offset|axis|noise|depth|position)/i.test(id))continue;
        seen.add(id);
        for(const expression of vars.get(id))if(queue.length<256)queue.push(expression);
      }
    }
  }
  trace(source,roots);
  if(values.length<2)return;
  return [0,1,2].map(i=>{
    const sorted=values.map(c=>c[i]).sort((a,b)=>a-b);
    return (sorted[(sorted.length-1)>>1]+sorted[sorted.length>>1])*.5;
  });
}
function uvScale(body,name){
  if(!/^\w+$/.test(name))return;
  const scale=new RegExp('\\b(?:let|var)\\s+'+name+'\\s*=\\s*\\w+(?:\\.\\w+)?\\s*\\*\\s*vec2f\\(\\s*('+numeric+')\\s*,\\s*('+numeric+')\\s*\\)\\s*(?:;|\\+\\s*\\w+\\s*;)');
  const match=body.match(scale);
  if(match&&match.slice(1).every(v=>+v>0&&+v<1e4))return match.slice(1).map(Number);
}
// Some materials encode a unit normal's first two components, then use
// the recovered Z coordinate to convert it into a slope. Require the actual
// decode function; arbitrary red/green masks are not normal maps.
function slopeDecoders(m){
  const names=new Set();
  if(!Array.isArray(m.modules))return names;
  let budget=524288;
  for(const module of m.modules.slice(0,32)){
    if(typeof module?.code!=='string'||module.code.length>budget)continue;
    budget-=module.code.length;
    const body=clean(module.code).replace(/\s+/g,'');
    const decode=/fn(\w+)\((\w+):vec4f\)->vec2f\{let(\w+)=\2\.(?:xy|rg)\*2(?:\.0+)?-1(?:\.0+)?;return\3\/sqrt\(max\(1(?:\.0+)?-dot\(\3,\3\),[\d.]+\)\);\}/g;
    for(const [,name] of body.matchAll(decode))names.add(name);
  }
  return names;
}
export function unpackNormal(image){
  const {width,height,data}=image;
  const rgb=new Uint8Array(data.length);
  for(let i=0;i<data.length;i+=4){
    const x=data[i]/127.5-1,y=data[i+1]/127.5-1;
    rgb[i]=data[i];rgb[i+1]=data[i+1];
    rgb[i+2]=Math.round(127.5*(1+Math.sqrt(Math.max(0,1-x*x-y*y))));
    rgb[i+3]=255;
  }
  return {width,height,data:rgb};
}
export function surfaceBindings(m){
  if(!m.bindings||typeof m.surface!=='string'||m.surface.length>131072)return [];
  const body=clean(m.surface);
  if(!/\.\s*uv\b/.test(body)||!/\.\s*albedo\b/.test(body))return [];
  const slots=new Map(),slopes=[],decoders=slopeDecoders(m);
  function add(key,source,sampler,coord,xyNormal=false){
    if(!Object.hasOwn(m.bindings,source))return;
    const texture=m.bindings[source]?.texture;
    if(!texture?.isTexture||texture.isRenderTargetTexture||texture.isDepthTexture||texture.isCubeTexture)return;
    if(slots.has(key)){
      if(slots.get(key)?.texture!==texture)slots.set(key,null);
      return;
    }
    slots.set(key,{key,texture,sampler,coord,scale:uvScale(body,coord),xyNormal});
  }
  for(const [,id,src,sampler,uv,swizzle] of body.matchAll(/\b(?:let|var)\s+(\w+)(?:\s*:\s*\w+)?\s*=\s*textureSample(?:Level|Bias|Grad)?\s*\(\s*(\w+)\s*,\s*(\w+)\s*,\s*([\w.]+)\s*(?:,[^;()]*)?\)\s*(?:\.(\w+))?/g)){
    const used=pattern=>new RegExp(pattern.replaceAll('@','\\b'+id+'\\b')).test(body);
    const packed=/\b(?:normal|metallic|roughness|mask|occlusion|depth|shadow|noise|lut)\b/i.test(src.replace(/([a-z])([A-Z])/g,'$1 $2'));
    if(!packed&&(used('@\\s*\\.rgb\\b')||swizzle==='rgb'&&used('\\.albedo\\s*[*]?=\\s*@')))
      add('map',src,sampler,uv);
    if(swizzle==='xyz'&&used('\\.normal\\s*=[^;]*@')&&used('@\\s*=\\s*textureSample[^;]*\\.xyz\\s*\\*\\s*2(?:\\.0)?\\s*-\\s*1'))
      add('normalMap',src,sampler,uv);
    if(!swizzle&&/\.normal\s*=/.test(body)&&[...decoders].some(fn=>used('\\b'+fn+'\\s*\\(\\s*@\\s*\\)')))
      slopes.push({src,sampler,uv});
    if(used('\\.roughness\\s*\\*?=\\s*@\\.g\\s*;'))add('roughnessMap',src,sampler,uv);
    if(used('\\.metalness\\s*\\*?=\\s*@\\.b\\s*;'))add('metalnessMap',src,sampler,uv);
  }
  for(const [,src,sampler,uv] of body.matchAll(/\.albedo\s*\*?=\s*textureSample\s*\(\s*(\w+)\s*,\s*(\w+)\s*,\s*([\w.]+)\s*\)\.rgb\s*;/g))
    add('map',src,sampler,uv);
  if(!slots.has('normalMap')){
    const base=slots.get('map');
    for(const {src,sampler,uv} of slopes)if(!base||base.coord===uv)add('normalMap',src,sampler,uv,true);
  }
  return [...slots.values()].filter(Boolean);
}

// Keep a single compute pipeline per device and output colour space. Reads
// use TEXTURE_BINDING, so no COPY_SRC flag, GPU resource change or upload
// interception is required. The PNG path expects sRGB for base colour.
const pipelines=new WeakMap();
function getPipeline(device,color,alpha){
  let cache=pipelines.get(device);
  if(!cache)pipelines.set(device,cache=new Map());
  const key=color?(alpha?'rgba':'rgb'):(alpha?'data-alpha':'data');
  if(cache.has(key))return cache.get(key);
  const code=[
    '@group(0) @binding(0) var source: texture_2d<f32>;',
    '@group(0) @binding(1) var<storage,read_write> pixels: array<u32>;',
    '@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) p:vec3u) {',
    'let size=textureDimensions(source,0);',
    'if(any(p.xy>=size)){return;}',
    'let texel=textureLoad(source,vec2i(p.xy),0);',
    'let rgb=clamp(texel.rgb,vec3f(0.),vec3f(1.));',
    color?'let result=select(rgb*12.92,1.055*pow(rgb,vec3f(1./2.4))-0.055,rgb>vec3f(0.0031308));':'let result=rgb;',
    'pixels[p.y*size.x+p.x]=pack4x8unorm(vec4f(result,'+(alpha?'texel.a':'1.')+'));',
    '}'
  ].join('\n');
  const pipeline=device.createComputePipeline({layout:'auto',compute:{module:device.createShaderModule({code}),entryPoint:'main'}});
  cache.set(key,pipeline);
  return pipeline;
}
export async function compatiblePixels(device,texture,color,alpha,layer,limit=2048){
  const gpu=texture?.gpu;
  if(!device?.createComputePipeline||!gpu?.createView||gpu.dimension!=='2d'||
    (layer===undefined?gpu.depthOrArrayLayers!==1:(!Number.isSafeInteger(layer)||layer<0||layer>=gpu.depthOrArrayLayers))||
    gpu.sampleCount!==1||!(gpu.usage&4)||!(/^(?:rgba8unorm|bgra8unorm)(?:-srgb)?$|^rgba16float$/.test(gpu.format)))return;
  const level=Math.min(gpu.mipLevelCount-1,Math.max(0,Math.ceil(Math.log2(Math.max(gpu.width,gpu.height)/limit))));
  const width=Math.max(1,gpu.width>>level),height=Math.max(1,gpu.height>>level);
  const size=width*height*4;
  if(!Number.isSafeInteger(level)||level<0||size>16777216||!gpu.width||!gpu.height)return;
  let output,stage,scope;
  try{
    device.pushErrorScope('validation');scope=true;
    const pipeline=getPipeline(device,color,alpha);
    output=device.createBuffer({size,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC});
    stage=device.createBuffer({size,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
    const binding=device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[
      {binding:0,resource:gpu.createView({dimension:'2d',baseMipLevel:level,mipLevelCount:1,baseArrayLayer:layer??0,arrayLayerCount:1})},
      {binding:1,resource:{buffer:output}}
    ]});
    const cmd=device.createCommandEncoder(),pass=cmd.beginComputePass();
    pass.setPipeline(pipeline);pass.setBindGroup(0,binding);
    pass.dispatchWorkgroups(Math.ceil(width/8),Math.ceil(height/8));pass.end();
    cmd.copyBufferToBuffer(output,0,stage,0,size);
    device.queue.submit([cmd.finish()]);
    scope=false;
    const error=await device.popErrorScope();
    if(error)throw Error(error.message);
    await stage.mapAsync(GPUMapMode.READ);
    const data=new Uint8Array(stage.getMappedRange().slice(0));
    stage.unmap();
    return {width,height,data};
  }finally{
    if(scope)await device.popErrorScope();
    output?.destroy();stage?.destroy();
  }
}
export function mappedTexture(T,pixels,slot){
  const map=new T.Texture(pixels);
  map.flipY=false;
  map.colorSpace=slot.key==='map'?'srgb':'';
  const mode=slot.sampler||slot.texture.sampler||'';
  if(/repeat/i.test(mode))map.wrapS=map.wrapT=/mirror/i.test(mode)?1002:1000;
  if(/aniso/i.test(mode))map.anisotropy=8;
  if(/nearest/i.test(mode))map.magFilter=map.minFilter=1003;
  if(slot.scale)map.repeat.set(...slot.scale);
  return map;
}
export async function prepareCompatibleTextures(T,scene,device,compatible,prepared,stats,writer){
  if(!device||!T?.Texture||!scene?.traverse)return;
  const materials=new Set(),decoded=new Map();
  scene.traverse(o=>{
    if(!o.geometry?.attributes?.uv)return;
    for(const m of Array.isArray(o.material)?o.material:[o.material])if(compatible(m))materials.add(m);
  });
  let bytes=0,attempts=0;
  for(const m of materials){
    for(const slot of surfaceBindings(m)){
      const color=slot.key==='map';
      const alpha=color&&(m.alphaTest>0||m.transparent);
      const key=color?(alpha?'rgba':'rgb'):slot.xyNormal?'xyNormal':'data';
      if(!decoded.has(slot.texture))decoded.set(slot.texture,new Map());
      const cache=decoded.get(slot.texture);
      try{
        if(!cache.has(key)){
          if(bytes>=64*1024*1024||attempts++>=32)continue;
          let image=await compatiblePixels(device,slot.texture,color,alpha);
          if(image&&slot.xyNormal){image=unpackNormal(image);stats.packedNormals=(stats.packedNormals||0)+1;}
          cache.set(key,image);
          if(image){bytes+=image.data.byteLength;stats.gpuTextures++;}
        }
        const image=cache.get(key);
        if(!image)continue;
        if(!prepared.has(m))prepared.set(m,{});
        prepared.get(m)[slot.key]=mappedTexture(T,image,slot);
      }catch(e){
        cache.set(key,null);
        writer.warn?.('兼容场景的部分二维贴图无法读取，保留基础材质。'+String(e?.message??'').slice(0,140));
      }
    }
  }
}
