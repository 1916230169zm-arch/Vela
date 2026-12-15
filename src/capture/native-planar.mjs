// Recognize a projectively sampled render target only when its source projector
// really is the active camera mirrored across this mesh. Shadow and refraction
// maps can use the same GLSL syntax but must retain the ordinary material bake.
function fresnelResponse(fragment,sample) {
  // Recognize Schlick's angle term only when it is the actual mix weight for
  // this reflection sampler. Other projectors retain their measured gain.
  const f=fragment.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,'');
  const at=f.indexOf(sample);
  if(at<0)return;
  const reflected=f.slice(Math.max(0,at-100),at).match(/\bvec3\s+(\w+)\s*=\s*$/)?.[1];
  if(!reflected)return;
  const weight=f.match(new RegExp('\\bmix\\s*\\(\\s*\\w+\\s*,\\s*'+reflected+'\\s*,\\s*(\\w+)\\s*\\)'))?.[1];
  if(!weight)return;
  const num='([\\d.]+)',declaration=new RegExp('\\bfloat\\s+'+weight+'\\s*=\\s*'+num+
    '\\s*\\+\\s*'+num+'\\s*\\*\\s*pow\\s*\\(\\s*1(?:\\.0*)?\\s*-\\s*(\\w+)\\s*,\\s*'+num+'\\s*\\)\\s*;');
  const term=f.match(declaration);
  if(!term)return;
  const tail=f.slice(term.index+term[0].length).replace(new RegExp('\\b'+weight+'\\s*=\\s*mix\\s*\\(\\s*'+
    weight+'\\s*,\\s*[\\d.]+\\s*,\\s*0(?:\\.0*)?\\s*\\)\\s*;','g'),'');
  if(new RegExp('\\b'+weight+'\\s*[+*/-]?=(?!=)').test(tail))return;
  const dot=f.match(new RegExp('\\bfloat\\s+'+term[3]+'\\s*=\\s*max\\s*\\(\\s*dot\\s*\\(\\s*(\\w+)\\s*,\\s*(\\w+)\\s*\\)\\s*,\\s*0(?:\\.0*)?\\s*\\)'));
  if(!dot||![dot[1],dot[2]].some(v=>new RegExp('\\b'+v+'\\s*=\\s*normalize\\s*\\(\\s*cameraPosition\\s*-').test(f)))return;
  const a=Number(term[1]),b=Number(term[2]),e=Number(term[4]);
  if(Number.isFinite(a+b+e) && a>=0 && b>0 && a+b<=1.001 && e>0)return [a,b,e];
}
// The source can keep rendering while the async capture pipeline loads.
// Match a complete live or recorded projector pair, never a mixture of frames.
export function orthographicMirror(writer,object) {
  const {camera,offscreenViews}=writer.options.context||{}, T=writer.T,m=object.material;
  if(!(camera?.isOrthographicCamera||camera?.isPerspectiveCamera)||!m?.isShaderMaterial||!object.isMesh||object.isInstancedMesh||object.isSkinnedMesh)return;
  const same=(a,b)=>a.elements.every((x,i)=>Math.abs(x-b.elements[i])<1e-5);
  const params=Object.entries(m.uniforms||{}).filter(([k,v])=>v&&/^[a-zA-Z_]\w*$/.test(k));
  for(const [sampler,{value:texture}] of params){
    if(!texture?.isRenderTargetTexture||texture.isDepthTexture)continue;
    const pass=offscreenViews?.get(texture);
    if(!pass||pass.camera===camera||pass.camera.type!==camera.type)continue;
    for(const {world,projection} of [{world:pass.camera.matrixWorld,projection:pass.camera.projectionMatrix},pass]){
    if(!world||!projection||!same(projection,camera.projectionMatrix))continue;
    const vp=projection.clone().multiply(world.clone().invert());
    const projectorName=params.find(([name,{value}])=>value?.isMatrix4&&same(value,vp)&&
      new RegExp('\\b'+name+'\\s*\\*').test(m.vertexShader+'\n'+m.fragmentShader))?.[0];
    if(!projectorName||!new RegExp('\\btexture(?:2D|Lod|Grad)?\\s*\\(\\s*'+sampler+'\\s*,').test(m.fragmentShader))continue;
    const eye=new T.Vector3().setFromMatrixPosition(camera.matrixWorld);
    const other=new T.Vector3().setFromMatrixPosition(world);
    if(eye.distanceTo(other)<.001)continue;
    const normal=eye.clone().sub(other).normalize();
    let reflected=true,flipVertical=false;
    for(let i=0;i<3;i++){
      const a=new T.Vector3().setFromMatrixColumn(camera.matrixWorld,i).normalize().reflect(normal);
      const b=new T.Vector3().setFromMatrixColumn(world,i).normalize();
      if(i===1)flipVertical=a.dot(b)<0;
      if((i===2?a.dot(b):Math.abs(a.dot(b)))<.99999)reflected=false;
    }
    if(!reflected)continue;
    const plane=new T.Plane().setFromNormalAndCoplanarPoint(normal,eye.lerp(other,.5));
    plane.applyMatrix4(object.matrixWorld.clone().invert());
    const n=plane.normal;
    const ids=writer.mirrorIds??=new Map();
    if(!ids.has(texture))ids.set(texture,'rt'+ids.size);
    return {sampler,texture,projectorName,rawProjection:true,flipVertical,sharedTarget:ids.get(texture),
      root:writer.objects.get(pass.root),plane:[n.x,n.y,-n.z,plane.constant]};
    }
  }
}

export function planarProbe(T,object,camera,programOnly=false) {
  const m=object.material;
  if(!m?.isShaderMaterial || object.isInstancedMesh || !camera?.isPerspectiveCamera)return;
  const code=s=>programOnly?s.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,' '):s;
  const fs=code(m.fragmentShader),vs=code(m.vertexShader);
  const sample=/\btexture2D\s*\(\s*(\w+)\s*,\s*(\w+)\.xy\s*\/\s*\2\.w\s*(?:[+-]\s*\w+\s*)?\)/g;
  const reads=[...fs.matchAll(sample)];
  // A blur kernel often divides the projected coordinate once and shares
  // the temporary across multiple taps. Keep the mirror pose checks below.
  for(const match of fs.matchAll(/\bvec2\s+(\w+)\s*=\s*(\w+)\.xy\s*\/\s*(?:\2\.w|max\s*\(\s*\2\.w\s*,\s*[\d.eE+-]+\s*\))\s*;/g)){
    const [,uv,tmp]=match;
    const alias=fs.match(new RegExp('\\bvec4\\s+'+tmp+'\\s*=\\s*(\\w+)\\s*;'))?.[1]||tmp;
    const tap=fs.match(new RegExp('\\btexture2D\\s*\\(\\s*(\\w+)\\s*,\\s*(?:'+uv+'|clamp\\s*\\(\\s*'+uv+'\\s*,\\s*0\\.?0*\\s*,\\s*1\\.?0*\\s*\\))\\s*\\)'));
    if(tap)reads.push([tap[0],tap[1],alias]);
  }
  // A perturbed projector can be sampled many times. Varying just one tap
  // during the black/white fallback measurement would bake the others into
  // the result. Only accept these paths for the complete translated shader.
  if(programOnly){
    for(const match of fs.matchAll(/\btexture(?:2D)?Proj\s*\(\s*(\w+)\s*,\s*(\w+)\s*\)/g))
      reads.push(match);
    for(const match of fs.matchAll(/\bvec2\s+(\w+)\s*=\s*(\w+)\.xy\s*\/\s*(?:\2\.w|max\s*\(\s*\2\.w\s*,\s*[\d.eE+-]+\s*\))\s*(?:[+-][^;{}]+)?;/g)){
      const [,uv,tmp]=match;
      const alias=fs.match(new RegExp('\\bvec4\\s+'+tmp+'\\s*=\\s*(\\w+)\\s*;'))?.[1]||tmp;
      for(const tap of fs.slice(match.index+match[0].length).matchAll(/\btexture(?:2D)?\s*\(\s*(\w+)\s*,\s*(?:clamp\s*\(\s*)?(\w+)\s*(?=[+,\-)])/g))
        if(tap[2]===uv)reads.push([tap[0],tap[1],alias]);
    }
  }
  for(const match of reads){
    const [,sampler,varying]=match,tex=m.uniforms[sampler]?.value;
    if(!tex?.isRenderTargetTexture || tex.isDepthTexture)continue;
    const projectorName=vs.match(new RegExp('\\b'+varying+'\\s*=\\s*(\\w+)\\s*\\*'))?.[1];
    const projector=m.uniforms[projectorName]?.value;
    if(!projector?.isMatrix4 || !projector.determinant())continue;
    const g=object.geometry;g.computeBoundingBox();
    const span=g.boundingBox.getSize(new T.Vector3()).toArray();
    const axis=span.indexOf(Math.min(...span));
    if(span[axis]>Math.max(.001,Math.max(...span)*.00001))continue;
    // A stock Three Reflector may be outside the first view or throttled by
    // onBeforeRender. Its texture matrix is then identity or stale. Check the
    // actual owned target, projection convention and local plane before using
    // its known reflected-camera basis. Never infer this for arbitrary RTs.
    if(programOnly&&object.isReflector&&object.type==='Reflector'&&
       sampler==='tDiffuse'&&projectorName==='textureMatrix'&&object.getRenderTarget?.()?.texture===tex&&
       axis===2&&Math.abs(g.boundingBox.min.z)<1e-5&&Math.abs(g.boundingBox.max.z)<1e-5&&
       /\btextureMatrix\s*\*\s*(?:vec4\s*\(\s*position\s*,|\w+\s*;)/.test(vs)){
      return {sampler,varying,projectorName,texture:tex,localProjection:true,
        plane:[0,0,-1,0],signs:[-1,1],scene:screenInput(fs,m.uniforms,sampler)};
    }
    const localNormal=new T.Vector3().setComponent(axis,1),localPoint=g.boundingBox.getCenter(new T.Vector3());
    const n=localNormal.clone().applyNormalMatrix(new T.Matrix3().getNormalMatrix(object.matrixWorld));
    const point=localPoint.clone().applyMatrix4(object.matrixWorld),eye=camera.getWorldPosition(new T.Vector3());
    const mirrorEye=eye.clone().addScaledVector(n,-2*n.dot(eye.clone().sub(point)));
    const center=new T.Vector4(0,0,1,0).applyMatrix4(projector.clone().invert());
    // Reflector projectors can include the local-to-world transform.
    const localProjection=Math.abs(center.w)>1e-8&&new T.Vector3(center.x,center.y,center.z).divideScalar(center.w).distanceTo(mirrorEye)>.08;
    if(localProjection)center.applyMatrix4(object.matrixWorld);
    if(Math.abs(center.w)<1e-8 || new T.Vector3(center.x,center.y,center.z).divideScalar(center.w).distanceTo(mirrorEye)>.08)continue;
    // The target should use the same horizontal & vertical texture coordinates
    // as the original image for points on the mirror (the projection invariant).
    const ray=camera.getWorldDirection(new T.Vector3()),right=new T.Vector3().setFromMatrixColumn(camera.matrixWorld,0);
    const errors=[[0,0],[0,0]];
    for(const offset of [0,4,-4]){
      const p=eye.clone().addScaledVector(ray,25).addScaledVector(right,offset);
      p.addScaledVector(n,-n.dot(p.clone().sub(point)));
      const q=p.clone();
      if(localProjection)q.applyMatrix4(object.matrixWorld.clone().invert());
      q.applyMatrix4(projector);
      const screen=p.project(camera);
      for(const [i,key] of ['x','y'].entries())for(const [j,sign] of [1,-1].entries())
        errors[i][j]=Math.max(errors[i][j],Math.abs(q[key]-sign*screen[key]*.5-.5));
    }
    if(errors.some(a=>!a.every(Number.isFinite)||Math.min(...a)>.04))continue;
    const localEye=eye.clone().applyMatrix4(object.matrixWorld.clone().invert());
    return {sampler,varying,projectorName,localProjection,match:match[0],mode:{value:0},texture:tex,scene:screenInput(fs,m.uniforms,sampler),
      signs:errors.map(a=>a[0]<=a[1]?1:-1),
      eye:[localEye.x,localEye.y,-localEye.z],fresnel:fresnelResponse(fs,match[0]),
      plane:[localNormal.x,localNormal.y,-localNormal.z,-localNormal.dot(localPoint)]};
  }
}
// Only accept an additional render target sampled using the fragment pixel.
function screenInput(source,uniforms,mirror) {
  const text=source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,'');
  for(const input of text.matchAll(/\bvec2\s+(\w+)\s*=\s*gl_FragCoord\.xy\s*\/\s*(\w+)\s*;/g)){
    const [,uv,size]=input;
    if(!uniforms[size]?.value?.isVector2)continue;
    const reads=new RegExp('\\btexture2D\\s*\\(\\s*(\\w+)\\s*,\\s*'+uv+'\\s*(?:[+-]\\s*\\w+\\s*)?\\)','g');
    for(const [,name] of text.matchAll(reads)){
      const texture=uniforms[name]?.value;
      if(name!==mirror && texture?.isRenderTargetTexture && !texture.isDepthTexture)return {name,size};
    }
  }
}
export function instrumentPlanar(shader,p) {
  if(!p || !shader.fragmentShader.includes(p.match))return;
  const uv=p.match.slice(p.match.indexOf(',')+1,-1);
  shader.uniforms.threeUnityMirrorMode=p.mode;
  const sampled='threeUnityMirrorSample('+uv+', '+p.varying+'.xy / '+p.varying+'.w)';
  let original=shader.fragmentShader.replace(p.match,sampled);
  let sceneFunction='';
  if(p.scene){
    original=original.replace(new RegExp('\\btexture2D\\s*\\(\\s*'+p.scene.name+'\\s*,','g'),'threeUnitySceneSample(');
    sceneFunction='vec4 threeUnitySceneSample(vec2 at){vec4 col=texture2D('+p.scene.name+',at);'+
      'threeUnitySceneOffset=at-gl_FragCoord.xy/'+p.scene.size+';'+
      'if(threeUnityMirrorMode==5.)col.rgb=vec3(0.);if(threeUnityMirrorMode==6.)col.rgb=vec3(1.);'+
      'if(threeUnityMirrorMode==8.)col.rgb=vec3(.5);return col;}\n';
  }
  const main=/\bvoid\s+main\s*\(/;
  const mainSignature=/\bvoid\s+main\s*\(\s*(?:void)?\s*\)/;
  const wrapped=original.replace(main,sceneFunction+'vec4 threeUnityMirrorSample(vec2 at,vec2 center){threeUnityMirrorOffset=at-center;'+
      'if(threeUnityMirrorMode==1.||threeUnityMirrorMode>=5.)return vec4(0.,0.,0.,1.);if(threeUnityMirrorMode==2.)return vec4(1.);'+
      'if(threeUnityMirrorMode==4.)return vec4(.5,.5,.5,1.);return texture2D('+p.sampler+',at);}\nvoid main(');
  shader.fragmentShader='uniform float threeUnityMirrorMode;\nvec2 threeUnityMirrorOffset,threeUnitySceneOffset;\n'+
    wrapped.replace(mainSignature,'void threeUnitySurfaceMain()')+'\nvoid main(){threeUnitySurfaceMain();'+
    'if(threeUnityMirrorMode==3.)gl_FragColor=vec4(clamp(.5+4.*threeUnityMirrorOffset,0.,1.),0.,1.);'+
    'if(threeUnityMirrorMode==7.)gl_FragColor=vec4(clamp(.5+4.*threeUnitySceneOffset,0.,1.),0.,1.);}';
}
export function measurePlanar(writer,probe,width,height,material,renderRead,linearSRGB) {
  if(!probe)return;
  const data=[];
  try {
    for(const mode of [1,2,3,4]){
      probe.mode.value=mode;material.uniformsNeedUpdate=true;data.push(renderRead());
    }
  } finally {probe.mode.value=0;material.uniformsNeedUpdate=true;}
  const [black,white,offset,mid]=data;
  let valid=0,chromatic=0,nonlinear=0,affected=0;
  for(let i=0;i<black.length;i+=4){
    if(!black[i+3])continue;
    valid++;
    const r=white[i]-black[i],g=white[i+1]-black[i+1],b=white[i+2]-black[i+2];
    if(Math.max(r,g,b)>3)affected++;
    if(Math.max(r,g,b)-Math.min(r,g,b)>15 || Math.min(r,g,b)<-3)chromatic++;
    if(Math.max(Math.abs(mid[i]-(black[i]+white[i])*.5),Math.abs(mid[i+1]-(black[i+1]+white[i+1])*.5),
        Math.abs(mid[i+2]-(black[i+2]+white[i+2])*.5))>6)nonlinear++;
  }
  if(!valid || affected<valid*.05 || chromatic>valid*.1 || nonlinear>valid*.1)return;
  const pack=(optics)=>{
    const c=document.createElement('canvas');c.width=width;c.height=height;
    const ctx=c.getContext('2d'),img=ctx.createImageData(width,height);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const i=(y*width+x)*4,j=((height-1-y)*width+x)*4;
      if(optics){
        img.data[j]=probe.signs[0]>0?offset[i]:255-offset[i];
        img.data[j+1]=probe.signs[1]>0?offset[i+1]:255-offset[i+1];
        img.data[j+2]=Math.max(0,(white[i]-black[i]+white[i+1]-black[i+1]+white[i+2]-black[i+2])/3);
      } else for(let k=0;k<3;k++)img.data[j+k]=linearSRGB[black[i+k]];
      img.data[j+3]=255;
    }
    ctx.putImageData(img,0,0);return writer.texture({image:c});
  };
  const viewport=writer.options.context.renderer.getDrawingBufferSize(new writer.T.Vector2());
  const result={plane:probe.plane,eye:probe.eye,fresnel:probe.fresnel,baseMap:pack(false),optics:pack(true),
    scale:Math.min(1,(probe.texture.image?.width||viewport.x)/viewport.x)};
  if(!probe.scene)return result;
  // Preserve the source alpha channel (often scene depth) while varying RGB.
  const shots=[];
  try{
    for(const mode of [5,6,7,8]){probe.mode.value=mode;material.uniformsNeedUpdate=true;shots.push(renderRead());}
  }finally{probe.mode.value=0;material.uniformsNeedUpdate=true;}
  const [dark,bright,shift,gray]=shots;
  let linear=0,active=0;
  for(let i=0;i<dark.length;i+=4){
    if(!dark[i+3])continue;
    let highest=0,passes=true;
    for(let k=0;k<3;k++){
      const gain=bright[i+k]-dark[i+k];highest=Math.max(highest,gain);
      if(gain< -2 || Math.abs(gray[i+k]-dark[i+k]-.5*gain)>5)passes=false;
    }
    if(highest<4)continue;
    active++;if(passes)linear++;
  }
  if(active<Math.max(1,valid*.01)||linear<.95*active)return result;
  const store=(type)=>{
    const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
    const ctx=canvas.getContext('2d'),map=ctx.createImageData(width,height);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const i=(y*width+x)*4,j=((height-1-y)*width+x)*4;
      if(type==='offset'){map.data[j]=shift[i];map.data[j+1]=shift[i+1];}
      else for(let k=0;k<3;k++)map.data[j+k]=type==='base'?linearSRGB[dark[i+k]]:Math.max(0,bright[i+k]-dark[i+k]);
      map.data[j+3]=255;
    }
    ctx.putImageData(map,0,0);return writer.texture({image:canvas});
  };
  result.scatter=store('base');result.transmission=store('gain');result.refractOffset=store('offset');
  return result;
}
