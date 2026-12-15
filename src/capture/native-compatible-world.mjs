import {nativeWater,expandLodGrid,waterBathymetry} from './native-water.mjs';
import {terrainSurface} from './native-terrain.mjs';
import {detailLayer,applyDetail,detailNormal} from './native-compatible-detail.mjs';
import {prepareLayers} from './native-compatible-layers.mjs';
import {prepareCompatibleTextures,surfacePalette,layerSelector,separateLayerTint} from './native-compatible-colors.mjs';

function compatible(m){
  return !!(m?.isMaterial&&typeof m.surface==='string'&&typeof m.vertex==='string'&&
    typeof m.lit==='boolean'&&['front','double','back'].includes(m.side)&&!m.isShaderMaterial);
}
function vector(x){
  const v=x?.value??x;
  const xyz=[v?.x??v?.r??v?.[0],v?.y??v?.g??v?.[1],v?.z??v?.b??v?.[2]];
  return xyz.every(Number.isFinite)?xyz:undefined;
}
function scalar(x){return x?.value??x;}
function breeze(app){
  const clouds=app?.clouds??app?.sky?.clouds??app?.atmosphere?.clouds;
  const w=scalar(app?.windDir??app?.weather?.windDir??clouds?.settingsBlock?.fields?.wind);
  const d=[w?.x??w?.[0],w?.y??w?.[1]];
  if(d.every(Number.isFinite)&&Math.abs(Math.hypot(...d)-1)<.02)return d;
}

// Estimate the first diffuse bounce over the source height field at capture.
// Integrate projected solid angle for a downward-facing Lambertian receiver.
// The ground colour supplied by the planetary sky already contributes, so
// only add the excess reflected irradiance of the resolved local geometry.
export function groundRadiance(patch,eye,sun,ground){
  if(!patch||!eye||!sun||!ground||!ground.every(v=>v>=0&&v<=1))return;
  const {position:p,normal:n,color:c,index,scale}=patch;
  if(!p||!n||!c||p.length!==n.length||n.length!==c.length||
     !index||index.length%3||index.length>6000000||!(scale>0))return;
  const rgb=[0,0,0],l=Math.hypot(...sun);
  if(!(l>0&&sun[1]>0))return;
  const dx=sun[0]/l,dy=sun[1]/l,dz=sun[2]/l;
  let total=0;
  for(let i=0;i<index.length;i+=3){
    const a=index[i]*3,b=index[i+1]*3,d=index[i+2]*3;
    const x=(p[a]+p[b]+p[d])/3-eye[0],z=(p[a+2]+p[b+2]+p[d+2])/3-eye[2];
    const h=eye[1]-(p[a+1]+p[b+1]+p[d+1])/3;
    if(h<=0)continue;
    const r2=x*x+z*z+h*h;
    const projected=Math.abs((p[b]-p[a])*(p[d+2]-p[a+2])-(p[d]-p[a])*(p[b+2]-p[a+2]))*.5;
    const weight=projected*h*h/(Math.PI*r2*r2);
    const light=Math.max(0,n[a]*dx+n[a+1]*dy+n[a+2]*dz);
    for(let j=0;j<3;j++)
      rgb[j]+=weight*Math.min(1,(c[a+j]+c[b+j]+c[d+j])/(3*scale))*light;
    total+=weight;
  }
  // Gaps, geometry above the eye or overlapping tiles can invalidate the
  // quadrature; reject those cases rather than amplifying a tiny sample.
  if(!(total>.5&&total<1.5)||!rgb.every(Number.isFinite))return;
  const extra=rgb.map((v,i)=>Math.max(0,v/total-ground[i]*dy));
  if(extra.some(v=>v>0))return extra;
}
function unambiguousSurface(m){
  if(!m.surface||m.surface.length>65536)return {};
  const src=m.surface.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,' ');
  if(/[{}#]|\b(?:if|loop|return|discard)\b/.test(src))return {};
  const updates=new Map(),out={};
  for(const stmt of src.split(';')){
    const setter=stmt.trim().match(/^(?:\(\*\s*\w+\s*\)|\w+)\s*\.\s*(albedo|roughness|metalness|emissive|alpha)\b\s*(.*)$/s);
    if(!setter)continue;
    const [,field,operation]=setter;
    updates.set(field,updates.has(field)?null:operation.match(/^=\s*(.+)$/s)?.[1]?.trim());
  }
  for(const [field,expression] of updates){
    if(!expression)continue;
    const uniform=expression.match(/^mat\s*\.\s*(\w+)$/)?.[1];
    const value=uniform&&Object.hasOwn(m.uniforms??{},uniform)?scalar(m.uniforms[uniform]):undefined;
    if(field==='albedo'||field==='emissive'){
      const parts=expression.match(/^vec3(?:f|\s*<\s*f32\s*>)\s*\(([^()]+)\)$/)?.[1];
      const values=parts?.split(',').map(v=>parseNumber(v.trim()));
      const c=values?.length===1?Array(3).fill(values[0]):values?.length===3?values:vector(value);
      if(c?.every(n=>Number.isFinite(n)&&n>=0))out[field==='albedo'?'color':field]=c;
    }else{
      const n=value??parseNumber(expression);
      if(Number.isFinite(n)&&n>=0&&n<=1)out[field==='alpha'?'opacity':field]=n;
    }
  }
  return out;
}
function parseNumber(s){
  if(/^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?f?$/.test(s))return Number(s.replace(/f$/,''));
}
function cascades(app,writer){
  const setup=app?.shadows??app?.csm;
  if(!setup||setup.enabled===false||writer.options?.context?.renderer?.shadowMap?.enabled===false)return false;
  if(!Array.isArray(setup.splits)&&!ArrayBuffer.isView(setup.splits))return false;
  if(!(setup.splits.length>=2&&setup.splits.length<=16))return false;
  let previous=0;
  for(const split of setup.splits){
    if(!Number.isFinite(split)||split<=previous)return false;
    previous=split;
  }
  return writer.nodes.some(n=>n.geometry&&n.visible!==false&&n.castShadow)&&
    writer.nodes.some(n=>n.geometry&&n.visible!==false&&n.receiveShadow);
}
// Convert the additional air path near the horizon to relative attenuation.
// Treat explicitly authored light colour/intensity as already exposed.
function daylight(T,sky,dir,physical,hdr,stats,diffuse){
  const y=dir[1]/Math.hypot(...dir);
  const elevation=Math.asin(Math.max(-1,Math.min(1,y)))*180/Math.PI;
  const sun=new T.DirectionalLight();
  const source=vector(sky.sunColor??sky.sunIlluminance);
  const peak=source?Math.max(0,...source):1;
  let rgb=source?source.map(n=>Math.max(0,n)/(peak||1)):[1,1,1];
  const intensity=scalar(sky.sunIntensity);
  const transmittance=vector(sky.sunTransmittance);
  const irradiance=diffuse??vector(sky.skyIrradiance);
  const measured=physical&&!sky.sunColor&&peak>0&&source&&
    transmittance?.every(x=>x>=0&&x<=1)&&irradiance?.every(x=>x>=0);
  const exposureScale=measured&&hdr?peak/Math.PI:1;
  if(measured){
    rgb=rgb.map((c,i)=>c*transmittance[i]);
    stats.measuredLights=true;
  }else if(physical&&!sky.sunColor&&y>0){
    // Kasten-Young relative optical mass and visible-band optical depths.
    const path=Math.max(0,1/(y+.50572*(elevation+6.07995)**-1.6364)-1);
    const rayleigh=scalar(sky.rayleighScale),mie=scalar(sky.mieScale);
    rgb=rgb.map((n,i)=>n*Math.exp(-path*(rayleigh*[.046,.108,.265][i]+mie*.005)));
  }
  sun.color.setRGB(...rgb);
  sun.intensity=Number.isFinite(intensity)?Math.max(0,intensity):Math.PI*exposureScale*Math.min(1,Math.max(0,y)*3);
  sun.position.set(...dir).normalize().multiplyScalar(100);
  const ambientIntensity=scalar(sky.ambientIntensity);
  const daylight=Math.min(1,Math.max(0,(elevation+6)/12))*Math.sqrt(Math.max(0,y)+.1)/Math.sqrt(1.1);
  const ambient=Number.isFinite(ambientIntensity)?Math.max(0,ambientIntensity):Math.PI*.32*(physical&&peak>0?daylight:physical?0:1);
  const fill=vector(sky.ambientColor);
  let bounce;
  if(!fill&&physical&&T.HemisphereLight){
    bounce=new T.HemisphereLight(0xffffff,0xffffff,ambient);
    const floor=vector(sky.groundAlbedo);
    if(measured&&!Number.isFinite(ambientIntensity)){
      // Sky irradiance readback stores E / pi. Apply the same exposure as
      // direct illumination, including one diffuse bounce off the ground.
      const top=irradiance.map(c=>c*exposureScale*Math.PI/peak);
      const bottom=top.map((c,i)=>(c+rgb[i]*sun.intensity*Math.max(0,y)/Math.PI)*Math.min(1,Math.max(0,floor?.[i]??0)));
      const max=Math.max(...top,...bottom);
      bounce.intensity=Math.PI*max;
      bounce.color.setRGB(...top.map(c=>c/(max||1)));
      bounce.groundColor.setRGB(...bottom.map(c=>c/(max||1)));
    }else{
      const amount=Math.min(1,scalar(sky.rayleighScale));
      bounce.color.setRGB(1-.22*amount,1,1+.50*amount);
      if(floor)bounce.groundColor.setRGB(...floor.map(c=>Math.min(1,Math.max(c,0))));
    }
  }else{
    bounce=new T.AmbientLight(0xffffff,ambient);
    if(fill)bounce.color.setRGB(...fill);
  }
  return [sun,bounce];
}
// Adapt the public material data of compatible scene graphs without mutating
// live objects or executing shader code as JavaScript.
export function compatibleWorld(T,app,writer){
  let patch,patchCount=0;
  const split=new WeakMap();
  const mats=new WeakMap(),colored=new WeakMap(),grids=new WeakMap(),textures=new WeakMap();
  const shores=new WeakSet(),coastMaterials=new WeakMap(),details=new WeakMap(),detailMaterials=new WeakMap();
  const stats={materials:0,water:0,terrain:0,terrainColors:0,surfaceValues:0,gpuTextures:0,
    palettes:0,shorelines:0,layerTints:0,terrainDetails:0,sun:false,shadows:false,measuredLights:false};
  async function prepare(scene){
    try{
      const device=app?.gpu?.device??app?.renderer?.device;
      await prepareCompatibleTextures(T,scene,device,compatible,textures,stats,writer);
      await prepareLayers(T,scene,device,compatible,split,stats,writer);
    }catch(e){writer.warn?.('兼容场景二维贴图采集失败，保留基础材质。'+e.message);}
  }
  const field=[app?.terrainData,app?.terrain,app?.heightField].find(x=>typeof x?.heightAt==='function');
  function tintStream(m){
    if(!compatible(m))return;
    // A direct vertex -> varying -> surface albedo assignment can identify
    // a colour even if neither the attribute nor the varying has a known name.
    if(m.vertex.length+m.surface.length<65536){
      const clean=s=>s.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,' ');
      const src=clean(m.surface),vert=clean(m.vertex);
      if(!/[{}#]/.test(src+vert)&&!/\b(?:if|discard|return)\b/.test(src+vert)){
        const outputs=Array.from(src.matchAll(/\.\s*albedo\s*([+\-*/]?=)\s*([^;]*);/g));
        if(outputs.length===1&&outputs[0][1]==='='){
          const id=outputs[0][2].trim().match(/^\w+\s*\.\s*\w+\s*\.\s*(\w+)(?:\.rgb)?$/)?.[1];
          if(id){
            const assignments=Array.from(vert.matchAll(new RegExp('\\.\\s*'+id+'\\s*([+\\-*/]?=)\\s*([^;]*);','g')));
            const attr=assignments.length===1&&assignments[0][1]==='='&&
              assignments[0][2].trim().match(/^\w+\s*\.\s*(\w+)(?:\.rgb)?$/)?.[1];
            if(attr&&Object.hasOwn(m.attributes??{},attr))return attr;
          }
        }
      }
    }
    const names=Object.keys(m.attributes||{}).filter(k=>
      /^(?:a_?)?(?:tint|albedo|base_?color|diffuse_?color|vertex_?color)$/i.test(k)&&
      new RegExp('\\.\\s*'+k+'\\b').test(m.vertex));
    if(names.length===1)return names[0];
  }
  function vertexColor(obj,at){
    const key=tintStream(obj.material);
    const color=key&&at[key];
    if(color&&[3,4].includes(color.itemSize)&&!color.isInstancedBufferAttribute&&color.count===at.position.count){
      const map=textures.get(obj.material)?.map;
      const selector=map&&layerSelector(obj.material,key);
      const corrected=selector&&separateLayerTint(T,selector,at,color,map);
      if(corrected){stats.layerTints++;return corrected;}
      return color;
    }
  }
  function material(m,obj){
    if(!compatible(m))return m;
    const expanded=obj?.material===m&&obj.geometry?.isInstancedBufferGeometry?geometry(obj):undefined;
    const terrainColor=expanded&&expanded!==obj.geometry&&!!expanded.attributes.color;
    const coast=expanded&&shores.has(expanded);
    const detail=expanded&&details.get(expanded);
    const cache=coast?coastMaterials:detail?detailMaterials:terrainColor?colored:mats;
    if(cache.has(m))return cache.get(m);
    const out=m.lit?new T.MeshStandardMaterial():new T.MeshBasicMaterial();
    cache.set(m,out);stats.materials++;
    const constants=unambiguousSurface(m);
    if(Object.keys(constants).length)stats.surfaceValues++;
    for(const key of ['name','visible','opacity','roughness','metalness','alphaTest','depthTest','depthWrite','colorWrite','vertexColors','transparent'])
      if((constants[key]??m[key])!=null&&key in out)out[key]=constants[key]??m[key];
    for(const key of ['color','emissive']){
      const c=vector(constants[key]??m[key]);
      if(c)out[key]?.setRGB(...c);
    }
    if(terrainColor||tintStream(m))out.vertexColors=true;
    out.side={front:0,back:1,double:2}[m.side];
    if(m.blending==='additive')out.blending=2;
    const maps=Object.entries(m.bindings||{}).filter(([k])=>/^(?:albedo|baseColor|diffuse|color)(?:Map|Texture)?$|^map$/i.test(k));
    const img=maps.length===1&&maps[0][1]?.texture;
    if(img?.isTexture&&!img.isRenderTargetTexture&&img.image?.width&&img.image?.height&&img.repeat?.toArray&&img.offset?.toArray)out.map=img;
    if(textures.has(m))Object.assign(out,textures.get(m));
    if(detail){
      const {bands,...maps}=detail;
      Object.assign(out,maps);
      if(bands)out.userData.velaDetailBands=bands;
    }
    const water=nativeWater(m);
    if(water)out.userData.velaWater=water.shore&&!coast?{...water,shore:undefined}:water;
    if(!water&&!out.map&&!out.vertexColors&&m.lit&&!m.transparent&&!constants.color&&
      vector(m.color)?.every(channel=>channel===1)){
      const palette=surfacePalette(m);
      if(palette){out.color.setRGB(...palette);stats.palettes++;}
    }
    return out;
  }
  function geometry(obj){
    if(split.has(obj))return split.get(obj).geometry;
    const g=obj.geometry,m=obj.material;
    if(!g?.isInstancedBufferGeometry||!compatible(m)||obj.isSkinnedMesh||obj.isInstancedMesh)return g;
    if(grids.has(obj))return grids.get(obj);
    const water=nativeWater(m);
    const relief=!water&&field&&/\w*height\w*\s*\(/i.test(m.vertex)&&/\bworldPos\b|\bposition\s*\.\s*y\b/i.test(m.vertex);
    let next;
    if(water||relief)try{
      next=expandLodGrid(g,T,relief?field.heightAt.bind(field):null);
      if(next&&water?.shore)try{
        if(waterBathymetry(next,obj,water,field,T)){shores.add(next);stats.shorelines++;}
      }catch{writer.warn('水深采样不可用，保留深水波浪。');}
      if(next&&relief)try{
        const terrainLayer=detailLayer(m,breeze(app));
        if(terrainSurface(field,m,next,T,terrainLayer)){
          stats.terrainColors++;
          if(!textures.get(m)?.map&&!m.map&&!Object.keys(m.bindings??{}).some(k=>/^(?:map|albedo|baseColor|diffuse|color)(?:Map|Texture)?$/i.test(k))){
            const layer=terrainLayer;
            if(layer?.ripple&&(m.transparent||m.alphaTest||m.opacity!=null&&m.opacity!==1))layer.ripple.envelope=undefined;
            const map=applyDetail(T,next,layer);
            if(map){
              const detail={map},normalMap=detailNormal(T,layer,map);
              const phase=layer.ripple?.envelope,finish=layer.elevation?.finish;
              if(phase||finish){
                detail.bands={phase,finish,cycles:phase?[layer.ripple.x,layer.ripple.z]:undefined};
                if(phase)stats.filteredHarmonics=(stats.filteredHarmonics||0)+1;
                if(finish)stats.heightFinishes=(stats.heightFinishes||0)+1;
              }
              if(normalMap){detail.normalMap=normalMap;stats.terrainNormals=(stats.terrainNormals||0)+1;}
              if(layer.secondary)stats.terrainModulation=(stats.terrainModulation||0)+1;
              if(layer.macroResolved)stats.terrainMacro=(stats.terrainMacro||0)+1;
              if(layer.fine)stats.fineLayers=(stats.fineLayers||0)+1;
              if(layer.elevation)stats.elevationTints=(stats.elevationTints||0)+1;
              if(layer.ripple)stats.directionalDetails=(stats.directionalDetails||0)+1;
              details.set(next,detail);stats.terrainDetails++;
            }
            if(obj.visible!==false){
              patchCount++;
              const matrix=obj.matrixWorld?.elements;
              if(matrix?.length===16&&matrix.every((v,i)=>Math.abs(v-(i%5?0:1))<1e-6)){
                const a=next.attributes,r=layer?.ripple;
                patch={position:a.position.array,normal:a.normal.array,color:a.color.array,index:next.index?.array,
                  scale:map?layer.peak*(layer.secondary?.max??1)*(layer.fine?.peak??1)*(r?1+(1-r.bias)*r.gain:1):1};
              }
            }
          }
        }
      }catch(e){writer.warn('未能读取高度场的地表权重，保留基础材质。'+e.message);}
      if(next)stats[water?'water':'terrain']++;
      else writer.warn('未验证实例网格的分块结构，保留源基础网格。');
    }catch(e){writer.warn('无法展开高度网格，保留源基础网格。'+e.message);}
    grids.set(obj,next||g);
    return next||g;
  }
  function finish(camera){
    if(!stats.materials)return;
    const sources=[app?.atmosphere,app?.sky,app?.environment,app];
    const sky=sources.find(s=>vector(s?.sunDir??s?.sunDirection));
    const sun=vector(sky?.sunDir??sky?.sunDirection);
    if(sun&&Math.hypot(...sun)>.0001&&!writer.nodes.some(n=>n.kind==='light')){
      const r=scalar(sky.rayleighScale),mie=scalar(sky.mieScale);
      const physical=Number.isFinite(r)&&r>=0&&Number.isFinite(mie)&&mie>=0;
      if(physical)writer.physicalSky={enabled:true,thickness:Math.min(5,Math.sqrt(r)),ground:vector(sky.groundAlbedo)};
      const [direct,ambient]=daylight(T,sky,sun,physical,writer.compatHDR===true,stats,writer.skyDiffuse);
      if(stats.measuredLights&&writer.compatHDR&&writer.skyDiffuse&&patchCount===1&&
         !sky.ambientColor&&!Number.isFinite(scalar(sky.ambientIntensity))&&direct.intensity>0){
        const eye=camera?.matrixWorld?.elements?.slice(12,15)??camera?.position;
        const excess=groundRadiance(patch,vector(eye),sun,vector(sky.groundAlbedo));
        const rgb=vector(direct.color);
        if(excess&&rgb){
          const ground=excess.map((v,i)=>v*direct.intensity*rgb[i]/Math.PI);
          writer.groundBounce={sky:[0,0,0],equator:ground.map(v=>v*.5),ground};
          stats.groundBounce=ground;
        }
      }
      if(direct.intensity>0&&cascades(app,writer)){
        // Let Unity use its camera-relative shadow atlas. A synthesized
        // Three light has a default single projection unrelated to the
        // source cascades and must not schedule a second shadow-map pass.
        direct.shadow=null;
        direct.castShadow=true;
        stats.shadows=true;
      }
      for(const light of [direct,ambient]){
        light.updateMatrixWorld();writer.record(light,null,camera);
      }
      stats.sun=true;
    }
    writer.warn('兼容场景图已映射基础材质 '+stats.materials+'，展开水面 '+stats.water+'，高度场 '+stats.terrain+
      '，其中恢复地表颜色 '+stats.terrainColors+'，读取 GPU 贴图 '+stats.gpuTextures+'，近似色板 '+stats.palettes+
      '。自定义 GPU 着色、光照强度、风浪和缺失的纹理为近似表现，未复刻原渲染管线。');
    if(stats.arrayLayers)writer.warn('已将着色器纹理数组拆成 '+stats.arrayLayers+' 个独立贴图材质。无法确认的分支保留基础色，程序纹理和动态叠加为近似效果。');
    return stats;
  }
  // Multi-pass GPU renderers often draw a dedicated transparent layer.
  // Only promote a currently selected, validated water patch into the main view.
  function waterPass(obj){
    return compatible(obj.material)&&nativeWater(obj.material)&&obj.visible!==false&&
      obj.material.visible!==false&&obj.geometry?.instanceCount>0&&geometry(obj)!==obj.geometry;
  }
  return {prepare,material,geometry,finish,stats,waterPass,vertexColor,layers:obj=>split.get(obj)?.materials};
}
