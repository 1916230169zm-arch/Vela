// Probe a source-defined world-position fog function on the GPU. Its response to
// black, mid-gray and white gives the scattering and transmission of an affine
// atmosphere, independent of mesh albedo. Non-affine shaders are left unmodified.
export function measureAtmosphere(writer,scene,camera) {
  const T=writer.T, renderer=writer.options.context?.renderer;
  if(!scene.fog || !camera || !renderer?.isWebGLRenderer)return;
  const chunk=T.ShaderChunk?.fog_fragment||'';
  const call=chunk.match(/gl_FragColor\s*\.\s*rgb\s*=\s*(\w+)\s*\(\s*gl_FragColor\s*\.\s*rgb\s*,\s*\w+\s*\)\s*;/);
  if(!call || !new RegExp('\\bvec3\\s+'+call[1]+'\\s*\\(').test(T.ShaderChunk.common))return;
  let uniforms;
  scene.traverseVisible(obj=>{
    if(uniforms)return;
    for(const m of Array.isArray(obj.material)?obj.material:[obj.material]){
      if(!m?.fog || m.isShaderMaterial)continue;
      uniforms=renderer.properties.get(m)?.uniforms;
      if(uniforms)break;
    }
  });
  if(!uniforms)return;
  // Spend more samples near the horizon, where height fog changes rapidly.
  const az=48,el=49,depth=64, width=az*el,height=depth*3;
  const logFar=Math.log1p(Math.max(1,camera.far)), pos=camera.getWorldPosition(new T.Vector3());
  const mat=new T.ShaderMaterial({uniforms:{...uniforms,threeUnityEye:{value:pos}},
    vertexShader:'void main(){gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader:`#include <common>
      uniform vec3 threeUnityEye;
      void main(){
        float col=floor(gl_FragCoord.x),row=floor(gl_FragCoord.y);
        float phi=(mod(col,${az}.) + .5) * (6.28318530718 / ${az}.);
        float latitude=2.*floor(col/${az}.)/${el-1}.-1.;
        float elev=latitude*abs(latitude)*1.57079632679;
        vec3 dir=vec3(cos(elev)*cos(phi),sin(elev),cos(elev)*sin(phi));
        float range=exp(mod(row,${depth}.) * ${logFar.toPrecision(10)} / ${depth-1}.) - 1.;
        vec3 value=vec3(floor(row/${depth}.)*.5);
        gl_FragColor=vec4(${call[1]}(value,threeUnityEye+dir*max(.001,range)),1.);
      }`,
    depthTest:false,depthWrite:false,blending:T.NoBlending,toneMapped:false});
  const rt=new T.WebGLRenderTarget(width,height,{type:T.FloatType,minFilter:T.NearestFilter,magFilter:T.NearestFilter,depthBuffer:false});
  const geo=new T.PlaneGeometry(2,2),quad=new T.Mesh(geo,mat),probe=new T.Scene();
  quad.frustumCulled=false;quad.layers.enableAll();probe.add(quad);
  const old=renderer.getRenderTarget(),face=renderer.getActiveCubeFace?.()||0,mip=renderer.getActiveMipmapLevel?.()||0;
  const scissor=renderer.getScissorTest(),onError=renderer.debug?.onShaderError;
  try {
    let failed=false;
    if(renderer.debug)renderer.debug.onShaderError=()=>{failed=true;};
    renderer.setRenderTarget(rt);renderer.setScissorTest(false);renderer.render(probe,camera);
    if(failed)return;
    const size=width*depth, pixels=new Float32Array(size*12),samples=new Float32Array(size*4);
    renderer.readRenderTargetPixels(rt,0,0,width,height,pixels);
    let variation=0;
    for(let i=0;i<size;i++){
      const k=i*4;
      if(pixels[k+3]<.99)return;
      const tr=pixels[k+8*size]-pixels[k];
      if(!Number.isFinite(tr)||tr<-.005||tr>1.005)return;
      for(let c=0;c<3;c++){
        const black=pixels[k+c],mid=pixels[k+c+4*size],white=pixels[k+c+8*size];
        if(!Number.isFinite(black+mid+white)||Math.abs(white-black-tr)>.008||Math.abs((black+white)/2-mid)>.008)return;
        samples[k+c]=black;
      }
      samples[k+3]=Math.min(1,Math.max(0,tr));
      variation=Math.max(variation,1-tr);
    }
    if(variation>.015){
      writer.atmosphere={functionName:call[1],manifest:{az,el,depth,logFar,horizonWeighted:true,samples:writer.bin.array(samples)}};
      writer.warn('原作的自定义空气散射已在采集视点采样为 Unity 三维查找表，保留该时刻的雾色和透射率。');
    }
  }catch{/* Unsupported render formats or proprietary shader dependencies leave the source fallback in place. */}
  finally {
    if(renderer.debug)renderer.debug.onShaderError=onError;
    renderer.setRenderTarget(old,face,mip);renderer.setScissorTest(scissor);rt.dispose();mat.dispose();geo.dispose();
  }
}
