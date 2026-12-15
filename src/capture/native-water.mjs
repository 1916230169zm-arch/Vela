// Convert explicitly tagged water, never a material chosen by its name,
// transparency, tint, object index, scale or position. Keep a native GLSL
// program when available. This is a fallback for GPU-only custom surfaces.
function value(x){return x?.value??x;}
function finite(x,fallback){const n=value(x);return Number.isFinite(n)?n:fallback;}
function rgb(x){
  const v=value(x);
  if(!v)return;
  const a=[v.r??v.x??v[0],v.g??v.y??v[1],v.b??v.z??v[2]];
  if(a.every(k=>Number.isFinite(k)&&k>=0))return a;
}
function spectrum(system,params,multiplier){
  const velocity=Math.max(0,finite(system.windSpeed,0));
  // Deep-water dispersion and a fully developed wind sea estimate. Explicit
  // period, wavelength and amplitude override the inferred spectrum.
  const g=9.81,peak=velocity>0?2*Math.PI*velocity*velocity/(g*.88*.88):0;
  const period=finite(params.peakPeriod,finite(system.peakPeriod,0));
  const length=finite(params.wavelength,finite(system.wavelength,period>0?g*period*period/(2*Math.PI):peak));
  const height=finite(params.waveHeight,finite(system.waveHeight,.21*velocity*velocity/(4*g)));
  const amplitude=height*multiplier;
  if(!Number.isFinite(length)||!Number.isFinite(amplitude)||length<0||amplitude<0)return;
  return {length,amplitude,direction:finite(system.windDirection,finite(system.direction,0))};
}
export function nativeWater(material){
  if(!material||material.isShaderMaterial||material.isRawShaderMaterial)return;
  if(material.userData?.velaWater?.kind==='surface')return material.userData.velaWater;
  if(material.isWaterMaterial!==true&&material.isWater!==true)return;
  const p=material.params||material.uniforms||material;
  const surface=material.waterSurface||material;
  const wind=surface.wind||surface.fft?.local||p.wind||p;
  const multiplier=Math.max(0,finite(surface.amplitude,1));
  const energy=system=>Math.sqrt(Math.max(0,finite(system.scale,1)));
  const local=spectrum(wind,p,multiplier*(wind===surface.fft?.local?energy(wind):1));
  if(!local)return;
  const secondary=surface.fft?.swell??surface.swell??p.swell;
  const swell=secondary&&typeof secondary==='object'?
    spectrum(secondary,secondary,multiplier*(secondary===surface.fft?.swell?energy(secondary):1)):undefined;
  const coast=surface.shore??p.shore;
  const period=finite(coast?.period,0),height=finite(coast?.amplitude,0);
  const shore=period>0&&height>0&&finite(coast?.enabled,1)>0&&value(coast?.enabled)!==false?
    [period,height,Math.max(.01,finite(coast.gamma,.78)),Math.max(0,finite(coast.turbidity,0))]:undefined;
  const bounded=(x,fallback,max)=>Math.min(max,Math.max(0,finite(x,fallback)));
  // Optical constants are independent of wave amplitude. A wind spectrum
  // can carry roughness even where its wavelengths are smaller than a pixel.
  const optics=[Math.max(1,bounded(p.ior??p.indexOfRefraction,4/3,3)),
    bounded(p.backscatter??p.backscatterRatio,0,1),bounded(wind.windSpeed,0,100)];
  const roller=shore?[bounded(coast.runup,0,3),bounded(coast.curl,0,2),
    bounded(coast.variation,0,1),bounded(coast.breakSpan,.1,.5)]:undefined;
  return {kind:'surface',...local,optics,
    swell:swell?.amplitude>0&&swell.length>0?[swell.length,swell.amplitude,swell.direction]:undefined,
    shore,roller,foamScale:Math.max(0,finite(surface.foamScale,0)),
    foamProfile:[bounded(surface.foamSharpness??p.foamSharpness,1,8),
      bounded(surface.fft?.foamDecay??surface.foamDecay??p.foamDecay,1,16)],
    slopeScale:Math.max(0,finite(surface.slopeScale,1)),
    roughness:finite(p.roughness,.1),reflection:finite(p.reflectionStrength,1),
    refraction:finite(p.refraction,0),foam:finite(p.foamIntensity,0)*Math.max(0,finite(surface.foamCoverage,1)),
    absorption:rgb(p.absorption),scattering:rgb(p.scattering),color:rgb(material.color)};
}

// Green's law in the shoaling zone: amplitude grows as depth^(-1/4).
// Intersect it with the limiting wave height gamma*d. Use only active
// offshore bands, so a lone shore profile retains its supplied amplitude.
// Keep the reference length and gain bound in sync with NativeWater.
export function surfDepth(water){
  const [,height,gamma]=water.shore;
  const base=2*height/gamma;
  const incident=Math.max(water.amplitude>0?finite(water.length,0):0,
    water.swell?.[1]>0?finite(water.swell[0],0):0);
  return base*Math.pow(Math.min(16,Math.max(1,incident/(4*base))),.2);
}

// Estimate signed travel time to the breaking contour on a gently
// changing beach. Integrate dt = ds/sqrt(g*(|depth|+film)) in two linear
// sections along the incident ray. A bar, trench or invalid sample need
// not connect to the same front, so reject non-monotone extrapolations.
export function shoreTravel(depth,limit,film,slope,sample){
  const axis=Math.max(.03,Math.min(.5,slope));
  const root=Math.sqrt(film),target=Math.sqrt(limit+film)-root;
  const h=d=>Math.sign(d)*(Math.sqrt(Math.abs(d)+film)-root);
  const initial=h(depth),scale=2/Math.sqrt(9.81);
  const base=scale*(initial-target)/axis;
  if(!sample||slope<.03||slope>.5||Math.abs(depth-limit)<.001*film||depth>2.5*limit)return base;
  const distance=(depth-limit)/axis;
  let mid,end;
  try{mid=sample(distance*.5);end=sample(distance);}catch{return base;}
  const left=(depth-mid)*2/distance,right=(mid-end)*2/distance;
  if(!Number.isFinite(left+right)||Math.min(left,right)<.5*slope||
      Math.max(left,right)>2*slope||(mid-limit)*distance<=0)return base;
  const m=h(mid);
  const curved=scale*((initial-m)/left+(m-target)/right);
  // Approach the planar result continuously as confidence falls.
  const uncertainty=Math.max(Math.abs(left/slope-1),Math.abs(right/slope-1));
  return base+(curved-base)*Math.max(0,1-2*uncertainty);
}

// Attach a sampled water column and shoreward gradient to native mesh UVs.
// Restrict this to new geometry, a horizontal water plane, an explicit
// nearshore wave model and a compatible world-space elevation sampler.
export function waterBathymetry(out,obj,water,field,T){
  if(!water?.shore||typeof field?.heightAt!=='function'||!out||out===obj.geometry)return false;
  const m=obj.matrixWorld?.elements;
  if(m?.length!==16||!m.every(Number.isFinite)||Math.abs(m[1])+Math.abs(m[9])>1e-6)return false;
  const pos=out.attributes.position.array;
  const column=new Float32Array(pos.length/3*2),dir=new Float32Array(column.length);
  const [period,height,gamma]=water.shore;
  if(!(period>0&&height>0&&gamma>0&&Number.isFinite(period+height+gamma)))return false;
  const breakingDepth=surfDepth(water);
  if(!Number.isFinite(breakingDepth))return false;
  // NativeWater fades the incident profile to zero by 2.5 breaker depths.
  // Keep another half-depth for interpolation at tile edges. Conversely a
  // large authored run-up needs shoreward directions well above the beach.
  const offshore=3*breakingDepth;
  const inland=height*Math.max(4,2*finite(water.roller?.[0],0)+1);
  const sample=Math.max(1,finite(field.texel,0),period*Math.sqrt(9.81*height)*.25);
  let shallow=false;
  for(let i=0,j=0;i<pos.length;i+=3,j+=2){
    const x=m[0]*pos[i]+m[8]*pos[i+2]+m[12],z=m[2]*pos[i]+m[10]*pos[i+2]+m[14];
    const depth=m[13]-field.heightAt(x,z);
    if(!Number.isFinite(depth))return false;
    column[j]=depth;
    if(!Number.isFinite(column[j]))return false;
    if(depth>offshore||depth<-inland)continue;
    const sx=(field.heightAt(x+sample,z)-field.heightAt(x-sample,z))/(2*sample);
    const sz=(field.heightAt(x,z+sample)-field.heightAt(x,z-sample))/(2*sample);
    const slope=Math.hypot(sx,sz);
    if(!Number.isFinite(slope))return false;
    if(slope>0&&depth>=0)shallow=true;
    // Integrate 1/sqrt(g * depth) over the local slope, with a finite
    // film cutoff. Align adjacent profiles at the onset of wave breaking
    // rather than allowing slope changes to split a crest there.
    const dx=sx/(slope||1),dz=sz/(slope||1);
    column[j+1]=shoreTravel(depth,breakingDepth,height,slope,
      distance=>m[13]-field.heightAt(x+dx*distance,z+dz*distance));
    if(!Number.isFinite(column[j+1]))return false;
    dir[j]=dx;dir[j+1]=-dz;
  }
  if(!shallow)return false;
  out.setAttribute('uv',new T.BufferAttribute(column,2));
  out.setAttribute('uv1',new T.BufferAttribute(dir,2));
  return true;
}

// Validate a regular XZ unit lattice and a unique quadtree stream. The
// tile width doubles per level. At a transition, a quadrant can retain its
// parent's morph level while covering only half its width. Preserve winding,
// reject malformed buffers, and never rewrite the author's live geometry.
export function expandLodGrid(g,T,heightFn){
  if(!g?.isInstancedBufferGeometry||!T?.BufferGeometry||!T?.BufferAttribute)return;
  const a=g.attributes?.position,idx=g.index,n=g.instanceCount;
  if(!a?.array||a.itemSize!==3||!idx?.array||!Number.isSafeInteger(n)||n<1)return;
  const side=Math.sqrt(a.count);
  if(!Number.isInteger(side)||side<2||idx.count!==6*(side-1)**2||a.count*n>2000000)return;
  const streams=Object.values(g.attributes).filter(s=>s.isInstancedBufferAttribute&&s.itemSize===4&&s.array&&s.count>=n);
  if(streams.length!==1)return;
  const tiles=streams[0].array,positions=a.array,indices=idx.array;
  if(tiles.length<4*n||positions.length!==3*a.count||indices.length!==idx.count)return;
  for(let i=0;i<a.count;i++){
    const x=positions[3*i],y=positions[3*i+1],z=positions[3*i+2];
    if(!(Math.abs(x-(i%side)/(side-1))<1e-5&&y===0&&Math.abs(z-Math.floor(i/side)/(side-1))<1e-5))return;
  }
  for(const i of indices)if(!Number.isInteger(i)||i<0||i>=a.count)return;
  let cell=0;
  for(let k=0;k<4*n;k+=4)cell=Math.max(cell,tiles[k+2]/2**tiles[k+3]);
  if(!Number.isFinite(cell)||cell<=0)return;
  for(let k=0;k<4*n;k+=4){
    const s=tiles[k+2],lod=tiles[k+3];
    if(!Number.isFinite(tiles[k]+tiles[k+1]+s)||!Number.isInteger(lod)||lod<0||lod>30||!(s>0))return;
    const width=cell*2**lod;
    if(Math.abs(s-width)>1e-5*s&&(lod===0||Math.abs(s-width*.5)>1e-5*s))return;
  }
  const out=new T.BufferGeometry(),vertices=new Float32Array(n*a.count*3),faces=new Uint32Array(n*idx.count);
  for(let tile=0;tile<n;tile++){
    const base=tile*a.count,x0=tiles[tile*4],z0=tiles[tile*4+1],s=tiles[tile*4+2];
    for(let i=0;i<a.count;i++){
      const x=x0+s*positions[i*3],z=z0+s*positions[i*3+2],j=(base+i)*3;
      const y=heightFn?heightFn(x,z):0;
      if(!Number.isFinite(y))return;
      vertices[j]=x;vertices[j+1]=y;vertices[j+2]=z;
    }
    for(let i=0;i<idx.count;i++)faces[tile*idx.count+i]=base+indices[i];
  }
  out.setAttribute('position',new T.BufferAttribute(vertices,3));
  out.setIndex(new T.BufferAttribute(faces,1));
  out.computeVertexNormals?.();
  return out;
}
export function expandWaterGrid(object,T){
  if(!nativeWater(object?.material))return;
  return expandLodGrid(object.geometry,T);
}
