import {canMorph} from './native-skins.mjs';
// Runtime snapshot of a fully constructed Three.js scene. All numeric buffers retain
// the source coordinate system and linear colour space. The Unity reader owns the
// handedness, winding and colour-space conversions.
const eightMiB = 8 * 1024 * 1024;
const finite = (v, fallback = 0) => Number.isFinite(v) ? v : fallback;
const rgb = (c, fallback = [1, 1, 1]) => c && c.isColor ? [c.r, c.g, c.b] : fallback;
const names = (collection, id) => id + collection.length;

// Verify the active PCF comparison path, including every sample index.
// Older packed-depth and fixed-kernel shader chunks retain their old filter.
export function shadowDiskSamples(T,map){
  if(!map?.enabled||map.type==null||map.type!==T.PCFShadowMap)return 0;
  const code=T.ShaderChunk?.shadowmap_pars_fragment;
  if(typeof code!=='string'||code.length>262144)return 0;
  const body=code.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,' ')
    .match(/\bfloat\s+getShadow\s*\(\s*sampler2DShadow\b[\s\S]*?\n\s*#(?:elif|else|endif)/)?.[0];
  if(!body||!/\binterleavedGradientNoise\s*\(\s*gl_FragCoord\.xy/.test(body))return 0;
  const taps=[...body.matchAll(/\bvogelDiskSample\s*\(\s*(\d+)\s*,\s*(\d+)\s*,/g)];
  return taps.length>=3&&taps.length<=12&&taps.every((m,i)=>+m[1]===i&&+m[2]===taps.length)?taps.length:0;
}


class BinaryWriter {
  constructor(options) {
    this.options = options; this.size = 0; this.sent = 0; this.parts = []; this.blobs = [];
  }
  array(data) {
    const descriptor = { offset: this.size, count: data.length };
    this.size += data.byteLength;
    this.parts.push(data);
    return descriptor;
  }
  async flush(final = false) {
    if (!this.parts.length || (!final && this.size - this.sent < eightMiB)) return;
    const page = new Blob(this.parts);
    this.parts.length = 0;
    if (this.options.writeChunk) {
      for (let offset = 0; offset < page.size; offset += eightMiB)
        await this.options.writeChunk('geometry.bin', page.slice(offset, offset + eightMiB), this.sent + offset);
    } else this.blobs.push(page);
    this.sent += page.size;
  }
  async finish() {
    await this.flush(true);
    if (!this.options.writeChunk || !this.size) await this.options.write('geometry.bin', new Blob(this.blobs));
    this.blobs.length = 0;
  }
}

function floats(at, size, limit = at.count) {
  const n = Math.min(limit, at.count);
  if (!at.isInterleavedBufferAttribute && !at.normalized && !at.isFloat16BufferAttribute &&
      at.array instanceof Float32Array && at.itemSize === size) return at.array.subarray(0, n * size);
  const a = new Float32Array(n * size);
  for (let i = 0; i < n; i++) {
    const j = i * size;
    a[j] = at.getX(i);
    if (size > 1) a[j + 1] = at.getY(i);
    if (size > 2) a[j + 2] = at.getZ(i);
    if (size > 3) a[j + 3] = at.getW(i);
  }
  return a;
}

function indices(g, lo, hi) {
  const length = hi - lo;
  if (g.index && !g.index.isInterleavedBufferAttribute && g.index.array instanceof Uint32Array)
    return g.index.array.subarray(lo, hi);
  const a = new Uint32Array(length);
  for (let j = 0; j < length; j++) a[j] = g.index ? g.index.getX(lo + j) : lo + j;
  return a;
}

class SceneWriter {
  constructor(three, options) {
    this.T = three; this.options = options; this.bin = new BinaryWriter(options);
    this.geometries = []; this.materials = []; this.nodes = []; this.textures = [];
    this.geoIds = new WeakMap(); this.matIds = new WeakMap(); this.texIds = new WeakMap();
    this.objects = new Map(); this.rigs = new WeakSet(); this.warns = new Set();
    this.actions = [];
    this.bakedMaterials=0;
    this.bakeCoordinates=new WeakMap();
    this.chartGeometries=new WeakMap();
    this.atlasReferences=new WeakMap();
    this.bakedVertexColors=new WeakMap();
    this.triangles = 0; this.instances = 0; this.drawables = 0;

  }
  warn(message) { this.warns.add(message); }
  progress(message) { return this.options.progress?.(message); }
  texture(tex) {
    if (!tex) return null;
    const img = tex.source?.data || tex.image;
    if (!img || typeof img !== 'object' || !img.width || !img.height) {
      this.warn('部分纹理未提供可读取的二维图像。'); return null;
    }
    if (this.texIds.has(img)) return this.texIds.get(img);
    const filename = 'textures/t' + this.textures.length + '.png';
    this.texIds.set(img, filename); this.textures.push({ filename, img, tex });
    return filename;
  }
  material(m,obj) {
    if (!m) return null;
    // Materials may replace their hook after a model is first observed. The
    // bridge preserves the author's toString() for Three's own program cache.
    const inherited=Object.getPrototypeOf(m)?.onBeforeCompile;
    const custom=m.isShaderMaterial || this.options.context?.customMaterials?.has(m) ||
      typeof inherited==='function' && typeof m.onBeforeCompile==='function' && m.onBeforeCompile.toString()!==inherited.toString();
    const key=custom && obj ? obj.geometry : m;
    let variants=this.matIds.get(m);
    if(!variants)this.matIds.set(m,variants=new WeakMap());
    if (variants.has(key)) return variants.get(key);
    const id = names(this.materials, 'm');
    variants.set(key, id);
    const tex = m.map?.isTexture && !m.map.isRenderTargetTexture ? m.map : null;
    // Custom uniforms have no required spelling. Only infer a surface tint
    // from an unambiguous color actually used by the fragment program.
    const uniforms=Object.entries(m.uniforms||{});
    const colors=uniforms.filter(([name,u])=>u?.value?.isColor&&/^\w+$/.test(name)&&
      new RegExp('\\b'+name+'\\b').test((m.fragmentShader||'').replace(/\buniform\s+[^;]+;/g,'')));
    const c = m.color??(colors.length===1?colors[0][1].value:null);
    const alpha=m.fragmentShader?.match(/\bgl_FragColor\s*=\s*vec4\s*\([^;]*,\s*(\w+)\s*\)\s*;/)?.[1];
    // For regular depth maps Three casts the opposite face by default.
    // Variance maps keep the visible side. Explicit shadowSide wins in both cases.
    const variance=this.options.context?.renderer?.shadowMap?.type===3;
    const shadowSide=m.shadowSide??(variance?m.side:[1,0,2][m.side??0]);
    const entry={
      id, name: m.name || m.type, type: m.type, color: rgb(c), emissive: rgb(m.emissive, [0, 0, 0]),
      emissiveIntensity: finite(m.emissiveIntensity, 1), vertexColors: !!m.vertexColors,
      roughness: finite(m.roughness, 1), metalness: finite(m.metalness), side: finite(m.side),
      shadowSide: finite(shadowSide,2),
      opacity: m.isShadowMaterial ? 0 : finite(m.uniforms?.[alpha]?.value, finite(m.opacity, 1)),
      alphaTest: finite(m.alphaTest), transparent: !!m.transparent, additive:m.blending===2, depthWrite: m.depthWrite !== false,
      noColorWrite: m.colorWrite===false,
      polygonOffset: !!m.polygonOffset, polygonOffsetFactor: finite(m.polygonOffsetFactor), polygonOffsetUnits: finite(m.polygonOffsetUnits),
      map: this.texture(tex), repeat: tex?.repeat?.toArray() || [1, 1], offset: tex?.offset?.toArray() || [0, 0],
      wrapS: tex?.wrapS ?? 1001, wrapT: tex?.wrapT ?? 1001, flipY: tex?.flipY !== false,
      ...this.options.renderExtras?.nativeMaterialExtras(m,this)
    };
    if(m.isMeshPhysicalMaterial&&m.transmission>0&&!custom)
      Object.assign(entry,{transmission:finite(m.transmission),ior:finite(m.ior,1.5),
        thickness:finite(m.thickness),attenuationColor:rgb(m.attenuationColor),
        attenuationDistance:finite(m.attenuationDistance),clearcoat:finite(m.clearcoat),
        clearcoatRoughness:finite(m.clearcoatRoughness)});
    this.materials.push(entry);
    const litBase=custom&&m.isMeshStandardMaterial&&!m.isMeshPhysicalMaterial&&
      !m.map&&!m.normalMap&&!m.alphaMap&&!m.emissiveMap&&!m.transparent&&!m.alphaTest&&
      !m.vertexColors&&m.color&&m.emissive&&obj?.geometry&&!obj.geometry.attributes.uv&&!obj.isInstancedMesh
      ? {...entry,nativeSurface:{...entry.nativeSurface}}:null;
    if(custom && (this.options.renderExtras?.bakeSurface?.(m,obj,this,entry) || this.options.renderExtras?.bakeInstanceVertices?.(m,obj,this,entry) || this.options.renderExtras?.bakeCutoutLighting?.(m,obj,this,entry))) {entry.bakedSurface=true;this.bakedMaterials++;}
    else if(custom && !obj?.geometry?.isInstancedBufferGeometry)this.warn('部分自定义着色器使用可读取的颜色、纹理和几何近似显示；顶点着色器的变形与逐帧效果可能不同。');
    if(litBase&&entry.bakedSurface&&!entry.nativeSurface?.planar&&!entry.nativeSurface?.binaryCutout)
      (this.relightable??=new Map()).set(id,litBase);
    if(this.atmosphere && !entry.bakedSurface && entry.nativeSurface?.role!=='sky'){
      const fn=this.atmosphere.functionName;
      const calls=(m.fragmentShader||'').replace(new RegExp('\\bvec3\\s+'+fn+'\\s*\\(','g'),'');
      entry.nativeSurface.applyAtmosphere = m.isShaderMaterial
        ? new RegExp('\\b'+fn+'\\s*\\(').test(calls) || (!!m.fog && calls.includes('#include <fog_fragment>'))
        : !!m.fog;
    }
    return id;
  }
  geometry(obj, full=false) {
    const sourceGeometry=this.compat?.geometry(obj)??obj.geometry;
    const g=this.chartGeometries.get(obj.material)?.get(sourceGeometry) || sourceGeometry;
    const at = g?.attributes;
    if (!at?.position?.count) return null;
    const topology = obj.isPoints ? 'points' : (obj.isLineSegments || obj.isLineLoop) ? 'lines' : obj.isLine ? 'lineStrip' : 'triangles';
    const groupMaterials=this.compat?.layers?.(obj)??obj.material;
    const multi = Array.isArray(groupMaterials);
    const keepRig = this.rigs.has(obj);
    const shape=canMorph(obj);
    const deformed = (!!obj.isSkinnedMesh && !keepRig) || (!shape && obj.morphTargetInfluences?.some(x => x !== 0));
    const key = deformed || keepRig || shape ? obj : g;
    const bakedUV=this.bakeCoordinates.get(obj.material)?.get(sourceGeometry);
    const bakedColor=this.bakedVertexColors.get(obj.material)?.get(g);
    const extraColor=this.compat?.vertexColor(obj,at);
    const vertexColor=extraColor||at.color;
    const shadowColor=this.bakedShadowColors?.get(obj.material)?.get(g);
    const n = at.position.count, max = g.index ? g.index.count : n;
    const start = full?0:Math.max(0,Math.min(max,Math.floor(finite(g.drawRange?.start))));
    const end = full?max:Math.min(max,start+Math.floor(finite(g.drawRange?.count,max)));
    const width=topology==='triangles'?3:topology==='lines'&&!obj.isLineLoop?2:1;
    // Each draw call starts its own primitive, even if the previous group
    // ends on an incomplete triangle. Gaps and overlaps are legal draw inputs.
    const ranges=multi?g.groups:[{start:0,count:max,materialIndex:0}];
    const groups=[];
    for(const r of ranges){
      const materialIndex=r.materialIndex??0;
      if(multi&&(!groupMaterials[materialIndex]||groupMaterials[materialIndex].visible===false))continue;
      const left=Math.max(start,r.start),right=Math.min(end,r.start+r.count);
      const count=Math.floor((right-left)/width)*width;
      if(count>0&&(!obj.isLine||count>1))groups.push({start:left,count,materialIndex});
    }
    if(!groups.length)return null;
    const variant = (obj.isLineLoop ? 'loop' : topology) + (extraColor?'/customColor/'+obj.material.id:'') + (multi ? '/multi'+JSON.stringify(groups) : '/single/'+start+'/'+end) + (bakedUV || bakedColor?'/baked/'+obj.material.uuid:'');
    const cached = this.geoIds.get(key) || new Map();
    if (cached.has(variant)) return cached.get(variant);
    let pos, normal;
    if (deformed && typeof obj.getVertexPosition === 'function') {
      const pt = new this.T.Vector3(); pos = new Float32Array(n * 3);
      obj.skeleton?.update();
      for (let i = 0; i < n; i++) { obj.getVertexPosition(i, pt); pt.toArray(pos, i * 3); }
      this.warn('蒙皮和变形目标已固定为采集时的姿势。');
    } else {
      pos = floats(at.position, 3);
      if (at.normal?.count === n) normal = floats(at.normal, 3);
    }
    let index;
    if(multi){
      index=new Uint32Array(groups.reduce((sum,r)=>sum+r.count,0));
      let dest=0;
      for(const r of groups){
        index.set(indices(g,r.start,r.start+r.count),dest);
        r.start=dest;dest+=r.count;
      }
    }else{
      index=indices(g,start,start+groups[0].count);
      groups[0].start=0;
    }
    if (obj.isLineLoop) {
      const pairs = new Uint32Array(groups.reduce((sum,g)=>sum+g.count*2,0));
      let at = 0;
      for (const group of groups) {
        const from=group.start, count=group.count;
        group.start=at; group.count=count*2;
        for (let i=0;i<count;i++) {
          pairs[at++]=index[from+i];
          pairs[at++]=index[from+(i+1)%count];
        }
      }
      index = pairs;
    }
    const entry = { id: names(this.geometries, 'g'), name: g.name || obj.name || g.type,
      topology, position: this.bin.array(pos), normal: normal ? this.bin.array(normal) : null,
      color: bakedColor ? this.bin.array(bakedColor) : vertexColor?.count === n ? this.bin.array(floats(vertexColor,vertexColor.itemSize===4?4:3)) : null,
      uv: bakedUV ? this.bin.array(bakedUV) : at.uv?.count === n ? this.bin.array(floats(at.uv, 2)) : null,
      uv1: !bakedUV && at.uv1?.count === n && at.uv1.itemSize >= 2 ? this.bin.array(floats(at.uv1, 2)) : null,
      index: this.bin.array(index), groups };
    if(shadowColor)entry.shadowColor=this.bin.array(shadowColor);
    if (g.isInstancedBufferGeometry) {
      const attrs = Object.entries(at).filter(([,a])=>a.isInstancedBufferAttribute || a.data?.isInstancedInterleavedBuffer);
      if (attrs.length || Number.isFinite(g.instanceCount)) {
        // GLSL 3 may compute every transform from gl_InstanceID alone.
        const capacity = Math.min(...attrs.map(([,a])=>a.count * (a.meshPerAttribute || a.data?.meshPerAttribute || 1)));
        entry.customInstances = Math.max(0,Math.floor(Math.min(capacity, finite(g.instanceCount, capacity))));
        entry.instanceAttributes = attrs.filter(([,a])=>a.itemSize >= 1 && a.itemSize <= 4).map(([name,a])=>{
          const repeat = a.meshPerAttribute || a.data?.meshPerAttribute || 1;
          return {name,itemSize:a.itemSize,meshPerAttribute:repeat,values:this.bin.array(floats(a,a.itemSize,Math.ceil(entry.customInstances/repeat)))};
        });
      }
    }
    this.geometries.push(entry);
    this.workerMeshes?.observe(obj,entry.id);
    cached.set(variant, entry); this.geoIds.set(key, cached);
    return entry;
  }
  record(obj, parent, camera) {
    const id = names(this.nodes, 'n');
    this.objects.set(obj, id);
    const result = {
      id, name: obj.name || obj.type, parent, kind: 'group', visible: obj.visible !== false,
      matrix: obj.matrix.toArray(), geometry: null, materials: [], renderOrder: finite(obj.renderOrder),
      castShadow: !!obj.castShadow, receiveShadow: !!obj.receiveShadow, layers:obj.layers?.mask, instanced:!!obj.isInstancedMesh
    };
    const actions = obj.__threeUnityNativeActions;
    if (Array.isArray(actions) && actions.length) {
      const initial = this.options.authoredValues?.get(obj);
      const rotation = obj.rotation.clone();
      if (initial) {
        const position = obj.position.clone(), scale = obj.scale.clone();
        for (const [key,value] of initial) {
          if (key === 'visible') { result.visible = !!value; continue; }
          const [property,axis] = key.split('.');
          ({position,rotation,scale})[property][axis] = value;
        }
        if (initial.size > (initial.has('visible') ? 1 : 0)) {
          const q = obj.quaternion.clone().setFromEuler(rotation);
          result.matrix = obj.matrix.clone().compose(position,q,scale).toArray();
        }
      }
      for (const action of actions) this.actions.push({...action,node:id,
        rotation:[rotation.x,rotation.y,rotation.z],order:rotation.order});
    }
    this.nodes.push(result);
    if (obj.isCamera) {
      if(obj === camera && Number.isInteger(this.options.context?.cameraLayers))
        result.layers=this.options.context.cameraLayers;
      const zoom = Math.max(.00001,finite(obj.zoom,1));
      result.kind = 'camera'; result.camera = { active: obj === camera, fov: finite(obj.getEffectiveFOV?.(),finite(obj.fov,60)), near: obj.near, far: obj.far,
        orthographic: !!obj.isOrthographicCamera, top: finite(obj.top)/zoom, bottom: finite(obj.bottom)/zoom };
    }
    if (obj.isLight) {
      result.kind = 'light';
      result.light = { type: obj.type, color: rgb(obj.color), intensity: finite(obj.intensity, 1), groundColor: rgb(obj.groundColor, [0, 0, 0]),
        distance: finite(obj.distance), angle: finite(obj.angle), decay:finite(obj.decay,2),penumbra:finite(obj.penumbra),
        target: obj.target ? obj.target.getWorldPosition(new this.T.Vector3()).toArray() : null };
      const sh=obj.shadow, sm=this.options.context?.renderer?.shadowMap;
      if(sh?.camera&&obj.castShadow){
        result.light.shadow={enabled:sm?.enabled!==false,soft:sm?.type!==this.T.BasicShadowMap,
          diskSamples:shadowDiskSamples(this.T,sm),
          manualUpdates:sh.autoUpdate===false||sm?.autoUpdate===false,
          manualRenderer:sm?.autoUpdate===false,
          width:sh.mapSize.x,height:sh.mapSize.y,bias:finite(sh.bias),normalBias:finite(sh.normalBias),radius:finite(sh.radius,1),
          intensity:finite(sh.intensity,1),near:sh.camera.near,far:sh.camera.far,
          projection:sh.camera.projectionMatrix.toArray()};
        this.options.renderExtras?.syncHiddenShadow?.(obj,result.light.shadow);
      }
    }
    if (obj.isMesh || obj.isLine || obj.isPoints || obj.isSprite) {
      const batches=!this.atlasReferences.has(obj) && this.options.renderExtras?.atlasBatches?.(obj,this);
      if(batches){
        for(const batch of batches)this.record(batch,id,camera);
        return result;
      }
      const mats = this.compat?.layers?.(obj)??(Array.isArray(obj.material) ? obj.material : [obj.material]);
      const ids = obj.geometry?.attributes?.position?.count ? mats.map(m=>this.material(this.compat?.material(m,obj)??m,obj)) : [];
      // Script-driven trails may start with an empty draw range. Preserve the
      // backing buffer so later attribute writes can reveal those primitives.
      const dormant=globalThis.__tuHasRulePanel && (obj.isLine||obj.isPoints) &&
        obj.geometry?.drawRange?.count < (obj.isLine?2:1);
      const item = this.geometry(obj,!!dormant);
      if(this.compat?.waterPass(obj))result.layers=(result.layers||0)|(camera?.layers?.mask||1);
      if (item) {
        if(obj.material?.visible===false)result.materialHidden=true;
        result.kind = 'mesh'; result.geometry = item.id; result.materials = ids;
        if(result.materials.length===1 && result.materials[0])
          this.workerMeshes?.fitCoverage(obj,item.id,this.materials[Number(result.materials[0].slice(1))],this);
        if (obj.isSprite) result.billboard = {rotation:finite(obj.material?.rotation),center:obj.center?.toArray() || [.5,.5]};

        const count = obj.isInstancedMesh ? Math.max(0, Math.min(obj.count, obj.instanceMatrix.count)) : 1;
        if (obj.isInstancedMesh) {
          // The source can rewrite this buffer on the next animation frame.
          result.instances = this.bin.array(obj.instanceMatrix.array.slice(0, count * 16));
          result.instances.count = count;
          if (obj.instanceColor) result.instanceColors = this.bin.array(floats(obj.instanceColor, 3, count));
          this.instances += count;
        }
        if (item.topology === 'triangles') this.triangles += Math.floor(item.index.count / 3) * count;
        this.drawables++;
      }
    }
    return result;
  }
  async hierarchy(scene, camera, ctx) {
    scene.updateMatrixWorld(true); camera?.updateWorldMatrix(true, false);
    this.faceChartPlan=this.options.renderExtras?.planFaceCharts?.(scene,camera,this);
    const initialMatrices=new WeakMap();
    scene.traverse(o=>initialMatrices.set(o,o.matrix.toArray()));
    const externalCameraMatrix=camera && !initialMatrices.has(camera) ? camera.matrixWorld.toArray() : null;
    // Keep the first rendered pose separate from the static action defaults.
    // A constructor-time assignment can precede the application's initial view.
    this.cameraStartMatrix=externalCameraMatrix||initialMatrices.get(camera);
    const needed = new WeakSet();
    const stack = [[scene, null, false]];
    const mark = o => { for (let p = o; p && !needed.has(p); p = p.parent) needed.add(p); };
    // Instance batches can use the world matrices of otherwise empty pivots.
    let usesInstanceParents=false;
    scene.traverse(o=>{if(o.isInstancedMesh&&o.instanceMatrix?.version>0)usesInstanceParents=true;});
    let extraParents=0;
    scene.traverse(o => {
      if(usesInstanceParents&&(o.isGroup||o.type==='Object3D')&&extraParents++<2048)mark(o);
      if (!o.isSkinnedMesh || !o.geometry?.attributes?.skinIndex || !o.geometry.attributes.skinWeight ||
          !o.skeleton?.bones?.length || o.skeleton.bones.length !== o.skeleton.boneInverses.length) return;
      if (!canMorph(o) && o.morphTargetInfluences?.some(x => x !== 0)) return;
      if (!o.skeleton.bones.every(b => { let p=b; while(p && p!==scene)p=p.parent; return p===scene; })) return;
      this.rigs.add(o);
      o.skeleton.bones.forEach(mark);
    });
    scene.traverse(o => {
      if (o.isMesh || o.isPoints || o.isLine || o.isCamera || o.isLight || o.isSprite || o.isBone ||
          o.name || o.animations?.length || o.__threeUnityNativeActions?.length) mark(o);
    });
    let visited = 0;
    while (stack.length) {
      const [obj, pid] = stack.pop();
      if (!needed.has(obj)) continue;
      const row = this.record(obj, pid, camera);
      if(!obj.__threeUnityNativeActions?.length)row.matrix=initialMatrices.get(obj) || row.matrix;
      for (let i = obj.children.length - 1; i >= 0; i--) stack.push([obj.children[i], row.id]);
      await this.bin.flush();
      if (++visited % 1000 === 0) await this.progress('正在采集场景，已处理 ' + visited + ' 个节点');
    }
    if (camera && !this.objects.has(camera)) {
      const row = this.record(camera, null, camera);
      if(externalCameraMatrix && !camera.__threeUnityNativeActions?.length)row.matrix=externalCameraMatrix;
      else if(camera.parent)row.matrix=camera.parent.matrixWorld.clone().multiply(camera.matrix.clone().fromArray(row.matrix)).toArray();
    }
  }
  async writeTextures(start=0) {
    const failures = new Set();
    for (let i = start; i < this.textures.length; i++) {
      const { img, tex, filename } = this.textures[i];
      let blob;
      try { blob = await texturePng(img, tex); }
      catch (e) { this.warn('纹理 ' + filename + ' 无法读取：' + e.message); failures.add(filename); continue; }
      await this.options.write(filename, blob);
      if ((i + 1) % 16 === 0) await this.progress('正在写入贴图 ' + (i + 1) + ' / ' + this.textures.length);
    }
    if (failures.size) for (const m of this.materials) if (failures.has(m.map)) m.map = null;
    return this.textures.length - failures.size;
  }
  // Different scene instances may decode the same map again. Reuse encoded
  // images by content, never by URL. Sampler and UV data stay on the material.
  async reuseDecodedImages(maps){
    if(!globalThis.crypto?.subtle)return;
    const sizes=new Map(),known=new Map();
    const key=img=>img.width+'x'+img.height;
    const hash=async(img,tex)=>{
      const blob=await texturePng(img,tex);
      return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer()))).join('.');
    };
    for(const row of this.textures){
      const size=key(row.img);
      if(!sizes.has(size))sizes.set(size,[]);
      sizes.get(size).push(row);
    }
    const seen=new Map();
    for(const tex of maps){
      const img=tex.source?.data||tex.image;
      if(!img?.width||!img.height||seen.has(img)||this.texIds.has(img))continue;
      seen.set(img,tex);
      const rows=sizes.get(key(img));
      if(!rows?.length)continue;
      try{
        for(const r of rows)known.set(await hash(r.img,r.tex),r.filename);
        rows.length=0;
      }catch{rows.length=0;}
    }
    for(const [img,tex] of seen){
      if(!sizes.has(key(img)))continue;
      try{
        const filename=known.get(await hash(img,tex));
        if(filename)this.texIds.set(img,filename);
      }catch{}
    }
  }
}

async function texturePng(img, tex) {
  let surface = img;
  if (typeof img.toBlob !== 'function' && typeof img.convertToBlob !== 'function') {
    const canvas = document.createElement('canvas'); canvas.width = img.width; canvas.height = img.height;
    const g = canvas.getContext('2d');
    if (img.data && ArrayBuffer.isView(img.data)) {
      const channels = img.data.length / (img.width * img.height);
      if (![1, 2, 3, 4].includes(channels)) throw Error('未知的像素布局');
      const image = g.createImageData(img.width, img.height);
      const max = img.data instanceof Float32Array ? 1 : img.data instanceof Uint16Array ? 65535 : 255;
      for (let i = 0; i < img.width * img.height; i++) {
        const a = i * channels, b = i * 4, r = img.data[a] * 255 / max;
        image.data[b] = r; image.data[b + 1] = channels > 1 ? img.data[a + 1] * 255 / max : r;
        image.data[b + 2] = channels > 2 ? img.data[a + 2] * 255 / max : r;
        image.data[b + 3] = channels === 4 ? img.data[a + 3] * 255 / max : 255;
      }
      g.putImageData(image, 0, 0);
    } else g.drawImage(img, 0, 0);
    surface = canvas;
  }
  const blob = typeof surface.convertToBlob === 'function' ? await surface.convertToBlob({ type: 'image/png' })
    : await new Promise((resolve, reject) => surface.toBlob(x => x ? resolve(x) : reject(Error('PNG 编码失败')), 'image/png'));
  if (!blob || blob.size < 20) throw Error('PNG 编码失败');
  return blob;
}

export async function captureScene(THREE, scene, camera, options) {
  if (!scene?.isScene || !options?.write) throw Error('缺少可采集的 Three.js 场景或文件写入接口。');
  const ctx = options.context;
  const writer = new SceneWriter(THREE, options);
  const entered=ctx?.activationSteps?.length>0;
  if(entered)writer.warn('已根据可见入口提示进入交互场景。导出当前可操作状态，启动菜单、其他分支与未触发的事件需核对。');
  const {WorkerMeshCapture}=await import('./native-procedural-mesh.mjs');
  writer.workerMeshes=new WorkerMeshCapture(window.__THREE_UNITY_WORKERS__);
  if(ctx)ctx.workerRecords=window.__THREE_UNITY_WORKERS__;
  options.renderExtras = await import('./native-render.mjs');
  await writer.progress(ctx?.navigationPage?'正在提取 HTML 界面与控件':'正在采集真实 Three.js 场景');
  if(ctx?.htmlInterface)writer.warn('该入口仅生成 Unity 原生界面。未检测到 Three.js 网格，浏览器专用脚本、网络服务或未识别的事件可能需要重新实现。');
  const {measureAtmosphere}=await import('./native-atmosphere.mjs');
  measureAtmosphere(writer,scene,camera);
  const {measureComposite,measureAdditiveBloom,ambientControls}=await import('./native-composite.mjs');
  let nativeComposite;
  try{nativeComposite=measureComposite(writer);}catch(e){writer.warn('最终合成调色采样失败：'+e.message);}
  if(!ctx?.navigationPage){
    const {rememberMotionStart}=await import('./native-controller-motion.mjs');
    try{await rememberMotionStart(writer,scene,camera);}catch(e){writer.warn('无法记录运动控制器的起始状态：'+e.message);}
  }
  const {compatibleWorld}=await import('./native-compatible-world.mjs');
  writer.compat=compatibleWorld(THREE,ctx?.raw,writer);
  await writer.compat.prepare?.(scene);
  await writer.hierarchy(scene, camera, ctx);
  if(ctx?.foreground){
    const {appendNearView}=await import('./native-near-view.mjs');
    await appendNearView(writer,ctx.foreground,camera);
  }
  let gpuEnvironment;
  if(writer.compat.stats.materials&&ctx?.raw)try{
    const {captureGpuEnvironment}=await import('./native-gpu-environment.mjs');
    gpuEnvironment=await captureGpuEnvironment(ctx.raw,writer,!nativeComposite);
    if(gpuEnvironment?.grade)nativeComposite=gpuEnvironment.grade;
  }catch(e){writer.warn('兼容环境采样未完成：'+e.message);}
  const compatibleSurfaces=writer.compat.finish(camera);
  if(compatibleSurfaces&&gpuEnvironment?.stats)compatibleSurfaces.environment=gpuEnvironment.stats;
  const largeWorld=writer.bin.size>32*1024*1024||writer.objects.size>10000;
  if(ctx)ctx.singleWorldProbe=!!(entered||(largeWorld&&compatibleSurfaces));
  const {captureInstancePrograms,measureUniformRates}=await import('./native-instance-programs.mjs');
  const rates=measureUniformRates(writer);
  const {rememberControlScene}=await import('./native-control-effects.mjs');
  rememberControlScene(writer,scene,camera);
  const {findPlayback,recordPlayback}=await import('./native-timeline.mjs');
  const playback=await findPlayback(ctx);
  if ((!writer.drawables || !writer.geometries.length) && !ctx?.navigationPage&&!playback) throw Error('场景尚未产生可绘制的几何体。');
  const meta = {nativeComposite,singleSample:ctx?.singleSample===true};
  if(nativeComposite&&!camera?.isOrthographicCamera&&!nativeComposite.display){
    const ao=ambientControls(ctx.raw?.post??ctx.raw?.postProcessing)??ambientControls(ctx.composer);
    if(ao)nativeComposite.ambient=ao;
  }
  try{
    const {measureLighting}=await import('./native-lighting.mjs');
    const lighting=measureLighting(writer,scene,nativeComposite,!playback);
    if(lighting.grade)meta.nativeComposite=lighting.grade;
    if(meta.nativeComposite&&!meta.nativeComposite.bloom)try{
      meta.nativeComposite.bloom=measureAdditiveBloom(writer);
    }catch(e){writer.warn('叠加泛光测量未完成：'+e.message);}
    if(lighting.environment)meta.environment=lighting.environment;
    else if(writer.groundBounce)meta.environment=writer.groundBounce;
  }catch(e){writer.warn('环境与曝光采样未完成：'+e.message);}
  const {observeAutonomousMotion,encodeAutonomousMotion}=await import('./native-autonomous-motion.mjs');
  let observed=[];
  if(!playback)try{observed=await observeAutonomousMotion(writer);}catch(e){writer.warn('自动运动采样未完成：'+e.message);}
  if(entered&&!playback&&window.__threeUnityKeyboard)window.__threeUnityHoldInput?.();
  if(options.sourceFrame){
    const surface=ctx?.renderer?.domElement?.isConnected?ctx.renderer.domElement:ctx?.canvas;
    await options.sourceFrame('page');
    if(surface)await options.sourceFrame('scene',surface);
  }else if(nativeComposite && options.measureTone){
    const surface=ctx?.renderer?.domElement?.isConnected?ctx.renderer.domElement:ctx?.canvas;
    if(surface)await options.measureTone(surface);
  }
  const instancePrograms=playback?0:await captureInstancePrograms(writer,camera,floats,!!nativeComposite,await rates);
  if(writer.atmosphere)meta.nativeAtmosphere=writer.atmosphere.manifest;
  if (ctx?.renderer?.domElement?.isConnected || ctx?.canvas?.isConnected) {
    const pixel=document.createElement('canvas');pixel.width=pixel.height=1;
    const ink=pixel.getContext('2d');
    ink.fillStyle='#fff';ink.fillRect(0,0,1,1);
    for(const layer of [document.documentElement,document.body]){
      if(layer){ink.fillStyle=getComputedStyle(layer).backgroundColor;ink.fillRect(0,0,1,1);}
    }
    const rgba=ink.getImageData(0,0,1,1).data;
    meta.pageBackdrop={r:rgba[0]/255,g:rgba[1]/255,b:rgba[2]/255,a:1};
  }
  {
    const orbits = [];
    for (const [object,node] of writer.objects) {
      const c = options.orbitCameras?.get(object);
      if (!c) continue;
      const axis=v=>({x:v.x,y:v.y,z:-v.z}), toDegrees=v=>v*180/Math.PI;
      const keys=c.keys || {};
      orbits.push({node,target:axis(c.target),homePosition:axis(object.position),homeTarget:axis(c.target),restoreCenter:true,
        up:axis(object.up),cursor:c.cursor ? axis(c.cursor) : {x:0,y:0,z:0},
        active:c.enabled!==false,enableRotate:c.enableRotate,enableZoom:c.enableZoom,enablePan:c.enablePan,
        enableDamping:!!c.enableDamping,dampingFactor:finite(c.dampingFactor,.05),screenSpacePanning:c.screenSpacePanning!==false,
        rotateSpeed:finite(c.rotateSpeed,1),zoomSpeed:finite(c.zoomSpeed,1),panSpeed:finite(c.panSpeed,1),
        autoRotate:!!c.autoRotate,autoRotateSpeed:finite(c.autoRotateSpeed,2),zoomToCursor:!!c.zoomToCursor,
        minDistance:finite(c.minDistance),maxDistance:finite(c.maxDistance,1e20),minZoom:finite(c.minZoom),maxZoom:finite(c.maxZoom,1e20),
        minPolarAngle:toDegrees(c.minPolarAngle),maxPolarAngle:toDegrees(c.maxPolarAngle),
        limitAzimuth:Number.isFinite(c.minAzimuthAngle)&&Number.isFinite(c.maxAzimuthAngle),
        minAzimuthAngle:toDegrees(finite(c.minAzimuthAngle,-Math.PI)),maxAzimuthAngle:toDegrees(finite(c.maxAzimuthAngle,Math.PI)),
        minTargetRadius:finite(c.minTargetRadius),maxTargetRadius:finite(c.maxTargetRadius,1e20),
        orthoHalf:object.isOrthographicCamera ? (object.top-object.bottom)/2 : 0,
        mouse:[c.mouseButtons.LEFT,c.mouseButtons.MIDDLE,c.mouseButtons.RIGHT],touch:[c.touches?.ONE??0,c.touches?.TWO??2],
        keyPan:!!c._domElementKeyEvents,keyPanSpeed:finite(c.keyPanSpeed,7),
        keys:[keys.LEFT,keys.UP,keys.RIGHT,keys.BOTTOM]});
      if(object===camera&&!options.context?.activatedControl)try{
        const {measureOrbitExtras}=await import('./native-orbit-extras.mjs');
        await measureOrbitExtras(scene,object,c.domElement||options.context?.renderer?.domElement,orbits.at(-1));
      }catch(e){writer.warn('保留基础轨道控制，附加手势和快捷键探测未完成。'+e.message);}
    }
    writer.hasOrbit=orbits.length>0;
    if(writer.hasOrbit)await options.write('native-orbits.json',JSON.stringify({orbits}));
    const {writeNativeSkins} = await import('./native-skins.mjs');
    const skins = await writeNativeSkins(writer);
    const {writeNativeClips}=await import('./native-clips.mjs');
    const clips=await writeNativeClips(THREE,scene,writer);
    if(skins || clips || writer.morphs.size)meta.motionStats={skins,clips,morphMeshes:writer.morphs.size};
    options.controlKeys=new WeakMap();
    const {writeNativeInteractions} = await import('./native-interactions.mjs');
    const warnings = await writeNativeInteractions(THREE, options, writer.objects, scene, camera);
    for (const warning of warnings || []) writer.warn(warning);
    if(options.orbitCameras?.has(camera))try{
      const {captureProjectedLabels}=await import('./native-projected-labels.mjs');
      await captureProjectedLabels(options,scene,camera);
    }catch(error){writer.warn('空间标签复测未完成，保留初始布局。'+error.message);}
    meta.navigation=ctx?.singleWorldProbe?{key:ctx.worldKey,links:[],warnings:[]}:await options.discoverLinks?.(ctx,options);
    const {captureVariants}=await import('./native-variants.mjs');
    meta.variants=await captureVariants(scene,camera,writer);
    if(writer.workerMeshes.channels.length){
      const {captureWorkerInputs}=await import('./native-worker-input.mjs');
      meta.workerInputs=await captureWorkerInputs(options,writer.workerMeshes.urls());
      for(const warning of meta.workerInputs?.warnings || [])writer.warn(warning);
      meta.workerChannels=writer.workerMeshes.channels;
    }
    await options.finishInitialUI?.();
    await options.renderExtras.writeNativeSky?.(scene, camera, options, writer);
  }
  await writer.bin.flush(true);
  const textures = await writer.writeTextures();
  const appliedFog=scene.fog && writer.materials.some(m=>!m.nativeSurface?.skipFog && !m.bakedSurface);
  if(scene.fog&&!appliedFog)writer.warn('原作材质没有使用 Three.js 的标准距离雾参数。已忽略无效的雾距，自定义大气效果保留在相应的烘焙贴图中。');
  const warnings = [...writer.warns];
  const stats = { displayProbe:ctx?.displayProbe,compatibleSurfaces,entryGestures:ctx?.activationSteps?.map(s=>s.code),singleWorldProbe:ctx?.singleWorldProbe,title:document.title?.trim(), viewportWidth:innerWidth,viewportHeight:innerHeight,sourceRevision:ctx?.revision || null, activatedSourceExample:ctx?.activatedLabel || null, nodes: writer.nodes.length, geometries: writer.geometries.length, materials: writer.materials.length,
    textures, instances: writer.instances, instancePrograms, triangles: writer.triangles, warnings: warnings.length, motion: meta.motionStats, controllerMotion:meta.controllerMotion,
    shadowLights:writer.nodes.filter(n=>n.light?.shadow?.enabled).length,
    shadowSamplers:writer.nodes.reduce((count,node)=>count+(node.program?.uniforms.filter(u=>u.shadowLight).length||0),0),
    environmentSamples:meta.environment?6:0,gradeMode:meta.nativeComposite?.mode,
    spatial:meta.nativeComposite?.spatial,ambient:meta.nativeComposite?.ambient,
    bloomLevels:meta.nativeComposite?.bloom?.weights?.length||0,
    warningMessages: warnings, drawables: writer.drawables, geometryBytes: writer.bin.size,
    variantStates: meta.variants?.states?.length || 0,variantInputs:meta.variants?.states.map(state=>state.input) || [],
    bakedMaterials:writer.bakedMaterials,workerChannels:meta.workerChannels?.length||0,workerInputs:meta.workerInputs };
  const fog = appliedFog ? { type: scene.fog.isFogExp2 ? 'FogExp2' : 'Fog', color: rgb(scene.fog.color),
    near: finite(scene.fog.near), far: finite(scene.fog.far), density: finite(scene.fog.density) } : null;
  const clear=ctx?.renderer?.getClearColor?.(new THREE.Color());
  stats.navigation=meta.navigation;delete meta.navigation;
  stats.navigationPage=!!ctx?.navigationPage;
  stats.queryModes=Array.from(window.__threeUnityQueryModes||[]);
  const manifest = { version: 1,navigationPage:stats.navigationPage, nodes: writer.nodes, geometries: writer.geometries, materials: writer.materials,
    ...meta, fog, physicalSky:!scene.background?writer.physicalSky:undefined, background:[...rgb(scene.background?.isColor ? scene.background : clear,[0,0,0]),scene.background?1:ctx?.renderer?.getClearAlpha?.()??1],
    sourceRevision:ctx?.revision || null, ...options.renderExtras?.nativeEnvironmentExtras(scene,writer),
    warnings, stats };
  const {captureControlEffects}=await import('./native-control-effects.mjs');
  if(playback)try {
    const count=writer.textures.length;
    const timeline=await recordPlayback(playback,writer,scene,camera);
    if(timeline){
      writer.timeline=true;
      stats.instancePrograms=await captureInstancePrograms(writer,camera,floats,true,await rates);
      for(const t of timeline.uniforms){
        const row=writer.nodes[+t.node.slice(1)];
        if(t.opacity||t.visibility)continue;
        t.property=row.program?.uniforms.find(u=>u.label===t.key&&u.size===1)?.property;
      }
      timeline.uniforms=timeline.uniforms.filter(t=>t.property||t.opacity||t.visibility);
      for(const stream of timeline.deformation){
        const program=writer.nodes[+stream.node.slice(1)].program;
        stream.channel=stream.name==='position'?0:program?.streams.find(a=>a.name===stream.name)?.channel;
      }
      timeline.deformation=timeline.deformation.filter(s=>s.channel!=null);
      await writer.writeTextures(count);
      manifest.timeline=timeline;
      stats.playback={duration:timeline.duration,worlds:timeline.worlds.length,tracks:timeline.tracks.length,frames:timeline.shots.length,overlays:timeline.cues.length,
        drawRanges:timeline.draws.length,materialTracks:timeline.uniforms.filter(u=>u.opacity||u.visibility).length};
    }
  }catch(e){writer.warn('时间轴未能完整导出：'+e.message);}
  try {if(!manifest.timeline){
    if(ctx?.singleWorldProbe){
      writer.warn('大型或已进入的运行场景使用单一页面测量，未重复加载整页验证所有按钮。');
      stats.controlEffects=0;
    }else stats.controlEffects=await captureControlEffects(writer,scene,camera,options);
  }}
  catch(e){writer.warn('界面状态采集未完成：'+e.message);}
  if(!ctx?.navigationPage && options.controlKeys&&!manifest.timeline&&!entered){
    const {captureControllerMotion}=await import('./native-controller-motion.mjs');
    try {manifest.controllerMotion=meta.controllerMotion=await captureControllerMotion(writer);}
    catch(e){writer.warn('连续运动采集未完成：'+e.message);}
    if(!writer.hasOrbit&&!meta.controllerMotion&&!ctx?.singleWorldProbe)try{
      const {probeCustomOrbit}=await import('./native-custom-orbit.mjs');
      const orbit=await probeCustomOrbit(writer,scene,camera);
      if(orbit){
        const ext=observed.extended||[],track=ext.find(t=>t.object===camera);
        if(track){
          const {frames,times}=track;
          const az=frames.map(v=>Math.atan2(v[0]-orbit.target.x,v[2]+orbit.target.z));
          const rates=az.slice(1).map((a,i)=>Math.atan2(Math.sin(a-az[i]),Math.cos(a-az[i]))/(times[i+1]-times[i]));
          const start=rates.findIndex(x=>Math.abs(x)>.001),rate=rates.at(-1);
          if(start>0&&rates.length-start>80&&Math.abs(rate)>.001&&rates.slice(start+15).every(x=>Math.abs(x-rate)<.0001)){
            orbit.autoRotate=true;orbit.autoRotateSpeed=-rate*30/Math.PI;orbit.idleSeconds=times[start];
          }
        }
        await options.write('native-orbits.json',JSON.stringify({orbits:[orbit]}));
        observed=observed.filter(t=>t.object!==camera);
        observed.extended=ext.filter(t=>t.object!==camera);
        stats.customOrbit=true;
      }
    }catch(e){writer.warn('自定义轨道相机探测未完成：'+e.message);}
  }
  let restart;
  if(!manifest.timeline&&!meta.controllerMotion&&!stats.customOrbit&&stats.navigation&&!ctx?.singleWorldProbe&&
     (globalThis.__tuHasRulePanel||stats.navigation.links?.some(x=>x.target===stats.navigation.key))){
    try{
      const {restartCamera}=await import('./native-restart-camera.mjs');
      restart=await restartCamera(writer,scene,camera,stats.navigation);
      if(restart){
        const p=restart.profile;
        await options.write('native-restart.json',JSON.stringify(p));
        stats.cameraStart=p.start;
        stats.navigation.links=stats.navigation.links.filter(x=>x.input!==p.start&&x.input!==p.expand);
        if(p.rules){
          stats.ruleOps=p.rules.program.nodes.length;
          stats.ruleBindings=p.rules.bindings.length;
          stats.navigation.links=stats.navigation.links.filter(x=>x.input!==p.rules.again&&x.input!==p.rules.ui?.reset);
          writer.warn('已生成原生更新与输入表达式，绑定 '+stats.ruleBindings+' 个场景属性对象。仅转换受支持的更新闭包，动态加载、实例写入和未绑定的外部调用需核对。');
        }else if(p.grid){
          stats.connectorStages=p.grid.stages.length;
          stats.connectorPaths=p.grid.stages.reduce((n,s)=>n+s.routes.length,0);
          stats.navigation.links=stats.navigation.links.filter(x=>x.input!==p.grid.again);
          writer.warn('已实测 '+stats.connectorStages+' 个阶段和 '+stats.connectorPaths+' 条连通路径。连接和限额由原生程序计算，移动、特效与界面按实测采样近似。');
        }else if(p.actor){
          stats.actorKeys=p.keys.length;
          if(p.actor.inertia){
            const c=p.actor.inertia;
            stats.inertiaStages=c.stages.length;
            stats.navigation.links=stats.navigation.links.filter(x=>x.input!==c.again);
            writer.warn('已按实测转换倾斜、惯性、碰撞和 '+c.stages.length+' 个阶段。边界按局部平面计算，采样间隔和浮点误差可能影响临界碰撞。');
          }else if(p.actor.course){
            const c=p.actor.course;
            stats.navigation.links=stats.navigation.links.filter(x=>x.input!==c.again);
            writer.warn('限时网格按已复测的预警、受击和目标变化转换。时间边界与接近距离为采样近似，未触发的分支需核对。');
          }else writer.warn('固定机位的角色移动按按键实测转换。未采集的碰撞判定、特殊能力、关卡规则和结算不会自动生成。');
        }else if(p.collection){
          stats.collectionStages=p.collection.stages.length;
          stats.collectionSlots=p.aim.capture.slots.length;
          writer.warn('多阶段收集按原作中已触发的路径转换。目标取景、动态条件和局部遮挡采用近似判断，未观察到的分支需要核对。');
        }else writer.warn('已识别原地重新创建的场景。移动、视角及可测得的按钮状态已转为原生组件。动态目标判定、关卡和结算逻辑需核对。');
      }
    }catch(e){if(e.committing)throw e;writer.warn('重建场景后的输入测量未完成。'+e.message);}
  }
  if(!restart&&!ctx?.navigationPage&&!ctx?.activatedControl&&!manifest.timeline&&!stats.customOrbit&&
      !stats.navigation?.links?.length&&!meta.controllerMotion&&(!writer.hasOrbit||entered)&&scene?.isScene){
    try{
      const {keyboardMotion}=await import('./native-keyboard-motion.mjs');
      try{
        const {characterMotion}=await import('./native-character-motion.mjs');
        const live=ctx?.singleWorldProbe&&window.__threeUnityKeyboard&&window.__threeUnityBeginInput?.();
        let finishMatrices;
        if(live&&entered)try{
          const {observeEnteredMatrices}=await import('./native-entered-matrices.mjs');
          finishMatrices=observeEnteredMatrices(writer,window,ctx.renderer);
        }catch(e){writer.warn('活动实例轨迹采样失败：'+e.message);}
        const replay=live?{win:window,app:{scene,camera,renderer:ctx?.renderer}}:undefined;
        try{meta.controllerMotion=await characterMotion(writer,scene,camera,observed,replay);}
        finally{if(finishMatrices)try{stats.enteredMatrices=finishMatrices();}catch(e){writer.warn('活动实例轨迹保存失败：'+e.message);}}
      }catch(e){writer.warn('角色按键复测未完成。'+e.message);}
      if(!meta.controllerMotion&&!ctx?.singleWorldProbe)meta.controllerMotion=await keyboardMotion(writer,scene,camera,observed);
      if(meta.controllerMotion?.cameraNode)manifest.controllerMotion=meta.controllerMotion;
    }catch(e){writer.warn('独立按键复测未完成。'+e.message);}
  }
  // Resolve ownership of captured view shortcuts before serializing actions.
  if (writer.actions.length) await options.write('object-actions.json', JSON.stringify({actions:writer.actions}));
  await writer.bin.finish();
  if(writer.postPasses?.length){
    manifest.postPasses=writer.postPasses;
  }
  stats.shadowResponseMeshes=writer.geometries.filter(g=>g.shadowColor).length;
  stats.litShaderPatches=writer.nodes.filter(n=>n.program?.litPatch).length;
  if(writer.bin.size!==stats.geometryBytes||writer.nodes.length!==stats.nodes)
    Object.assign(stats,{geometryBytes:writer.bin.size,nodes:writer.nodes.length,geometries:writer.geometries.length,
      materials:writer.materials.length,textures:writer.textures.length,instances:writer.instances,triangles:writer.triangles,drawables:writer.drawables});
  try{
    let motionSource=restart?.motion?.length?restart.motion:observed;
    const owners=restart?.profile.rules?.bindings;
    if(owners?.length){
      // A sampled preview must not overwrite the same transform after an
      // input/visibility change. Keep unrelated channels on the same object.
      const authored=new Map();
      for(const {node,kind} of owners){
        if(!node)continue;
        const props=kind==='material'?['tint','opacity']:
          kind==='light'?['position','quaternion','radiance','aim','power','visibility']:
          kind==='transform'||kind==='camera'?['position','quaternion','scale','visibility']:[];
        if(!props.length)continue;
        const set=authored.get(node)||new Set();
        for(const p of props)set.add(p);
        authored.set(node,set);
      }
      const tracks=encodeAutonomousMotion(motionSource,writer);
      manifest.observedMotion=tracks.filter(t=>!authored.get(t.node)?.has(t.property));
      stats.ruleOwnedChannels=tracks.length-manifest.observedMotion.length;
    }else manifest.observedMotion=encodeAutonomousMotion(motionSource,writer);
    if(meta.controllerMotion?.cameraNode)
      manifest.observedMotion=manifest.observedMotion.filter(t=>t.node!==meta.controllerMotion.cameraNode||!['position','quaternion'].includes(t.property));
    if(writer.attachmentNodes?.size)
      manifest.observedMotion=manifest.observedMotion.filter(t=>!writer.attachmentNodes.has(t.node)||!['position','quaternion'].includes(t.property));
    if(meta.controllerMotion?.characterNode)
      manifest.observedMotion=manifest.observedMotion.filter(t=>t.node!==meta.controllerMotion.characterNode||!['position','quaternion'].includes(t.property));
    if(restart?.motion?.absolute)for(const t of manifest.observedMotion)if(t.values)t.absolute=true;
    manifest.observedStart=restart?.profile.start||options.controlKeys?.get(ctx?.activatedControl)||'';
    stats.observedChannels=manifest.observedMotion.length;
    stats.finiteChannels=manifest.observedMotion.filter(t=>t.mode==='hold').length;
    stats.sampledLoops=manifest.observedMotion.filter(t=>t.sampledLoop).length;
    // Report what was actually exported after property ownership resolution.
    // A held end pose may be intentional. Never count it as a conversion error.
    stats.rateChannels=manifest.observedMotion.filter(t=>t.mode==='rotationRate'||t.mode==='linearRate').length;
    stats.periodicChannels=manifest.observedMotion.filter(t=>!t.sampledLoop&&['loop','pingPong','harmonic'].includes(t.mode)).length;
    stats.motionKeys=manifest.observedMotion.reduce((total,t)=>total+(t.times?.length||0),0);
    stats.uv1Geometries=writer.geometries.filter(g=>g.uv1).length;
    stats.uvSlots=writer.materials.reduce((n,m)=>n+['baseUV','alphaUV','roughUV','metalUV','normalUV','glowUV']
      .filter(k=>m.nativeSurface?.[k]).length,0);
    if(stats.sampledLoops)writer.warn('有 '+stats.sampledLoops+' 条持续运动未测得完整重复周期，将按原方向重复采样段，接缝处可能有偏差。');
    if(stats.finiteChannels)writer.warn('有 '+stats.finiteChannels+' 条自动运动通道未识别到周期；原生轨迹播放到采样末尾后保持最后姿势。');
  }catch(e){writer.warn('自动运动轨迹未能生成：'+e.message);}
  const jobs=globalThis.__threeUnityAssetReport?.();
  if(jobs){
    stats.resources=jobs;
    if(jobs.failed.length)writer.warn('本地资源加载失败，请检查贴图或模型：'+jobs.failed.slice(0,6).join('、'));
    if(jobs.pending.length)writer.warn('到达等待上限时尚未完成的本地资源：'+jobs.pending.slice(0,6).join('、'));
  }
  if(writer.vertexSamples&&[...writer.vertexSamples].some(obj=>{
    const id=writer.objects.get(obj);
    return !id||!writer.nodes[+id.slice(1)]?.program;
  }))writer.warn('无 UV 网格已通过原着色器逐顶点采样颜色。随视角或时间变化的部分保留采集时的状态。');
  manifest.warnings=[...writer.warns];
  stats.warnings=manifest.warnings.length;
  stats.warningMessages=manifest.warnings;
  stats.translatedSurfaces=writer.nodes.filter(n=>n.program).length;
  stats.planarReceivers=writer.nodes.filter(n=>n.program?.planar).length;
  stats.postPasses=writer.postPasses?.length||0;
  stats.controllerMotion=meta.controllerMotion;
  await options.write('scene.json', new Blob([JSON.stringify(manifest)], { type: 'application/json' }));
  return stats;
}
