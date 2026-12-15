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
// A presentation can read both a sharp image and its filtered copy.
// The latter may receive additive highlights after the colour write. A
// second opaque or unknown producer invalidates the earlier relationship.
export function linkedColorKeys(root,pass){
  const {colorKey}=pass,keys=new Set([colorKey]);
  if(!root?.output||!pass?.inputs||!pass?.passes)return keys;
  const source=pass.material.fragmentShader.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,' ');
  if(!/^\w+$/.test(colorKey))return keys;
  const sampleName=k=>source.match(new RegExp('\\bvec4\\s+(\\w+)\\s*=\\s*texture(?:2D|Lod)?\\s*\\(\\s*'+k+'\\s*,'))?.[1];
  const a=sampleName(colorKey);
  if(!a||!source.includes(a+'.a'))return keys;
  for(const {key,texture} of pass.inputs){
    if(keys.has(key)||!/^\w+$/.test(key))continue;
    const writes=pass.passes.filter(stage=>stage.output===texture);
    let index=writes.length-1;
    while(index>0&&writes[index].material?.transparent&&writes[index].material?.blending===2)index--;
    const base=writes[index];
    if(!base||base.inputs.length!==1||base.inputs[0].texture!==root.output)continue;
    const b=sampleName(key);
    if(b&&source.includes(b+'.a')&&new RegExp('\\bmix\\s*\\([^;]*?\\b'+b+'\\.rgb\\s*,').test(source))keys.add(key);
  }
  return keys;
}
// Measure only the response to two flat achromatic fields. Reject varying
// colour casts and brightness-dependent ratios, which cannot use a scalar gain.
export function fitScreenGain(probes){
  if(probes.length!==2||probes.some(a=>a.length!==16*9*3))return;
  const fields=probes.map(a=>{
    const center=[0,1,2].map(c=>(a[71*3+c]+a[72*3+c])*.5);
    if(center.some(v=>v<32||v>247))return;
    return a.map((v,i)=>v/center[i%3]);
  });
  if(fields.some(a=>!a))return;
  const values=[];
  for(let j=0;j<144;j++){
    const s=fields.flatMap(a=>a.slice(3*j,3*j+3));
    if(Math.max(...s)-Math.min(...s)>.08||!s.every(v=>v>.35&&v<1.08))return;
    values.push(s.reduce((a,b)=>a+b)/6);
  }
  return Math.min(...values)<.97?values:undefined;
}
// Read only active, scalar controls on the final display pass. The chart
// measures a constant field, so it cannot encode neighbouring texels or
// sub-pixel operations. Exclude declarations and inactive/invalid knobs.
export function spatialControls(pass){
  const src=(pass?.material?.fragmentShader||'').replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|\buniform\b[^;]*;/g,'');
  const controls={};
  const params=pass?.uniforms??pass?.material?.uniforms??{};
  for(const [key,entry] of Object.entries(params)){
    if(!/^\w+$/.test(key))continue;
    const amount=entry?.value??entry;
    if(!Number.isFinite(amount)||amount<=0)continue;
    const token=new RegExp('\\b'+key+'\\b');
    const expressions=src.split(';').filter(e=>token.test(e));
    if(!expressions.length)continue;
    const expr=expressions.join(' ');
    const id=key.replace(/^(?:u_|u(?=[A-Z]))/,'').replace(/_/g,'').toLowerCase();
    if(/^(?:sharpen|sharpness|sharpenstrength)$/.test(id)&&amount<=2&&
      /-\s*\w+(?:\.\w+)?\s*(?:\*\s*0?\.25|\/\s*4\b)/.test(expr)&&/texture(?:2D)?\s*\(/.test(src))controls.sharpen=amount;
    if(/^(?:grain|grainamount|filmgrain)$/.test(id)&&amount<=.25&&/\bgl_FragCoord\b/.test(expr)&&/\b(?:hash\w*|rand\w*|noise\w*)\s*\(/i.test(expr))controls.grain=amount;
    if(/^(?:levels|colorlevels|quantizationlevels)$/.test(id)&&Number.isInteger(amount)&&amount>=4&&amount<=512&&
      new RegExp('floor\\s*\\([^;]*\\*\\s*'+key+'\\b[^;]*\\)\\s*\\/\\s*'+key+'\\b').test(expr))controls.levels=amount;
    if(/^(?:dither|ditheramount)$/.test(id)&&amount<=2&&/\bbayer\w*\s*\(/i.test(expr))controls.dither=amount;
    if(/^(?:ca|aberration|chromaticaberration)$/.test(id)&&amount<=6&&/\bdot\s*\(/.test(expr)&&/\/\s*\w+\.x\b/.test(expr)&&
      /\btexture(?:2D)?\s*\([^;]+?\+[^;]*\)\.r\b/.test(src)&&/\btexture(?:2D)?\s*\([^;]+?-[^;]*\)\.b\b/.test(src))controls.fringe=amount;
  }
  if(!controls.levels)delete controls.dither;
  return Object.keys(controls).length?controls:undefined;
}

// Reconstruct a depth-aware ambient term only for a verified AO pass.
// The shader source and radius are both required. Never enable it from a
// file name, a general-purpose depth texture or a generic slider alone.
export function ambientControls(post){
  if(!post||post.enabled===false)return;
  const scalar=v=>v?.value??v;
  const passes=[post.aoPass,post.gtao,post.ssao,post.ambientOcclusion,...(Array.isArray(post.passes)?post.passes:[])];
  for(const pass of passes){
    if(!pass||pass.enabled===false||pass.active===false)continue;
    const stage=pass._pass??pass.pass??pass;
    const src=stage.source??stage.code??stage.material?.fragmentShader??pass.fragmentShader;
    if(typeof src!=='string'||src.length>2e6||stage.enabled===false)continue;
    const code=src.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,'');
    if(!/depth/i.test(code)||!/(?:horizon|occlusion|gtao|ssao)/i.test(code)||!/(?:texture(?:Load|Sample|2D)?\s*\(|texelFetch\s*\()/i.test(code))continue;
    const values=pass.uniforms??pass;
    const radius=scalar(pass.radius??values.radius??values.kernelRadius);
    const strength=scalar(post.params?.aoStrength??pass.intensity??values.intensity??pass.strength??1);
    const thickness=scalar(pass.thickness??values.thickness??radius);
    if(![radius,strength,thickness].every(Number.isFinite)||radius<=0||radius>1000||strength<=0||strength>8||thickness<=0)continue;
    return {radius,strength,thickness:Math.min(thickness,4*radius)};
  }
}
export function measureComposite(writer){
  const ctx=writer.options.context,T=writer.T,renderer=ctx?.renderer,root=ctx?.colorComposite;
  if(!root || !renderer?.isWebGLRenderer || !renderer.capabilities.isWebGL2)return;
  // Follow a measured linear intermediate to the actual screen pass.
  // Some final shaders blend a sharp input with a second focus-filtered
  // copy. A constant chart must be fed to both, not blended with black.
  const linearMid=root.output?.type!=null&&(root.output.type===T.HalfFloatType||root.output.type===T.FloatType);
  const linkedFinal=(ctx.linearTarget||linearMid)&&root.output&&root.display&&!root.display.output;
  const pass=linkedFinal?root.display:root;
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
  const gamma=!pass.output&&ctx.linearTarget&&/\bpow\s*\([^;]*\b1\.?0*\s*\/\s*2\.2\b/.test(source);
  if(!gamma&&!displayChunk&&!/\b(?:linearToOutputTexel|LinearTosRGB|sRGBTransferOETF|toSRGB)\s*\(/i.test(source))return;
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
  const keys=linkedFinal?linkedColorKeys(root,pass):new Set([colorKey]);
  if(ctx.displayProbe)ctx.displayProbe.colorInputs=keys.size;
  const calls=new RegExp('\\b(?:texture2D|textureLod|texture)\\s*\\(\\s*(?:'+[...keys].join('|')+')\\s*,','g');
  if(!calls.test(source)){material.dispose();return;}
  material.fragmentShader=source.replace(calls,'threeUnityColor(');
  if(displayChunk)material.fragmentShader=material.fragmentShader.replace(outputChunk,'gl_FragColor=sRGBTransferOETF(gl_FragColor);');
  material.fragmentShader='uniform sampler2D threeUnityChart;\nvec4 threeUnityColor(vec2 ignored){return texelFetch(threeUnityChart,ivec2(int(gl_FragCoord.x),int(gl_FragCoord.y)%'+side+'),0);}\nvec4 threeUnityColor(vec2 p,float lod){return threeUnityColor(p);}\n'+material.fragmentShader;
  const color=new Float32Array(count*4);
  for(let i=0;i<count;i++){
    for(let c=0;c<3;c++){const v=Math.floor(i/side**c)%side/(side-1);color[4*i+c]=range*v*v*v;}
    color[4*i+3]=1;
  }
  material.uniforms.threeUnityChart={value:texture(color,width,side,T.FloatType)};
  for(const [key,current] of variables){
    const u=pass.uniforms?{value:pass.uniforms[key]}:current;
    if(keys.has(key)){material.uniforms[key]={value:null};continue;}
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
    material.uniforms[key]={value:texture(new Uint8Array([neutral,neutral,neutral,linkedFinal&&!occlusion?0:255]),1,1,T.UnsignedByteType)};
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
    let bytes=drawGrade();if(failed){writer.warn('全屏调色探针编译失败，保留原材质输出。');return;}
    const span=()=>Math.max(...[0,1,2].map(c=>Math.abs(bytes[4*count-4+c]-bytes[c])));
    // A focus or depth gate can completely remove the main colour at
    // the default alpha. Try interior values without changing the source.
    if(linkedFinal&&span()<64&&new RegExp('\\b'+colorKey+'\\b').test(source)){
      for(const alpha of [.5,0,4,16,64]){
        for(let j=3;j<color.length;j+=4)color[j]=alpha;
        material.uniforms.threeUnityChart.value.needsUpdate=true;
        bytes=drawGrade();if(failed||span()>=64)break;
      }
    }
    if(failed||span()<64){writer.warn('全屏调色探针动态范围不足，保留原材质输出。');return;}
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
    const result={side,range,samples:writer.bin.array(bytes),bloom,volume,mode:linkedFinal?'linkedDisplay':gamma?'displayGamma':'display'};
    if(!pass.output)result.spatial=spatialControls(pass);
    if(linkedFinal&&!volume){
      writer.preDisplayStage=true;
      if(uv.length===1){
        try{
          const grid=new T.WebGLRenderTarget(256,144,{type:T.UnsignedByteType,depthBuffer:false});
          made.push(grid);
          material.vertexShader=material.vertexShader.replace('=vec2(.5);','=uv;');
          material.needsUpdate=true;
          const probes=[.18,.5].map(grey=>{
            for(let i=0;i<color.length;i+=4)color[i]=color[i+1]=color[i+2]=grey;
            material.uniforms.threeUnityChart.value.needsUpdate=true;
            renderer.setRenderTarget(grid);renderer.render(scene,eye);
            const pixels=new Uint8Array(256*144*4),sums=Array(16*9*3).fill(0);
            renderer.readRenderTargetPixels(grid,0,0,256,144,pixels);
            for(let y=0;y<144;y++)for(let x=0;x<256;x++){
              const j=3*((y>>4)*16+(x>>4));
              for(let c=0;c<3;c++)sums[j+c]+=pixels[4*(y*256+x)+c]/256;
            }
            return sums;
          });
          if(!failed)result.screenGain=fitScreenGain(probes);
        }catch{writer.warn('屏幕亮度分布测量失败，保留全局调色。');}
      }
    }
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
