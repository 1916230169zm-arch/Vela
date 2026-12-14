// Only follow the branch that reads the scene and feeds a bloom input on the
// linked display pass. Resolve ping-pong writes by draw order, not texture ID.
function bloomPath(pass){
  if(!pass.passes||!pass.inputs)return;
  const scene=pass.inputs.find(i=>i.key===pass.colorKey)?.texture;
  let candidates=pass.inputs.filter(i=>i.texture!==scene&&/bloom|glow|halo/i.test(i.key));
  if(!candidates.length){
    // Names may have been minified. Consider only one secondary colour
    // attachment and require the complete linked, measured branch below.
    candidates=pass.inputs.filter(i=>i.texture!==scene&&!i.texture?.isDepthTexture);
  }
  if(!scene||candidates.length!==1)return;
  const chain=[],last=new Map([[scene,-1]]);
  for(const p of pass.passes){
    if(!p.output||p.output===scene)continue;
    // A threshold stage may also read AO or volumetrics derived from the same
    // scene. Treat those as neutral, just as in the display response chart.
    const direct=p.inputs.filter(i=>i.texture===scene);
    const from=(direct.length?direct:p.inputs.filter(i=>last.has(i.texture))).map(i=>({key:i.key,id:last.get(i.texture)}));
    if(!from.length){last.delete(p.output);continue;}
    last.set(p.output,chain.push({...p,from})-1);
  }
  const end=last.get(candidates[0].texture);
  if(end===undefined)return;
  const used=new Set([end]);
  for(let i=end;i>=0;i--)if(used.has(i))for(const {id} of chain[i].from)if(id>=0)used.add(id);
  const stages=chain.map((p,id)=>({...p,id})).filter(p=>used.has(p.id));
  if(stages.length<2||stages.length>32||stages.filter(p=>p.from.some(f=>f.id===-1)).length!==1)return;
  const {width:w,height:h}=scene.image;
  if(w<64||h<32||stages.some(p=>!(p.output.image?.width>0&&p.output.image?.height>0))||
     stages.reduce((sum,p)=>sum+p.output.image.width*p.output.image.height,0)>8*1024*1024)return;
  return {key:candidates[0].key,stages,w,h};
}

// Estimate the level weights from the actual edge-spread function. Different
// composers use different mip counts and radii, even for the same input size.
function fitSpread(row,scale){
  const n=row.length/4;
  const samples=Array.from({length:n},(_,i)=>(row[4*i]+row[4*i+1]+row[4*i+2])/3);
  const flank=Math.max(1,Math.floor(n*.1));
  const mean=values=>values.reduce((a,b)=>a+b,0)/values.length;
  const low=mean(samples.slice(0,flank)),high=mean(samples.slice(-flank));
  if(!(high>1e-4&&low>=-.001&&low<high*.05))return;
  const profile=[];
  for(let i=0;i<n/2-1;i++){
    const d=(n/2-i-.5)*scale;
    if(d>256)continue;
    const edge=(samples[i]+high-samples[n-1-i]-low)/(2*(high-low));
    if(!Number.isFinite(edge)||Math.abs(edge)>.6)return;
    profile.push({d,edge});
  }
  if(!profile.some(p=>p.edge>.01))return;
  const normalTail=x=>.5*(1-Math.tanh(.79788456*(x+.044715*x*x*x)));
  const bases=Array.from({length:8},(_,i)=>profile.map(p=>normalTail(p.d/(1.35*2**i))));
  const weight=Array(8).fill(0),model=profile.map(()=>0);
  weight[0]=1;
  for(let i=0;i<model.length;i++)model[i]=bases[0][i];
  // Pairwise mass transfers keep energy exactly one and all lobes positive.
  for(let k=0;k<24;k++)for(let i=0;i<8;i++)for(let j=0;j<8;j++){
    if(i===j||!weight[i])continue;
    let dot=0,len=0;
    for(let a=0;a<model.length;a++){
      const v=bases[j][a]-bases[i][a];
      dot+=v*(profile[a].edge-model[a]);len+=v*v;
    }
    const amount=Math.min(weight[i],Math.max(0,dot/(len+1e-12)));
    weight[i]-=amount;weight[j]+=amount;
    for(let a=0;a<model.length;a++)model[a]+=amount*(bases[j][a]-bases[i][a]);
  }
  if(Math.max(...model.map((x,i)=>Math.abs(x-profile[i].edge)))>.14)return;
  while(weight.length>1&&weight.at(-1)<.001)weight.pop();
  return {weights:weight,high};
}

function additiveGain(T,key,grade,bare,drawGrade,domain,texture){
  // Measure the real gain (also handles uniforms with arbitrary names). A
  // disabled branch, or a source which multiplies rather than adds, is rejected.
  const factor=1;
  const u=grade.uniforms[key],prev=u.value;
  let lit;
  try{u.value=texture(new Float32Array([factor,factor,factor,1]),1,1,T.FloatType);lit=drawGrade();}
  finally{u.value=prev;}
  const side=Math.round(Math.cbrt(bare.length/4)),step=4*(side*side+side+1);
  const grey=(a,i)=>a[step*i]+a[step*i+1]+a[step*i+2];
  const gains=[];
  for(let i=0;i<side-1;i++){
    const y=grey(lit,i);
    if(y-grey(bare,i)<=4)continue;
    for(let j=i;j<side-1;j++){
      const a=grey(bare,j),b=grey(bare,j+1);
      if(y<a||y>b||b-a<4)continue;
      const pos=j+(y-a)/(b-a);
      gains.push(domain*((pos/(side-1))**3-(i/(side-1))**3)/factor);
      break;
    }
  }
  if(gains.length<4)return;
  gains.sort((a,b)=>a-b);
  const gain=gains[gains.length>>1];
  if(!(gain>0)||gains.filter(v=>Math.abs(v-gain)<Math.max(.005,.25*gain)).length<gains.length*.6)return;
  return gain;
}

// Some display shaders mix blurred highlights after tone mapping. Sample
// the additional display response over both base luminance and halo energy.
// Reject nonmonotone and cross-channel operators instead of guessing a gain.
function haloResponse(T,grade,key,bare,drawGrade,texture){
  const side=Math.round(Math.cbrt(bare.length/4)),rows=17;
  const u=grade.uniforms[key],prev=u.value,table=[],index=i=>4*i*(side*side+side+1);
  let peak=0;
  try{
    for(let y=0;y<rows;y++){
      const x=(y/(rows-1))**2;
      if(y)u.value=texture(new Float32Array([x,x,x,1]),1,1,T.FloatType);
      const data=y?drawGrade():bare;
      for(let i=0;i<side;i++)for(let c=0;c<3;c++){
        const ix=index(i)+c,d=data[ix]-bare[ix];
        if(d< -5||y&&d<table[table.length-side*3]*255-6)return;
        peak=Math.max(peak,d);table.push(Math.max(0,d)/255);
      }
    }
    if(peak<10)return;
    u.value=texture(new Float32Array([.25,0,.25,1]),1,1,T.FloatType);
    const mixed=drawGrade();
    for(let i=0;i<side;i++)for(let c=0;c<3;c++){
      const ix=index(i)+c,expected=c===1?0:table[(8*side+i)*3+c]*255;
      if(Math.abs(mixed[ix]-bare[ix]-expected)>8)return;
    }
    return table;
  }finally{u.value=prev;}
}

function measureBloom(T,renderer,pass,grade,bare,drawGrade,domain,texture,dispose,split=false){
  const path=bloomPath(pass);
  if(!path||!renderer.extensions.has('EXT_color_buffer_float'))return;
  const {stages,key,w}=path;
  const gain=split?1:pass.linearGain??additiveGain(T,key,grade,bare,drawGrade,domain,texture);
  const response=gain?undefined:haloResponse(T,grade,key,bare,drawGrade,texture);
  if(!gain&&!response)return;
  const quad=new T.Mesh(new T.PlaneGeometry(2,2),stages[0].material);
  dispose.push(quad.geometry);quad.frustumCulled=false;
  const scene=new T.Scene(),eye=new T.Camera();scene.add(quad);
  function render(material,width,height,read){
    const rt=new T.WebGLRenderTarget(width,height,{type:read?T.FloatType:T.HalfFloatType,depthBuffer:false,
      minFilter:read?T.NearestFilter:T.LinearFilter,magFilter:read?T.NearestFilter:T.LinearFilter});
    dispose.push(rt);quad.material=material;
    renderer.setRenderTarget(rt);renderer.setScissorTest(false);renderer.render(scene,eye);
    if(!read)return rt.texture;
    const data=new Float32Array(width*4);renderer.readRenderTargetPixels(rt,0,0,width,1,data);
    return data;
  }
  const black=texture(new Uint8Array([0,0,0,255]),1,1,T.UnsignedByteType);
  const make=(stage,inputs)=>{
    const m=new T.ShaderMaterial({fragmentShader:stage.material.fragmentShader,
      vertexShader:stage.material.vertexShader,defines:stage.material.defines,glslVersion:stage.material.glslVersion,
      depthTest:false,depthWrite:false,blending:T.NoBlending,toneMapped:false});
    dispose.push(m);
    for(const [k,v] of Object.entries(stage.uniforms)){
      m.uniforms[k]={value:inputs.get(k)??(v?.isRenderTargetTexture?black:v)};
    }
    return m;
  };
  // Measure emitted RGB at a set of uniform luminances before any spatial blur.
  const first=stages[0],input=first.from.find(i=>i.id===-1);
  if(!input||!/^\w+$/.test(input.key))return;
  const size=256,range=path.stages[0].inputs.find(i=>i.key===input.key)?.texture?.type===T.UnsignedByteType?1:16,chart=new Float32Array(4*size);
  for(let i=0;i<size;i++){const v=range*(i/(size-1))**2;chart.set([v,v,v,1],i*4);}
  const extract=make(first,new Map());
  const calls=new RegExp('\\b(?:texture2D|texture)\\s*\\(\\s*'+input.key+'\\s*,','g');
  if(!calls.test(extract.fragmentShader))return;
  extract.uniforms.tuRamp={value:texture(chart,size,1,T.FloatType)};
  extract.fragmentShader='uniform sampler2D tuRamp; vec4 tuValue(vec2 ignored){return texelFetch(tuRamp,ivec2(gl_FragCoord.xy),0);}\n'+
    extract.fragmentShader.replace(calls,'tuValue(');
  const values=render(extract,size,1,true),curve=[];
  for(let i=0;i<size;i++){
    const v=(values[i*4]+values[i*4+1]+values[i*4+2])/3;
    if(!(v>=0&&v<65504)||i>0&&v<curve[i-1]-.005)return;
    curve.push(v);
  }
  if(curve[0]>.001||curve.at(-1)<.001)return;
  if(split){
    // A common compositor folds the second axis of the blur into the final
    // draw. Measure the actual two-dimensional impulse before tone mapping.
    // Accept only a symmetric, separable positive kernel of radius <=4.
    const [cut,blur]=stages,{width,height}=cut.output.image;
    if(stages.length!==2||width<32||height<32||blur.output.image.width!==width||
       blur.output.image.height!==height||width>w||height>path.h||width*height>2097152||
       blur.from.length!==1||blur.from[0].id!==cut.id||curve[size>>3]>.001)return;
    const finish=make(pass,new Map());
    finish.fragmentShader=finish.fragmentShader.replace(/#include\s*<(?:tonemapping_fragment|colorspace_fragment|encodings_fragment)>/g,'');
    const x=width>>1,y=height>>1,pixels=new Float32Array(4*width*height);
    pixels.set([1,.5,.25,1],4*(y*width+x));
    const point=texture(pixels,width,height,T.FloatType);
    point.magFilter=point.minFilter=T.LinearFilter;
    if(!renderer.extensions.has('OES_texture_float_linear'))return;
    const output=render(make(blur,new Map([[blur.from[0].key,point]])),width,height,false);
    finish.uniforms[key].value=output;
    const rt=new T.WebGLRenderTarget(width,height,{type:T.FloatType,depthBuffer:false});
    dispose.push(rt);quad.material=finish;
    function responseGrid(base){
      finish.uniforms[pass.colorKey].value=texture(new Float32Array([base,base,base,1]),1,1,T.FloatType);
      renderer.setRenderTarget(rt);renderer.setScissorTest(false);renderer.render(scene,eye);
      const a=new Float32Array(13*13*4);
      renderer.readRenderTargetPixels(rt,x-6,y-6,13,13,a);
      return a;
    }
    const data=responseGrid(0),lit=responseGrid(.5);
    const marginal=new Float64Array(13);
    let intensity=0;
    for(let i=0;i<169;i++){
      const v=data[4*i];
      if(!(v>=0&&v<=32))return;
      for(let c=0;c<3;c++)if(!(Math.abs(data[4*i+c]-v/(1<<c))<.0001&&
        Math.abs(lit[4*i+c]-data[4*i+c]-.5)<.0003))return;
      marginal[i%13]+=v;intensity+=v;
    }
    if(!(intensity>.0001&&intensity<32))return;
    const k=Array.from({length:5},(_,i)=>(marginal[6+i]+marginal[6-i])/(2*intensity));
    if(k[0]<.02||k[0]>.999||Math.abs(k.reduce((a,b)=>a+2*b,-k[0])-1)>.001)return;
    for(let i=0;i<169;i++){
      const estimate=(k[Math.abs(i%13-6)]||0)*(k[Math.abs(Math.floor(i/13)-6)]||0);
      // Half-float intermediates and sub-texel filtering have a finite
      // precision. Reject structure outside the kernel, not quantisation.
      if(Math.abs(estimate-data[4*i]/intensity)>.0006)return;
    }
    const offsets=Object.values(cut.uniforms).filter(v=>v?.isVector2&&v.x>0&&v.x*w<4&&Math.abs(v.x*w-v.y*path.h)<.001);
    const sampleStep=offsets.length===1?offsets[0].x*w:1;
    return {curve,range,intensity,weights:[1],kernel:k,sampleStep,scaleX:width/w,scaleY:height/path.h};
  }
  const light=chart[4*(size-1)];
  const images=new Map([[-1,texture(new Float32Array([0,0,0,1,light,light,light,1]),2,1,T.FloatType)]]);
  for(const p of stages){
    const mat=make(p,new Map(p.from.map(x=>[x.key,images.get(x.id)])));
    const {width,height}=p.output.image;
    images.set(p.id,render(mat,width,height,false));
  }
  const out=images.get(stages.at(-1).id),width=out.image.width;
  if(width<16)return;
  const copy=new T.ShaderMaterial({uniforms:{tuImage:{value:out}},depthTest:false,depthWrite:false,blending:T.NoBlending,
    vertexShader:'varying vec2 st; void main(){st=uv;gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader:'varying vec2 st;uniform sampler2D tuImage;void main(){gl_FragColor=texture2D(tuImage,st);}'});
  dispose.push(copy);
  const spread=fitSpread(render(copy,width,1,true),w/width);
  if(!spread)return;
  const intensity=spread.high*(gain||1)/curve.at(-1);
  if(!(intensity>0&&intensity<128))return;
  return {curve,range,intensity,weights:spread.weights,response};
}

// Some composers add a filtered branch back into the same HDR render target
// before the display transform. Require the chain, the additive draw, a unit
// copy and a multi-resolution blur. Measure the actual shaders and weights.
export function measureAdditiveBloom(writer){
  const {colorComposite:pass}=writer.options.context||{};
  return sampleAdditive(writer,pass)||sampleAdditive(writer,pass?.display);
}
function sampleAdditive(writer,pass){
  const T=writer.T,{renderer}=writer.options.context||{};
  if(!pass?.passes||!renderer?.isWebGLRenderer)return;
  const color=pass.inputs.find(i=>i.key===pass.colorKey);
  const at=pass.passes.findLastIndex(p=>p.output===color?.texture);
  let branch=pass,split=false;
  if(at<3){
    if(!pass.output&&pass.inputs.length===2&&pass.material?.toneMapped&&
       /#include\s*<tonemapping_fragment>/.test(pass.material.fragmentShader)&&
       /#include\s*<(?:colorspace_fragment|encodings_fragment)>/.test(pass.material.fragmentShader)&&
       bloomPath(pass)?.stages.length===2)split=true;
    else return;
  }else{
    const last=pass.passes[at],m=last.material;
    if(m.blending!==T.AdditiveBlending||!m.transparent||last.inputs.length!==1||last.uniforms.opacity!==1)return;
    const stages=pass.passes.slice(0,at);
    if(!stages.some(p=>p.output===last.inputs[0].texture&&p.inputs.length>=2&&new Set(p.inputs.map(i=>i.texture.image.width)).size>=2))return;
    if(!stages.some(p=>p.inputs.some(i=>i.texture===color.texture)&&Object.keys(p.uniforms).some(k=>/threshold/i.test(k))))return;
    branch={colorKey:color.key,passes:stages,inputs:[color,{key:'halo',texture:last.inputs[0].texture}],linearGain:1};
  }
  const current=renderer.getRenderTarget(),face=renderer.getActiveCubeFace?.()||0,mip=renderer.getActiveMipmapLevel?.()||0;
  const scissor=renderer.getScissorTest(),auto=renderer.autoClear,old=renderer.debug?.onShaderError;
  const made=[];
  function texture(bytes,w,h,type){
    const tex=new T.DataTexture(bytes,w,h,T.RGBAFormat,type);
    // The observer may be older than the project's WebGL texture uploader.
    // Mark only our temporary probe as a full upload, with no update ranges.
    tex.updateRanges??=[];
    tex.needsUpdate=true;made.push(tex);return tex;
  }
  try{
    let failed=false;
    if(renderer.debug)renderer.debug.onShaderError=()=>{failed=true;};
    renderer.autoClear=true;
    const data=measureBloom(T,renderer,branch,null,null,null,null,texture,made,split);
    if(!failed&&data){
      if(split&&data.kernel)writer.separableBloom={x:data.scaleX,y:data.scaleY,shader:pass.material.fragmentShader,
        base:pass.colorKey,halo:pass.inputs.find(i=>i.key!==pass.colorKey).key};
      return data;
    }
  }finally{
    if(renderer.debug)renderer.debug.onShaderError=old;
    renderer.autoClear=auto;
    renderer.setRenderTarget(current,face,mip);renderer.setScissorTest(scissor);
    for(const resource of made)resource.dispose();
  }
}

// Follow only composite inputs actually written by this frame's fullscreen
// draws. A scalar named "fog" or "sun" by itself is not evidence of a pass.
function volumeSource(pass){
  if(!pass.passes||!pass.inputs)return;
  const scene=pass.inputs.find(i=>i.key===pass.colorKey)?.texture;
  const candidates=[];
  for(const input of pass.inputs){
    if(input.texture===scene||/bloom|glow|halo|occlusion/i.test(input.key))continue;
    const pending=new Set([input.texture]);
    for(let i=pass.passes.length-1;i>=0;i--){
      const p=pass.passes[i];
      if(!pending.delete(p.output))continue;
      const code=p.material.fragmentShader;
      if(/\bsampler2DShadow\b/.test(code)&&/\b(?:for|while)\s*\(/.test(code)&&
         /\bcameraPosition\b/.test(code)&&/\b(?:varying|in)\s+vec2\b/.test(code)){
        const scale=p.output.image.width/scene.image.width;
        if(scale>0&&scale<=1)candidates.push({input:input.key,stage:p,scale});
        break;
      }
      for(const tex of p.inputs)if(tex.texture!==scene)pending.add(tex.texture);
    }
  }
  return candidates.length===1?candidates[0]:null;
}

// Sample the color response separately from the spatial passes.
export function measureComposite(writer){
  const ctx=writer.options.context,T=writer.T,renderer=ctx?.renderer,pass=ctx?.colorComposite;
  if(!pass || !renderer?.isWebGLRenderer || !renderer.capabilities.isWebGL2)return;
  const {material:original,colorKey}=pass;
  const source=original.fragmentShader;
  // Accept display-encoded composite output only when the author applies an
  // explicit display transfer. Linear color targets require a different chain.
  // A probe renders to a linear byte texture. For the standard display
  // chunk, request the same transfer that Three injects on the sRGB canvas.
  const outputChunk=/#include\s*<(?:colorspace_fragment|encodings_fragment)>/g;
  const displayChunk=!pass.output&&ctx.srgbTarget&&renderer.outputColorSpace==='srgb'&&
    /#include\s*<(?:colorspace_fragment|encodings_fragment)>/.test(source)&&
    /\bvec4\s+sRGBTransferOETF\s*\(/.test(T.ShaderChunk?.colorspace_pars_fragment||'');
  if(!displayChunk&&!/\b(?:linearToOutputTexel|LinearTosRGB|sRGBTransferOETF|toSRGB)\s*\(/i.test(source))return;
  const variables=Object.entries(original.uniforms);
  const side=25,width=side*side,count=side**3,range=4;
  // Repeated samples of the SAME color let us reject authored spatial
  // dithering without smoothing across adjacent (especially dark) colors.
  const repeats=/\bgl_FragCoord\b/.test(source)?16:1;
  const material=new T.ShaderMaterial({defines:original.defines,glslVersion:original.glslVersion});
  const made=[];
  function texture(pixels,w,h,type){
    const tex=new T.DataTexture(pixels,w,h,T.RGBAFormat,type);
    tex.updateRanges??=[];
    tex.minFilter=tex.magFilter=T.NearestFilter;tex.generateMipmaps=false;tex.needsUpdate=true;
    made.push(tex);return tex;
  }
  // Render the authored shader with each color fetched at a constant UV so that
  // screen offsets such as chromatic aberration never select a neighboring color.
  const calls=new RegExp('\\b(?:texture2D|texture)\\s*\\(\\s*'+colorKey+'\\s*,','g');
  if(!calls.test(source)){material.dispose();return;}
  material.fragmentShader=source.replace(calls,'threeUnityColor(');
  if(displayChunk)material.fragmentShader=material.fragmentShader.replace(outputChunk,'gl_FragColor=sRGBTransferOETF(gl_FragColor);');
  material.fragmentShader='uniform sampler2D threeUnityChart;\nvec4 threeUnityColor(vec2 ignored){return texelFetch(threeUnityChart,ivec2(int(gl_FragCoord.x),int(gl_FragCoord.y)%'+side+'),0);}\n'+material.fragmentShader;
  const color=new Float32Array(count*4);
  for(let i=0;i<count;i++){
    for(let c=0;c<3;c++){const v=Math.floor(i/side**c)%side/(side-1);color[4*i+c]=range*v*v*v;}
    color[4*i+3]=1;
  }
  material.uniforms.threeUnityChart={value:texture(color,width,side,T.FloatType)};
  for(const [key,current] of variables){
    const u=pass.uniforms?{value:pass.uniforms[key]}:current;
    if(key===colorKey){material.uniforms[key]={value:null};continue;}
    if(!u.value?.isTexture){material.uniforms[key]=u;continue;}
    if(u.value.isDepthTexture){
      // Keep shadow samplers intact, but probe ordinary depth reads at a flat
      // interior surface instead of baking the current background into the LUT.
      material.uniforms[key]=/\bsampler2DShadow\b/.test(source)?u:{value:texture(new Uint8Array([128,128,128,255]),1,1,T.UnsignedByteType)};
      continue;
    }
    if(!u.value.isRenderTargetTexture){material.uniforms[key]=u;continue;}
    const occlusion=/^(?:t|u|map)?(?:ao|occlusion|ambientocclusion)(?:map|tex|texture)?$/i.test(key);
    const neutral=occlusion?255:0;
    material.uniforms[key]={value:texture(new Uint8Array([neutral,neutral,neutral,255]),1,1,T.UnsignedByteType)};
  }
  // Accept authored fullscreen UV names. A neutral depth prevents the LUT from
  // including the current background or edge shading at the probe coordinate.
  const uv=Array.from(source.matchAll(/\b(?:varying|in)\s+(?:(?:highp|mediump|lowp)\s+)?vec2\s+(\w+)\s*;/g),m=>m[1]);
  const field=uv.length===1?uv[0]:'vUv';
  material.vertexShader='varying vec2 '+field+';void main(){'+field+'=vec2(.5);gl_Position=vec4(position.xy,0.,1.);}';
  material.toneMapped=false;material.depthTest=false;material.depthWrite=false;material.blending=T.NoBlending;
  const target=new T.WebGLRenderTarget(width,side*repeats,{type:T.UnsignedByteType,depthBuffer:false});
  const scene=new T.Scene(),geometry=new T.PlaneGeometry(2,2),mesh=new T.Mesh(geometry,material),eye=new T.Camera();
  mesh.frustumCulled=false;scene.add(mesh);
  const old=renderer.getRenderTarget(),face=renderer.getActiveCubeFace?.()||0,mip=renderer.getActiveMipmapLevel?.()||0;
  const scissor=renderer.getScissorTest(),onError=renderer.debug?.onShaderError;
  try{
    let failed=false;if(renderer.debug)renderer.debug.onShaderError=()=>{failed=true;};
    function drawGrade(){
      renderer.setRenderTarget(target);renderer.setScissorTest(false);renderer.render(scene,eye);
      const stride=count*4,bytes=new Uint8Array(stride*repeats);
      renderer.readRenderTargetPixels(target,0,0,width,side*repeats,bytes);
      if(repeats===1)return bytes;
      const averaged=new Uint8Array(stride);
      for(let i=0;i<stride;i++){
        let sum=0;for(let t=i;t<bytes.length;t+=stride)sum+=bytes[t];
        averaged[i]=Math.round(sum/repeats);
      }
      return averaged;
    }
    const bytes=drawGrade();if(failed)return;
    if(Math.max(...[0,1,2].map(c=>Math.abs(bytes[4*count-4+c]-bytes[c])))<64)return;
    let bloom,volume;
    try{bloom=measureBloom(T,renderer,pass,material,bytes,drawGrade,range,texture,made);}
    catch{bloom=undefined;}
    if(failed)bloom=undefined;
    const linked=volumeSource(pass);
    if(linked){
      const gain=additiveGain(T,linked.input,material,bytes,drawGrade,range,texture);
      if(gain>0&&!failed){
        volume={gain,scale:linked.scale};
        writer.volumePass={stage:linked.stage,volume,cameraWorld:ctx.camera?.matrixWorld?.clone(),invProjection:ctx.camera?.projectionMatrixInverse?.clone()};
      }
    }
    const result={side,range,samples:writer.bin.array(bytes),bloom,volume};
    // Retain the spatial stage only if each input is backed by a known pass.
    // The measured grade remains available if native shader compilation fails.
    if(!volume&&!pass.output&&uv.length===1&&ctx.camera?.isOrthographicCamera&&pass.uniforms){
      const path=bloom&&bloomPath(pass);
      const inputs=Object.entries(pass.uniforms),views=ctx.offscreenViews;
      const view=views?.get(pass.uniforms[colorKey]);
      const depth=inputs.filter(([,v])=>v?.isDepthTexture&&view&&view===views.get(v));
      const known=inputs.every(([k,v])=>!v?.isRenderTargetTexture||v.isDepthTexture||k===colorKey||k===path?.key);
      if(depth.length===1&&known&&view.camera===ctx.camera&&(displayChunk||/\bsRGBTransferOETF\s*\(/.test(source))){
        const display={};
        writer.displayPass={pass,field,display,view,depthKey:depth[0][0],haloKey:path?.key};
        result.display=display;
      }
    }
    writer.warn('已将最终合成着色器的曝光与调色曲线测量为 Unity 原生三维查找表。'+
      (result.display?'独立空间通道可使用原生合成着色器，编译失败时使用查找表。':'环境遮蔽等空间通道未随调色表迁移。')+
      (bloom?'已测量原版泛光的亮部曲线、强度与扩散范围，原生相机将实时近似重建泛光。':'未测得可复现的泛光，未启用泛光。'));
    return result;
  }finally{
    if(renderer.debug)renderer.debug.onShaderError=onError;
    renderer.setRenderTarget(old,face,mip);renderer.setScissorTest(scissor);
    for(const tex of made)tex.dispose();target.dispose();material.dispose();geometry.dispose();
  }
}
