// A small, verifiable subset of onBeforeCompile. All of the stock shader
// outside the two supported edit sites must match the active Three library.
const project=/#include\s*<project_vertex>/;
const outgoing=/\bvec3\s+outgoingLight\s*=\s*reflectedLight\s*\.\s*directDiffuse\s*\+\s*reflectedLight\s*\.\s*indirectDiffuse\s*\+\s*totalEmissiveRadiance\s*;/;
const strip=s=>s.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,' ');

function insertion(source,patched,marker,retain){
  const match=marker.exec(source);
  if(!match||!match.index||marker.test(source.slice(match.index+match[0].length)))return;
  const before=source.slice(0,match.index),after=source.slice(match.index+(retain?0:match[0].length));
  const offset=patched.indexOf(before);
  if(offset<0||!after||!patched.endsWith(after)||patched.length<offset+before.length+after.length)return;
  const head=strip(patched.slice(0,offset)),body=strip(patched.slice(offset+before.length,-after.length));
  const declarations=/\b(?:uniform|varying)\s+(?:(?:lowp|mediump|highp)\s+)?(?:float|int|bool|vec[234]|mat[34]|sampler2D)\s+[a-zA-Z_]\w*\s*;/g;
  if(head.replace(declarations,'').trim()||/#\s*(?!(?:ifdef|ifndef|if|elif|else|endif)\b)/.test(body)||
     /\b(?:gl_Position|gl_FragColor|gl_FragData|gl_FragDepth|discard|return|main|tuBlock|tuResult)\b/.test(body+head))return;
  return {head,body};
}

function oneSun(writer){
  let count=0,other=false;
  const visit=o=>{
    if(o.isDirectionalLight)count++;
    else if(o.isLight&&!o.isAmbientLight&&!o.isHemisphereLight)other=true;
  };
  const scene=writer.options?.context?.scene;
  if(scene?.traverseVisible)scene.traverseVisible(visit);
  else for(const o of writer.objects?.keys()||[])if(o.visible!==false)visit(o);
  return count===1&&!other;
}

export function lambertPatch(writer,obj){
  const m=obj?.material,g=obj?.geometry,at=g?.attributes,lib=writer.T?.ShaderLib?.lambert;
  if(!lib||!obj?.isMesh||obj.isSkinnedMesh||obj.isInstancedMesh||g?.isInstancedBufferGeometry||
     obj.morphTargetInfluences?.length||!at?.position?.count||at.uv||at.normal?.count!==at.position.count||
     at.color?.count!==at.position.count||at.color.itemSize!==3||!m?.isMeshLambertMaterial||!m.vertexColors||
     m.transparent||m.opacity<1||m.alphaTest||m.alphaHash||m.wireframe||m.depthWrite===false||
     m.depthTest===false||m.colorWrite===false||m.flatShading||m.clippingPlanes?.length||
     m.map||m.alphaMap||m.normalMap||m.bumpMap||m.aoMap||m.lightMap||m.emissiveMap||m.envMap||
     m.displacementMap||m.specularMap||m.blending===2||typeof m.onBeforeCompile!=='function'||
     !writer.bakedVertexColors?.get(m)?.has(g))return;
  try{
    if(!oneSun(writer)||m.fog&&writer.options?.context?.scene?.fog)return;
    const clone=m.clone();
    if(!clone||clone===m)return;
    clone.defines={...m.defines};
    const shader={vertexShader:lib.vertexShader,fragmentShader:lib.fragmentShader,
      uniforms:writer.T.UniformsUtils?.clone?.(lib.uniforms||{})||{},defines:{...clone.defines}};
    m.onBeforeCompile.call(clone,shader,writer.options?.context?.renderer);
    const vertex=insertion(lib.vertexShader,shader.vertexShader,project,true);
    const fragment=insertion(lib.fragmentShader,shader.fragmentShader,outgoing,false);
    if(!vertex||!fragment||!(/\bvec3\s+outgoingLight\s*=/.test(fragment.body))||
       /\breflectedLight\b(?!\s*\.\s*directDiffuse\b)|\bdirectionalLights\b(?!\s*\[\s*0\s*\]\s*\.\s*(?:color|direction)\b)/.test(fragment.body))return;
    const uniforms={};
    for(const match of (vertex.head+'\n'+fragment.head).matchAll(/\buniform\s+(?:(?:lowp|mediump|highp)\s+)?\w+\s+(\w+)\s*;/g)){
      const name=match[1],value=shader.uniforms[name]?.value;
      if(value==null||value.isRenderTargetTexture||value.isDepthTexture||/^tuLambert/.test(name))return;
      uniforms[name]={value};
    }
    uniforms.tuLambertTint={value:m.color?.toArray()||[1,1,1]};
    uniforms.tuLambertEmission={value:(m.emissive?.toArray()||[0,0,0]).map(x=>x*(m.emissiveIntensity??1))};
    const defines={...shader.defines};
    if(m.side===2)defines.DOUBLE_SIDED=1;
    defines.USE_COLOR=1;
    const varyings='varying vec3 vViewPosition; varying vec3 tuLambertNormal; varying vec3 tuLambertColor;';
    const vertexShader=`${vertex.head}
${varyings}
void main(){
  vec3 transformed=position;
  tuLambertColor=color;
  tuLambertNormal=normalize(normalMatrix*normal);
  ${vertex.body}
  vec4 mvPosition=modelViewMatrix*vec4(transformed,1.);
  vViewPosition=-mvPosition.xyz;
  gl_Position=projectionMatrix*mvPosition;
}`;
    const fragmentShader=`${fragment.head}
${varyings}
uniform vec3 tuLambertTint;
uniform vec3 tuLambertEmission;
struct TuDirectional {vec3 direction; vec3 color;};
struct TuReflection {vec3 directDiffuse;};
vec3 inverseTransformDirection(vec3 d,mat4 basis){return normalize((vec4(d,0.)*basis).xyz);}
void main(){
  vec3 normal=normalize(tuLambertNormal);
  ${m.side===2?'if(!gl_FrontFacing)normal=-normal;':m.side===1?'normal=-normal;':''}
  vec4 diffuseColor=vec4(tuLambertTint*tuLambertColor,1.);
  vec3 totalEmissiveRadiance=tuLambertEmission;
  TuDirectional directionalLights[1];
  directionalLights[0].direction=normalize(mat3(viewMatrix)*tuBlock.tuSunVector.xyz);
  directionalLights[0].color=tuBlock.tuSunColor.rgb;
  TuReflection reflectedLight;
  reflectedLight.directDiffuse=diffuseColor.rgb*directionalLights[0].color*
    max(0.,dot(normal,directionalLights[0].direction))*${obj.receiveShadow?'tuBlock.tuAttenuation':'1.'}/3.141592653589793;
  ${fragment.body}
  gl_FragColor=vec4(outgoingLight,diffuseColor.a);
  #include <colorspace_fragment>
}`;
    return {isShaderMaterial:true,vertexShader,fragmentShader,uniforms,defines,side:m.side,
      depthTest:true,depthWrite:true,transparent:false,blending:m.blending};
  }catch{return;}
}

// Match a second common use of onBeforeCompile: replace the position and
// opaque output chunks but keep Three's original Lambert shadow calculation.
// The unchanged shader suffixes delimit the edit sites, including whitespace.
function replaceChunk(source,changed,token){
  const sections=source.split(token);
  if(sections.length!==2||!sections[0]||!sections[1]||!changed.endsWith(sections[1]))return;
  const start=changed.lastIndexOf(sections[0]);
  if(start<0)return;
  const header=strip(changed.slice(0,start));
  let body=strip(changed.slice(start+sections[0].length,-sections[1].length));
  if(token==='#include <begin_vertex>')body=body.replace(token,'vec3 transformed=position;');
  if(!body.trim()||/\b(?:main|gl_Position|gl_FragDepth|gl_FragData|tuBlock|tuResult)\b|^\s*#/m.test(header+'\n'+body))return;
  return {header,body};
}

function positionChunks(base,changed){
  const begin='#include <begin_vertex>',end='#include <project_vertex>';
  const single=replaceChunk(base,changed,begin);
  if(single)return single;
  const [a,b]=base.split(begin),[mid,tail]=b?.split(end)||[];
  if(!a||!mid||!tail||!changed.endsWith(tail))return;
  const start=changed.lastIndexOf(a),cut=changed.lastIndexOf(mid,changed.length-tail.length-mid.length);
  if(start<0||cut<start+a.length)return;
  const projection=strip(changed.slice(cut+mid.length,-tail.length));
  if(!/\bgl_Position\s*=\s*projectionMatrix\s*\*/.test(projection)||
    /#|\b(?:main|gl_FragDepth|gl_FragData|tuBlock|tuResult)\b/.test(projection))return;
  const v=replaceChunk(base,changed.slice(0,cut)+b,begin);
  if(v)return {...v,projection};
}

// A custom depth patch may discard at a signed-distance boundary while the
// visible pass smooths that very same field via fwidth. Only share a prefix
// after checking both the projected vertex patch and the full field body.
export function depthBoundary(writer,obj,v,f){
  const depth=obj.customDepthMaterial,lib=writer.T?.ShaderLib?.depth;
  if(!obj.castShadow||!obj.geometry?.isInstancedBufferGeometry||!lib||
    !depth?.isMeshDepthMaterial||depth.alphaMap||depth.map||depth.alphaTest||
    depth.displacementMap||!Object.hasOwn(depth,'onBeforeCompile'))return;
  try{
    const clone=depth.clone();
    if(!clone||clone===depth)return;
    const probe={vertexShader:lib.vertexShader,fragmentShader:lib.fragmentShader,
      uniforms:writer.T.UniformsUtils?.clone?.(lib.uniforms||{})||{},defines:{...depth.defines}};
    depth.onBeforeCompile.call(clone,probe,writer.options.context.renderer);
    const projected=positionChunks(lib.vertexShader,probe.vertexShader);
    const norm=s=>strip(s||'').replace(/\s+/g,' ').trim();
    if(!projected||!norm(v.body).startsWith(norm(projected.body))||
        norm(projected.projection)!==norm(v.projection))return;
    const start=lib.fragmentShader.indexOf('void main() {');
    if(start<0)return;
    const suffix=lib.fragmentShader.slice(start+'void main() {'.length);
    if(!suffix||!probe.fragmentShader.endsWith(suffix))return;
    const body=norm(probe.fragmentShader.slice(0,-suffix.length).split('void main() {')[1]);
    const match=/\bif\s*\(\s*([a-zA-Z_]\w*)\s*([<>])\s*(-?(?:\d+(?:\.\d*)?|\.\d+))\s*\)\s*discard\s*;$/.exec(body);
    if(!match||!Number.isFinite(+match[3])||Math.abs(+match[3])>1e9)return;
    const prefix=body.slice(0,match.index).trimEnd(),visible=norm(f.body);
    if(!prefix||!visible.startsWith(prefix)||/[#]|\bdiscard\b/.test(prefix))return;
    if(!new RegExp('^\\s*float\\s+\\w+\\s*=\\s*fwidth\\s*\\(\\s*'+match[1]+'\\s*\\)').test(visible.slice(prefix.length)))return;
    return match[1]+match[2]+match[3];
  }catch{return;}
}

export function chunkLightingPatch(writer,obj){
  const m=obj?.material,g=obj?.geometry,lib=writer.T?.ShaderLib?.lambert;
  if(!lib||!m?.isMeshLambertMaterial||typeof m.onBeforeCompile!=='function'||!obj.isMesh||
      obj.isSkinnedMesh||obj.morphTargetInfluences?.length||!g?.attributes?.position?.count||
      m.transparent||m.vertexColors||m.map||m.alphaMap||m.normalMap||m.bumpMap||m.aoMap||m.lightMap||
      m.emissiveMap||m.envMap||m.displacementMap||m.specularMap||m.alphaTest||m.alphaHash||m.wireframe||
      m.opacity!==1||m.depthTest===false||m.depthWrite===false||m.colorWrite===false||m.clippingPlanes?.length||
      m.flatShading||obj.instanceColor||obj.morphTexture||m.fog&&writer.options.context.scene?.fog)return;
  const clone=m.clone();
  if(!clone||clone===m)return;
  const shader={vertexShader:lib.vertexShader,fragmentShader:lib.fragmentShader,
    uniforms:writer.T.UniformsUtils?.clone?.(lib.uniforms||{})||{},defines:{...m.defines}};
  m.onBeforeCompile.call(clone,shader,writer.options.context.renderer);
  const v=positionChunks(lib.vertexShader,shader.vertexShader);
  if(!v||!/\bvec3\s+transformed\s*=/.test(v.body)||!oneSun(writer))return;
  // A light-facing normal requests an occlusion factor independent of the
  // geometry normal. A conventional surface must supply its own normals.
  const align=/(#include\s*<normal_fragment_maps>)\s*normal\s*=\s*directionalLights\s*\[\s*0\s*\]\s*\.\s*direction\s*;/;
  const facing=align.test(shader.fragmentShader);
  const f=replaceChunk(lib.fragmentShader,shader.fragmentShader.replace(align,'$1'),'#include <opaque_fragment>');
  if(!f||!/\bgl_FragColor\s*=/.test(f.body)||!facing&&!g.attributes.normal||
     /\b(?:reflectedLight|directionalLights|normal|material|totalEmissiveRadiance)\b/.test(f.body))return;
  if(obj.isInstancedMesh&&obj.count*g.attributes.position.count>1000000)return;
  const defines={...shader.defines};
  if(obj.isInstancedMesh)defines.USE_INSTANCING=1;
  const sun='tuBlock.tuSunColor.rgb',shade=obj.receiveShadow?'tuBlock.tuAttenuation':'1.';
  const light=facing?'1.':'max(0.,dot(normalize(tuSurfaceNormal),normalize(mat3(viewMatrix)*tuBlock.tuSunVector.xyz)))';
  const vertexShader=v.header+'\nvarying vec3 tuSurfaceNormal;\nvoid main(){\n'+v.body+
    '\n tuSurfaceNormal='+(facing?'vec3(0.)':'normalMatrix*normal')+';\n'+
    (v.projection||'gl_Position=projectionMatrix*modelViewMatrix*'+(obj.isInstancedMesh?'instanceMatrix*':'')+'vec4(transformed,1.);')+'\n}';
  const fragmentShader=f.header+'\nvarying vec3 tuSurfaceNormal;\nuniform vec3 tuPatchTint; uniform vec3 tuPatchEmission;\n'+
    'void main(){ vec4 diffuseColor=vec4(tuPatchTint,1.); vec3 outgoingLight=tuPatchTint*'+sun+'*'+light+'*'+shade+
    '/3.141592653589793+tuPatchEmission;\n'+f.body+(m.alphaToCoverage?'\nif(gl_FragColor.a<0.5)discard;':'')+'\n#include <colorspace_fragment>\n}';
  const uniforms={...shader.uniforms,tuPatchTint:{value:m.color.toArray()},
    tuPatchEmission:{value:m.emissive.toArray().map(v=>v*m.emissiveIntensity)}};
  return {isShaderMaterial:true,vertexShader,fragmentShader,defines,uniforms,side:m.side,depthBoundary:depthBoundary(writer,obj,v,f),
    depthTest:true,depthWrite:true,transparent:false,blending:m.blending};
}

// Draw only pure per-instance streams procedurally. Mixed per-vertex channels
// and small meshes stay on the established editable expansion path.
export function proceduralLayout(streams,count,vertices){
  if(!(Number.isSafeInteger(count)&&count>=1024&&count<=2000000&&vertices*count>=200000)||
      !streams.length||streams.length>7)return;
  if(!streams.every((s,i)=>s.channel===i+1&&s.meshPerAttribute===1&&
     Number.isInteger(s.itemSize)&&s.itemSize>=1&&s.itemSize<=4&&s.values?.count===s.itemSize*count))return;
  const sizes=streams.map(s=>s.itemSize);
  if(sizes.reduce((a,b)=>a+b)*count>32*1024*1024)return;
  return sizes.join('');
}

// A retained include followed by an insertion is safe to split only when
// every untouched part of the library shader can be verified byte for byte.
function insertions(base,changed,site){
  const common='#include <common>',token='#include <'+site+'>';
  const split=base.split(common);
  if(split.length!==2)return;
  const prefix=split[0]+common,rest=split[1].split(token);
  if(rest.length!==2||!rest[0]||!rest[1]||!changed.startsWith(prefix)||!changed.endsWith(rest[1]))return;
  const middle=rest[0]+token,at=changed.indexOf(middle,prefix.length);
  if(at<0||at+middle.length>changed.length-rest[1].length)return;
  const head=strip(changed.slice(prefix.length,at)),body=strip(changed.slice(at+middle.length,-rest[1].length));
  if(!body.trim()||/#|\b(?:main|discard|return\s*;|gl_Position|gl_FragColor|gl_FragDepth|tuBlock|tuResult)\b/.test(head+'\n'+body))return;
  return {head,body};
}

// Translate the original per-fragment albedo computation for opaque rough
// dielectrics. A tiled map plus procedural variation cannot be resolved by a
// single atlas covering the entire mesh. The primary light and shadow are live;
// secondary light parameters are sampled when exporting the scene.
export function standardMapPatch(writer,obj){
  const m=obj.material,g=obj.geometry,at=g?.attributes,T=writer.T,lib=T?.ShaderLib?.standard;
  const ctx=writer.options?.context,scene=ctx?.scene,map=m?.map;
  if(!lib||!scene?.traverseVisible||!obj.isMesh||obj.isInstancedMesh||obj.isSkinnedMesh||
      g?.isInstancedBufferGeometry||obj.morphTargetInfluences?.length||!at?.position?.count||
      map&&at.uv?.count!==at.position.count||at.normal?.count!==at.position.count||
      m?.vertexColors&&(at.color?.count!==at.position.count||at.color.itemSize!==3)||
      !m?.isMeshStandardMaterial||m.isMeshPhysicalMaterial||map&&(!map.isTexture||map.isRenderTargetTexture||map.channel>0)||
      !Object.hasOwn(m,'onBeforeCompile')||m.transparent||m.opacity!==1||m.alphaTest||m.alphaHash||m.side!==0||
      m.depthWrite===false||m.depthTest===false||m.colorWrite===false||m.wireframe||
      m.clippingPlanes?.length||m.normalMap||m.bumpMap||m.metalnessMap||m.roughnessMap||m.alphaMap||
      m.emissiveMap||m.aoMap||m.lightMap||m.displacementMap||m.envMap||scene.environment||
      m.metalness!==0||!(m.roughness>=.6&&m.roughness<=1))return;
  const shader={vertexShader:lib.vertexShader,fragmentShader:lib.fragmentShader,
    uniforms:T.UniformsUtils?.clone?.(lib.uniforms||{})||{},defines:{...m.defines}};
  const clone=m.clone();if(!clone||clone===m)return;
  m.onBeforeCompile.call(clone,shader,ctx.renderer);
  const v=insertions(lib.vertexShader,shader.vertexShader,'begin_vertex');
  // Color patches have already received the vertex tint. They may derive
  // albedo from positions or arbitrary varyings without a texture or UV set.
  const colorStage=insertions(lib.fragmentShader,shader.fragmentShader,'color_fragment');
  const f=colorStage||map&&insertions(lib.fragmentShader,shader.fragmentShader,'map_fragment');
  if(!map&&(!colorStage||/\b(?:uv\d*|vMapUv|vUv)\b/.test([v?.head,v?.body,f.head,f.body].join('\n'))))return;
  if(!v||!f||!f.body.includes('diffuseColor')||/\b(?:transformed|objectNormal)\s*[.+*/-]*=/.test(v.body))return;
  const lights=[];
  scene.traverseVisible(l=>{if(l.isLight&&l.intensity>0)lights.push(l);});
  const suns=lights.filter(l=>l.isDirectionalLight);
  if(!suns.length||suns.filter(l=>l.castShadow).length>1||lights.length>40||
     lights.some(l=>!l.isDirectionalLight&&!l.isHemisphereLight&&!l.isAmbientLight&&!l.isPointLight))return;
  const key=suns.find(l=>l.castShadow)||suns.sort((a,b)=>b.intensity-a.intensity)[0];
  if(map?.matrixAutoUpdate)map.updateMatrix?.();
  const matrix=map?.matrix?.toArray?.();
  if(map&&(matrix?.length!==9||!matrix.every(Number.isFinite)))return;
  const uniforms={...shader.uniforms,...(map?{tuAlbedo:{value:map},tuMapMatrix:{value:matrix}}:{}),
    tuTint:{value:m.color.toArray()},tuGlow:{value:m.emissive.toArray().map(x=>x*m.emissiveIntensity)},
    tuRough:{value:m.roughness}};
  let fill='vec3 tuFill=vec3(0.);\n';
  function position(o){return o.matrixWorld.elements.slice(12,15);}
  function param(key,value){uniforms[key]={value};return 'uniform vec'+value.length+' '+key+';\n';}
  let lightHead='',index=0;
  for(const l of lights){
    if(l===key)continue;
    const i=++index,tint='tuLight'+i,axis='tuDirection'+i;
    lightHead+=param(tint,l.color.toArray().map(x=>x*l.intensity/Math.PI));
    if(l.isAmbientLight){fill+='tuFill+='+tint+';\n';continue;}
    const vector=position(l);
    if(l.isDirectionalLight){
      const target=position(l.target);
      for(let j=0;j<3;j++)vector[j]-=target[j];
    }
    lightHead+=param(axis,vector);
    if(l.isHemisphereLight){
      const ground='tuGround'+i;
      lightHead+=param(ground,l.groundColor.toArray().map(x=>x*l.intensity/Math.PI));
      fill+='tuFill+=mix('+ground+','+tint+',dot(tuN,normalize('+axis+'))*.5+.5);\n';
    }else if(l.isDirectionalLight){
      fill+='tuFill+='+tint+'*max(0.,dot(tuN,normalize('+axis+')));\n';
    }else{
      if(!Number.isFinite(l.decay)||!Number.isFinite(l.distance))return;
      const fade=l.distance>0?'*pow(clamp(1.-pow(d/float('+l.distance+'),4.),0.,1.),2.)':'';
      fill+='{vec3 ray='+axis+'-tuP;float d=max(length(ray),.001);tuFill+='+tint+
        '*max(0.,dot(tuN,ray/d))/max(.01,pow(d,float('+l.decay+')))'+fade+';}\n';
    }
  }
  // Keep active fog chunks, including authored distance/height functions.
  // A missing dependency causes GLSL compilation to fall back to the bake.
  let vh='',vb='',fh='',fb='';
  const defines={...shader.defines};
  if(scene.fog&&m.fog!==false){
    const chunks=T.ShaderChunk;
    if(!chunks?.fog_pars_vertex||!chunks.fog_vertex||!chunks.fog_pars_fragment||!chunks.fog_fragment)return;
    vh=chunks.fog_pars_vertex;vb=chunks.fog_vertex;fh=chunks.fog_pars_fragment;fb=chunks.fog_fragment;
    if(/\b(?:tuBlock|tuResult|main|discard|gl_FragDepth)\b|#\s*include/.test([vh,vb,fh,fb].join('\n')))return;
    defines.USE_FOG=1;
    if(scene.fog.isFogExp2)defines.FOG_EXP2=1;
    const linked=ctx.renderer?.properties?.get?.(m)?.uniforms||ctx.compiledUniforms?.get(m);
    Object.assign(uniforms,T.UniformsLib?.fog,linked,{fogColor:{value:scene.fog.color},
      fogNear:{value:scene.fog.near??0},fogFar:{value:scene.fog.far??1},fogDensity:{value:scene.fog.density??0}});
  }
  // FrontSide flat shading is defined by the triangle, even if vertex
  // normals disagree with its winding. A derivative cross product can flip
  // sign across render targets. Orient it to the eye, then use that same
  // normal for every direct and indirect light.
  const flat=!!m.flatShading;
  const eyeRay=ctx.camera?.isOrthographicCamera?'vec3(viewMatrix[0].z,viewMatrix[1].z,viewMatrix[2].z)':'normalize(cameraPosition-tuP)';
  const shared='varying vec2 vMapUv; varying vec3 tuNormalWorld; varying vec3 tuP; varying vec3 tuPaint;'+(flat?'':' varying vec3 tuLighting;');
  const vertexShader=`${v.head}
${shared}
${flat?'':lightHead}
${map?'uniform mat3 tuMapMatrix;':''}
${vh}
void main(){
  vec3 transformed=position;
  ${v.body}
  vMapUv=${map?'(tuMapMatrix*vec3(uv,1.)).xy':'vec2(0.)'};
  tuPaint=${m.vertexColors?'color':'vec3(1.)'};
  tuP=(modelMatrix*vec4(transformed,1.)).xyz;
  vec3 tuN=normalize(transpose(inverse(mat3(modelMatrix)))*normal);
  tuNormalWorld=tuN;
  ${flat?'':fill+'tuLighting=tuFill;'}
  vec4 mvPosition=modelViewMatrix*vec4(transformed,1.);
  gl_Position=projectionMatrix*mvPosition;
  ${vb}
}`;
  const fragmentShader=`${f.head}
${shared}
${flat?lightHead:''}
${fh}
${map?'uniform sampler2D tuAlbedo;':''}
uniform vec3 tuTint,tuGlow;
uniform float tuRough;
void main(){
  vec4 diffuseColor=vec4(tuTint,1.)${map?'*texture2D(tuAlbedo,vMapUv)':''};
  ${colorStage?'diffuseColor.rgb*=tuPaint;':''}
  ${f.body}
  ${colorStage?'':'diffuseColor.rgb*=tuPaint;'}
  vec3 n=normalize(tuNormalWorld),l=normalize(tuBlock.tuSunVector.xyz),v=${eyeRay};
  ${flat?'vec3 face=cross(dFdx(tuP),dFdy(tuP)); if(dot(face,face)>1.e-18)n=normalize(face)*(dot(face,v)<0.?-1.:1.);\nvec3 tuN=n;\n'+fill+'vec3 tuLighting=tuFill;':''}
  vec3 h=normalize(v+l);
  float nl=max(0.,dot(n,l)),nv=max(0.,dot(n,v)),nh=max(0.,dot(n,h)),vh=max(0.,dot(v,h));
  float a2=pow(tuRough,4.);
  float den=nh*nh*(a2-1.)+1.;
  float visc=.5/max(.00001,nl*sqrt(nv*nv*(1.-a2)+a2)+nv*sqrt(nl*nl*(1.-a2)+a2));
  float spec=(.04+.96*pow(1.-min(vh,1.),5.))*visc*a2/(den*den);
  vec3 direct=tuBlock.tuSunColor.rgb*nl*${obj.receiveShadow?'tuBlock.tuAttenuation':'1.'}/3.14159265359;
  gl_FragColor=vec4(diffuseColor.rgb*(tuLighting+direct)+direct*spec+tuGlow,1.);
  ${fb}
  #include <colorspace_fragment>
}`;
  return {isShaderMaterial:true,vertexShader,fragmentShader,uniforms,defines,side:0,
    depthTest:true,depthWrite:true,transparent:false,blending:m.blending};
}
