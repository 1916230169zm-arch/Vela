// Measure the environment with Three's actual PMREM sampler and a rough,
// white dielectric. The result is diffuse radiance before display transfer.
export function measureLighting(writer,source,composite,separateGloss=false) {
  const T=writer.T,r=writer.options.context?.renderer;
  if(!r?.isWebGLRenderer||!T?.WebGLRenderTarget||!T.Scene)return {};
  const result={},old=r.getRenderTarget(),face=r.getActiveCubeFace?.()||0,level=r.getActiveMipmapLevel?.()||0;
  const scissor=r.getScissorTest(),onError=r.debug?.onShaderError;
  const scene=new T.Scene(),geometry=new T.PlaneGeometry(2,2);
  const camera=new T.OrthographicCamera(-1,1,1,-1,.1,10);
  const mesh=new T.Mesh(geometry,new T.MeshStandardMaterial({roughness:1,metalness:0,toneMapped:false}));
  // Closed bundles can supply a newer renderer than the observer. Keep the
  // native matrix prototype on transient probe objects without patching Three.
  const Matrix=source.matrixWorld?.constructor;
  if(Matrix&&source.matrixWorld.determinantAffine&&!mesh.matrixWorld.determinantAffine){
    for(const o of [mesh,camera,scene])for(const k of ['matrix','matrixWorld','matrixWorldInverse','modelViewMatrix'])
      if(o[k]?.isMatrix4)Object.setPrototypeOf(o[k],Matrix.prototype);
  }
  scene.add(mesh);mesh.frustumCulled=false;
  const resources=[mesh.material,geometry];
  let error=false;
  try{
    if(r.debug)r.debug.onShaderError=()=>{error=true;};
    if(source.environment?.isTexture&&r.extensions?.has('EXT_color_buffer_float'))try{
      const rt=new T.WebGLRenderTarget(2,2,{type:T.FloatType,depthBuffer:false});
      resources.push(rt);
      scene.environment=source.environment;scene.environmentIntensity=source.environmentIntensity??1;
      if(source.environmentRotation&&scene.environmentRotation)scene.environmentRotation.copy(source.environmentRotation);
      // White includes dielectric reflection even on a perfectly rough
      // surface. A second black probe separates it from the albedo term.
      function radiance(albedo){
        mesh.material.color.setScalar(albedo);
        const values=[];
        for(const dir of [[0,1,0],[0,-1,0],[1,0,0],[-1,0,0],[0,0,1],[0,0,-1]]){
        camera.up.set(0,dir[1]?0:1,dir[1]?1:0);camera.position.fromArray(dir);camera.lookAt(0,0,0);
        mesh.quaternion.copy(camera.quaternion);
        r.setRenderTarget(rt);r.setScissorTest(false);r.render(scene,camera);
        const pixels=new Float32Array(16);r.readRenderTargetPixels(rt,0,0,2,2,pixels);
        values.push([0,1,2].map(c=>(pixels[c]+pixels[c+4]+pixels[c+8]+pixels[c+12])*.25));
        }
        if(!error&&values.flat().every(x=>Number.isFinite(x)&&x>=0&&x<65504)){
          // Keep horizontal variation instead of assigning the same ambient
          // energy to every wall. Reflect Z into the Unity world basis.
          const [sky,ground,px,nx,nz,pz]=values;
          const rgb=fn=>[0,1,2].map(fn);
          const horizon=[...rgb(c=>(px[c]-nx[c])*.5),...rgb(c=>(pz[c]-nz[c])*.5),
            ...rgb(c=>(px[c]+nx[c]-pz[c]-nz[c])*.25)];
          return {sky,ground,equator:rgb(c=>(px[c]+nx[c]+pz[c]+nz[c])*.25),horizon};
        }
      }
      const white=radiance(1);
      if(white){
        result.environment=white;
        const black=separateGloss&&radiance(0);
        // Directional coefficients can be negative even for valid radiance.
        if(black&&['sky','ground','equator'].every(k=>black[k].every((x,c)=>x<=white[k][c]))){
          const diffuse=k=>white[k].map((x,c)=>x-black[k][c]);
          result.environment={sky:diffuse('sky'),ground:diffuse('ground'),equator:diffuse('equator'),horizon:diffuse('horizon'),
            glossSky:black.sky,glossGround:black.ground,glossEquator:black.equator};
          // Probe the active Three PMREM through its own roughness lookup.
          // One draw covers all directions and levels, independent of the
          // scene camera and geometry. Unsupported renderers keep the bands.
          if(writer.bin&&T.ShaderChunk?.envmap_physical_pars_fragment?.includes('getIBLRadiance')){
            const atlas=new T.WebGLRenderTarget(128,64*9,{type:T.FloatType,depthBuffer:false});
            resources.push(atlas);
            camera.up.set(0,1,0);camera.position.set(0,0,1);camera.lookAt(0,0,0);
            mesh.quaternion.copy(camera.quaternion);
            const probe=new T.MeshStandardMaterial({toneMapped:false});
            resources.push(probe);mesh.material=probe;
            probe.onBeforeCompile=shader=>{
              shader.fragmentShader=shader.fragmentShader.replace(/\bvoid\s+main\s*\(/,'void tuSurface(')+`
              void main(){
                float yaw=(gl_FragCoord.x/128.-.5)*6.28318530718;
                float latitude=(mod(gl_FragCoord.y,64.)/64.-.5)*3.14159265359;
                vec3 d=vec3(cos(yaw)*cos(latitude),sin(latitude),sin(yaw)*cos(latitude));
                float roughness=floor(gl_FragCoord.y/64.)/8.;
                gl_FragColor=vec4(getIBLRadiance(d,d,roughness),1.);
              }`;
            };
            r.setRenderTarget(atlas);r.render(scene,camera);
            const pixels=new Float32Array(128*64*9*4);
            r.readRenderTargetPixels(atlas,0,0,128,64*9,pixels);
            if(!error&&pixels[3]===1&&pixels.every(Number.isFinite))result.environment.probe=writer.bin.array(pixels);
          }
        }
      }
    }catch(e){writer.warn('环境光采样失败：'+e.message);}
    finally{scene.environment=null;}
    if(composite||!r.toneMapping||!T.ShaderChunk?.tonemapping_pars_fragment)return result;
    const fn=['ACESFilmic','AgX','Neutral','Linear','Reinhard','OptimizedCineon'].find(n=>T[n+'ToneMapping']===r.toneMapping);
    const call=fn==='OptimizedCineon'?'CineonToneMapping':fn+'ToneMapping';
    if(!fn||!T.ShaderChunk.tonemapping_pars_fragment.includes(call))return result;
    const side=33,range=8;
    error=false;
    const material=new T.ShaderMaterial({depthTest:false,depthWrite:false,toneMapped:false,
      uniforms:{toneMappingExposure:{value:r.toneMappingExposure??1}},
      vertexShader:'void main(){gl_Position=vec4(position.xy,0.,1.);}',
      fragmentShader:'#include <tonemapping_pars_fragment>\nvoid main(){ vec2 i=floor(gl_FragCoord.xy);'+
        'vec3 p=vec3(mod(i.x,33.),floor(i.x/33.),i.y)/32.;vec3 c='+call+'(8.*p*p*p);'+
        'gl_FragColor=vec4(mix(12.92*c,1.055*pow(max(c,vec3(0.)),vec3(1./2.4))-.055,step(vec3(.0031308),c)),1.);}'});
    const rt=new T.WebGLRenderTarget(side*side,side,{depthBuffer:false});
    resources.push(material,rt);mesh.material=material;
    r.setRenderTarget(rt);r.setScissorTest(false);r.render(scene,camera);
    const bytes=new Uint8Array(4*side**3);r.readRenderTargetPixels(rt,0,0,side*side,side,bytes);
    if(!error&&bytes[0]<32&&bytes.at(-2)>128){
      result.grade={side,range,samples:writer.bin.array(bytes),mode:fn,exposure:r.toneMappingExposure};
      // Three lets an individual shader opt out of tone mapping. For a
      // background that did so, undo the camera grade on the neutral axis.
      // Match the measured 3D LUT's trilinear interpolation, including its toe.
      const axis=[];
      for(let k=0;k<=512;k++){
        const p=(side-1)*k/512,i=Math.min(side-2,Math.floor(p)),f=p-i;
        let y=0;
        for(let c=0;c<8;c++){
          const x=c&1,g=(c>>1)&1,b=(c>>2)&1;
          const j=4*((i+b)*side*side+(i+g)*side+(i+x));
          y+=(x?f:1-f)*(g?f:1-f)*(b?f:1-f)*(bytes[j]+bytes[j+1]+bytes[j+2])/765;
        }
        axis.push(Math.max(y,axis.at(-1)||0));
      }
      if(axis[0]<.01&&axis.at(-1)>.9){
        const inverse=new Float32Array(256*4);
        for(let j=0,k=1;j<256;j++){
          const y=j/255;
          while(k<512&&axis[k]<y)k++;
          const f=Math.min(1,(y-axis[k-1])/Math.max(.00001,axis[k]-axis[k-1]));
          inverse[4*j]=range*((k-1+f)/512)**3;
        }
        writer.inverseDisplay=inverse;
        // On the default WebGL framebuffer the fragment has already been
        // tone mapped when alpha blending runs. The Unity camera grades
        // after blending. Estimate equivalent opacity as a function of
        // source intensity and coverage against the measured dark surround.
        const slope=(a,p)=>{const i=Math.floor(p);return a[i]+(p-i)*(a[Math.min(i+1,a.length-1)]-a[i]);};
        const black=source.background?.isColor?
          Math.min(.18,.2126*source.background.r+.7152*source.background.g+.0722*source.background.b):0;
        const transfer=x=>slope(axis,Math.cbrt(x/range)*512);
        const base=transfer(black),reverse=axis.map((_,k)=>range*(k/512)**3);
        const coverage=new Float32Array(64*64*4);
        for(let i=0;i<64;i++){
          const l=range*(i/63)**3,f=transfer(l);
          for(let j=0;j<64;j++){
            const alpha=j/63,y=base*(1-alpha)+f*alpha;
            let lo=0,hi=512;
            while(hi-lo>1){const mid=(hi+lo)>>1;if(axis[mid]<y)lo=mid;else hi=mid;}
            const x=slope(reverse,lo+(y-axis[lo])/Math.max(1e-6,axis[hi]-axis[lo]));
            coverage[4*(i+j*64)]=j===0||j===63||l<=black+.01?alpha:Math.min(alpha,Math.max(0,(x-black)/(l-black)));
          }
        }
        writer.displayOpacity=coverage;
      }
    }else writer.warn('原版色调映射无法测量，保留 Unity 的材质响应。');
    return result;
  }finally{
    if(r.debug)r.debug.onShaderError=onError;
    r.setRenderTarget(old,face,level);r.setScissorTest(scissor);
    for(const resource of resources)resource.dispose();
  }
}
