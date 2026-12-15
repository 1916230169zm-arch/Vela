import {bakeViewDetail} from './native-view-detail.mjs';
import {nativeWater} from './native-water.mjs';
import {planarProbe,instrumentPlanar,measurePlanar} from './native-planar.mjs';
// Read native material inputs without invoking the source project's event handlers.
function materialsUniforms(m,writer) {
  return writer.options.context?.compiledUniforms?.get(m) || m.uniforms || {};
}
function skySurface(m) {
  return m?.isShaderMaterial && m.side===1 && /gl_Position\s*=\s*\w+\.xyww/.test(m.vertexShader);
}
function number(v,fallback) { return Number.isFinite(v)?v:fallback; }
function vector(v) { return v?.isColor ? [v.r,v.g,v.b] : v?.toArray?.() || null; }
// The source may keep scene.fog merely to enable USE_FOG and replace Three's
// entire atmosphere model. Only the linked shader knows whether those near/far
// values (or density) have any effect on the original pixels.
function usesDistanceFog(m,writer) {
  const ctx=writer.options.context, fog=ctx?.scene?.fog;
  if(!fog||m.fog===false)return false;
  const props=ctx.renderer?.properties?.get(m);
  const program=props?.currentProgram;
  if(program?.getUniforms){
    const u=program.getUniforms()?.map;
    if(u)return !!u.fogColor && (fog.isFogExp2 ? !!u.fogDensity : !!u.fogNear && !!u.fogFar);
  }
  const chunk=writer.T.ShaderChunk?.fog_fragment;
  return !chunk || (/\bfogColor\b/.test(chunk) && (fog.isFogExp2 ? /\bfogDensity\b/.test(chunk) : /\bfogNear\b/.test(chunk)&&/\bfogFar\b/.test(chunk)));
}
// UV transforms belong to texture slots, even when several slots refer to the
// same image. Keep the matrix in Three's column-major order for Unity.
function textureUV(t,writer) {
  if(!t?.isTexture||t.isRenderTargetTexture)return;
  if(t.matrixAutoUpdate)t.updateMatrix?.();
  const matrix=t.matrix?.toArray?.();
  if(matrix?.length!==9||!matrix.every(Number.isFinite)){
    writer.warn('部分纹理的 UV 变换矩阵无效，已沿用原有贴图坐标。');
    return;
  }
  const channel=t.channel??0;
  if(channel!==0&&channel!==1)writer.warn('部分纹理使用了 UV0、UV1 以外的坐标通道，已使用 UV0 近似显示。');
  return {matrix,channel:channel===1?1:0,flip:t.flipY===false,wrapS:t.wrapS??1001,wrapT:t.wrapT??1001};
}
// Keep an editable albedo fallback only when the fragment shader samples an
// unambiguous image. Uniform names carry no information about the texture role.
function fallbackTexture(m,writer){
  const uniforms=materialsUniforms(m,writer);
  const source=(m.fragmentShader||'').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,' ');
  const images=new Set(),colors=new Set(),outputs=new Set();
  for(const match of source.matchAll(/\b(?:texture2D|texture|textureLod|textureGrad)\s*\(\s*([A-Za-z_]\w*)\s*,/g)){
    const t=uniforms[match[1]]?.value;
    if(!t?.isTexture||t.isRenderTargetTexture||t.isDepthTexture||t.isCubeTexture||t.isDataTexture||t.isData3DTexture)continue;
    images.add(t);
    if(t.colorSpace==='srgb')colors.add(t);
    const prefix=source.slice(Math.max(0,match.index-80),match.index);
    if(/\bgl_FragColor(?:\.rgb)?\s*=\s*$/.test(prefix))outputs.add(t);
  }
  for(const candidates of [outputs,colors,images])if(candidates.size===1)return candidates.values().next().value;
}
export function nativeMaterialExtras(m,writer) {
  const p={role:'pbr',skipFog:!usesDistanceFog(m,writer),flatShading:!!m.flatShading,roughness:number(m.roughness,.8),metalness:number(m.metalness,0),
    normal:m.normalMap?writer.texture(m.normalMap):null,normalScale:vector(m.normalScale),
    glowMap:m.emissiveMap?writer.texture(m.emissiveMap):null,
    roughMap:m.roughnessMap?writer.texture(m.roughnessMap):null,metalMap:m.metalnessMap?writer.texture(m.metalnessMap):null};
  if(m.isSpriteMaterial){p.overlay=m.depthTest===false;p.fixedSize=m.sizeAttenuation===false;}
  p.baseUV=textureUV(m.map,writer);
  p.normalUV=textureUV(m.normalMap,writer);
  p.roughUV=textureUV(m.roughnessMap,writer);
  p.metalUV=textureUV(m.metalnessMap,writer);
  p.glowUV=textureUV(m.emissiveMap,writer);
  p.alphaUV=textureUV(m.alphaMap,writer);
  if(p.alphaUV)p.alphaMap=writer.texture(m.alphaMap);
  const cutout=m.map;
  if(m.alphaTest>0 && cutout?.isTexture && !cutout.isRenderTargetTexture){
    p.cutoutSampling={min:cutout.minFilter,mag:cutout.magFilter,mips:cutout.generateMipmaps!==false || !!cutout.mipmaps?.length,anisotropy:cutout.anisotropy||1};
  }
  if(m.isMeshStandardMaterial||m.isMeshPhysicalMaterial||m.isMeshLambertMaterial||
      m.isMeshBasicMaterial||m.isMeshPhongMaterial||m.isMeshToonMaterial||m.isSpriteMaterial){
    const sampling=[];
    for(const key of ['map','normalMap','roughnessMap','metalnessMap','emissiveMap','alphaMap']){
      const t=m[key];
      if(!t?.isTexture||t.isRenderTargetTexture||key==='map'&&m.alphaTest>0)continue;
      const path=writer.texture(t);
      if(path)sampling.push({path,dataMap:['normalMap','roughnessMap','metalnessMap','alphaMap'].includes(key)&&t.colorSpace!=='srgb',
        wrapS:t.wrapS??1001,wrapT:t.wrapT??1001,
        min:t.minFilter,mag:t.magFilter,mips:t.generateMipmaps!==false||!!t.mipmaps?.length,
        anisotropy:t.anisotropy||1});
    }
    if(sampling.length)p.sampling=sampling;
  }
  if(m.userData?.velaDetailBands&&m.isMeshStandardMaterial){
    const {phase,cycles,finish}=m.userData.velaDetailBands;
    if(Array.isArray(finish)&&finish.length===4&&finish.every(Number.isFinite))p.finishBand=finish;
    if(Array.isArray(phase)&&phase.length===4&&phase.every(Number.isFinite)&&
       Array.isArray(cycles)&&cycles.length===2&&cycles.every(Number.isFinite)&&!m.transparent&&!m.alphaTest){
      p.detailBand=phase;p.detailCycles=cycles;
    }
  }
  if(skySurface(m)) p.role='sky';
  else if(m.isShaderMaterial){
    p.role='custom';
    const base=fallbackTexture(m,writer);
    if(base)p.albedo=writer.texture(base);
  }
  if(!p.normal&&!p.roughMap&&!p.metalMap&&!p.glowMap&&p.role==='pbr'&&!m.isMeshStandardMaterial&&!m.isMeshPhysicalMaterial&&!m.isMeshLambertMaterial&&!m.isMeshPhongMaterial) p.role='unlit';
  const water=nativeWater(m);
  if(water){
    p.water=water;p.role='water';
    writer.warn?.('自定义水面已转换为可编辑的波浪、折射和反射材质。未重建原 GPU 计算模拟、尾流与局部交互。');
  }
  return {nativeSurface:p};
}
export function nativeEnvironmentExtras(scene,writer) { return {nativeSky:writer.nativeSky||null}; }

// Three updates a spot camera lazily on its first shadow pass. A light in
// an inactive group can still have the default projection when exported.
// Ask this version of Three to derive it on a detached shadow, preserving
// the live camera, target, map and all renderer state.
export function syncHiddenShadow(light,data){
  const source=light.shadow;
  if(!light.isSpotLight||source?.map||!source?.isSpotLightShadow||
     !source.camera?.isPerspectiveCamera||typeof source.clone!=='function')return;
  try{
    const probe=source.clone();
    if(probe===source||probe.camera===source.camera||!probe.camera?.isPerspectiveCamera)return;
    if(Number.isFinite(source.aspect))probe.aspect=source.aspect;
    probe.updateMatrices(light);
    const c=probe.camera,projection=c.projectionMatrix.toArray();
    if(c.near>0&&c.far>c.near&&projection.every(Number.isFinite)&&Math.abs(c.projectionMatrix.determinant())>1e-12)
      Object.assign(data,{near:c.near,far:c.far,projection});
  }catch{/* Keep the authored projection for nonstandard light subclasses. */}
}

// Only used inside a disposable input probe with rendering suppressed. Reset
// the dirty bit just as WebGLShadowMap would after consuming an update. Keep
// event-driven or ambiguous schedules on Unity's default dirty-frame path.
export function measureManualShadows(scene,writer,renderer){
  const sources=[];
  const global=renderer?.shadowMap;
  scene?.traverse?.(o=>{
    if(o.isDirectionalLight&&o.castShadow&&o.shadow&&
       (o.shadow.autoUpdate===false||global?.autoUpdate===false))sources.push(o.shadow);
  });
  const targets=writer.nodes.filter(row=>row.light?.type==='DirectionalLight'&&row.light.shadow?.manualUpdates);
  if(sources.length!==1||targets.length!==1)return;
  const light=sources[0],target=targets[0].light.shadow;
  if(!!target.manualRenderer!==(global?.autoUpdate===false))return;
  // Two independent dirty flags do not determine a single cadence.
  if(target.manualRenderer&&light.autoUpdate===false)return;
  const source=target.manualRenderer?global:light;
  if(!Object.getOwnPropertyDescriptor(source,'needsUpdate')?.writable||
     light.mapSize.x!==target.width||light.mapSize.y!==target.height)return;
  let previous,stamp,period=0,stable=0;
  return time=>{
    const step=time-previous;
    previous=time;
    if(!source.needsUpdate||source.autoUpdate!==false)return;
    source.needsUpdate=false;
    const elapsed=time-stamp;
    stamp=time;
    if(!(step>0&&elapsed>0))return;
    if(Math.abs(elapsed-period)>.001){stable=0;period=elapsed;}
    if(++stable>=4){
      const interval=elapsed<=step+.001?0:elapsed/1000;
      target.updateInterval=Math.min(target.updateInterval??Infinity,interval);
    }
  };
}

// An authored material may compute colour and discard fragments in GLSL. Bake a
// single static UV layer by running that same shader with UVs as clip coordinates.
// Overlapping UVs, instance-dependent shaders and skeletons need a different unwrap.
function singleUVLayer(g) {
  const uv=g?.attributes?.uv, position=g?.attributes?.position;
  if(!uv || !position || uv.count!==position.count || g.isInstancedBufferGeometry)return false;
  const count=g.index?.count || uv.count;
  let area=0;
  for(let i=0;i+2<count;i+=3){
    const a=g.index?g.index.getX(i):i,b=g.index?g.index.getX(i+1):i+1,c=g.index?g.index.getX(i+2):i+2;
    const ax=uv.getX(a),ay=uv.getY(a),bx=uv.getX(b),by=uv.getY(b),cx=uv.getX(c),cy=uv.getY(c);
    if(Math.min(ax,ay,bx,by,cx,cy)<-.0001 || Math.max(ax,ay,bx,by,cx,cy)>1.0001)return false;
    area+=Math.abs((bx-ax)*(cy-ay)-(by-ay)*(cx-ax))*.5;
    if(area>1.001)return false;
  }
  return area>.04;
}
const linearSRGB=Array.from({length:256},(_,i)=>Math.round(255*(i<=.8?12.92*i/255:1.055*Math.pow(i/255,1/2.4)-.055)));
// A height field can have tiled UVs or no UV attribute at all. A consistently
// oriented triangle projection gives it a second, non-overlapping bake domain.
// Keep the original attributes for the original vertex and fragment programs.
export function projectedDomain(g,T) {
  const p=g.attributes.position,idx=g.index,count=idx?.count??p.count;
  if(!p || count<3 || count%3)return null;
  g.computeBoundingBox();
  const lo=g.boundingBox.min.toArray(),hi=g.boundingBox.max.toArray(),span=hi.map((v,i)=>v-lo[i]);
  const coords=i=>i===0?p.getX.bind(p):i===1?p.getY.bind(p):p.getZ.bind(p);
  axis:for(const [a,b] of [[0,2],[0,1],[1,2]].sort(([a,b],[c,d])=>span[c]*span[d]-span[a]*span[b])){
    const box=span[a]*span[b];if(box<=1e-10)continue;
    const x=coords(a),y=coords(b),z=coords(3-a-b);let pos=0,neg=0;
    for(let i=0;i+2<count;i+=3){
      const j=idx?idx.getX(i):i,k=idx?idx.getX(i+1):i+1,l=idx?idx.getX(i+2):i+2;
      const ax=x(k)-x(j),ay=y(k)-y(j),bx=x(l)-x(j),by=y(l)-y(j);
      const signed=ax*by-ay*bx;
      // A projection can have consistent winding yet lose whole vertical
      // faces. Test the other two cross-product components before accepting.
      const az=z(k)-z(j),bz=z(l)-z(j);
      if(Math.abs(signed)<1e-6*Math.max(Math.abs(ay*bz-az*by),Math.abs(az*bx-ax*bz)))continue axis;
      if(signed>0)pos+=signed;else neg-=signed;
      if(Math.min(pos,neg)>box*.0001 || pos+neg>box*2.001)break;
    }
    if(pos+neg<box*.04 || pos+neg>box*2.001 || Math.min(pos,neg)>box*.0001)continue;
    const uv=new Float32Array(p.count*2);
    // gl_FrontFacing in a UV bake is determined by atlas winding. A negative
    // projection would light the underside of a double-sided surface.
    for(let i=0;i<p.count;i++){
      const u=(x(i)-lo[a])/span[a];
      uv[i*2]=neg>pos?1-u:u;uv[i*2+1]=(y(i)-lo[b])/span[b];
    }
    return new T.BufferAttribute(uv,2);
  }
  return null;
}
// Some authored instanced meshes index an atlas in GLSL with a small discrete
// attribute. Render each actual choice once, preserving all original instances
// as editable native batches rather than expanding them into individual meshes.
export function atlasBatches(obj,writer) {
  const m=obj.material,g=obj.geometry;
  if(!obj.isInstancedMesh || !m?.isShaderMaterial || !g?.attributes.uv || obj.count<2 ||
     g.attributes.position.count>4096 || !Object.values(m.uniforms||{}).some(u=>u.value?.isTexture&&!u.value.isRenderTargetTexture))return null;
  const attrs=Object.entries(g.attributes).filter(([name,a])=>
    a.isInstancedBufferAttribute && a.itemSize===1 && m.vertexShader.includes(name));
  if(!attrs.length || Object.values(g.attributes).some(a=>a.isInstancedBufferAttribute&&!attrs.some(([,v])=>v===a)))return null;
  const values=new Map(),limit=Math.min(obj.count,obj.instanceMatrix.count);
  for(let i=0;i<limit;i++){
    const group=attrs.map(([,a])=>a.getX(Math.floor(i/a.meshPerAttribute))).join(',');
    if(!values.has(group))values.set(group,[]);
    if(values.size>8 || values.size+writer.bakedMaterials>36)return null;
    values.get(group).push(i);
  }
  if(values.size<2)return null;
  const T=writer.T,batches=[];
  for(const ids of values.values()){
    const geo=new T.BufferGeometry();geo.name=g.name;geo.setIndex(g.index);
    for(const [name,a] of Object.entries(g.attributes)){
      if(a.isInstancedBufferAttribute){
        const value=a.getX(Math.floor(ids[0]/a.meshPerAttribute));
        geo.setAttribute(name,new T.InstancedBufferAttribute(new Float32Array([value]),1,false,ids.length));
      }else geo.setAttribute(name,a);
    }
    geo.setDrawRange(g.drawRange.start,g.drawRange.count);
    const batch=new T.InstancedMesh(geo,m,ids.length);
    batch.name=(obj.name||obj.type)+' · '+attrs.map(([name,a])=>name+'='+a.getX(Math.floor(ids[0]/a.meshPerAttribute))).join(', ');
    batch.castShadow=obj.castShadow;batch.receiveShadow=obj.receiveShadow;
    batch.layers.mask=obj.layers.mask;batch.renderOrder=obj.renderOrder;
    batch.matrixWorld.copy(obj.matrixWorld);
    const transform=new T.Matrix4(),c=new T.Color();
    // Use the representative nearest the authored camera, whose lighting and
    // level of detail match the captured view.
    const camera=writer.options.context.camera,eye=camera.getWorldPosition(new T.Vector3());
    let nearest=Infinity,reference=0;
    const xyz=new T.Vector3();
    for(let i=0;i<ids.length;i++){
      obj.getMatrixAt(ids[i],transform);batch.setMatrixAt(i,transform);
      if(obj.instanceColor){obj.getColorAt(ids[i],c);batch.setColorAt(i,c);}
      const d=xyz.setFromMatrixPosition(transform).applyMatrix4(obj.matrixWorld).distanceToSquared(eye);
      if(d<nearest){nearest=d;reference=i;}
    }
    writer.atlasReferences.set(batch,reference);
    batches.push(batch);
  }
  return batches;
}
// Some applications put complete lighting rigs in sibling groups and switch
// between them. Baking every hidden object in the initially visible rig bakes
// that rig's color permanently into the other views. Only substitute when the
// two branches have matching, unambiguous global-light layouts. Leave lights
// outside the switched subtree alone.
function alternateRig(source,obj){
  let hidden;
  for(let p=obj?.parent;p&&p!==source;p=p.parent)if(!p.visible)hidden=p;
  if(!hidden?.parent||hidden.isMesh||hidden.isLight||hidden.isCamera)return;
  const rig=root=>{
    const lights=[];
    for(const child of root.children)child.traverseVisible(o=>{if(o.isLight)lights.push(o);});
    if(lights.filter(o=>o.isDirectionalLight&&o.castShadow).length!==1||
       !lights.some(o=>o.isHemisphereLight||o.isAmbientLight))return;
    const signature=lights.filter(o=>o.isHemisphereLight||o.isAmbientLight||o.isDirectionalLight)
      .map(o=>o.type+':'+Number(o.castShadow)+':'+o.layers.mask).sort().join('|');
    return {lights,signature};
  };
  const next=rig(hidden);
  if(!next)return;
  let previous;
  for(const sibling of hidden.parent.children){
    if(!sibling.visible||sibling.type!==hidden.type||!sibling.children.length)continue;
    const candidate=rig(sibling);
    if(candidate?.signature!==next.signature)continue;
    if(previous)return;
    previous=candidate;
  }
  if(previous)return {skip:new Set(previous.lights),add:next.lights};
}
const deferredShadow=new WeakSet();
function lightingWorld(T,source,obj,entry) {
  const world=new T.Scene();
  if(!source)return world;
  world.environment=source.environment;world.environmentIntensity=source.environmentIntensity??1;
  const alternate=alternateRig(source,obj);
  world.fog=source.fog;
  // The global fog describes the currently displayed branch, not this
  // hidden one. Defer the built-in fog model to the Unity camera.
  if(alternate&&source.fog&&entry?.nativeSurface?.role==='pbr'&&!entry.nativeSurface.skipFog){
    world.fog=null;
    entry.deferredFog=true;
  }
  const include=light=>{
    if(!light.isLight||alternate?.skip.has(light))return;
    const copy=light.clone(false);copy.matrixAutoUpdate=false;
    copy.matrix.copy(light.matrixWorld);
    copy.castShadow=!!(light.castShadow&&light.shadow?.map);
    if(copy.castShadow)copy.shadow=light.shadow;
    else if(alternate&&light.castShadow)deferredShadow.add(copy);
    world.add(copy);
    if(light.target && copy.target){
      copy.target.matrixAutoUpdate=false;copy.target.matrix.copy(light.target.matrixWorld);world.add(copy.target);
    }
  };
  source.traverseVisible(include);
  if(alternate)for(const light of alternate.add)include(light);
  return world;
}
function useSourceShadows(renderer){
  const shadows=renderer.shadowMap;
  if(!shadows)return ()=>{};
  const auto=shadows.autoUpdate,dirty=shadows.needsUpdate;
  shadows.autoUpdate=false;shadows.needsUpdate=false;
  return ()=>{shadows.autoUpdate=auto;shadows.needsUpdate=dirty;};
}
// Retain the authored albedo / lighting without a static main-light occlusion
// term. Only opt in for built-in lit materials that use receiveShadow and a
// single directional shadow. Arbitrary GLSL may implement a different model.
function separateShadow(obj,original,world,entry){
  if(!obj.receiveShadow||!(original.isMeshStandardMaterial||original.isMeshLambertMaterial||original.isMeshPhongMaterial))return !!obj.receiveShadow;
  const shadow=world.children.filter(o=>o.isLight&&(o.castShadow||deferredShadow.has(o)));
  if(shadow.length!==1||!shadow[0].isDirectionalLight)return true;
  let fill=0;
  const luminance=l=>l.intensity*(.2126*l.color.r+.7152*l.color.g+.0722*l.color.b);
  for(const o of world.children)if(o.isLight&&o!==shadow[0]&&(o.isDirectionalLight||o.isAmbientLight||o.isHemisphereLight))fill+=luminance(o);
  const sun=luminance(shadow[0]);
  entry.shadowFraction=sun/Math.max(.00001,sun+fill);
  entry.capturedSun=shadow[0].color.toArray().map(v=>v*shadow[0].intensity/Math.PI);
  return false;
}
// A single light-energy ratio cannot distinguish the unlit side of a wall
// from a sun-facing surface. Probe the cloned lighting rig with that light
// at zero power. The original shader still computes fill, emission and any
// position-dependent terms. Keep shadow-map updates frozen for both draws.
function shadowEndpoint(world,renderer,camera,target,side,count,pixels,failed){
  const lights=world.children.filter(o=>o.isDirectionalLight);
  if(lights.length!==1||!lights[0].castShadow||!(lights[0].intensity>0))return;
  const sun=lights[0],power=sun.intensity;
  try{
    sun.intensity=0;
    renderer.clear();renderer.render(world,camera);
    if(failed())return;
    pixels.fill(0);
    renderer.readRenderTargetPixels(target,0,0,side,side,pixels);
    const result=new Float32Array(count*3);
    for(let i=0;i<count;i++){
      if(!(pixels[4*i+3]>.999))return;
      for(let k=0;k<3;k++){
        const v=pixels[4*i+k];
        if(!Number.isFinite(v)||Math.abs(v)>65504)return;
        result[3*i+k]=v;
      }
    }
    return result;
  }finally{sun.intensity=power;}
}
// A representative instance must not freeze its own distance haze onto every
// copy. When the native atmosphere probe succeeded, remove the exact measured
// RGB-to-RGB function while baking, then apply it per instance in Unity.
function removeSampledAtmosphere(shader,original,writer) {
  const name=writer.atmosphere?.functionName;
  if(!name || !/^[A-Za-z_]\w*$/.test(name))return false;
  const call=new RegExp('\\b'+name+'\\s*\\(','g');
  const source=shader.fragmentShader,library=writer.T.ShaderChunk;
  const included=original.fog!==false && source.includes('#include <fog_fragment>') && call.test(library?.fog_fragment || '');
  if(!included && (source.match(call)||[]).length<2)return false;
  const definition=new RegExp('\\bvec3\\s+'+name+'\\s*\\(\\s*(?:in\\s+)?vec3\\s+(\\w+)\\s*,\\s*(?:in\\s+)?vec3\\s+\\w+\\s*\\)\\s*\\{');
  const neutral=text=>text.replace(definition,(sig,color)=>sig+'return '+color+';');
  if(definition.test(source)){shader.fragmentShader=neutral(source);return true;}
  if(source.includes('#include <common>') && definition.test(library?.common||'')){
    shader.fragmentShader=source.replace('#include <common>',()=>neutral(library.common));return true;
  }
  return false;
}
// Use the original GLSL to resolve custom attributes on single meshes without
// UVs. A non-indexed point pass samples even a very large indexed mesh exactly
// once per vertex. No screen image or project-specific attribute is involved.
// Flat-shaded triangles can be probed as points only if their supplied
// vertex normals are already the geometric normals of every incident face.
export function facetedNormals(g,T){
  const {position,normal}=g.attributes;
  if(!normal||position.count!==normal.count)return false;
  const a=new T.Vector3(),b=new T.Vector3(),c=new T.Vector3();
  const index=i=>g.index?g.index.getX(i):i;
  for(let i=0,n=g.index?.count??position.count;i+2<n;i+=3){
    const j=index(i),k=index(i+1),l=index(i+2);
    a.fromBufferAttribute(position,j);
    b.fromBufferAttribute(position,k).sub(a).cross(c.fromBufferAttribute(position,l).sub(a));
    if(!b.lengthSq())continue;
    b.normalize();
    for(const v of [j,k,l])if(!(b.dot(a.fromBufferAttribute(normal,v).normalize())>.9999))return false;
  }
  return true;
}
export function canSampleFacets(m){
  return !!m.isMeshStandardMaterial&&!m.isMeshPhysicalMaterial&&m.metalness===0&&m.roughness>=.6&&m.roughness<=1;
}
function bakeMeshVertices(original,obj,writer,entry) {
  const {renderer,scene,camera}=writer.options.context||{},T=writer.T,g=obj?.geometry,at=g?.attributes;
  // Built-in diffuse materials can supply the entire lighting model via
  // onBeforeCompile. Preserve that response on merged, UV-less color meshes.
  const hooked=original.isMeshLambertMaterial&&original.vertexColors&&at?.color?.itemSize===3&&at.normal&&
    !original.flatShading&&!original.alphaMap&&!original.emissiveMap&&!original.normalMap&&!original.bumpMap&&
    (writer.options.context?.customMaterials?.has(original)||
      original.onBeforeCompile?.toString()!==Object.getPrototypeOf(original)?.onBeforeCompile?.toString());
  // Sampling a specular lobe from one camera freezes it onto the mesh.
  // Keep the same diffuse-only eligibility as the live standard patch.
  const faceted=canSampleFacets(original)&&
    original.flatShading&&original.vertexColors&&at?.color?.itemSize===3&&at.normal&&!at.uv&&
    original.side===T.FrontSide&&!original.map&&!original.alphaMap&&!original.normalMap&&
    !original.bumpMap&&!original.roughnessMap&&!original.metalnessMap&&!original.emissiveMap&&
    !original.aoMap&&!original.lightMap&&!original.envMap&&at.position.count<=4194304&&
    facetedNormals(g,T);
  if(!obj?.isMesh||obj.isSkinnedMesh||obj.isInstancedMesh||Array.isArray(obj.material)||!(original.isShaderMaterial||hooked||faceted)||
    original.isRawShaderMaterial||original.transparent||original.alphaTest||entry.map||entry.nativeSurface.albedo||
    !at?.position?.count||at.uv||obj.morphTargetInfluences?.length||g.isInstancedBufferGeometry||
    !renderer?.capabilities?.isWebGL2||!renderer.extensions?.has('EXT_color_buffer_float')||!scene||!camera)return false;
  const count=at.position.count;
  if(count>4194304||!hooked&&!faceted&&!Object.entries(at).some(([key,a])=>!['normal','position','tangent'].includes(key)&&
    a.count===count&&original.vertexShader.includes(key)))return false;
  const side=Math.ceil(Math.sqrt(count));
  if(side>renderer.capabilities.maxTextureSize)return false;
  const geo=new T.BufferGeometry();
  for(const [name,a] of Object.entries(at)){
    if(a.count!==count||a.isInstancedBufferAttribute||a.isInterleavedBufferAttribute||a.itemSize>4||!a.array)return false;
    // Separate WebGL buffer ownership while reusing the CPU storage.
    const attr=new T.BufferAttribute(a.array,a.itemSize,a.normalized);
    if(a.gpuType!==undefined)attr.gpuType=a.gpuType;
    geo.setAttribute(name,attr);
  }
  const material=original.clone(),world=lightingWorld(T,scene,obj,entry);
  if(original.isShaderMaterial)material.uniforms={...original.uniforms};
  if(faceted)material.flatShading=false;
  if((hooked||faceted)&&original.defines)material.defines={...original.defines};
  material.side=T.DoubleSide;material.depthTest=false;material.depthWrite=false;material.blending=T.NoBlending;
  let nativeAtmosphere=false;
  material.onBeforeCompile=(shader,...args)=>{
    original.onBeforeCompile.call(original,shader,...args);
    nativeAtmosphere=removeSampledAtmosphere(shader,original,writer);
    const main=/\bvoid\s+main\s*\(\s*(?:void)?\s*\)/;
    if(!main.test(shader.vertexShader))throw Error('无法读取着色器入口');
    shader.vertexShader=shader.vertexShader.replace(main,'void threeUnityOriginalMain()')+
      '\nvoid main(){threeUnityOriginalMain();vec2 p=vec2(gl_VertexID%'+side+',gl_VertexID/'+side+');'+
      'gl_Position=vec4((p+.5)*(2./'+side+'.)-1.,0.,1.);gl_PointSize=1.;}';
  };
  material.customProgramCacheKey=()=>original.uuid+'-point-bake-'+side;
  const copy=new T.Points(geo,material);
  if(hooked||faceted)copy.receiveShadow=separateShadow(obj,original,world,entry);
  copy.matrixAutoUpdate=false;copy.matrix.copy(obj.matrixWorld);copy.layers.enableAll();copy.frustumCulled=false;world.add(copy);
  const target=new T.WebGLRenderTarget(side,side,{depthBuffer:false,stencilBuffer:false,type:T.FloatType});
  const prev=renderer.getRenderTarget(),face=renderer.getActiveCubeFace?.()||0,level=renderer.getActiveMipmapLevel?.()||0;
  const clear=renderer.getClearColor(new T.Color()),alpha=renderer.getClearAlpha(),auto=renderer.autoClear,scissor=renderer.getScissorTest(),oldError=renderer.debug?.onShaderError;
  let failed=false;
  const restoreShadows=useSourceShadows(renderer);
  try{
    if(renderer.debug)renderer.debug.onShaderError=()=>{failed=true;};
    renderer.autoClear=true;renderer.setRenderTarget(target);renderer.setScissorTest(false);renderer.setClearColor(0,0);
    renderer.clear();renderer.render(world,camera);
    if(failed)return false;
    const pixels=new Float32Array(side*side*4),colors=new Float32Array(count*3);
    renderer.readRenderTargetPixels(target,0,0,side,side,pixels);
    for(let i=0;i<count;i++){
      if(!(pixels[i*4+3]>.999))return false;
      for(let k=0;k<3;k++){const v=pixels[i*4+k];if(!Number.isFinite(v))return false;colors[i*3+k]=v;}
    }
    if((hooked||faceted)&&entry.shadowFraction>0&&entry.depthWrite&&!entry.noColorWrite&&!entry.additive){
      // Keep the ordinary full-light sample usable if the optional read fails.
      let shadow;
      try{shadow=shadowEndpoint(world,renderer,camera,target,side,count,pixels,()=>failed);}
      catch{writer.warn('无法测量逐顶点阴影响应，已保留材质的直接光比例。');}
      if(shadow){
        const all=writer.bakedShadowColors??=new WeakMap();
        let byGeometry=all.get(original);
        if(!byGeometry)all.set(original,byGeometry=new WeakMap());
        byGeometry.set(g,shadow);
        entry.nativeSurface.shadowResponse=true;
      }
    }
    let baked=writer.bakedVertexColors.get(original);
    if(!baked)writer.bakedVertexColors.set(original,baked=new WeakMap());
    baked.set(g,colors);
    entry.color=[1,1,1];entry.vertexColors=true;entry.emissive=[0,0,0];entry.nativeSurface.role='unlit';
    if(nativeAtmosphere)entry.nativeSurface.applyAtmosphere=true;
    (writer.vertexSamples??=new Set()).add(obj);
    return true;
  }catch{return false;}
  finally{
    restoreShadows();
    if(renderer.debug)renderer.debug.onShaderError=oldError;
    renderer.setRenderTarget(prev,face,level);renderer.setScissorTest(scissor);renderer.setClearColor(clear,alpha);renderer.autoClear=auto;
    target.dispose();geo.dispose();material.dispose();
  }
}
// No UV is needed to recover a source-driven color gradient. Give each authored
// vertex a one-pixel triangle in a small offscreen target, retaining all its
// custom geometry attributes, lights and original shader. The resulting linear
// RGB lives on the editable native mesh and all instances still share that mesh.
export function bakeInstanceVertices(original,obj,writer,entry) {
  if(!obj?.isInstancedMesh)return bakeMeshVertices(original,obj,writer,entry);
  const {renderer,scene,camera}=writer.options.context||{},T=writer.T,g=obj?.geometry,at=g?.attributes;
  if(!renderer?.isWebGLRenderer || !scene || !camera || !obj?.isInstancedMesh || Array.isArray(obj.material) ||
    g.isInstancedBufferGeometry || entry.map || entry.nativeSurface.albedo || original.transparent ||
    original.isRawShaderMaterial || original.glslVersion===T.GLSL3 || !at?.position?.count ||
    at.position.count>4096 || !Object.keys(at).some(k=>!['position','normal','uv','color','tangent'].includes(k)))return false;
  const count=at.position.count,side=Math.ceil(Math.sqrt(count)),geo=new T.BufferGeometry(),sample=new Float32Array(count*6);
  const transform=new T.Matrix4(),worldMatrix=new T.Matrix4(),xyz=new T.Vector3(),eye=camera.getWorldPosition(new T.Vector3());
  let nearest=Infinity,representative,instanceIndex;
  scene.traverseVisible(candidate=>{
    if(!candidate.isInstancedMesh || candidate.geometry!==g || candidate.material!==original)return;
    for(let i=0;i<candidate.count;i++){
      candidate.getMatrixAt(i,transform);
      const distance=xyz.setFromMatrixPosition(transform).applyMatrix4(candidate.matrixWorld).distanceToSquared(eye);
      if(distance<nearest){ nearest=distance;representative=candidate;instanceIndex=i;worldMatrix.copy(transform); }
    }
  });
  if(!representative)return false;
  for(const [name,a] of Object.entries(at)){
    if(a.itemSize>4)return false;
    const perInstance=a.isInstancedBufferAttribute || a.data?.isInstancedInterleavedBuffer;
    const data=new Float32Array(count*3*a.itemSize),get=[a.getX,a.getY,a.getZ,a.getW];
    for(let i=0;i<count;i++)for(let k=0;k<a.itemSize;k++){
      const v=get[k].call(a,perInstance?Math.floor(instanceIndex/(a.meshPerAttribute||a.data?.meshPerAttribute||1)):i);
      for(let j=0;j<3;j++)data[(i*3+j)*a.itemSize+k]=v;
    }
    geo.setAttribute(name,new T.BufferAttribute(data,a.itemSize));
  }
  for(let i=0;i<count;i++){
    const x=i%side+.5,y=Math.floor(i/side)+.5;
    for(let j=0;j<3;j++){
      sample[i*6+j*2]=2*(x+(j===1?.9:-.45))/side-1;
      sample[i*6+j*2+1]=2*(y+(j===2?.9:-.45))/side-1;
    }
  }
  geo.setAttribute('threeUnitySample',new T.BufferAttribute(sample,2));
  const material=original.clone(),world=lightingWorld(T,scene,representative,entry);
  if(original.isShaderMaterial)material.uniforms={...original.uniforms};
  material.side=T.DoubleSide;material.depthTest=false;material.depthWrite=false;material.blending=T.NoBlending;
  let nativeAtmosphere=false;
  material.onBeforeCompile=(shader,...args)=>{
    original.onBeforeCompile.call(original,shader,...args);
    nativeAtmosphere=removeSampledAtmosphere(shader,original,writer);
    const main=/\bvoid\s+main\s*\(\s*(?:void)?\s*\)/;
    if(!main.test(shader.vertexShader))throw Error('无法读取着色器入口');
    shader.vertexShader='attribute vec2 threeUnitySample;\n'+shader.vertexShader.replace(main,'void threeUnityOriginalMain()')+
      '\nvoid main(){threeUnityOriginalMain();gl_Position=vec4(threeUnitySample,0.,1.);}';
  };
  material.customProgramCacheKey=()=>original.uuid+'-vertex-bake';
  const copy=new T.InstancedMesh(geo,material,1);copy.setMatrixAt(0,worldMatrix);
  if(obj.instanceColor)copy.setColorAt(0,new T.Color(1,1,1));
  copy.receiveShadow=separateShadow(representative,original,world,entry);
  copy.matrixAutoUpdate=false;copy.matrix.copy(representative.matrixWorld);copy.layers.enableAll();copy.frustumCulled=false;world.add(copy);
  const target=new T.WebGLRenderTarget(side,side,{depthBuffer:false,stencilBuffer:false,type:T.FloatType});
  const prev=renderer.getRenderTarget(),face=renderer.getActiveCubeFace?.()||0,level=renderer.getActiveMipmapLevel?.()||0;
  const clear=renderer.getClearColor(new T.Color()),alpha=renderer.getClearAlpha(),auto=renderer.autoClear,scissor=renderer.getScissorTest(),oldError=renderer.debug?.onShaderError;
  let failed=false;
  const restoreShadows=useSourceShadows(renderer);
  try {
    if(renderer.debug)renderer.debug.onShaderError=()=>{failed=true;};
    renderer.autoClear=true;renderer.setRenderTarget(target);renderer.setScissorTest(false);renderer.setClearColor(0,0);
    renderer.clear();renderer.render(world,camera);
    if(failed)return false;
    const pixels=new Float32Array(side*side*4),colors=new Float32Array(count*3);
    renderer.readRenderTargetPixels(target,0,0,side,side,pixels);
    for(let i=0;i<count;i++){
      if(!(pixels[i*4+3]>.999))return false;
      for(let k=0;k<3;k++){const v=pixels[i*4+k];if(!Number.isFinite(v))return false;colors[i*3+k]=v;}
    }
    let baked=writer.bakedVertexColors.get(original);
    if(!baked)writer.bakedVertexColors.set(original,baked=new WeakMap());baked.set(g,colors);
    entry.color=[1,1,1];entry.vertexColors=true;entry.emissive=[0,0,0];entry.nativeSurface.role='unlit';
    if(nativeAtmosphere)entry.nativeSurface.applyAtmosphere=true;
    writer.warn('部分实例化自定义材质的颜色由原着色器逐顶点采样，已保存为可编辑网格顶点色。');
    return true;
  }catch{return false;}
  finally{
    restoreShadows();
    if(renderer.debug)renderer.debug.onShaderError=oldError;
    renderer.setRenderTarget(prev,face,level);renderer.setScissorTest(scissor);renderer.setClearColor(clear,alpha);renderer.autoClear=auto;
    target.dispose();geo.dispose();copy.dispose();material.dispose();
  }
}
// For overlapping textured cards a UV bake would paint many different branches on
// the same texels. Evaluate the source light response for each authored vertex,
// keeping the actual full-resolution RGBA atlas and its UVs on the native mesh.
export function bakeCutoutLighting(original,obj,writer,entry) {
  const {renderer,scene,camera}=writer.options.context||{},T=writer.T,g=obj?.geometry;
  if(!renderer?.isWebGLRenderer || !scene || !camera || !obj?.isMesh || obj.isInstancedMesh || obj.isSkinnedMesh ||
     Array.isArray(obj.material) || !original.isMeshStandardMaterial || !original.map || !original.alphaTest ||
     original.transparent || original.flatShading || original.normalMap || original.alphaMap || original.emissiveMap ||
     original.metalness>0 || !g?.attributes?.normal || !g.attributes.uv || g.attributes.position.count<3)return false;
  const count=g.attributes.position.count,side=Math.ceil(Math.sqrt(count));
  if(side>renderer.capabilities.maxTextureSize)return false;
  const geo=new T.BufferGeometry(),coords=new Float32Array(count*2);
  for(const [key,a] of Object.entries(g.attributes))geo.setAttribute(key,a);
  for(let i=0;i<count;i++){
    coords[i*2]=(i%side+.5)*2/side-1;
    coords[i*2+1]=(Math.floor(i/side)+.5)*2/side-1;
  }
  geo.setAttribute('threeUnityProbe',new T.BufferAttribute(coords,2));
  const material=original.clone(),world=lightingWorld(T,scene,obj,entry);
  material.blending=T.NoBlending;material.depthWrite=false;material.depthTest=false;
  material.toneMapped=false;
  let nativeAtmosphere=false,failed=false;
  material.onBeforeCompile=(shader,...args)=>{
    original.onBeforeCompile.call(original,shader,...args);
    nativeAtmosphere=removeSampledAtmosphere(shader,original,writer);
    // The original UV/alpha stays in the PNG. A white input measures the
    // multiplier for that albedo, including original vertex tint and lighting.
    if(!shader.fragmentShader.includes('#include <map_fragment>'))throw Error('自定义着色器未使用标准颜色贴图入口');
    shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>','').replace('#include <alphatest_fragment>','');
    if(!nativeAtmosphere)shader.fragmentShader=shader.fragmentShader.replace('#include <fog_fragment>','');
    shader.vertexShader='attribute vec2 threeUnityProbe;\n'+shader.vertexShader.replace(/\bvoid\s+main\s*\(\s*(?:void)?\s*\)/,'void threeUnityVertex()')+
      '\nvoid main(){threeUnityVertex();gl_Position=vec4(threeUnityProbe,0.,1.);gl_PointSize=1.;}';
  };
  material.customProgramCacheKey=()=>original.uuid+'-cutout-light';
  const points=new T.Points(geo,material);points.frustumCulled=false;points.matrixAutoUpdate=false;
  points.matrix.copy(obj.matrixWorld);points.layers.enableAll();points.receiveShadow=separateShadow(obj,original,world,entry);world.add(points);
  const target=new T.WebGLRenderTarget(side,side,{type:T.FloatType,depthBuffer:false,stencilBuffer:false});
  const prev=renderer.getRenderTarget(),face=renderer.getActiveCubeFace?.()||0,level=renderer.getActiveMipmapLevel?.()||0;
  const clear=renderer.getClearColor(new T.Color()),alpha=renderer.getClearAlpha(),scissor=renderer.getScissorTest(),onError=renderer.debug?.onShaderError;
  const restoreShadows=useSourceShadows(renderer);
  try{
    if(renderer.debug)renderer.debug.onShaderError=()=>{failed=true;};
    renderer.setRenderTarget(target);renderer.setScissorTest(false);renderer.setClearColor(0,0);renderer.clear();renderer.render(world,camera);
    if(failed)return false;
    const pixels=new Float32Array(side*side*4),colors=new Float32Array(count*3);
    renderer.readRenderTargetPixels(target,0,0,side,side,pixels);
    for(let i=0;i<count;i++){
      if(!(pixels[i*4+3]>.99))return false;
      for(let c=0;c<3;c++){const v=pixels[i*4+c];if(!Number.isFinite(v))return false;colors[i*3+c]=v;}
    }
    let baked=writer.bakedVertexColors.get(original);
    if(!baked)writer.bakedVertexColors.set(original,baked=new WeakMap());baked.set(g,colors);
    entry.color=[1,1,1];entry.vertexColors=true;entry.emissive=[0,0,0];entry.nativeSurface.role='unlit';
    entry.nativeSurface.sourceCutoutLight=true;entry.nativeSurface.applyAtmosphere=nativeAtmosphere;
    return true;
  }catch{return false;}
  finally{
    restoreShadows();if(renderer.debug)renderer.debug.onShaderError=onError;
    renderer.setRenderTarget(prev,face,level);renderer.setScissorTest(scissor);renderer.setClearColor(clear,alpha);
    for(const key of Object.keys(g.attributes))geo.deleteAttribute(key);
    geo.dispose();material.dispose();target.dispose();
  }
}
// Overlapping source UVs cannot store independent lighting for the front and
// back of a prop. Give visible rigid meshes a separate per-face baking chart.
// Source UVs remain on the temporary geometry for its original GLSL program.
function eligibleChart(obj,original,writer){
  const g=obj.geometry;
  return obj.isMesh && !obj.isInstancedMesh && !obj.isSkinnedMesh && !obj.morphTargetInfluences?.length &&
    !g.morphAttributes.position && !writer.options.context?.workerRecords?.size && original?.isMeshStandardMaterial &&
    !original.transparent && !original.alphaMap && !original.alphaTest && g.attributes.position && g.attributes.normal;
}
// Reserve charts by on-screen size before traversing the scene hierarchy. A
// large nearby prop authored last must not lose its source program to distant
// background meshes that happen to precede it in the object tree.
export function planFaceCharts(scene,camera,writer){
  const T=writer.T, candidates=[],selected=new WeakMap(),visited=new WeakMap();
  if(!camera)return selected;
  const view=camera.matrixWorldInverse,projection=camera.projectionMatrix;
  const frustum=new T.Frustum().setFromProjectionMatrix(new T.Matrix4().multiplyMatrices(projection,view));
  const bounds=new T.Box3(),point=new T.Vector3(),eye=camera.getWorldPosition(new T.Vector3());
  scene.traverseVisible(obj=>{
    const m=obj.material,g=obj.geometry;
    if(!g || !eligibleChart(obj,m,writer) || !obj.layers.test(camera.layers))return;
    const count=g.index?.count??g.attributes.position.count,faces=count/3;
    if(!Number.isInteger(faces)||faces<1||faces>18000)return;
    if(!g.boundingSphere)g.computeBoundingSphere();
    const sphere=g.boundingSphere.clone().applyMatrix4(obj.matrixWorld);
    if(sphere.center.distanceTo(eye)>Math.max(.001,sphere.radius)*12 || !frustum.intersectsSphere(sphere))return;
    if(singleUVLayer(g) || (!m.map && projectedDomain(g,T)))return;
    if(!g.boundingBox)g.computeBoundingBox();
    bounds.copy(g.boundingBox); let left=1,right=-1,bottom=1,top=-1;
    for(let mask=0;mask<8;mask++){
      point.set(mask&1?bounds.max.x:bounds.min.x,mask&2?bounds.max.y:bounds.min.y,mask&4?bounds.max.z:bounds.min.z);
      point.applyMatrix4(obj.matrixWorld).applyMatrix4(view);
      point.z=Math.min(point.z,-camera.near);point.applyMatrix4(projection);
      left=Math.min(left,point.x);right=Math.max(right,point.x);bottom=Math.min(bottom,point.y);top=Math.max(top,point.y);
    }
    const area=Math.max(0,Math.min(1,right)-Math.max(-1,left))*Math.max(0,Math.min(1,top)-Math.max(-1,bottom));
    if(!area)return;
    const columns=Math.ceil(Math.sqrt(faces/2)),rows=Math.ceil(faces/(columns*2));
    const size=Math.min(2048,2**Math.ceil(Math.log2(Math.max(512,columns*24))));
    const distance=Math.max(1,sphere.center.distanceTo(eye)-sphere.radius);
    const score=area/(1+distance*.025);
    let seen=visited.get(m);if(!seen)visited.set(m,seen=new WeakMap());
    const prior=seen.get(g);if(prior){prior.score=Math.max(prior.score,score);return;}
    const candidate={m,g,size,columns,rows,faces,count,score};seen.set(g,candidate);candidates.push(candidate);
  });
  let remaining=24*1024*1024;
  for(const c of candidates.sort((a,b)=>b.score-a.score)){
    if(c.size*c.size>remaining)continue;
    remaining-=c.size*c.size;
    let set=selected.get(c.m);if(!set)selected.set(c.m,set=new WeakMap());set.set(c.g,c);
  }
  return selected;
}
function faceChart(obj,original,writer,camera) {
  const T=writer.T,g=obj.geometry,plan=writer.faceChartPlan?.get(original)?.get(g);
  if(!plan)return null;
  const {faces,count,columns,rows,size}=plan;
  const geometry=g.index?g.toNonIndexed():g.clone();
  geometry.setDrawRange(g.drawRange.start,g.drawRange.count);
  const data=new Float32Array(count*2),pad=1.5/size;
  for(let f=0;f<faces;f++){
    const cell=Math.floor(f/2),x=(cell%columns)/columns,y=Math.floor(cell/columns)/rows;
    const left=x+pad,right=x+1/columns-pad,low=y+pad,high=y+1/rows-pad;
    data.set(f%2 ? [right,high,left+2*pad,high,right,low+2*pad] : [left,low,right-2*pad,low,left,high-2*pad],f*6);
  }
  return {geometry,uv:new T.BufferAttribute(data,2),size};
}
export function bakeSurface(original,obj,writer,entry,allowPlanar=true) {
  const T=writer.T, renderer=writer.options.context?.renderer, camera=writer.options.context?.camera;
  const representative=writer.atlasReferences?.get(obj);
  if(!renderer?.isWebGLRenderer || !camera || !obj?.isMesh || (obj.isInstancedMesh && representative==null) || obj.isSkinnedMesh ||
     Array.isArray(obj.material) || original.isRawShaderMaterial || original.glslVersion===T.GLSL3 ||
     skySurface(original) || obj.geometry.isInstancedBufferGeometry)return false;
  // A large batch of ordinary surface variants must not use up the budget
  // for transparent overlays. Losing shader alpha turns those into solid planes.
  if(writer.bakedMaterials>=36 && !writer.faceChartPlan?.get(original)?.has(obj.geometry)){
    if(!original.isShaderMaterial||!original.transparent||original.depthWrite||
       !obj.geometry.attributes.uv||(writer.alphaBakes||0)>=32)return false;
    writer.alphaBakes=(writer.alphaBakes||0)+1;
  }
  const useAuthoredUV=singleUVLayer(obj.geometry);
  let projected=!useAuthoredUV && (original.isShaderMaterial || !entry.map) ? projectedDomain(obj.geometry,T) : null;
  const chart=!useAuthoredUV && !projected ? faceChart(obj,original,writer,camera) : null;
  if(chart)projected=chart.uv;
  if(!useAuthoredUV&&!projected)return false;
  // The authored UVs can span hundreds of repetitions of a normal map.
  // Preserve shader derivatives on large, highly tiled custom meshes.
  const tiled=[original.normalMap,original.map].filter(t=>t?.repeat&&Math.max(Math.abs(t.repeat.x),Math.abs(t.repeat.y))>=4);
  const detailed=useAuthoredUV&&original.vertexColors&&
    obj.geometry.attributes.position.count>2048&&tiled.length>0&&
    (writer.denseAtlasCount||0)<3;
  if(detailed)writer.denseAtlasCount=(writer.denseAtlasCount||0)+1;
  const size=chart ? chart.size : projected ? (obj.geometry.attributes.position.count>20000?2048:1024) : detailed?2048:512;
  const material=original.clone(),world=lightingWorld(T,writer.options.context?.scene,obj,entry);
  // Three deliberately nulls render-target texture uniforms when cloning a
  // ShaderMaterial. Keep the live inputs for authored reflections and refraction.
  if(original.isShaderMaterial)material.uniforms={...original.uniforms};
  let bakeGeometry=obj.geometry;
  if(chart){
    bakeGeometry=chart.geometry;bakeGeometry.setAttribute('threeUnityBakeUV',chart.uv);
  }else if(projected){
    bakeGeometry=new T.BufferGeometry();bakeGeometry.setIndex(obj.geometry.index);
    for(const [key,value] of Object.entries(obj.geometry.attributes))bakeGeometry.setAttribute(key,value);
    bakeGeometry.setAttribute('threeUnityBakeUV',projected);
    bakeGeometry.setDrawRange(obj.geometry.drawRange.start,obj.geometry.drawRange.count);
  }
  const mesh=representative==null ? new T.Mesh(bakeGeometry,material) : new T.InstancedMesh(bakeGeometry,material,1);
  if(representative!=null){
    const transform=new T.Matrix4();obj.getMatrixAt(representative,transform);mesh.setMatrixAt(0,transform);
    if(obj.instanceColor)mesh.setColorAt(0,new T.Color(1,1,1));
  }
  mesh.receiveShadow=separateShadow(obj,original,world,entry);
  mesh.matrixAutoUpdate=false;mesh.matrix.copy(obj.matrixWorld);
  mesh.frustumCulled=false;mesh.layers.enableAll();world.add(mesh);
  const append=(src,instruction)=>{
    const main=/\bvoid\s+main\s*\(\s*(?:void)?\s*\)/;
    if(!main.test(src))throw Error('没有着色器入口');
    return src.replace(main,'void threeUnityOriginalMain()')+'\nvoid main(){ threeUnityOriginalMain(); '+instruction+' }';
  };
  let nativeAtmosphere=false,discardsFragments=false;
  const mirror=allowPlanar && planarProbe(T,obj,camera);
  // Encode before RGBA8 quantization so shadows retain the available display levels.
  const encodeAtlas={value:true};
  material.onBeforeCompile=(shader,...args)=>{
    original.onBeforeCompile.call(original,shader,...args);
    // Keep fog dependent on the playing camera even on large static surfaces.
    // The unlit atlas stores lighting at the surface, before atmospheric scattering.
    nativeAtmosphere=removeSampledAtmosphere(shader,original,writer);
    discardsFragments=/\bdiscard\s*;/.test(shader.fragmentShader.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,''));
    instrumentPlanar(shader,mirror);
    shader.uniforms.threeUnityEncodeAtlas=encodeAtlas;
    shader.fragmentShader='uniform bool threeUnityEncodeAtlas;\n'+append(shader.fragmentShader,`
      if(threeUnityEncodeAtlas){
        vec3 c=max(gl_FragColor.rgb,vec3(0.0));
        gl_FragColor.rgb=mix(12.92*c,1.055*pow(c,vec3(1.0/2.4))-0.055,step(vec3(0.0031308),c));
      }`);
    const screenRead=/\bgl_FragCoord\b/.test(shader.fragmentShader);
    const uvName=projected?'threeUnityBakeUV':'uv';
    shader.vertexShader=(projected?'attribute vec2 threeUnityBakeUV;\n':'')+(screenRead?'varying vec4 threeUnitySourceClip;\n':'')+
      append(shader.vertexShader,(screenRead?'threeUnitySourceClip = gl_Position; ':'')+'gl_Position = vec4('+uvName+' * 2.0 - 1.0, 0.0, 1.0);');
    if(screenRead){
      const pixels=renderer.getDrawingBufferSize(new T.Vector2());
      shader.uniforms.threeUnitySourceSize={value:pixels};
      shader.fragmentShader='varying vec4 threeUnitySourceClip; uniform vec2 threeUnitySourceSize;\n'+
        shader.fragmentShader.replace(/\bgl_FragCoord\b/g,'(vec4((threeUnitySourceClip.xy / threeUnitySourceClip.w * 0.5 + 0.5) * threeUnitySourceSize, threeUnitySourceClip.z / threeUnitySourceClip.w * 0.5 + 0.5, 1.0 / threeUnitySourceClip.w))');
    }
  };
  material.customProgramCacheKey=()=>original.uuid+'-uv-bake-'+(projected?'projected':'authored')+(mirror?'-mirror':'');
  material.side=T.DoubleSide;material.depthTest=false;material.depthWrite=false;material.blending=T.NoBlending;
  const target=new T.WebGLRenderTarget(size,size,{depthBuffer:false,stencilBuffer:false});
  const previous=renderer.getRenderTarget(),face=renderer.getActiveCubeFace?.()||0,mip=renderer.getActiveMipmapLevel?.()||0;
  const oldClear=renderer.getClearColor(new T.Color()),oldAlpha=renderer.getClearAlpha(),oldAuto=renderer.autoClear;
  const oldScissor=renderer.getScissorTest(), oldError=renderer.debug?.onShaderError;
  let failed=false;
  const restoreShadows=useSourceShadows(renderer);
  try{
    if(renderer.debug)renderer.debug.onShaderError=()=>{failed=true;};
    renderer.autoClear=true;renderer.setRenderTarget(target);renderer.setScissorTest(false);
    renderer.setClearColor(0,0);renderer.clear();renderer.render(world,camera);
    if(failed)return mirror?bakeSurface(original,obj,writer,entry,false):false;
    const pixels=new Uint8Array(size*size*4);
    renderer.readRenderTargetPixels(target,0,0,size,size,pixels);
    const canvas=document.createElement('canvas');canvas.width=size;canvas.height=size;
    const ctx=canvas.getContext('2d'),out=ctx.createImageData(size,size);
    for(let y=0;y<size;y++)for(let x=0;x<size;x++){
      const i=(y*size+x)*4,j=((size-1-y)*size+x)*4;
      out.data[j]=pixels[i];out.data[j+1]=pixels[i+1];
      out.data[j+2]=pixels[i+2];out.data[j+3]=pixels[i+3];
    }
    // An entirely discarded material must not replace a previous working source
    // texture or become an invisible terrain in the generated scene.
    if(!pixels.some((v,i)=>i%4===3&&v!==0))return false;
    if(discardsFragments && !original.transparent && pixels.some((v,i)=>i%4===3 && v===0)){
      // The original shader already applied its alpha threshold. This binary mask
      // needs a coverage threshold of its own when Unity filters its mip levels.
      entry.alphaTest=.5;
      entry.nativeSurface.binaryCutout=true;
    }
    if(chart){
      // Extend edge colors into the chart gutters before bilinear sampling in Unity.
      const offsets=[-1,1,-size,size];
      for(let pass=0;pass<2;pass++){
        const src=out.data.slice();
        for(let i=0;i<size*size;i++){
          if(src[4*i+3])continue;
          for(const step of offsets){const k=i+step;if(k<0||k>=size*size||Math.abs(i%size-k%size)>1||!src[4*k+3])continue;
            out.data.set(src.subarray(4*k,4*k+4),4*i);break;}
        }
      }
    }
    ctx.putImageData(out,0,0);
    entry.map=writer.texture({image:canvas});
    if(detailed)entry.nativeSurface.atlasSampling={path:entry.map,min:1008,mag:1006,mips:true,
      wrapS:1001,wrapT:1001,anisotropy:Math.max(...tiled.map(t=>t.anisotropy||1))};
    entry.flipY=true;entry.repeat=[1,1];entry.offset=[0,0];
    entry.color=[1,1,1];entry.opacity=1;entry.vertexColors=false;entry.nativeSurface.albedo=null;
    entry.nativeSurface.role='unlit';entry.emissive=[0,0,0];
    if(nativeAtmosphere)entry.nativeSurface.applyAtmosphere=true;
    if(projected){
      let maps=writer.bakeCoordinates.get(original);
      if(!maps)writer.bakeCoordinates.set(original,maps=new WeakMap());
      maps.set(obj.geometry,projected.array);
      if(chart){
        entry.nativeSurface.faceChart=true;
        let geometries=writer.chartGeometries.get(original);
        if(!geometries)writer.chartGeometries.set(original,geometries=new WeakMap());
        geometries.set(obj.geometry,bakeGeometry);writer.faceChartPixels=(writer.faceChartPixels||0)+size*size;
      }
    }
    encodeAtlas.value=false;
    if(mirror)try{
      // Retain the confirmed projection and source geometry for a live
      // fragment program. The measured textures remain a fallback.
      if(!chart){
        mirror.initial=new Map();
        for(const [name,u] of Object.entries(original.uniforms||{})){
          const v=u?.value;
          if(Number.isFinite(v)||typeof v==='boolean')mirror.initial.set(name,v);
          else if(!v?.isTexture&&v?.clone&&v?.toArray)mirror.initial.set(name,v.clone());
        }
        mirror.worlds=new WeakMap();
        writer.options.context.scene?.traverse(o=>mirror.worlds.set(o,o.matrixWorld.clone()));
        (writer.liveMirrors??=new WeakMap()).set(obj,mirror);
      }
      entry.nativeSurface.planar=measurePlanar(writer,mirror,size,size,material,()=>{
        renderer.clear();renderer.render(world,camera);
        const data=new Uint8Array(size*size*4);
        renderer.readRenderTargetPixels(target,0,0,size,size,data);return data;
      },linearSRGB);
    }catch(e){writer.warn('平面反射采样失败，将保留原始烘焙材质：'+e.message);}
    try { entry.nativeSurface.viewDetail=bakeViewDetail(writer,original,mesh,obj.geometry,world,camera,linearSRGB,
      shader=>{if(nativeAtmosphere)removeSampledAtmosphere(shader,original,writer);},entry.nativeSurface.planar?mirror:null); }
    catch(e) { writer.warn('该材质仅保留基础烘焙贴图，视角细节采集失败：'+e.message); }
    writer.warn('部分自定义材质保留了原着色器在 UV 空间生成的可编辑贴图。成功编译的原生着色器会接管实时效果，仅使用烘焙贴图的物体仍保留采集时的外观。');
    return true;
  }catch{return false;}
  finally{
    restoreShadows();
    if(renderer.debug)renderer.debug.onShaderError=oldError;
    renderer.setRenderTarget(previous,face,mip);renderer.setScissorTest(oldScissor);
    renderer.setClearColor(oldClear,oldAlpha);renderer.autoClear=oldAuto;target.dispose();material.dispose();
    if(chart)bakeGeometry.dispose();
    else if(projected){
      // The original geometries can continue rendering during UI/scene probes.
      // Dispose our own UV buffer and VAO, leaving their shared GPU inputs alive.
      for(const name of Object.keys(obj.geometry.attributes))bakeGeometry.deleteAttribute(name);
      bakeGeometry.setIndex(null);bakeGeometry.dispose();
    }
    if(representative!=null)mesh.dispose();
  }
}

// Render the source's actual background on an isolated scene. The six views are
// converted to a regular, editable equirectangular texture, without foreground geometry.
export async function writeNativeSky(scene,camera,options,writer) {
  const renderer=options.context?.renderer||options.renderer, T=writer.T;
  if(!renderer?.isWebGLRenderer||!T?.WebGLRenderTarget||!T?.Scene)return;
  let mesh;scene.traverse(o=>{if(!mesh&&o.visible&&o.isMesh&&skySurface(o.material))mesh=o;});
  // A translated far-plane mesh draws its own HDR environment, including
  // in secondary cameras. A baked LDR skybox would paint over it.
  const skyId=mesh&&writer.objects.get(mesh);
  if(skyId&&writer.nodes[+skyId.slice(1)]?.program?.backdrop)return;
  if(!mesh && !scene.background?.isTexture)return;
  const drawingSize=renderer.getDrawingBufferSize(new T.Vector2());
  const faceSize=Math.min(1024,renderer.capabilities.maxTextureSize,Math.max(256,2**Math.ceil(Math.log2(Math.max(drawingSize.x,drawingSize.y)/2))));
  const width=faceSize*4,height=faceSize*2;
  const target=new T.WebGLRenderTarget(faceSize,faceSize,{type:T.UnsignedByteType,minFilter:T.LinearFilter,magFilter:T.LinearFilter});
  const previous=renderer.getRenderTarget(), cubeFace=renderer.getActiveCubeFace?.()||0, mip=renderer.getActiveMipmapLevel?.()||0;
  const sky=new T.Scene(), eye=new T.PerspectiveCamera(90,1,.05,100000), faces=[];
  const oldAuto=renderer.autoClear;
  const oldScissor=renderer.getScissorTest();
  try{
    sky.background=scene.background;
    if(mesh){const copy=mesh.clone(false);copy.position.set(0,0,0);copy.layers.enableAll();copy.frustumCulled=false;sky.add(copy);}
    renderer.autoClear=true;renderer.setRenderTarget(target);renderer.setScissorTest(false);
    for(const [x,y,z] of [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]]){
      eye.up.set(0,y?0:1,y?-y:0);eye.lookAt(x,y,z);eye.updateMatrixWorld();
      renderer.clear();renderer.render(sky,eye);
      const pixels=new Uint8Array(faceSize*faceSize*4);
      renderer.readRenderTargetPixels(target,0,0,faceSize,faceSize,pixels);
      const e=eye.matrixWorld.elements;
      faces.push({pixels,right:[e[0],e[1],e[2]],up:[e[4],e[5],e[6]]});
    }
  }catch(e){writer.warn('环境贴图无法从原始天空材质烘焙：'+e.message);return;}
  finally{renderer.setRenderTarget(previous,cubeFace,mip);renderer.autoClear=oldAuto;renderer.setScissorTest(oldScissor);target.dispose();}
  const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
  const context=canvas.getContext('2d'),output=context.createImageData(width,height);
  const encode=Array.from({length:256},(_,i)=>Math.round(255*(i<=0.8?12.92*i/255:1.055*Math.pow(i/255,1/2.4)-.055)));
  for(let row=0;row<height;row++){
    const lat=(.5-(row+.5)/height)*Math.PI, cos=Math.cos(lat),y=Math.sin(lat);
    for(let col=0;col<width;col++){
      const lon=((col+.5)/width-.5)*2*Math.PI,x=Math.cos(lon)*cos,z=Math.sin(lon)*cos;
      const a=Math.abs(x),b=Math.abs(y),c=Math.abs(z),m=Math.max(a,b,c);
      const face=faces[m===a?(x>0?0:1):m===b?(y>0?2:3):(z>0?4:5)];
      const lookup=axis=>Math.min(faceSize-1,Math.max(0,((x*axis[0]+y*axis[1]+z*axis[2])/m+1)*faceSize/2-.5));
      const u=lookup(face.right),v=lookup(face.up),u0=Math.floor(u),v0=Math.floor(v);
      const dx=u-u0,dy=v-v0,k=4*(row*width+col);
      const a0=(v0*faceSize+u0)*4,b0=a0+(u0<faceSize-1?4:0);
      const down=v0<faceSize-1?faceSize*4:0, pix=face.pixels;
      for(let n=0;n<3;n++){
        const top=pix[a0+n]*(1-dx)+pix[b0+n]*dx;
        const bottom=pix[a0+down+n]*(1-dx)+pix[b0+down+n]*dx;
        output.data[k+n]=encode[Math.round(top*(1-dy)+bottom*dy)];
      }
      output.data[k+3]=255;
    }
  }
  context.putImageData(output,0,0);
  const png=await new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error('天空贴图编码失败')),'image/png'));
  const path='textures/native-sky.png';await options.write(path,png);
  writer.nativeSky={map:path};
}
