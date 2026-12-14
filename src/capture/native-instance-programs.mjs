// Retain source vertex/fragment calculations. The capture endpoint accepts
// intermediate data only. ShaderLab is emitted by the desktop importer.
import {orthographicMirror,planarProbe} from './native-planar.mjs';
const types={float:1,int:1,bool:1,vec2:2,vec3:3,vec4:4,mat3:9,mat4:16};
const builtins={position:'(tuPosition*vec3(1.,1.,-1.))',normal:'(tuNormal*vec3(1.,1.,-1.))',uv:'tuUV',color:'tuColor',
  viewMatrix:'tuBlock.tuView',projectionMatrix:'tuBlock.tuProjection',modelMatrix:'tuBlock.tuModel',
  modelViewMatrix:'(tuBlock.tuView*tuBlock.tuModel)',normalMatrix:'transpose(inverse(mat3(modelViewMatrix)))',
  cameraPosition:'tuBlock.tuEye.xyz'};
const tuple=v=>Array.from(v?.toArray?.()??(v?.x!=null?[v.x,v.y,v.z,v.w]:ArrayBuffer.isView(v)||Array.isArray(v)?v:[v]));
const number=x=>Number.isFinite(+x)?String(+x):'0';
const timeName=/^(?:u_?|i_?)?(?:time|elapsedTime|clock|seconds)$/i;
function dynamicSurface(obj) {
  const material=obj.material;
  if(!obj.isMesh||obj.isInstancedMesh||obj.isSkinnedMesh||obj.morphTargetInfluences?.length||
     !material?.isShaderMaterial||material.lights||material.fog||material.isRawShaderMaterial||
     material.wireframe||material.clippingPlanes?.length||material.extensions?.clipCullDistance||
     Object.values(material.uniforms||{}).some(u=>u?.value?.isRenderTargetTexture))return false;
  const source=material.vertexShader+'\n'+material.fragmentShader;
  if(/#include\s*<(?!common>|tonemapping_fragment>|colorspace_fragment>|encodings_fragment>|logdepthbuf_(?:pars_)?(?:vertex|fragment)>)/.test(source))return false;
  // A UV bake cannot reproduce a parameterized shader after its uniforms,
  // camera or vertex inputs change. The special far-plane sky has its own
  // capture path. Other meshes keep their bake as a compiler fallback.
  return !/gl_Position\s*=\s*\w+\.xyww/.test(material.vertexShader)&&
    (/\b(?:cameraPosition|uniform)\b/.test(source)||/\b(?:attribute|in)\s+/.test(material.vertexShader));
}
function eligible(obj) {
  if(!obj.geometry||obj.isSkinnedMesh||obj.isSprite)return false;
  if(obj.isInstancedMesh)return obj.material?.isShaderMaterial&&obj.count>0&&
    /\binstanceMatrix\b/.test(obj.material.vertexShader)&&obj.instanceMatrix?.count>=obj.count&&
    !obj.instanceColor&&!obj.morphTexture&&obj.geometry.attributes.position?.count*obj.count<=1000000;
  return obj.geometry.isInstancedBufferGeometry || obj.material?.isShaderMaterial&&
    (obj.isPoints||obj.isLine||dynamicSurface(obj)||obj.isMesh&&obj.material.transparent&&/\battribute\s+|\bin\s+vec/.test(obj.material.vertexShader));
}

// For code without a conventional time uniform, confirm the value advances
// linearly against the document clock. Ignore constant parameters and tweens.
export async function measureUniformRates(writer) {
  const rates=new Map(), probes=new Map();
  // UV-space baking cannot isolate a displaced, multi-tap reflection.
  // Verify its live projector independently before searching for peers.
  const camera=writer.options.context?.camera;
  if(camera?.isPerspectiveCamera)for(const [obj] of writer.objects){
    const m=obj.material;
    if(!obj.isMesh||obj.isSkinnedMesh||obj.isInstancedMesh||!m?.isShaderMaterial||!obj.geometry?.attributes?.position||writer.liveMirrors?.has(obj)||
       writer.chartGeometries?.get(m)?.has(obj.geometry)||!Object.values(m.uniforms||{}).some(u=>u?.value?.isRenderTargetTexture))continue;
    try{
      const probe=planarProbe(writer.T,obj,camera,true);
      if(probe)(writer.liveMirrors??=new WeakMap()).set(obj,probe);
    }catch(e){writer.warn('平面投影验证失败，保留原材质。'+e.message);}
  }
  // Hidden alternatives have never rendered, so their projector may still
  // be identity. Reuse only the local-plane convention of a verified mirror
  // with identical shader inputs. The new surface keeps its own pose and RT.
  const peers=[];
  for(const [obj] of writer.objects){
    const m=writer.liveMirrors?.get(obj);
    if(obj.isReflector&&m?.localProjection&&obj.getRenderTarget?.()?.texture===m.texture)
      peers.push([obj,m]);
  }
  if(peers.length)for(const [obj] of writer.objects){
    if(!obj.isReflector||writer.liveMirrors.has(obj)||!obj.material?.isShaderMaterial)continue;
    let hidden=false;
    for(let p=obj;p;p=p.parent)if(!p.visible){hidden=true;break;}
    if(!hidden)continue;
    const texture=obj.getRenderTarget?.()?.texture;
    if(!texture?.isRenderTargetTexture||texture.isDepthTexture)continue;
    const peer=peers.find(([source,m])=>source.material.vertexShader===obj.material.vertexShader&&
      source.material.fragmentShader===obj.material.fragmentShader&&
      obj.material.uniforms[m.sampler]?.value===texture&&obj.material.uniforms[m.projectorName]?.value?.isMatrix4&&
      source.geometry.type===obj.geometry.type&&source.geometry.type==='PlaneGeometry');
    if(!peer)continue;
    const {sampler,projectorName,plane,signs}=peer[1];
    writer.liveMirrors.set(obj,{sampler,projectorName,plane,signs,texture,localProjection:true});
  }
  for(const [obj] of writer.objects){
    const m=obj.material;
    const mirror=orthographicMirror(writer,obj);
    if(mirror)(writer.liveMirrors??=new WeakMap()).set(obj,mirror);
    if((!eligible(obj)&&!writer.liveMirrors?.has(obj))||!m?.isShaderMaterial||!m.uniforms||probes.has(m))continue;
    const scalars=Object.keys(m.uniforms).filter(k=>Number.isFinite(m.uniforms[k]?.value));
    if(scalars.length&&!scalars.some(k=>timeName.test(k)))probes.set(m,scalars.slice(0,128));
  }
  if(!probes.size)return rates;
  const times=[], samples=new Map();
  for(let j=0;j<18;j++){
    await new Promise(resolve=>setTimeout(resolve,55));
    times.push((document.timeline?.currentTime??performance.now())/1000);
    for(const [m,keys] of probes) {
      if(!samples.has(m))samples.set(m,keys.map(()=>[]));
      keys.forEach((key,i)=>samples.get(m)[i].push(m.uniforms?.[key]?.value));
    }
  }
  const mean=a=>a.reduce((s,v)=>s+v,0)/a.length;
  const center=mean(times),dt=times.map(x=>x-center),denom=dt.reduce((s,x)=>s+x*x,0);
  if(denom<.1)return rates;
  for(const [m,keys] of probes)keys.forEach((key,i)=>{
    const seq=samples.get(m)[i];
    if(!seq.every(Number.isFinite)||new Set(seq).size<9)return;
    const mid=mean(seq),rate=seq.reduce((sum,x,j)=>sum+(x-mid)*dt[j],0)/denom;
    if(Math.abs(rate)<.02||Math.abs(rate)>10000)return;
    if(seq.some((x,j)=>Math.abs((x-mid)/rate-dt[j])>.035))return;
    if(!rates.has(m))rates.set(m,new Map());
    rates.get(m).set(key,Math.abs(rate-1)<.015?1:rate);
  });
  return rates;
}
function literal(type,value){
  const a=tuple(value);
  return type+'('+Array.from({length:types[type]},(_,i)=>number(a[i])).join(',')+')';
}
// Link a moving reference frame only when two distinct samples verify the
// inverse world transform and (optionally) a packed XZ/heading parameter.
function referenceFrame(writer,mirror,m){
  const same=(a,b)=>a.elements.every((x,i)=>Math.abs(x-b.elements[i])<.0001);
  const links=[];
  for(const [key,first] of mirror.initial||[]){
    const last=m.uniforms[key]?.value;
    if(key===mirror.projectorName||!first.isMatrix4||!last?.isMatrix4||same(first,last)||!last.determinant())continue;
    const now=last.clone().invert(),then=first.clone().invert();
    if(Math.hypot(...[12,14].map(i=>now.elements[i]-then.elements[i]))<.001)continue;
    // A group can have many identity-transform children. All of them share
    // the same frame; retain only its root. Compare simultaneous samples,
    // since asynchronous texture writes can span several animation ticks.
    const match=Array.from(writer.objects).filter(([o])=>o.matrixWorld&&same(now,o.matrixWorld)&&
      mirror.worlds?.has(o)&&same(then,mirror.worlds.get(o))&&
      (!o.parent||!same(now,o.parent.matrixWorld)||!mirror.worlds.has(o.parent)||!same(then,mirror.worlds.get(o.parent))));
    if(match.length!==1)continue;
    const [,node]=match[0];
    const aligned=(v,{elements:a})=>v?.isVector4&&Math.hypot(v.x-a[12],v.y-a[14])<.001&&
      Math.abs(Math.atan2(Math.sin(v.z-Math.atan2(a[8],a[10])),Math.cos(v.z-Math.atan2(a[8],a[10]))))<.002;
    const packed=[...mirror.initial].filter(([k,v])=>aligned(v,then)&&aligned(m.uniforms[k]?.value,now));
    links.push({key,node,packed:packed.length===1?packed[0][0]:null});
  }
  return links.length===1?links[0]:null;
}
// A shader may pack a world XZ contact and its intensity into a vector.
// Verify it against a moving child's local axis intersecting its parent's
// horizontal plane. Only bind a unique axis with multiple active samples.
async function probeContacts(writer) {
  const jobs=[];
  for(const [mesh] of writer.objects){
    const mirror=writer.liveMirrors?.get(mesh);
    if(!mirror)continue;
    const mat=mesh.material,link=referenceFrame(writer,mirror,mat);
    if(!link)continue;
    const parent=[...writer.objects].find(([,id])=>id===link.node)?.[0];
    if(!parent||parent.children.length>500)continue;
    for(const [key,v] of mirror.initial){
      if(!v.isVector4||key===link.packed||v.z<0||v.z>1)continue;
      jobs.push({mirror,mat,parent,key,samples:[]});
    }
  }
  if(!jobs.length)return;
  const point=new writer.T.Vector3();
  for(let tick=0;tick<48;tick++){
    if(tick)await new Promise(r=>setTimeout(r,80));
    for(const {parent,mat,key,samples} of jobs){
      const v=mat.uniforms[key]?.value;
      if(!v?.isVector4||!(v.z>0&&v.z<=1))continue;
      const matches=[];
      for(const obj of parent.children){
        if(!writer.objects.has(obj)||!obj.isMesh)continue;
        const a=obj.matrix.elements;
        for(let axis=0;axis<3;axis++){
          const i=axis*4;if(Math.abs(a[i+1])<.001)continue;
          const t=-a[13]/a[i+1];
          if(t<=.001)continue;
          point.set(a[12]+t*a[i],0,a[14]+t*a[i+2]).applyMatrix4(parent.matrixWorld);
          if(Math.hypot(v.x-point.x,v.y-point.z)<.002)matches.push({node:writer.objects.get(obj),axis,t});
        }
      }
      if(matches.length===1)samples.push({...matches[0],z:v.z,w:v.w});
    }
  }
  for(const {mirror,key,samples} of jobs){
    if(samples.length<4)continue;
    const {node,axis,w}=samples[0];
    const distances=samples.map(s=>s.t);
    if(samples.some(s=>s.node!==node||s.axis!==axis||s.w!==w)||Math.max(...distances)-Math.min(...distances)<.01)continue;
    (mirror.contacts??=[]).push({key,node,axis,w,strength:Math.max(...samples.map(s=>s.z))});
  }
}

function base64(words){
  const b=new Uint8Array(words.buffer,words.byteOffset,words.byteLength);
  let s='';
  for(let i=0;i<b.length;i+=24576)s+=String.fromCharCode(...b.subarray(i,i+24576));
  return btoa(s);
}

function extract(src,vertex,attributes,uniforms,varyings) {
  // Match complete global declarations, never function 'in'/'out' parameters.
  return src.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|^\s*#version[^\n]*|\bprecision\s+\w+\s+\w+\s*;/gm,' ')
    .replace(/\b(attribute|uniform|varying|in|out)\s+(?:(?:lowp|mediump|highp)\s+)?(\w+)\s+(\w+(?:\s*\[\d+\])?(?:\s*,\s*\w+(?:\s*\[\d+\])?)*)\s*;/g,
    (_,kind,type,list)=>{
      const table=kind==='uniform'?uniforms:kind==='attribute'||vertex&&kind==='in'?attributes:varyings;
      if(!vertex&&kind==='out')return '\n#define '+list+' tuResult\n';
      for(const token of list.split(',')){
        const [,name,len]=/(\w+)(?:\s*\[(\d+)\])?/.exec(token);
        if(table.has(name)&&table.get(name).type!==type)throw Error('声明类型不一致 '+name);
        table.set(name,{type,length:Number(len)||0});
      }
      return '';
    }).replace(/\btexture2D\s*\(/g,'texture(').replace(/\bgl_FragColor\b/g,'tuResult');
}

// A shadow comparison texture cannot be read as a colour attachment. Read
// the depth texels through a non-comparing sampler, keeping the live Three
// texture and its comparison state intact. RGB8 preserves 24 bits of depth.
export function shadowSnapshot(writer,tex) {
  const T=writer.T,renderer=writer.options?.context?.renderer;
  if(!tex?.isDepthTexture||!renderer?.capabilities?.isWebGL2)return;
  const {width:w,height:h}=tex.image;
  if(!(w>0&&h>0&&w*h<=4096**2))return;
  const cache=writer.shadowCopies??=new Map();
  if(cache.has(tex))return cache.get(tex);
  const gl=renderer.getContext(),sampler=gl.createSampler();
  const oldUnit=gl.getParameter(gl.ACTIVE_TEXTURE);
  gl.activeTexture(gl.TEXTURE0);
  const previousSampler=gl.getParameter(gl.SAMPLER_BINDING);
  gl.activeTexture(oldUnit);
  gl.samplerParameteri(sampler,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
  gl.samplerParameteri(sampler,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
  const target=new T.WebGLRenderTarget(w,h,{depthBuffer:false});
  const mat=new T.ShaderMaterial({uniforms:{sourceZ:{value:tex}},depthTest:false,depthWrite:false,
    blending:T.NoBlending,toneMapped:false,
    vertexShader:'void main(){gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader:'uniform highp sampler2D sourceZ; void main(){ivec2 uv=ivec2(gl_FragCoord.xy); uv.y=textureSize(sourceZ,0).y-1-uv.y;'+
      'float z=round(texelFetch(sourceZ,uv,0).r*16777215.); gl_FragColor=vec4(floor(z/65536.),mod(floor(z/256.),256.),mod(z,256.),255.)/255.;}'});
  const scene=new T.Scene(),plane=new T.PlaneGeometry(2,2),mesh=new T.Mesh(plane,mat);
  mesh.frustumCulled=false;scene.add(mesh);
  const old=renderer.getRenderTarget(),face=renderer.getActiveCubeFace?.()||0,level=renderer.getActiveMipmapLevel?.()||0;
  const scissor=renderer.getScissorTest(),onError=renderer.debug?.onShaderError;
  try{
    let failed=false;if(renderer.debug)renderer.debug.onShaderError=()=>{failed=true;};
    renderer.setRenderTarget(target);renderer.setScissorTest(false);
    gl.bindSampler(0,sampler);
    renderer.render(scene,new T.Camera());
    if(failed)return;
    const pixels=new Uint8Array(w*h*4);
    renderer.readRenderTargetPixels(target,0,0,w,h,pixels);
    let nonzero=false;
    for(let i=0;i<pixels.length;i+=4*1031)if(pixels[i]&&pixels[i+3]===255){nonzero=true;break;}
    if(!nonzero)return;
    const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
    canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(pixels.buffer),w,h),0,0);
    const file=writer.texture({image:canvas});cache.set(tex,file);
    return file;
  }finally{
    gl.bindSampler(0,previousSampler);gl.deleteSampler(sampler);
    if(renderer.debug)renderer.debug.onShaderError=onError;
    renderer.setRenderTarget(old,face,level);renderer.setScissorTest(scissor);
    target.dispose();mat.dispose();plane.dispose();
  }
}

function textureValue(writer,t){
  const img=t?.image;
  const info={linear:t?.colorSpace!=='srgb',nearest:t?.magFilter===1003,wrapS:t?.wrapS,wrapT:t?.wrapT,
    minFilter:t?.minFilter,mipmaps:!!(t?.generateMipmaps||t?.mipmaps?.length),anisotropy:t?.anisotropy||1};
  if(!t?.isDataTexture||!img?.data)return {...info,texture:writer.texture(t)};
  const {width,height,data}=img,T=writer.T;
  const channels=data.length/(width*height);
  if(![1,2,3,4].includes(channels)||width>16384||height>16384)
    throw Error('数据贴图的通道数或尺寸无效');
  // Multiple materials often share a large HDR environment. Copy a single
  // snapshot per source layout, with independent sampler state on each use.
  const cache=writer.programDataTextures??=new WeakMap();
  let layouts=cache.get(data);
  if(!layouts)cache.set(data,layouts=new Map());
  const key=[width,height,t.type,t.format,t.flipY,t.version].join('/');
  if(!layouts.has(key)){
    const byte=t.type===T.UnsignedByteType,half=t.type===T.HalfFloatType;
    const ArrayType=byte?Uint8Array:half?Uint16Array:Float32Array;
    const format=byte?'rgba8':half?'rgba16f':'rgba32f';
    const one=byte?255:half?0x3c00:1;
    let rgba;
    if(channels===4&&data instanceof ArrayType&&!t.flipY&&data.byteOffset%4===0)rgba=data;
    else{
      if(width*height*4*ArrayType.BYTES_PER_ELEMENT>512*1024*1024)throw Error('数据贴图超过 512 MiB');
      rgba=new ArrayType(width*height*4);
      const signed=t.type===T.ByteType||t.type===T.ShortType||t.type===T.IntType;
      const scale=byte||half||t.type===T.FloatType?1:2**(data.BYTES_PER_ELEMENT*8-(signed?1:0))-1;
      for(let y=0;y<height;y++){
        const start=(t.flipY?height-y-1:y)*width*channels;
        if(channels===4&&scale===1){rgba.set(data.subarray(start,start+width*4),y*width*4);continue;}
        for(let x=0;x<width;x++){
          const i=start+x*channels,j=(y*width+x)*4;
          rgba[j+3]=one;
          for(let k=0;k<channels;k++)rgba[j+k]=scale===1?data[i+k]:Math.max(-1,data[i+k]/scale);
          if(t.format===T.AlphaFormat){rgba[j+3]=rgba[j];rgba[j]=0;}
          else if(t.format===T.LuminanceFormat||t.format===T.LuminanceAlphaFormat){
            if(channels===2)rgba[j+3]=rgba[j+1];
            rgba[j+1]=rgba[j+2]=rgba[j];
          }
        }
      }
    }
    // CSpan counts 32-bit words. Preserve raw bytes including half floats
    // and flip the rows once, so texelFetch, textureLod and texture agree.
    const words=new Uint32Array(rgba.buffer,rgba.byteOffset,rgba.byteLength/4);
    layouts.set(key,{width,height,format,pixels:writer.bin.array(words)});
  }
  return {...info,...layouts.get(key)};
}

// A direct clip-space background can be front-sided and static. Its CPU
// bounds and winding are unrelated to the scene camera's view transform.
function screenBackground(obj){
  const m=obj.material;
  if(!obj.isMesh||obj.isInstancedMesh||!m?.isShaderMaterial||m.depthTest||m.depthWrite||
     m.transparent||!(obj.renderOrder<0))return false;
  const source=m.vertexShader.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,'');
  return /\bgl_Position\s*=/.test(source)&&
    !/\b(?:projectionMatrix|modelViewMatrix|viewMatrix|modelMatrix|project_vertex)\b/.test(source);
}

export function buildInstanceProgram(compiler,writer,obj,g,camera,floats,composite,rates) {
  const m=obj.material, streams=[],uniforms=[], attrs=new Map(),params=new Map(),varyings=new Map();
  const screenBackdrop=screenBackground(obj);
  const inverse=screenBackdrop && camera?.projectionMatrixInverse &&
    camera.matrixWorld.clone().multiply(camera.projectionMatrixInverse);
  if(!obj.display&&!obj.fullscreenVolume&&writer.options.context?.srgbTarget)composite=true;
  const mirror=writer.liveMirrors?.get(obj);
  // Unity supplies its own depth convention. The stock projector includes
  // common and optional logarithmic depth chunks even for a basic plane.
  // Any unresolved helper still fails compilation and retains the UV bake.
  const source=s=>s.replace(/#include\s*<logdepthbuf_(?:pars_)?(?:vertex|fragment)>/g,'')
    .replace(/#include\s*<common>/g,()=>'\n'+(writer.T.ShaderChunk?.common?.split('struct IncidentLight')[0]||'')+'\n')
    .replace(/\btexture2DProj\s*\(/g,'textureProj(');
  let vert=extract(source(m.vertexShader),true,attrs,params,varyings);
  let frag=extract(source(m.fragmentShader),false,attrs,params,varyings);
  // A proper reflected camera reverses one image axis relative to Unity's
  // inverted-culling pass. Restore the source coordinates before applying
  // its distortion, then convert back at the tap. Leave raw passes alone.
  const reorient=mirror?.localProjection&&mirror.signs?.includes(-1)&&
    new RegExp('\\btexture\\(\\s*'+mirror.sampler+'\\s*,').test(frag)&&
    !new RegExp('\\b(?:textureProj|textureLod|textureGrad|texelFetch)\\s*\\(\\s*'+mirror.sampler+'\\s*,').test(vert+frag)&&
    !new RegExp('\\btexture\\(\\s*'+mirror.sampler+'\\s*,').test(vert);
  // The native camera already performs the final color transform. These
  // output chunks reference Three's injected uniforms, absent in raw GLSL.
  const output=/#include\s*<(?:tonemapping_fragment|colorspace_fragment|encodings_fragment)>/g;
  if(output.test(frag)){frag=frag.replace(output,'');composite=true;}
  // Three injects these helpers even without an explicit shader chunk.
  for(const helper of ['sRGBTransferOETF','sRGBTransferEOTF']){
    if(!frag.includes(helper)||new RegExp('\\bvec4\\s+'+helper+'\\s*\\(').test(frag))continue;
    const body=writer.T.ShaderChunk?.colorspace_pars_fragment?.match(new RegExp('\\bvec4\\s+'+helper+'\\s*\\([^)]*\\)\\s*\\{[^}]*\\}'))?.[0];
    if(body)frag=body+'\n'+frag;
  }
  let block='mat4 tuProjection; mat4 tuView; mat4 tuModel; vec4 tuEye; vec4 tuScreen; vec4 tuZ; float tuTime;\n';
  if(obj.fullscreenVolume)block+='mat4 tuInvProjection; mat4 tuCamWorld;\n';
  if(inverse)block+='mat4 tuInverseVP;\n';
  if(mirror){
    mirror.link=referenceFrame(writer,mirror,m);
    block+='mat4 tuMirror;\n';
    if(mirror.link)block+='mat4 tuAnchorInv; vec4 tuAnchorPose;\n';
  }
  let inputs='layout(location=0) in vec3 tuPosition;\nlayout(location=1) in vec3 tuNormal;\nlayout(location=2) in vec2 tuUV;\nlayout(location=3) in vec3 tuColor;\n';
  let macros='',textures='',animated=false,needsDepth=false;
  const timeLabels=[];
  const define=(k,v)=>{macros+='#define '+k+' '+v+'\n';};
  for(const [name,val] of Object.entries(m.defines||{}))if(/^\w+$/.test(name)&&val!==false)define(name,val===true?'1':val);
  for(const [name,val] of Object.entries(builtins)){
    if(name==='color'&&params.has(name))continue;
    // A local variable can legally shadow an unused Three attribute.
    if(new RegExp('\\b(?:vec[234]|float)\\s+'+name+'\\s*[=;]').test(vert))continue;
    define(name,val);
  }
  for(const [name,{type}] of attrs){
    if(Object.hasOwn(builtins,name))continue;
    const a=obj.geometry.attributes[name],channel=streams.length+1;
    if(!a||a.itemSize>4||!types[type]||types[type]>4||channel>7)throw Error('不支持的顶点属性 '+name);
    const src=g.instanceAttributes?.find(a=>a.name===name);
    const repeat=src?.meshPerAttribute||((a.isInstancedBufferAttribute||a.data?.isInstancedInterleavedBuffer)?a.meshPerAttribute||a.data?.meshPerAttribute||1:0);
    if(repeat&&repeat*a.count<g.customInstances)throw Error('实例属性长度不足 '+name);
    streams.push({name,channel,itemSize:a.itemSize,meshPerAttribute:repeat,values:src?.values||writer.bin.array(floats(a,a.itemSize))});
    inputs+='layout(location='+(channel+3)+') in '+type+' tuAttr'+channel+';\n';
    define(name,'tuAttr'+channel);
  }
  // Retain all four columns in Three's local coordinates. The translated
  // vertex program also uses them for effects unrelated to vertex placement.
  if(obj.isInstancedMesh){
    if(streams.length>3||attrs.has('instanceMatrix'))throw Error('逐实例矩阵需要四个空闲通道');
    const cols=[];
    for(let col=0;col<4;col++){
      const channel=streams.length+1,data=new Float32Array(4*g.customInstances);
      for(let i=0;i<g.customInstances;i++)for(let k=0;k<4;k++)data[i*4+k]=obj.instanceMatrix.array[i*16+col*4+k];
      streams.push({channel,itemSize:4,meshPerAttribute:1,values:writer.bin.array(data)});
      inputs+='layout(location='+(channel+3)+') in vec4 tuAttr'+channel+';\n';
      cols.push('tuAttr'+channel);
    }
    define('instanceMatrix','(mat4('+cols.join(',')+'))');
    if(!m.defines?.USE_INSTANCING)define('USE_INSTANCING','1');
  }
  // The Unity mesh is expanded in draw order. Carry the original primitive
  // identifiers explicitly, since SV_InstanceID would be zero for that draw.
  const indices=[['gl_InstanceID',g.customInstances,1],['gl_VertexID',g.position.count/3,0]];
  for(const [symbol,count,repeat] of indices){
    if(!vert.includes(symbol))continue;
    const channel=streams.length+1;
    if(channel>7||count>4194304)throw Error('顶点或实例编号超出可用范围');
    streams.push({channel,itemSize:1,meshPerAttribute:repeat,values:writer.bin.array(Float32Array.from({length:count},(_,i)=>i))});
    inputs+='layout(location='+(channel+3)+') in float tuAttr'+channel+';\n';
    vert=vert.replace(new RegExp('\\b'+symbol+'\\b','g'),'int(tuAttr'+channel+')');
  }
  const pointQuads=!!obj.isPoints,cornerChannel=pointQuads?streams.length+1:0;
  if(pointQuads){
    // D3D11 has no programmable point size. Expand the source point in
    // homogeneous clip space *after* its vertex shader has run, in pixels.
    if(cornerChannel>7)throw Error('点精灵没有可用的顶点通道');
    const corner='tuAttr'+cornerChannel;
    inputs+='layout(location='+(cornerChannel+3)+') in vec2 '+corner+';\n';
    varyings.set('tuPointCoord',{type:'vec2'});
    vert='float tuPointSize=1.;\n'+vert.replace(/\bgl_PointSize\b/g,'tuPointSize')
      .replace(/\bvoid\s+main\s*\(/,'void tuPointVertex(')+
      '\nvoid main(){ tuPointVertex(); tuPointCoord='+corner+'*vec2(.5,-.5)+.5;'+
      'gl_Position.xy+='+corner+'*(max(tuPointSize,0.)*gl_Position.w)/tuBlock.tuScreen.xy; }\n';
    frag=frag.replace(/\bgl_PointCoord\b/g,'tuPointCoord');
  }
  const stride=48+16*streams.length;
  const bytes=pointQuads?(stride+16)*4*g.position.count/3+24*g.index.count:stride*g.position.count/3+4*g.index.count;
  if(bytes*g.customInstances>256*1024*1024)
    throw Error('实例展开超过 256 MiB');
  // A comparison sampler is live only when its texture belongs to an exported
  // light and the shader also consumes that light's actual world-to-shadow map.
  const live=new Map(),matrices=new Map();
  for(const [name,{type}] of params){
    if(type!=='sampler2DShadow')continue;
    const depth=m.uniforms?.[name]?.value;
    if(!depth?.isDepthTexture)continue;
    for(const [light,id] of writer.objects){
      if(!light.castShadow||!(light.isDirectionalLight||light.isSpotLight)||light.shadow?.map?.depthTexture!==depth)continue;
      const a=light.shadow.matrix.elements;
      for(const [key,p] of params){
        const v=m.uniforms[key]?.value,b=v?.elements||v;
        if(p.type!=='mat4'||p.length||b?.length!==16||!a.every((x,i)=>Math.abs(x-b[i])<1e-5))continue;
        const slot=live.size;
        live.set(name,{shadowLight:id,shadowSlot:slot});
        matrices.set(key,slot);
        block+='mat4 tuShadow'+slot+';\n';
        break;
      }
    }
  }
  for(const [name,{type,length}] of params){
    if(Object.hasOwn(builtins,name)&&name!=='color')continue;
    const value=mirror?.initial?.get(name)??m.uniforms?.[name]?.value,i=uniforms.length;
    if(mirror?.link?.key===name&&type==='mat4'){define(name,'tuBlock.tuAnchorInv');continue;}
    if(mirror?.link?.packed===name&&type==='vec4'){define(name,'vec4(tuBlock.tuAnchorPose.xyz,float('+number(value.w)+'))');continue;}
    if(mirror&&name===mirror.projectorName&&type==='mat4'){
      if(reorient){
        const [x,y]=mirror.signs;
        const basis=literal('mat4',[x,0,0,0,0,y,0,0,0,0,1,0,(1-x)/2,(1-y)/2,0,1]);
        define(name,'('+basis+'*tuBlock.tuMirror)');
      }else define(name,'tuBlock.tuMirror');
      continue;
    }
    if(mirror?.scene&&name===mirror.scene.size){define(name,'tuBlock.tuScreen.xy');continue;}
    if(inverse&&type==='mat4'&&!length&&value?.isMatrix4&&
       value.elements.every((v,j)=>Math.abs(v-inverse.elements[j])<1e-5)){
      define(name,'tuBlock.tuInverseVP');continue;
    }
    if(obj.display){
      const d=obj.display;
      if(type==='float'&&/^(?:u_?)?(?:view|ortho|frustum)height$/i.test(name)&&
         Math.abs(value-2/d.viewScale)<1e-4){
        define(name,'(2.*tuBlock.tuInvProjection[1][1])');continue;
      }
      if(type==='mat4'&&value?.elements&&value.elements.every((v,j)=>Math.abs(v-d.inverse.elements[j])<1e-5)){
        define(name,'(tuBlock.tuCamWorld*tuBlock.tuInvProjection)');continue;
      }
      if(type==='vec2'&&value?.isVector2&&Math.abs(value.x*d.width-1)<1e-4&&Math.abs(value.y*d.height-1)<1e-4){
        define(name,'(1./tuBlock.tuScreen.xy)');continue;
      }
      if(type==='sampler2D'&&(name===d.colorKey||name===d.haloKey||name===d.depthKey)){
        const depth=name===d.depthKey;
        uniforms.push({property:'_Tex'+i,label:name,size:0,depth,buffer:depth?'depth':name===d.colorKey?'color':'halo'});
        textures+='layout(set=0,binding='+(i+1)+') uniform sampler2D tuTex'+i+';\n';
        if(depth){
          // Orthographic depth is affine. Undo reversed-Z before the original
          // fragment shader evaluates its edge, background and occlusion tests.
          textures+='vec4 tuRawDepth(vec2 p){float z=textureLod(tuTex'+i+',p,0.).r;return vec4(tuBlock.tuZ.x>0.?1.-z:z);}\n';
          frag=frag.replace(new RegExp('\\btexture\\(\\s*'+name+'\\s*,','g'),'tuRawDepth(');
          needsDepth=true;
        }
        define(name,'tuTex'+i);continue;
      }
    }
    if(mirror&&type==='sampler2D'&&(name===mirror.sampler||name===mirror.scene?.name)){
      const scene=name===mirror.scene?.name;
      const sampler='tuTex'+i;
      uniforms.push({property:'_Tex'+i,label:name,size:0,buffer:scene?'scene':'reflection'});
      textures+='layout(set=0,binding='+(i+1)+') uniform sampler2D '+sampler+';\n';
      if(scene){
        const j=uniforms.length;
        uniforms.push({property:'_Tex'+j,label:'Scene depth',size:0,depth:true});
        textures+='layout(set=0,binding='+(j+1)+') uniform sampler2D tuTex'+j+';\n'+
          'vec4 tuRefract(vec2 p){float z=textureLod(tuTex'+j+',p,0.).r;return vec4(texture('+sampler+',p).rgb,1./(tuBlock.tuZ.z*z+tuBlock.tuZ.w));}\n';
        frag=frag.replace(new RegExp('\\btexture\\(\\s*'+name+'\\s*,','g'),'tuRefract(');
        needsDepth=true;
      }else if(reorient){
        const [x,y]=mirror.signs;
        const uv='p*'+literal('vec2',[x,y])+'+'+literal('vec2',[(1-x)/2,(1-y)/2]);
        textures+='vec4 tuMirrorTap(vec2 p){return texture('+sampler+','+uv+');}\n';
        frag=frag.replace(new RegExp('\\btexture\\(\\s*'+name+'\\s*,','g'),'tuMirrorTap(');
      }
      define(name,sampler);continue;
    }
    if(type==='sampler2DShadow'){
      const call=new RegExp('\\btexture\\(\\s*'+name+'\\s*,','g');
      const link=live.get(name),texture=link?null:shadowSnapshot(writer,value);
      if(texture||link){
        uniforms.push({texture,...link,property:'_Tex'+i,label:name,size:0,linear:true,nearest:true});
        const compare=['false','p.z<z','p.z==z','p.z<=z','p.z>z','p.z!=z','p.z>=z','true'][value.compareFunction-512]||'p.z<=z';
        textures+='layout(set=0,binding='+(i+1)+') uniform sampler2D tuTex'+i+';\n'+
          'float tuCompare'+name+'(vec3 p){vec3 rgb=textureLod(tuTex'+i+',p.xy,0.).rgb;'+
          'float z='+(link?'rgb.r':'dot(rgb,vec3(65536.,256.,1.))/65793.')+';return '+compare+'?1.:0.;}\n';
        if(!link)writer.warn('阴影采样器无法关联场景光源和投影矩阵，保留采集时的深度贴图。');
      }else{
        textures+='float tuCompare'+name+'(vec3 p){return 1.;}\n';
        writer.warn('自定义着色器中的实时阴影比较贴图无法读取，受影响的粒子按未遮挡的光照绘制。');
      }
      vert=vert.replace(call,'tuCompare'+name+'(');frag=frag.replace(call,'tuCompare'+name+'(');
      continue;
    }
    if(type==='sampler2D'){
      const pass=value?.isDepthTexture&&writer.options.context?.offscreenViews?.get(value);
      if(pass&&pass.camera!==camera&&!obj.fullscreenVolume){
        // Preserve the depth attachment in the producing camera's clip space.
        // The source shader owns the UV transform and any linearization.
        const texture=shadowSnapshot(writer,value);
        if(!texture)throw Error('无法读取离屏相机深度 '+name);
        const nearest=value.magFilter===writer.T.NearestFilter;
        // Only a captured orthographic draw of an imported object hierarchy can
        // be replayed. Keep its actual view, even if the camera was later reused.
        const depthRoot=writer.objects.get(pass.root);
        let projector;
        if(depthRoot&&pass.camera.isOrthographicCamera&&pass.world.determinant()&&pass.projection.determinant()&&
           value.image.width<=4096&&value.image.height<=4096&&
           pass.projection.elements.every(Number.isFinite)&&pass.world.elements.every(Number.isFinite)){
          const ids=writer.depthTargets??=new Map();
          if(!ids.has(value))ids.set(value,'z'+ids.size);
          const view=pass.world.clone().invert().multiply(new writer.T.Matrix4().makeScale(1,1,-1));
          projector={target:ids.get(value),root:depthRoot,projection:pass.projection.toArray(),
            view:view.toArray(),layers:pass.camera.layers.mask};
        }
        uniforms.push({texture,projector,property:'_Tex'+i,label:name,size:0,linear:true,nearest,wrapS:value.wrapS,wrapT:value.wrapT});
        textures+='layout(set=0,binding='+(i+1)+') uniform sampler2D tuTex'+i+';\n'+
          'vec4 tuRead'+i+'(vec2 p){float z=dot(textureLod(tuTex'+i+',p,0.).rgb,vec3(65536.,256.,1.))/65793.;return vec4(z,0.,0.,1.);}\n';
        const call=new RegExp('\\btexture\\(\\s*'+name+'\\s*,','g');
        vert=vert.replace(call,'tuRead'+i+'(');frag=frag.replace(call,'tuRead'+i+'(');
        define(name,'tuTex'+i);
        if(!projector)writer.warn('该离屏深度相机无法从导入层级重建，使用采集时的遮挡图。');
        continue;
      }
      const depth=!!(value?.isRenderTargetTexture||value?.isDepthTexture);
      if(depth&&!value.isDepthTexture&&!new RegExp('texture\\(\\s*'+name+'\\s*,[^;]*?\\)\\s*\\.a\\b').test(vert+frag))
        throw Error('动态颜色缓冲 '+name);
      const info=depth?{}:textureValue(writer,value);
      uniforms.push({...info,property:'_Tex'+i,label:name,size:0,depth});
      textures+='layout(set=0,binding='+(i+1)+') uniform sampler2D tuTex'+i+';\n';
      const flip=!depth&&!info.pixels&&value?.flipY===false;
      if(depth||flip){
        const sample='textureLod(tuTex'+i+',p,0.).r';
        const expr=depth?'vec4(1./(tuBlock.tuZ.z*'+sample+'+tuBlock.tuZ.w))':'texture(tuTex'+i+',vec2(p.x,1.-p.y))';
        textures+='vec4 tuRead'+i+'(vec2 p){return '+expr+';}\n';
        const call=new RegExp('\\btexture\\(\\s*'+name+'\\s*,','g');
        vert=vert.replace(call,'tuRead'+i+'(');frag=frag.replace(call,'tuRead'+i+'(');
        needsDepth ||= depth;
      }
      define(name,'tuTex'+i); continue;
    }
    const size=types[type];
    if(!size||length>256)throw Error('不支持的参数类型 '+type);
    if(length){
      const list=Array.from({length},(_,j)=>literal(type,typeof value?.[0]==='number'?value.slice(j*size,(j+1)*size):value?.[j]));
      define(name,'('+type+'['+length+']('+list.join(',')+'))');
    }else if(matrices.has(name))define(name,'tuBlock.tuShadow'+matrices.get(name));
    else if(size>4)define(name,literal(type,value?.elements||value));
    else if(type==='float'&&(timeName.test(name)||rates?.get(m)?.has(name))){
      const rate=rates?.get(m)?.get(name)??1;
      timeLabels.push(name);
      define(name,rate===1?'tuBlock.tuTime':'(tuBlock.tuTime*float('+number(rate)+'))');animated=true;
    }else if(type==='vec3'&&/^(?:u_?)?(?:cam|eye|camera)(?:Pos|Position)?$/i.test(name)){
      define(name,'tuBlock.tuEye.xyz');
    }else if(type==='vec2'&&/^(?:u_?|i_?)?(?:res|resolution|screenSize)$/i.test(name))define(name,'tuBlock.tuScreen.xy');
    else{
      const arr=tuple(value);
      uniforms.push({property:'_U'+i,label:name,size,value:Array.from({length:size},(_,j)=>+number(arr[j]))});
      block+=(size===1?'float':'vec4')+' tu'+i+';\n';
      const v='tuBlock.tu'+i;
      define(name,size>1?v+'.'+'xyzw'.slice(0,size):type==='float'?v:type+'('+v+')');
    }
  }
  if(writer.inverseDisplay&&!m.depthTest&&!m.depthWrite&&!m.transparent&&obj.renderOrder<0&&
     /#include\s*<(?:colorspace_fragment|encodings_fragment)>/.test(m.fragmentShader)&&
     !/#include\s*<tonemapping_fragment>/.test(m.fragmentShader)&&/\bvoid\s+main\s*\(/.test(frag)){
    const i=uniforms.length;
    uniforms.push({property:'_Tex'+i,label:'Inverse display response',size:0,width:256,height:1,
      linear:true,pixels:writer.bin.array(writer.inverseDisplay)});
    textures+='layout(set=0,binding='+(i+1)+') uniform sampler2D tuTex'+i+';\n';
    frag=frag.replace(/\bvoid\s+main\s*\(/,'void tuBackdrop(')+
      '\nfloat tuRestore(float x){float y=x<.0031308?12.92*x:1.055*pow(max(0.,x),1./2.4)-.055;'+
      'return texture(tuTex'+i+',vec2((255.*clamp(y,0.,1.)+.5)/256.,.5)).r;}\n'+
      'void main(){tuBackdrop();tuResult.rgb=vec3(tuRestore(tuResult.r),tuRestore(tuResult.g),tuRestore(tuResult.b));}\n';
  }
  if(writer.displayOpacity&&m.transparent&&!m.depthWrite&&!m.premultipliedAlpha&&m.blending===writer.T.NormalBlending&&
     /#include\s*<tonemapping_fragment>/.test(m.fragmentShader)&&/\bvoid\s+main\s*\(/.test(frag)){
    const i=uniforms.length;
    uniforms.push({property:'_Tex'+i,label:'Display alpha response',size:0,width:64,height:64,
      linear:true,pixels:writer.bin.array(writer.displayOpacity)});
    textures+='layout(set=0,binding='+(i+1)+') uniform sampler2D tuTex'+i+';\n';
    frag=frag.replace(/\bvoid\s+main\s*\(/,'void tuTranslucent(')+
      '\nvoid main(){tuTranslucent();float y=dot(tuResult.rgb,vec3(.2126,.7152,.0722));'+
      'vec2 q=vec2(pow(clamp(y/8.,0.,1.),1./3.),clamp(tuResult.a,0.,1.));'+
      'tuResult.a=texture(tuTex'+i+',(q*63.+.5)/64.).r;}\n';
  }
  const header='#version 450\nlayout(set=0,binding=0) uniform TuInputs {\n'+block+'} tuBlock;\n'+textures+macros;
  const io=kind=>Array.from(varyings,([name,{type}],i)=>'layout(location='+i+') '+kind+' '+type+' '+name+';\n').join('');
  const vertex=base64(compiler.compileGLSL(header+inputs+io('out')+vert,'vertex',true,'1.0'));
  // Vertex attribute aliases are invalid in the fragment stage and can
  // collide with local variables, function arguments or struct fields.
  const fragmentHeader=header.replace(/^#define (?:position|normal|uv|color) tu(?:Color|UV)\s*$/gm,'')
    .replace(/^#define (?:position|normal) \(tu(?:Position|Normal).*$/gm,'');
  const fragment=base64(compiler.compileGLSL(fragmentHeader+io('in')+'layout(location=0) out vec4 tuResult;\n'+frag,'fragment',true,'1.0'));
  return {streams,uniforms,animated,timeLabels,needsDepth,pointQuads,cornerChannel,vertex,fragment,composite,screenBackdrop,side:pointQuads||screenBackdrop?2:m.side,depthWrite:m.depthWrite,
    depthTest:m.depthTest,noColorWrite:m.colorWrite===false,transparent:m.transparent,additive:m.blending===2,renderOrder:obj.renderOrder||0};
}

// Compile the observed light integral itself. Only the full-screen vertex
// layout and live Unity camera state replace parts of the author's program.
export function buildVolumeProgram(compiler,writer,camera,floats,record){
  const {stage,volume,cameraWorld,invProjection}=record;
  const uniforms=Object.fromEntries(Object.entries(stage.uniforms).map(([k,value])=>[k,{value}]));
  const m=stage.material;
  let frag=m.fragmentShader;
  const varying=frag.match(/\b(?:varying|in)\s+vec2\s+(\w+)\s*;/)?.[1];
  if(!varying)throw Error('缺少屏幕坐标');
  const matrices=Object.entries(uniforms).filter(([,u])=>u.value?.isMatrix4);
  const select=(pattern,reference)=>matrices.find(([k])=>pattern.test(k))||
    matrices.find(([,u])=>reference&&u.value.elements.every((x,i)=>Math.abs(x-reference.elements[i])<1e-5));
  const inv=select(/^(?:u_?)?(?:inv(?:erse)?Proj(?:ection)?|proj(?:ection)?Inv(?:erse)?)(?:Matrix)?$/i,invProjection);
  const world=select(/^(?:u_?)?(?:cam(?:era)?World|viewInv(?:erse)?|inv(?:erse)?View)(?:Matrix)?$/i,cameraWorld);
  if(!inv||!world||inv===world)throw Error('缺少相机矩阵');
  const shadow=Object.entries(uniforms).find(([k,u])=>u.value?.isDepthTexture&&new RegExp('sampler2DShadow\\s+'+k+'\\b').test(frag));
  const light=shadow&&Array.from(writer.objects.keys()).find(o=>o.castShadow&&o.shadow?.map?.depthTexture===shadow[1].value);
  if(!light)throw Error('投影灯光未在场景内找到');
  // A moving sun can advance between the fullscreen draw and mesh capture.
  const projection=select(/shadow(?:Matrix|VP|Projection)/i,light.shadow.matrix);
  if(!projection||projection===world||projection===inv)throw Error('缺少阴影矩阵');
  uniforms[projection[0]].value=light.shadow.matrix;
  for(const [entry,field] of [[inv,'tuInvProjection'],[world,'tuCamWorld']]){
    // Keep the uniform declaration for the shared parser. Replace uses only.
    const main=frag.search(/\bvoid\s+main\s*\(/);
    if(main<0)throw Error('缺少片元主函数');
    frag=frag.slice(0,main)+frag.slice(main).replace(new RegExp('\\b'+entry[0]+'\\b','g'),'tuBlock.'+field);
  }
  // Three injects the cameraPosition of the *draw* camera, which need not
  // be the scene camera supplied in a separate world-matrix uniform.
  const drawEye=stage.drawEye;
  const detached=drawEye?.length===3&&cameraWorld&&
    drawEye.some((v,i)=>Math.abs(v-cameraWorld.elements[12+i])>1e-5);
  frag=frag.replace(/\bcameraPosition\b/g,detached?literal('vec3',drawEye):'tuBlock.tuCamWorld[3].xyz');
  const material={uniforms,defines:m.defines,fragmentShader:frag,side:2,depthWrite:false,depthTest:false,
    vertexShader:'varying vec2 '+varying+'; void main(){'+varying+'=uv;gl_Position=vec4(uv.x*2.-1.,1.-uv.y*2.,0.,1.);}'};
  const g={position:{count:12},index:{count:6},customInstances:1};
  const program=buildInstanceProgram(compiler,writer,{material,fullscreenVolume:true},g,camera,floats,true);
  const linked=program.uniforms.find(u=>u.shadowLight);
  if(!linked||!program.needsDepth)throw Error('缺少动态光源或场景深度');
  const id='n9999999999';
  volume.shader='Programs/'+id+'.shader';
  volume.uniforms=program.uniforms.filter(u=>u.size||u.shadowLight);
  return {id,...program};
}

function buildDisplayProgram(compiler,writer,camera,floats,record){
  const {pass,field,display,view,depthKey,haloKey}=record;
  const {width,height}=pass.uniforms[pass.colorKey].image;
  const inverse=view.world.clone().multiply(view.projection.clone().invert());
  const uniforms=Object.fromEntries(Object.entries(pass.uniforms).map(([key,value])=>[key,{value}]));
  const material={uniforms,defines:pass.material.defines,side:2,depthWrite:false,depthTest:false,
    vertexShader:'varying vec2 '+field+';void main(){'+field+'=uv;gl_Position=vec4(uv.x*2.-1.,1.-uv.y*2.,0.,1.);}',
    fragmentShader:pass.material.fragmentShader.replace(/\bgl_FragCoord\.xy\b/g,'('+field+'*tuBlock.tuScreen.xy)')};
  const obj={material,fullscreenVolume:true,display:{width,height,inverse,viewScale:view.projection.elements[5],colorKey:pass.colorKey,depthKey,haloKey}};
  const g={position:{count:12},index:{count:6},customInstances:1};
  const program=buildInstanceProgram(compiler,writer,obj,g,camera,floats,false);
  if(!program.needsDepth||!program.uniforms.some(u=>u.buffer==='color'))throw Error('缺少颜色或深度输入');
  const id='n9999999998';
  display.shader='Programs/'+id+'.shader';
  display.uniforms=program.uniforms;
  return {id,...program,uniforms:program.uniforms.map(({property,label,size,depth})=>({property,label,size,depth}))};
}

export async function captureInstancePrograms(writer,camera,floats,composite,rates){
  const programs=[];
  if(writer.liveMirrors)try{await probeContacts(writer);}catch(e){writer.warn('动态平面交点测量失败：'+e.message);}
  let compiler;
  for(const [obj,id] of writer.objects){
    const mirror=writer.liveMirrors?.get(obj);
    const surface=dynamicSurface(obj);
    const backdrop=screenBackground(obj)||obj.isMesh&&obj.material?.isShaderMaterial&&!obj.material.depthWrite&&
      obj.renderOrder<0&&!obj.material.transparent&&!obj.isInstancedMesh&&
      (obj.material.side===1&&(!obj.material.depthTest||surface)||writer.timeline&&(obj.material.side===1||!obj.material.depthTest));
    if(!eligible(obj)&&!mirror&&!backdrop)continue;
    const row=writer.nodes[+id.slice(1)],geometry=writer.geometries[+row.geometry?.slice(1)];
    if(!geometry)continue;
    if(!mirror&&!backdrop&&writer.materials[+row.materials[0]?.slice(1)]?.bakedSurface&&!surface)continue;
    // A chart may change the vertex count. Reusing the original attribute
    // indices on the expanded mesh would corrupt the shader inputs.
    if(writer.chartGeometries?.get(obj.material)?.has(obj.geometry))continue;
    const instanced=obj.geometry.isInstancedBufferGeometry;
    const g=obj.isInstancedMesh?{...geometry,customInstances:obj.count}:instanced?geometry:{...geometry,customInstances:1};
    if(g.customInstances===0){row.visible=false;continue;}
    try{
      if(!g.customInstances||!(obj.isMesh||obj.isPoints||obj.isLine)||!obj.material?.isShaderMaterial)throw Error('未识别逐实例着色器或实例属性');
      if(!compiler){
        const url='/__three_unity__/capture/glslang.mjs';
        compiler=(await import(url)).default();
      }
      const {streams,uniforms,animated,needsDepth,pointQuads,cornerChannel,...program}=buildInstanceProgram(await compiler,writer,obj,g,camera,floats,composite,rates);
      row.program={shader:'Programs/'+id+'.shader',count:g.customInstances,streams,uniforms,animated,timeLabels:program.timeLabels,needsDepth,pointQuads,cornerChannel};
      // The imported base mesh still carries the bake for fallback. Restore
      // only authored inputs on the mesh used by the translated program.
      const {uv,color}=obj.geometry.attributes;
      if(writer.bakeCoordinates.get(obj.material)?.has(obj.geometry)){
        if(uv)row.program.originalUV=writer.bin.array(floats(uv,2));
        else row.program.removeBakedUV=true;
      }
      if(writer.bakedVertexColors.get(obj.material)?.has(obj.geometry)){
        if(color)row.program.originalColor=writer.bin.array(floats(color,color.itemSize===4?4:3));
        else row.program.removeBakedColor=true;
      }
      if(backdrop){
        row.program.backdrop=true;
        if(!obj.material.depthTest&&!/\b(?:projectionMatrix|modelViewMatrix|viewMatrix)\b/.test(obj.material.vertexShader))program.side=2;
      }
      if(mirror){
        const w=writer.options.context.renderer.getDrawingBufferSize(new writer.T.Vector2()).x;
        row.program.planar={plane:mirror.plane,scale:Math.min(1,(mirror.texture.image?.width||w)/w),signs:mirror.signs,anchor:mirror.link?.node,packed:!!mirror.link?.packed};
        if(mirror.rawProjection)Object.assign(row.program.planar,{rawProjection:true,flipVertical:mirror.flipVertical,sharedTarget:mirror.sharedTarget,root:mirror.root});
        if(mirror.localProjection)row.program.planar.localProjection=true;
        if(mirror.localProjection&&obj.isReflector){
          program.mirrorWidth=mirror.texture.image.width;
          program.mirrorHeight=mirror.texture.image.height;
        }
        row.program.planar.contacts=(mirror.contacts||[]).map(({key,...c})=>({...c,property:uniforms.find(u=>u.label===key&&u.size===4)?.property})).filter(c=>c.property);
        for(const hit of row.program.planar.contacts){
          const key=uniforms.find(u=>u.property===hit.property)?.label;
          const uniform=obj.material.uniforms[key];
          if(uniform?.value?.isVector4)(writer.contactInputs??=[]).push({surface:id,hit,uniform});
        }
        program.planar=true;program.composite=true;
        program.opaqueMirror=!!((mirror.rawProjection||mirror.localProjection&&!mirror.scene)&&program.depthWrite&&!program.transparent);
      }
      programs.push({id,...program,uniforms:uniforms.map(({property,label,size,depth,shadowLight,shadowSlot,buffer})=>({property,label,size,depth,shadowLight,shadowSlot,buffer}))});
      if(!obj.isInstancedMesh){
        if(instanced)writer.instances+=g.customInstances;
        writer.triangles+=pointQuads?2*g.index.count*g.customInstances:Math.floor(g.index.count/3)*(g.customInstances-1);
      }
      if(needsDepth)writer.warn('实例着色器采样的深度缓冲已映射为 Unity 相机深度，遮挡边界可能存在差异。');
    }catch(e){writer.warn((row.name||id)+' 实例着色器未能转换，保留基础网格。'+String(e.message).slice(0,300));}
  }
  if(writer.volumePass){
    try{
      if(!compiler){
        const url='/__three_unity__/capture/glslang.mjs';
        compiler=(await import(url)).default();
      }
      programs.push(buildVolumeProgram(await compiler,writer,camera,floats,writer.volumePass));
      writer.warn('已转换原版体积光积分程序，Unity 使用实时相机和光源深度，模糊、历史帧混合与原版可能不同。');
    }catch(e){writer.warn('体积光程序未转换：'+String(e.message).slice(0,300));}
  }
  if(writer.displayPass){
    try{
      if(!compiler)compiler=(await import('/__three_unity__/capture/glslang.mjs')).default();
      programs.push(buildDisplayProgram(await compiler,writer,camera,floats,writer.displayPass));
    }catch(e){writer.warn('原生合成程序未转换，使用采集的调色曲线：'+String(e.message).slice(0,300));}
  }
  if(programs.length)await writer.options.write('native-programs.json',JSON.stringify({programs}));
  return programs.length;
}
