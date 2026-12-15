import {compatiblePixels} from './native-compatible-colors.mjs';

// Convert an exposed linear WebGPU environment cube, independent of scene
// geometry. Sampling the cube works when the texture has no COPY_SRC flag.
const panorama = `
@group(0) @binding(0) var radiance:texture_cube<f32>;
@group(0) @binding(1) var linearClamp:sampler;
@group(0) @binding(2) var<storage,read_write> output:array<vec4f>;
@compute @workgroup_size(8,8)
fn main(@builtin(global_invocation_id) id:vec3u, @builtin(num_workgroups) groups:vec3u){
  let size=groups.xy*8u;
  let uv=(vec2f(id.xy)+0.5)/vec2f(size);
  let lon=(uv.x-0.5)*6.28318530718;
  let lat=(0.5-uv.y)*3.14159265359;
  let ray=vec3f(cos(lon)*cos(lat),sin(lat),sin(lon)*cos(lat));
  output[id.y*size.x+id.x]=textureSampleLevel(radiance,linearClamp,ray,0.0);
}`;

const scalar=x=>x?.value??x;
function bounded(x,min,max,fallback){
  const n=scalar(x);
  return Number.isFinite(n)&&n>=min&&n<=max?n:fallback;
}
export function environmentCube(app){
  for(const env of [app?.environment,app?.sky,app?.scene?.environment]){
    for(const t of [env?.source,env?.radiance,env?.cubeMap,env?.texture,env]){
      const g=t?.gpu??t;
      if(t?.dimension!=='cube'&&!t?.isCubeTexture)continue;
      if(!g?.createView||g.width!==g.height||g.depthOrArrayLayers!==6||
        !(g.width>=8&&g.width<=16384)||g.sampleCount!==1||!(g.usage&4))continue;
      if(['rgba16float','rgba8unorm','rgba8unorm-srgb','bgra8unorm','bgra8unorm-srgb','rg11b10ufloat'].includes(g.format))return g;
    }
  }
}
// Fitted ACES is not interchangeable with other curves called filmic. Require
// the published fit, its colour matrices and an active call, not a UI label.
export function fittedDisplay(app){
  const post=app?.post??app?.postProcessing;
  if(!post||post.enabled===false)return;
  const exposure=bounded(app.settings?.exposure??app.renderer?.toneMappingExposure??post.params?.exposure,.001,1000);
  if(!exposure)return;
  const passes=[post.finalPass,post.outputPass,...Object.values(post).filter(p=>p?.source&&p?.colorFormats)];
  for(const pass of new Set(passes)){
    if(!pass||pass.enabled===false)continue;
    const source=pass.source??pass.code;
    if(typeof source!=='string'||source.length>2e6)continue;
    const src=source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,'');
    if(!['0.0245786','0.983729','0.238081','0.59719','1.60475'].every(v=>src.includes(v)))continue;
    const fn=src.match(/\bfn\s+(\w+)\s*\([^)]*\)\s*->\s*vec3(?:f|\s*<\s*f32\s*>)\s*\{[^{}]*0\.59719[^{}]*1\.60475[^{}]*\/\s*0\.60*f?\b/);
    if(!fn||!new RegExp('\\b'+fn[1]+'\\s*\\(').test(src.slice(fn.index+fn[0].length)))continue;
    const p=post.params??post.uniforms?.fields;
    const grade=(key,lo,hi,def)=>src.includes('.'+key)?bounded(p?.[key],lo,hi,def):def;
    return {exposure,adaptation:1,warmth:grade('warmth',-.5,.5,0),contrast:grade('contrast',.25,4,1),
      saturation:grade('saturation',0,4,1),vignette:grade('vignette',0,1,0)};
  }
}
// Only promote a meter that actually writes the storage buffer used by the
// display pass. A property named "exposure" may be a manual gain instead.
// Verify log luminance, weighted centre falloff and asymmetric log adaptation
// from the active kernel, without executing any source expressions.
export function exposureMeter(post,initial){
  if(!Number.isFinite(initial)||initial<=0||!post?.exposure)return;
  const params=post.autoExposure??post.exposureSettings;
  if(!params||!(scalar(params.enabled)===true||scalar(params.enabled)===1))return;
  const reference=bounded(params.refLum??params.ref??params.targetLuminance,.0001,1000);
  const low=bounded(params.min??params.minExposure,.001,1000);
  const high=bounded(params.max??params.maxExposure,.001,1000);
  const rise=bounded(params.up??params.speedUp,.001,100);
  const fall=bounded(params.down??params.speedDown,.001,100);
  if(!reference||!low||!high||!rise||!fall||low>=high||initial<low||initial>high)return;
  const candidates=Object.values(post).filter(k=>k&&typeof k==='object'&&k.bindings&&k.enabled!==false);
  const number='(\\d*\\.?\\d+(?:[eE][+-]?\\d+)?)f?';
  for(const kernel of candidates){
    const code=kernel.source??kernel.code;
    if(typeof code!=='string'||code.length>1048576)continue;
    const source=code.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,'').replace(/\s+/g,'');
    if(!source.includes('@compute')||!source.includes('textureLoad(')||
      !/log2\(max\(\w+\(\w+\),/.test(source)||!source.includes('exp2(mix(log2(')||
      !/1(?:\.0+)?-exp\(-[\w.]+\*[\w.]+\)/.test(source))continue;
    if(!Object.entries(kernel.bindings.specs??kernel.bindings).some(([key,binding])=>/^\w+$/.test(key)&&
      (binding?.storage===post.exposure||binding?.storage?.gpu&&binding.storage.gpu===post.exposure.gpu)&&
      binding.access==='read_write'&&source.includes(key+'[0]=')))continue;
    const weight=source.match(new RegExp('max\\(1(?:\\.0+)?-length\\(\\w+\\*vec2(?:f|<f32>)\\('+number+','+number+'\\)\\)\\*'+number+','+number+'\\)'));
    const partial=source.match(new RegExp('select\\((\\w+),pow\\(\\1,'+number+'\\),\\1>1(?:\\.0+)?\\)'));
    if(!weight||!partial)continue;
    const [x,y,scale,floor]=weight.slice(1).map(Number),power=Number(partial[2]);
    if(!(x>0&&x<=10&&y>0&&y<=10&&scale>0&&scale<=10&&floor>0&&floor<=1&&power>0&&power<=1))continue;
    return {initial,reference,low,high,rise,fall,power,weight:[x,y,scale,floor]};
  }
}
function encode(x){return Math.round(255*(x<=.0031308?12.92*x:1.055*Math.pow(x,1/2.4)-.055));}
const fit=x=>(x*(x+.0245786)-.000090537)/(x*(.983729*x+.432951)+.238081);
const clamp=x=>Math.min(1,Math.max(0,x));
export function fittedColor(r,g,b,p){
  r*=1+p.warmth;b*=1-p.warmth;
  const l=.2126*r+.7152*g+.0722*b;
  const linear=x=>.18*Math.pow(Math.max(0,l+(x-l)*p.saturation)*p.adaptation/.18,p.contrast)*p.exposure/.6;
  r=linear(r);g=linear(g);b=linear(b);
  const a=fit(.59719*r+.35458*g+.04823*b),d=fit(.076*r+.90834*g+.01566*b),e=fit(.0284*r+.13383*g+.83777*b);
  return [clamp(1.60475*a-.53108*d-.07367*e),clamp(-.10208*a+1.10813*d-.00605*e),clamp(-.00327*a-.07276*d+1.07602*e)];
}
export function buildDisplay(writer,p){
  const side=33,range=Math.min(4096,Math.max(1,8/(p.adaptation*p.exposure)));
  const bytes=new Uint8Array(4*side**3);
  const levels=Array.from({length:side},(_,i)=>range*(i/(side-1))**3);
  let i=0;
  for(const b of levels)for(const g of levels)for(const r of levels){
    const c=fittedColor(r,g,b,p);
    for(const x of c)bytes[i++]=encode(x);
    bytes[i++]=255;
  }
  return {mode:'ACESFilmic',side,range,samples:writer.bin.array(bytes),...p};
}
async function readDevice(device,size,record){
  let staging,scoped=false,error;
  try{
    device.pushErrorScope('validation');scoped=true;
    staging=device.createBuffer({size,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
    const cmd=device.createCommandEncoder();
    record(cmd,staging);
    device.queue.submit([cmd.finish()]);
    scoped=false;error=await device.popErrorScope();
    if(error)throw Error(error.message);
    await staging.mapAsync(GPUMapMode.READ);
    return new Float32Array(staging.getMappedRange().slice(0));
  }finally{
    if(scoped)await device.popErrorScope();
    staging?.destroy();
  }
}
async function cubePixels(device,cube,width,height){
  let out;
  try{
    const size=width*height*16;
    return await readDevice(device,size,(cmd,staging)=>{
      out=device.createBuffer({size,usage:GPUBufferUsage.COPY_SRC|GPUBufferUsage.STORAGE});
      const module=device.createShaderModule({code:panorama});
      const pipeline=device.createComputePipeline({layout:'auto',compute:{module,entryPoint:'main'}});
      const group=device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[
        {binding:0,resource:cube.createView({dimension:'cube',mipLevelCount:1})},
        {binding:1,resource:device.createSampler({magFilter:'linear',minFilter:'linear'})},
        {binding:2,resource:{buffer:out}}
      ]});
      const pass=cmd.beginComputePass();
      pass.setPipeline(pipeline);pass.setBindGroup(0,group);pass.dispatchWorkgroups(width/8,height/8);pass.end();
      cmd.copyBufferToBuffer(out,0,staging,0,size);
    });
  }finally{out?.destroy();}
}
export function encodeRadiance(samples,limit=65504){
  let max=0;
  for(let i=0;i<samples.length;i+=4){
    max=Math.max(max,samples[i],samples[i+1],samples[i+2]);
  }
  if(!Number.isFinite(max)||!(max>.00001))return;
  const scale=Math.min(Math.max(1,max),limit),rgba=new Uint8ClampedArray(samples.length);
  for(let i=0;i<samples.length;i+=4){
    for(let c=i;c<i+3;c++)rgba[c]=encode(clamp(samples[c]/scale));
    rgba[i+3]=255;
  }
  return {scale,rgba};
}
// Validate the cloud layer's geometry and horizontal velocity against both
// integrated displacement and the direction uniform. Recover the projection
// from the panorama writer. The mask keeps static sky pixels stationary.
export function cloudLayer(clouds){
  const f=clouds?.frameBlock?.fields,s=clouds?.settingsBlock?.fields;
  const shell=scalar(s?.shell),clock=scalar(f?.clock),step=scalar(f?.windDelta);
  const wind=scalar(f?.wind),direction=scalar(s?.wind),dt=clock?.[2],time=clock?.[1];
  const kernel=clouds?.panoKernel,texture=clouds?.panorama;
  if(!texture?.gpu||clouds.enabled===false||!kernel||kernel.enabled===false||
     !(shell?.[0]>0&&shell[1]>0&&shell[2]>0&&shell[3]>0&&dt>0&&time>=dt))return;
  const bindings=kernel.bindings?.specs??kernel.bindings;
  const code=kernel.source??kernel.code;
  if(!bindings||typeof code!=='string'||code.length>1e6)return;
  const src=code.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,'').replace(/\s+/g,'');
  const out=src.match(/textureStore\((\w+),\w+,vec4f\((\w+)\.\w+,1(?:\.0+)?-\2\.alpha\)\)/);
  const projection=src.match(/let(\w+)=(\w+)\.y\*\2\.y\*([\d.]+)f?-([\d.]+)f?;let(\w+)=\2\.x\*([\d.]+)f?;let\w+=vec3f\(cos\(\1\)\*cos\(\5\),sin\(\1\),cos\(\1\)\*sin\(\5\)\)/);
  if(!out||bindings[out[1]]?.storageTexture!==texture||!projection)return;
  const span=+projection[3],offset=+projection[4],turn=+projection[6];
  if(!(Math.abs(span-offset-Math.PI/2)<.001&&offset>=0&&offset<=Math.PI/2&&Math.abs(turn-2*Math.PI)<.001))return;
  const x=step?.[0]/dt,z=step?.[1]/dt,speed=Math.hypot(x,z);
  const height=shell[0]+shell[1]*.5;
  if(!(speed>0&&speed/height>0&&speed/height<.1&&
    Math.hypot(x/speed-direction?.[0],z/speed-direction?.[1])<.02&&
    Math.hypot(x-wind?.[0]/time,z-wind?.[1]/time)<.1*speed))return;
  return {texture,flow:[x/height,-z/height],span,offset};
}
// Separate a measured premultiplied sky layer from a lower-resolution
// environment. Compare the reconstructed layer to the cube on cloudy rays.
// Reject incompatible radiance spaces, near-uniform masks and a panorama
// with too few clear samples. Keep the original cube for lighting.
export function splitCloudRadiance(cube,w,h,rgba,cw,ch,span,offset){
  if(cube.length!==4*w*h||rgba.length!==4*cw*ch||cw<8||ch<4||w%2||
     !(span>0&&offset>=0)||!rgba.every(Number.isFinite))return;
  const clear=cube.slice(),coverage=new Uint8ClampedArray(rgba.length);
  let lo=1,hi=0;
  for(let k=0;k<rgba.length;k+=4){
    const alpha=1-rgba[k+3];
    if(alpha<-.001||alpha>1.001||Math.min(rgba[k],rgba[k+1],rgba[k+2])<-.001)return;
    lo=Math.min(lo,alpha);hi=Math.max(hi,alpha);
    coverage[k]=coverage[k+1]=coverage[k+2]=encode(clamp(alpha));coverage[k+3]=255;
  }
  if(hi-lo<.05)return;
  let area=0,before=0,after=0;
  const line=new Float32Array(w*4),weight=new Float32Array(w),colors=new Float32Array(w*3);
  for(let y=0;y<h/2;y++){
    const elevation=(.5-(y+.5)/h)*Math.PI;
    const fy=Math.min(ch-1,Math.max(0,Math.sqrt((elevation+offset)/span)*ch-.5));
    const v=Math.floor(fy),v2=Math.min(ch-1,v+1),dy=fy-v;
    let visible=0;
    for(let x=0;x<w;x++){
      const fx=((x+w/2)%w+.5)*cw/w-.5,u=Math.floor(fx),dx=fx-u;
      const a=(u+cw)%cw,b=(u+1)%cw;
      for(let c=0;c<4;c++){
        line[x*4+c]=(1-dy)*((1-dx)*rgba[(v*cw+a)*4+c]+dx*rgba[(v*cw+b)*4+c])+
                          dy*((1-dx)*rgba[(v2*cw+a)*4+c]+dx*rgba[(v2*cw+b)*4+c]);
      }
      const t=clamp(line[4*x+3]);
      // Prefer the clear neighbourhood at the same elevation. The solar
      // disc should never be advected with a cloud.
      weight[x]=clamp((t-.91)/.08);visible+=weight[x];
      for(let c=0;c<3;c++)colors[3*x+c]=cube[4*(y*w+x)+c]*weight[x];
    }
    if(visible<w*.03)continue;
    const radius=Math.max(2,Math.round(w/24));
    let count=0;const total=[0,0,0];
    const add=(x,sign)=>{
      const i=(x+w)%w;count+=sign*weight[i];
      for(let c=0;c<3;c++)total[c]+=sign*colors[3*i+c];
    };
    for(let p=-radius;p<=radius;p++)add(p,1);
    for(let x=0;x<w;x++){
      if(x){add(x-radius-1,-1);add(x+radius,1);}
      if(count<2)continue;
      const t=clamp(line[x*4+3]),a=1-t,blend=clamp(a*16);
      if(a<.001)continue;
      for(let c=0;c<3;c++){
        const i=4*(y*w+x)+c,base=total[c]/count,scatter=line[4*x+c];
        if(cube[i]>4*(base+scatter+.01))continue;
        clear[i]+=blend*(base-cube[i]);
        before+=a*Math.abs(base-cube[i]);
        after+=a*Math.abs(base*t+scatter-cube[i]);
      }
      area+=a;
    }
  }
  if(area<w*h*.0005||!(before>0&&after<before*.9))return;
  return {clear,coverage,ratio:after/before};
}
async function writeSkyImage(writer,path,data,width,height){
  const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
  canvas.getContext('2d').putImageData(new ImageData(data,width,height),0,0);
  const png=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
  if(!png)throw Error('PNG 编码失败');
  await writer.options.write(path,png);
}
// The angular projection can have a much lower sample density than the
// sky cube. Reconstruct the *linear* premultiplied light and transmittance
// together before PNG quantisation. This moves bicubic filtering off the
// per-frame shader path. No additional camera or cloud simulation is used.
export function reconstructCloudLayer(data,width,height){
  if(!(Number.isSafeInteger(width)&&Number.isSafeInteger(height)&&width>=4&&height>=4&&
     data?.length===width*height*4))return;
  // Two uncompressed 4-channel textures. Limit the reconstructed pair to
  // 6 MiB at the base mip and never downsample a denser source.
  const factor=Math.min(3,Math.floor(2048/Math.max(width,height)),
    Math.floor(Math.sqrt(786432/(width*height))));
  if(factor<2)return {data,width,height};
  const w=width*factor,h=height*factor;
  const row=new Float32Array(w*height*4),result=new Float32Array(w*h*4);
  function expand(input,output,lines,n,step,stride,nextStride,wrap){
    const index=i=>step*(wrap?(i+n)%n:Math.min(n-1,Math.max(0,i)));
    for(let j=0;j<n*factor;j++){
      const u=(j+.5)/factor-.5,k=Math.floor(u),t=u-k;
      const ia=index(k-1),ib=index(k),ic=index(k+1),id=index(k+2);
      const blend=t*t*(3-2*t),l=.5*t*(1-t)*(1-t),r=.5*t*t*(1-t);
      for(let i=0,src=0,dst=j*step;i<lines;i++,src+=stride,dst+=nextStride){
        for(let c=0;c<4;c++){
          const a=input[src+ia+c],b=input[src+ib+c],d=input[src+id+c],v=input[src+ic+c];
          // Mild inverse of the final bilinear footprint. Limit the
          // reconstruction to the adjacent interval so bright cloud edges
          // cannot ring into empty sky or yield negative transmittance.
          const detail=(b-.5*(a+v))*(1-blend)+(v-.5*(b+d))*blend;
          const value=b+(v-b)*blend+l*(v-a)-r*(d-b)+.35*detail;
          output[dst+c]=Math.max(Math.min(b,v),Math.min(Math.max(b,v),value));
        }
      }
    }
  }
  expand(data,row,height,width,4,width*4,w*4,true);
  expand(row,result,w,height,w*4,4,4,false);
  return {data:result,width:w,height:h};
}
// Some sky materials use a sparse panorama for reflections but a second,
// temporally filtered scattering texture for directions inside a frustum.
// Look up the actual sampler and basis in WGSL. Never use the screen colour,
// a camera background, or a depth-composited render target for this layer.
export function projectedCloudLayer(module,panorama){
  const code=module?.code??module?.source,bindings=module?.bindings?.specs??module?.bindings;
  if(typeof code!=='string'||code.length>1e6||!bindings)return;
  const src=code.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,'').replace(/\s+/g,'');
  if(!Object.entries(bindings).some(([key,b])=>b?.texture===panorama&&src.includes('textureSampleLevel('+key+',')))return;
  const axes=src.match(/let(\w+)=dot\((\w+),(\w+)\.(\w+)\);let(\w+)=dot\(\2,\3\.(\w+)\);let(\w+)=dot\(\2,\3\.(\w+)\);/);
  if(!axes)return;
  const [,x,,block,right,y,up,z,forward]=axes;
  const body=src.slice(axes.index+axes[0].length);
  const proj=body.match(/let(\w+)=vec2f\((\w+)\/max\((\w+),[\d.eE+-]+\)\/(\w+)\.(\w+)\.x\*0?\.5\+0?\.5,0?\.5-(\w+)\/max\(\3,[\d.eE+-]+\)\/\4\.\5\.y\*0?\.5\);/);
  if(!proj||proj[2]!==x||proj[3]!==z||proj[4]!==block||proj[6]!==y)return;
  const test=body.match(/let\w+=(\w+)\.(\w+)>0?\.5&&(\w+)>[\d.eE+-]+&&/);
  if(!test||test[1]!==block||test[3]!==z)return;
  // Require a premultiplied RGB term with explicitly inverted alpha. An
  // opaque scene pass or a direct transmittance source is not interchangeable.
  const tap=body.match(/let(\w+)=max\(textureSampleLevel\((\w+),\w+,(\w+),0(?:\.0+)?\),vec4f\(0(?:\.0+)?\)\);/);
  const blend=body.match(/returnvec4f\((\w+)\.rgb\*(\w+),1(?:\.0+)?-min\(\1\.a,1(?:\.0+)?\)\*\2\);/);
  if(!tap||!blend||tap[3]!==proj[1]||tap[1]!==blend[1])return;
  const fields=bindings[block]?.uniform?.fields;
  if(!(scalar(fields?.[test[2]])>.5))return;
  const vec=k=>{const v=scalar(fields[k]);return [v?.x??v?.[0],v?.y??v?.[1],v?.z??v?.[2]];};
  const basis=[right,up,forward].map(vec),[tx,ty]=vec(proj[5]);
  if(![tx,ty].every(t=>Number.isFinite(t)&&t>.01&&t<50))return;
  for(let i=0;i<3;i++){
    const v=basis[i];
    if(!v.every(Number.isFinite)||Math.abs(Math.hypot(...v)-1)>.002)return;
    for(let j=0;j<i;j++)if(Math.abs(v.reduce((q,t,k)=>q+t*basis[j][k],0))>.002)return;
  }
  const sampler=bindings[tap[2]]?.texture;
  let tex;
  try{tex=typeof sampler==='function'?sampler():sampler;}catch{return;}
  const g=tex?.gpu;
  if(!g||g===panorama?.gpu||g.format!=='rgba16float'||g.depthOrArrayLayers!==1||
     g.sampleCount!==1||!(g.usage&4)||!(g.usage&8)||g.width<32||g.height<32||
     g.width>2048||g.height>2048||g.width*g.height>2097152||
     Math.abs(g.width*ty/(g.height*tx)-1)>.05)return;
  // Reflect source +Z into Unity space. Scale X/Y into centred UV offsets.
  const transform=basis.flatMap(([a,b,c],i)=>{
    const k=i===2?1:.5/(i?ty:tx);
    return [a*k,b*k,-c*k];
  });
  return {g,transform};
}
export function packCloudProjection(data){
  if(!data?.length||data.length%4)return;
  let lo=1,hi=0;
  for(let i=0;i<data.length;i+=4){
    const a=data[i+3];
    if(!Number.isFinite(a)||a<-.001||a>1.001||Math.min(data[i],data[i+1],data[i+2])<-.001)return;
    lo=Math.min(lo,a);hi=Math.max(hi,a);
  }
  if(hi-lo<.02)return;
  const packed=encodeRadiance(data);
  if(!packed)return;
  // One bilinear fetch for both fields. Keep PNG alpha >= 128 to avoid
  // colour loss through the canvas' premultiplied backing store at thin edges.
  for(let i=3;i<data.length;i+=4)packed.rgba[i]=255-Math.round(clamp(data[i])*127);
  return packed;
}
async function cloudPixels(device,g){
  const w=g.width,h=g.height,size=w*h*16;
  let out;
  try{
    return await readDevice(device,size,(cmd,dest)=>{
      out=device.createBuffer({size,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC});
      const module=device.createShaderModule({code:`
        @group(0) @binding(0) var layerTex:texture_2d<f32>;
        @group(0) @binding(1) var<storage,read_write> output:array<vec4f>;
        @compute @workgroup_size(8,8)
        fn main(@builtin(global_invocation_id) pos:vec3u){
          let dim=textureDimensions(layerTex,0);
          if(all(pos.xy<dim)){output[pos.y*dim.x+pos.x]=textureLoad(layerTex,vec2i(pos.xy),0);}
        }`});
      const pipeline=device.createComputePipeline({layout:'auto',compute:{module,entryPoint:'main'}});
      const group=device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[
        {binding:0,resource:g.createView({dimension:'2d',mipLevelCount:1})},{binding:1,resource:{buffer:out}}]});
      const pass=cmd.beginComputePass();pass.setPipeline(pipeline);pass.setBindGroup(0,group);
      pass.dispatchWorkgroups(Math.ceil(w/8),Math.ceil(h/8));pass.end();cmd.copyBufferToBuffer(out,0,dest,0,size);
    });
  }finally{out?.destroy();}
}
async function separateClouds(device,layer,pixels,width,height,writer,clouds){
  const g=layer.texture.gpu,w=g.width,h=g.height,size=w*h*16;
  if(g.format!=='rgba16float'||g.depthOrArrayLayers!==1||g.sampleCount!==1||!(g.usage&4)||
     !(w>=8&&h>=4&&size<=16*1024*1024))return;
    const data=await cloudPixels(device,g);
    const separate=splitCloudRadiance(pixels,width,height,data,w,h,layer.span,layer.offset);
    if(!separate)return;
    const grid=reconstructCloudLayer(data,w,h);
    const packed=encodeRadiance(grid.data);
    if(!packed)return;
    const cloudColor='textures/native-cloud-light.png',cloudMask='textures/native-cloud-coverage.png';
    const {width:cw,height:ch}=grid;
    await writeSkyImage(writer,cloudColor,packed.rgba,cw,ch);
    let mask=separate.coverage;
    if(grid.data!==data){
      // Reuse the packed buffer once the light image has been encoded.
      mask=packed.rgba;
      for(let i=0;i<grid.data.length;i+=4)
        mask[i]=mask[i+1]=mask[i+2]=encode(clamp(1-grid.data[i+3]));
    }
    await writeSkyImage(writer,cloudMask,mask,cw,ch);
    const settings={cloudColor,cloudScale:packed.scale,cloudMask,cloudFlow:[...layer.flow,layer.span,layer.offset]};
    let projection;
    try{
      const layerView=projectedCloudLayer(clouds?.module,layer.texture);
      if(layerView){
        const {g:gpu,transform}=layerView;
        const patch=packCloudProjection(await cloudPixels(device,gpu));
        if(patch){
          const name='textures/native-cloud-directional.png';
          await writeSkyImage(writer,name,patch.rgba,gpu.width,gpu.height);
          Object.assign(settings,{cloudPatch:name,cloudBasis:transform,cloudPatchScale:patch.scale});
          projection=[gpu.width,gpu.height];
        }
      }
    }catch(e){writer.warn('高分辨率云层读取失败，沿用全景云。'+e.message);}
    return {clear:separate.clear,ratio:separate.ratio,grid:[cw,ch],settings,projection};
}
async function cloudMask(app,device,writer){
  const layer=cloudLayer(app.clouds??app.sky?.clouds??app.atmosphere?.clouds);
  if(!layer)return;
  const image=await compatiblePixels(device,layer.texture,false,true);
  if(!image)return;
  const {width,height,data}=image;
  let min=255,max=0;
  for(let i=0;i<data.length;i+=4){
    const a=255-data[i+3];
    min=Math.min(min,a);max=Math.max(max,a);
    data[i]=data[i+1]=data[i+2]=encode(a/255);data[i+3]=255;
  }
  if(max-min<8)return;
  const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
  canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(data.buffer),width,height),0,0);
  const png=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
  if(!png)return;
  const cloudMask='textures/native-cloud-coverage.png';
  await writer.options.write(cloudMask,png);
  Object.assign(writer.nativeSky,{cloudMask,cloudFlow:[...layer.flow,layer.span,layer.offset]});
  return layer.flow;
}
export async function captureGpuEnvironment(app,writer,withDisplay){
  const device=app?.gpu?.device??app?.renderer?.device;
  if(!device?.queue||!device.createCommandEncoder)return;
  const result={};
  const grade=withDisplay&&fittedDisplay(app);
  if(grade){
    const buffer=(app.post??app.postProcessing)?.exposure?.gpu;
    if(buffer?.size>=4&&buffer.usage&GPUBufferUsage.COPY_SRC)try{
      const [value]=await readDevice(device,4,(cmd,dest)=>cmd.copyBufferToBuffer(buffer,0,dest,0,4));
      grade.adaptation=bounded(value,.001,1000,1);
      const meter=exposureMeter(app.post??app.postProcessing,value);
      if(meter)grade.meter=meter;
    }catch(e){writer.warn('自动曝光读回失败，使用源曝光参数。'+e.message);}
    result.grade=buildDisplay(writer,grade);
    result.stats={...grade};
    writer.compatHDR=true;
  }
  const cube=environmentCube(app);
  if(cube&&!writer.nativeSky&&app.scene?.background==null&&
      (app.sceneRenderer?.background||app.sky||app.environment?.background)){
    try{
      // Equirectangular sampling is sparsest at the equator. Preserve the
      // source's angular detail near cube edges and avoid two low-res filters.
      const height=Math.min(1024,Math.max(256,2**Math.ceil(Math.log2(cube.width*Math.PI)))),width=height*2;
      const pixels=await cubePixels(device,cube,width,height);
      const clouds=app.clouds??app.sky?.clouds??app.atmosphere?.clouds;
      const layer=cloudLayer(clouds);
      let separate;
      if(layer&&grade)try{separate=await separateClouds(device,layer,pixels,width,height,writer,clouds);}
      catch(e){writer.warn('独立云层读取失败，沿用环境贴图。'+e.message);}
      const packed=encodeRadiance(separate?.clear??pixels,result.grade?.range??1);
      if(!packed)throw Error('环境贴图无有效辐射值');
      const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
      const ctx=canvas.getContext('2d');
      ctx.putImageData(new ImageData(packed.rgba,width,height),0,0);
      const png=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      if(!png)throw Error('PNG 编码失败');
      const map='textures/native-sky.png';
      await writer.options.write(map,png);
      writer.nativeSky={map,radianceScale:packed.scale};
      if(grade)writer.skyDiffuse=skyDiffuse(pixels,width,height);
      result.stats={...result.stats,diffuse:writer.skyDiffuse,panorama:[width,height],radianceScale:packed.scale};
      if(separate){
        Object.assign(writer.nativeSky,separate.settings);
        result.stats.cloudFlow=layer.flow;
        result.stats.cloudResidual=separate.ratio;
        result.stats.cloudSource=[layer.texture.gpu.width,layer.texture.gpu.height];
        result.stats.cloudGrid=separate.grid;
        if(separate.projection)result.stats.cloudProjection=separate.projection;
      }else try{result.stats.cloudFlow=await cloudMask(app,device,writer);}
      catch(e){writer.warn('云层透明度读取失败，保留静态天空。'+e.message);}
      writer.warn(result.stats.cloudFlow?'已按源云层透明度与风速近似重建全景天空的云层运动。':
        '已将可采样的 GPU 环境立方体转换为全景天空，保留采集时刻的云层和曝光。');
    }catch(e){writer.warn('无法读取 GPU 环境贴图，保留原天空后备材质。'+e.message);}
  }
  return result;
}
// Estimate downwelling diffuse irradiance divided by pi directly from the
// top hemisphere. Weight each equirectangular sample by solid angle and the
// cosine of the receiving surface. Never include an unrendered lower half.
export function skyDiffuse(data,width,height){
  if(data.length!==4*width*height||height<2)return;
  let sum=0;
  const rgb=[0,0,0];
  for(let row=0;row<Math.floor(height/2);row++){
    const phi=(row+.5)*Math.PI/height;
    const weight=Math.sin(phi)*Math.cos(phi);
    for(let x=0;x<width;x++){
      const i=(row*width+x)*4;
      for(let c=0;c<3;c++)rgb[c]+=Math.max(0,data[i+c])*weight;
      sum+=weight;
    }
  }
  const result=rgb.map(x=>x/sum);
  if(result.every(Number.isFinite)&&Math.max(...result)>0)return result;
}
