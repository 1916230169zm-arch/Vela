// Rebuild a bounded chain of full-screen fragment programs from the texture
// producers of the final screen draw. Shared uniform sets often contain stale
// targets, so only declared, read samplers participate in the dependency graph.
function samplers(code){
  const clean=code.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,' ');
  const params=[];
  const body=clean.replace(/\buniform\s+(?:(?:highp|lowp|mediump)\s+)?sampler2D\s+([\w,\s]+);/g,
    (_,list)=>{params.push(...list.split(',').map(x=>x.trim()));return '';});
  return params.filter(k=>new RegExp('\\b'+k+'\\b').test(body));
}
export function tracePostPasses(ctx){
  const last=ctx?.colorComposite;
  if(!last||last.output||!Array.isArray(last.passes)||last.passes.length>32)return;
  const source=last.uniforms?.[last.colorKey];
  if(!source?.isRenderTargetTexture||!source.image?.width||!source.image.height)return;
  const draws=[...last.passes,last],chain=[],indices=new Map();
  const root=ctx.offscreenViews?.get(source);
  const visit=i=>{
    if(indices.has(i))return indices.get(i);
    const pass=draws[i],m=pass.material,bindings=new Map();
    if(!m?.isShaderMaterial||m.transparent||m.isRawShaderMaterial||!pass.uniforms)return;
    if(!/\bgl_Position\s*=\s*vec4\s*\(\s*(?:position\.xy|position)\s*,/.test(m.vertexShader))return;
    for(const k of samplers(m.fragmentShader)){
      const v=pass.uniforms[k];
      if(v===source){bindings.set(v,'color');continue;}
      if(v?.isDepthTexture&&root&&ctx.offscreenViews.get(v)===root){bindings.set(v,'depth');continue;}
      if(!v?.isRenderTargetTexture)return;
      let j=i-1;
      while(j>=0&&draws[j].output!==v)j--;
      if(j>=0){
        const id=visit(j);if(id==null)return;
        bindings.set(v,String(id));
      }else if(pass.output&&pass.output!==v&&ctx.passOwners?.get(v)===m&&
               pass.output.image.width===v.image.width&&pass.output.image.height===v.image.height){
        // A matching previous draw by the same material identifies a ping-pong
        // buffer. Never turn arbitrary environment maps into feedback textures.
        bindings.set(v,'previous');
      }else return;
    }
    if(!bindings.size||chain.length>=8)return;
    indices.set(i,chain.length);
    chain.push({pass,bindings});
    return chain.length-1;
  };
  if(visit(draws.length-1)==null)return;
  // An explicit LOD screen shader can be a complete presentation pass on
  // its own. Require a confirmed linear target and an authored gamma output.
  if(chain.length===1&&(!ctx.linearTarget||!source.generateMipmaps||
     !/\btextureLod\s*\(/.test(last.material.fragmentShader)||
     !/\bpow\s*\([^;]*\b1\.?0*\s*\/\s*2\.2\b/.test(last.material.fragmentShader)))return;
  return {chain,source};
}
// A depth-aware HDR pass can precede a measured display transform. Only
// transfer it when both attachments come from the very same camera draw.
export function tracePreGrade(ctx){
  const pass=ctx?.colorComposite,m=pass?.material,tex=pass?.output;
  const source=pass?.uniforms?.[pass.colorKey],view=ctx?.offscreenViews?.get(source);
  if(!tex||!source?.isRenderTargetTexture||!view||view.camera!==ctx.camera||
     !source.image?.width||!source.image.height||source.image.width!==tex.image?.width||
     source.image.height!==tex.image.height||!m?.isShaderMaterial||m.transparent||m.isRawShaderMaterial||
     !/\bgl_Position\s*=\s*vec4\s*\(\s*position(?:\.xy)?\s*,/.test(m.vertexShader)||
     !/\bgl_FragColor\s*=/.test(m.fragmentShader))return;
  const reads=samplers(m.fragmentShader).map(k=>pass.uniforms[k]);
  const depth=reads.find(v=>v?.isDepthTexture);
  if(reads.length!==2||!reads.includes(source)||!depth||ctx.offscreenViews.get(depth)!==view)return;
  return {chain:[{pass,bindings:new Map([[source,'color'],[depth,'depth']])}],source,view};
}
export function compilePostPasses(compiler,writer,camera,floats,build){
  const ctx=writer.options.context;
  const trace=writer.preDisplayStage?tracePreGrade(ctx):tracePostPasses(ctx);
  if(!trace)return [];
  const {chain,source}=trace,{width,height}=source.image;
  const specs=[],programs=[];
  for(const {pass,bindings} of chain){
    const m=pass.material,tex=pass.output;
    const fields=[...m.fragmentShader.matchAll(/\b(?:varying|in)\s+(?:(?:lowp|mediump|highp)\s+)?vec2\s+(\w+)\s*;/g)];
    if(fields.length>1)return [];
    const field=fields[0]?.[1]||'tuFullUV';
    if(fields.length&&!new RegExp('\\b'+field+'\\s*=\\s*uv\\s*;').test(m.vertexShader))return [];
    const vary=fields.length||/\bgl_FragCoord\b/.test(m.fragmentShader);
    let frag=m.fragmentShader.replace(/\bgl_FragCoord\.xy\b/g,'('+field+'*tuBlock.tuScreen.xy)')
      .replace(/\blayout\s*\(\s*location\s*=\s*0\s*\)\s*(?=out\s+vec4\s+)/g,'');
    if(trace.view){
      if(!/\bvoid\s+main\s*\(\s*(?:void)?\s*\)/.test(frag))return [];
      frag=frag.replace(/\bvoid\s+main\s*\(\s*(?:void)?\s*\)/,'void tuBeforeGrade()')+
        '\nvoid main(){tuBeforeGrade();gl_FragColor.a=1.;}';
    }
    if(vary&&!fields.length)frag='varying vec2 '+field+';\n'+frag;
    const material={uniforms:Object.fromEntries(Object.entries(pass.uniforms).map(([k,value])=>[k,{value}])),
      defines:m.defines,side:2,depthTest:false,depthWrite:false,
      vertexShader:(vary?'varying vec2 '+field+';\n':'')+'void main(){'+(vary?field+'=uv;':'')+
        'gl_Position=vec4(uv.x*2.-1.,1.-uv.y*2.,0.,1.);}',fragmentShader:frag};
    const draw={material,fullscreenVolume:true,postGraph:bindings,
      display:{width,height,view:trace.view,viewScale:camera.projectionMatrix.elements[5],inverse:camera.matrixWorld.clone().multiply(camera.projectionMatrixInverse)}};
    const g={position:{count:12},index:{count:6},customInstances:1};
    const program=build(compiler,writer,draw,g,camera,floats,!!tex);
    const id='n'+(9000000000+programs.length);
    const size=tex?.image||source.image;
    if(!(size.width>0&&size.height>0&&size.width<=width&&size.height<=height))return [];
    specs.push({shader:'Programs/'+id+'.shader',width:size.width,height:size.height,
      scaleX:size.width/width,scaleY:size.height/height,history:[...bindings.values()].includes('previous'),
      sourceMips:!!source.generateMipmaps&&[...bindings.values()].includes('color'),
      mipmaps:!!tex?.generateMipmaps,beforeGrade:!!trace.view,uniforms:program.uniforms});
    programs.push({id,...program,postGraph:true,uniforms:program.uniforms.map(({property,label,size,depth})=>({property,label,size,depth}))});
  }
  writer.postPasses=specs;
  return programs;
}
