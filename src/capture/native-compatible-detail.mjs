// Recover a tiled detail multiplier from a CPU-backed WGSL texture. Only
// consider single-sampler helpers with a proven world-XZ coordinate source.
// The shader may pack different material signals in each channel.
const clean=src=>src.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,' ');
const literal='((?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?)f?';
// Follow an observed height term through local sums/mixes to the input of
// a bump operation. Reject conflicting scales and unrelated channel reads.
function heightGain(body,signal,period){
  if(!/\.normal\s*=/.test(body))return;
  const terms=new RegExp('\\blet\\s+(\\w+)\\s*=\\s*\\(?\\s*'+signal+'\\s*\\*\\s*'+literal+'\\s*[+;)]','g');
  const found=new Set();
  for(const [,id,h] of body.matchAll(terms)){
    if(!(+h>0&&+h<period*.025))continue;
    const flows=new Set([id]);
    for(const [,lhs,rhs] of body.matchAll(/\b(\w+)\s*=\s*([^;{}]{1,512});/g)){
      const inputs=rhs.match(/\b\w+/g);
      if(!inputs?.some(n=>flows.has(n)))continue;
      if(/\b\w*(?:perturbNormal|bump)\w*\s*\(/i.test(rhs)&&
         new RegExp('\\.normal\\s*=\\s*'+lhs+'\\s*;').test(body))found.add(+h);
      if(flows.size<32)flows.add(lhs);
    }
  }
  if(found.size===1)return [...found][0];
}
// Follow a height mask feeding the very same layer into a darkened copy.
// Keep only the static, altitude-dependent portion. Dynamic residue, masks
// from other materials and simulation state must not be baked as constants.
function elevationTint(m,src,positions,layer){
  const height=new Set();
  for(const [,id,p] of src.matchAll(/let(\w+)=(\w+)\.y;/g))if(positions.has(p))height.add(id);
  const out=new RegExp('\\b(?:(?:let|var)(\\w{1,128})=mix\\(\\w+|(?<target>\\w{1,128})=mix\\(\\k<target>),'+layer+',(?:max\\()?(\\w+)[,)]').exec(src);
  if(!out)return;
  const color=out[1]??out[2],weight=out[3];
  // Never resolve a similarly named mask from an earlier alternative.
  const tail=src.slice(out.index);
  const tint=new RegExp('let(\\w+)=(?:\\w+\\()?'+color+'\\*mat\\.(\\w+)\\b').exec(tail);
  if(!tint)return;
  const [,modified,uniform]=tint;
  const factor=m.uniforms?.[uniform]?.value??m.uniforms?.[uniform];
  if(!Number.isFinite(factor)||factor<=0||factor>=1)return;
  const mask=new RegExp('\\b'+color+'=mix\\('+color+','+modified+',(\\w+)\\);').exec(tail)?.[1];
  if(!mask)return;
  const ramp=new RegExp('let(\\w+)=smoothstep\\('+literal+','+literal+',(\\w+)(?:\\+(\\w+)\\.([rgbaxyzw])\\*'+literal+')?\\)\\*'+weight+'\\*mix\\('+literal+','+literal+',\\w+\\);','g');
  for(const [,id,high,low,h,tex,c,delta,a,b] of tail.matchAll(ramp)){
    if(!height.has(h)||!(+high>+low&&+a<=1&&+b<=1))continue;
    if(tex&&!new RegExp('let'+tex+'=\\w+\\(').test(src))continue;
    const union=new RegExp('let'+mask+'=max\\((\\w+),'+id+'\\)').exec(tail);
    if(id!==mask&&!union)continue;
    // Use the declared fallback curve for a second, fully soaked region
    // when the mask references a two-component height helper.
    let saturated;
    if(union){
      const ref=new RegExp('let'+union[1]+'=(?:sat\\()?(\\w+)\\.x\\b').exec(src);
      const helper=ref&&new RegExp('let'+ref[1]+'=(\\w+)\\(\\w+,'+h+'\\);').exec(src);
      if(helper)for(const entry of m.modules){
        if(typeof entry?.code!=='string'||entry.code.length>131072)continue;
        const fallback=new RegExp('fn'+helper[1]+'\\(\\w+:vec2f,(\\w+):f32\\)->vec2f\\{[^{}]{0,500}?returnvec2f\\(smoothstep\\('+literal+','+literal+',\\1\\),0(?:\\.0*)?\\);');
        const hit=fallback.exec(clean(entry.code).replace(/\s/g,''));
        if(hit&&+hit[2]>+hit[3]&&+hit[2]<=+high)saturated=[+hit[2],+hit[3]];
      }
    }
    // A darkened layer need not be glossy. Require the same two mask
    // dependencies, and follow the roughness result to a surface output.
    let finish;
    if(saturated&&union){
      const blend=new RegExp('\\b(\\w+)=mix\\(\\1,mix\\('+literal+','+literal+','+union[1]+'\\),'+mask+'\\);').exec(tail);
      if(blend&&+blend[2]<=1&&+blend[3]<=1){
        const signal=blend[1];
        const dest=new RegExp('\\.roughness='+signal+';|\\b(\\w+)='+signal+';[^]{0,8192}?\\.roughness=\\1;');
        if(dest.test(tail.slice(blend.index)))finish=[saturated[1],saturated[0],+blend[2],+blend[3]];
      }
    }
    return {factor,high:+high,low:+low,delta:+delta||0,min:+a,max:+b,saturated,finish,
      channel:c?'xyzwrgba'.indexOf(c)%4:undefined};
  }
}

// Reconstruct the fundamental harmonic of a world-projected, directional
// height term. Round to complete cycles so texture edges and mipmaps agree.
function harmonic(src,layer,uv,period,dir,read,image){
  if(!dir||Math.abs(Math.hypot(dir[0],dir[1])-1)>.02||!Number.isFinite(dir[0]+dir[1]))return;
  const phase=new RegExp('let(\\w+)=dot\\('+uv+',(\\w+)\\)\\*\\('+literal+'/'+literal+'\\)([^;]{0,256});','g');
  for(const [,id,axis,turn,wavelength,terms] of src.matchAll(phase)){
    if(Math.abs(+turn-2*Math.PI)>.001||!(+wavelength>0)||
       !new RegExp('let'+axis+'=\\w+\\.windDir;').test(src))continue;
    const cycles=period/+wavelength;
    if(!(cycles>=4&&cycles<=Math.min(image.width,image.height)/6))continue;
    const wave=new RegExp('let(\\w+)=pow\\(sin\\('+id+'\\)\\*0?\\.50*\\+0?\\.50*,'+literal+'\\);').exec(src);
    if(!wave||!(+wave[2]>.1&&+wave[2]<8))continue;
    const gain=new RegExp('\\b'+layer+'='+layer+'\\*\\(\\(\\s*'+wave[1]+'-'+literal+'\\)\\*'+literal+'\\*(\\w+)\\+'+literal+'\\);').exec(src);
    if(!gain||!(+gain[1]<=1&&+gain[2]<=.35&&+gain[4]===1))continue;
    const relief=new RegExp('let(\\w+)='+wave[1]+'\\*'+literal+'\\*'+gain[3]+';').exec(src);
    if(!relief||!(+relief[2]<+wavelength*.1))continue;
    const warp=new RegExp('\\+'+read+'\\.([xyzwrgba])\\*'+literal).exec(terms);
    const band=new RegExp('let'+gain[3]+'=(\\w+)\\*smoothstep\\('+literal+','+literal+',(\\w+)\\)').exec(src);
    const fade=band&&new RegExp('let'+band[1]+'=1(?:\\.0*)?-smoothstep\\('+literal+','+literal+',fwidth\\('+id+'\\)\\);').exec(src);
    const vertical=band&&new RegExp('let'+band[4]+'=(\\w+)\\.y;').exec(src);
    const active=fade&&vertical&&new RegExp('let'+uv+'='+vertical[1]+'\\.xz;').test(src)&&
      +band[3]>+band[2]&&+band[3]<1e6&&+fade[2]>+fade[1]&&+fade[2]<=32;
    return {x:Math.round(dir[0]*cycles),z:Math.round(dir[1]*cycles),power:+wave[2],
      envelope:active?[+band[2],+band[3],+fade[1],+fade[2]]:undefined,
      bias:+gain[1],gain:+gain[2],relief:+relief[2],
      channel:warp?'xyzwrgba'.indexOf(warp[1])%4:0,warp:warp&&+warp[2]<64?+warp[2]:0};
  }
}

// A second, finer scale in a multiplicative albedo expression. Fold it into
// the existing mip chain at capture time. Rounding the UV basis to complete
// cycles preserves seamless tiling. Reject shears and undersampled repeats.
function fineLayer(src,fn,uv,period,signal,layer){
  const candidate=/\blet\s+(\w+)\s*=\s*(\w+)\s*\(\s*\(\s*mat2x2f\s*\(([^()]{1,100})\)\s*\*\s*\(\s*(\w+)\s*\)\s*\)\s*\/\s*([\d.]+)\s*\+\s*([\d.]+)\s*\)\s*;/g;
  const compact=src.replace(/\s/g,'');
  for(const [,name,sampler,matrix,coords,p,o] of src.matchAll(candidate)){
    if(fn!==sampler||uv!==coords||!(+p>0&&+p<period&&period/+p<=6)||!(+o>=0&&+o<1))continue;
    const r=matrix.split(',').map(Number);
    if(r.length!==4||!r.every(Number.isFinite)||Math.abs(r[0]-r[3])+Math.abs(r[1]+r[2])>.002||
      Math.abs(Math.hypot(r[0],r[1])-1)>.002)continue;
    const read=new RegExp('let(\\w+)=min\\('+name+'\\.([xyzwrgba]),'+literal+'\\);').exec(compact);
    if(!read||!(+read[3]>0&&+read[3]<=1))continue;
    const product=new RegExp('\\b'+layer+'='+layer+'\\*\\(\\('+signal+'-[^;]{1,80}?\\)\\*\\(\\('+read[1]+'-'+literal+'\\)\\*'+literal+'\\+'+literal+'\\);').exec(compact);
    if(!product)continue;
    const floor=+product[3]-product[1]*product[2],scale=+product[2],peak=floor+scale*read[3];
    const a=Math.round(period*r[0]/p),b=Math.round(period*r[1]/p);
    if(floor>=.65&&peak<=1.35&&scale>0&&Math.hypot(a,b)>1)
      return {a,b,offset:+o,floor,scale,peak,cap:+read[3],channel:'xyzwrgba'.indexOf(read[2])%4};
  }
}
export function detailLayer(m,dir){
  if(typeof m?.surface!=='string'||m.surface.length>131072||!Array.isArray(m.modules))return;
  const body=clean(m.surface);
  const modules=m.modules.slice(0,32);
  const helpers=new Map();
  let budget=524288;
  for(const module of modules){
    if(typeof module?.code!=='string'||module.code.length>budget)continue;
    budget-=module.code.length;
    const fn=/\bfn\s+(\w+)\s*\(\s*(\w+)\s*:\s*vec2f\s*\)\s*->\s*vec4f\s*\{\s*return\s+textureSample\s*\(\s*(\w+)\s*,\s*(\w+)\s*,\s*\2\s*\)\s*;\s*\}/g;
    for(const [,name,,texture,sampler] of clean(module.code).matchAll(fn)){
      if(!/repeat/i.test(sampler)||/mirror/i.test(sampler))continue;
      const refs=new Set(modules.map(p=>p?.bindings?.[texture]?.texture).filter(Boolean));
      if(refs.size!==1)continue;
      const src=refs.values().next().value;
      if(src?.format!=='rgba8unorm'||src.dimension!=='2d'||!src.isTexture||src.isRenderTargetTexture)continue;
      const {width:w,height:h,data}=src.image??{};
      if(!(data instanceof Uint8Array||data instanceof Uint8ClampedArray)||!Number.isInteger(w)||!Number.isInteger(h)||
         w<2||h<2||w>2048||h>2048||data.length!==4*w*h)continue;
      helpers.set(name,{image:src.image,sampler});
    }
  }
  if(!helpers.size)return;
  const positions=new Set(),coords=new Set();
  for(const [,name] of body.matchAll(/\blet\s+(\w+)\s*=\s*\w+\.(?:P|worldPos|worldPosition)\s*;/g))positions.add(name);
  for(const [,name,source] of body.matchAll(/\blet\s+(\w+)\s*=\s*(\w+)\.xz\s*;/g))if(positions.has(source))coords.add(name);
  const candidates=[];
  const read=new RegExp('\\blet\\s+(\\w+)\\s*=\\s*(\\w+)\\s*\\(\\s*(\\w+)\\s*/\\s*'+literal+'\\s*\\)\\s*;','g');
  for(const [,id,fn,uv,period] of body.matchAll(read)){
    if(!helpers.has(fn)||!coords.has(uv)||!(+period>0&&+period<1e5))continue;
    const channel=new RegExp('\\blet\\s+(\\w+)\\s*=\\s*min\\s*\\(\\s*'+id+'\\.([xyzwrgba])\\s*,\\s*'+literal+'\\s*\\)\\s*;','g');
    for(const [,signal,component,cap] of body.matchAll(channel)){
      if(!(+cap>0&&+cap<=1))continue;
      const gain=new RegExp('\\b(\\w+)\\s*=\\s*\\1\\s*\\*\\s*\\(\\s*\\(\\s*'+signal+'\\s*-\\s*'+literal+'\\s*\\)\\s*\\*\\s*'+literal+'\\s*\\+\\s*'+literal+'\\s*\\)');
      const match=body.match(gain);
      if(!match)continue;
      const [,layer,bias,scale,offset]=match;
      const floor=+offset-bias*scale,peak=floor+cap*scale;
      if(!(floor>=.5&&peak<=1.5&&peak>floor))continue;
      const albedo=new RegExp('\\b\\w*(?:albedo|color)\\w*\\s*=\\s*mix\\s*\\([^;]*\\b'+layer+'\\b','i');
      if(!albedo.test(body))continue;
      const other=new RegExp('\\b'+layer+'\\s*=\\s*'+layer+'\\s*\\*[^;]{0,180}?\\(\\s*\\(\\s*'+id+'\\.([xyzwrgba])\\s*-\\s*'+literal+'\\s*\\)\\s*\\*\\s*'+literal+'\\s*\\+\\s*'+literal+'\\s*\\)');
      const extra=body.match(other);
      let secondary;
      if(extra){
        const min=+extra[4]-extra[2]*extra[3],max=min+Number(extra[3]);
        if(min>=.75&&max<=1.25&&min<max)secondary={channel:'xyzwrgba'.indexOf(extra[1])%4,min,max};
      }
      const compact=body.replace(/\s/g,'');
      const elevation=elevationTint(m,compact,positions,layer);
      const ripple=harmonic(compact,layer,uv,+period,dir,id,helpers.get(fn).image);
      const fine=fineLayer(body,fn,uv,+period,signal,layer);
      candidates.push({...helpers.get(fn),fn,uv,fine,period:+period,channel:'xyzwrgba'.indexOf(component)%4,
        cap:+cap,scale:+scale,floor,peak,secondary,relief:heightGain(body,signal,+period),elevation,ripple});
    }
  }
  if(candidates.length===1)return candidates[0];
}

export function applyDetail(T,geometry,layer){
  const attributes=geometry?.attributes;
  if(!layer||!T?.Texture||!T.BufferAttribute||attributes?.uv||!attributes?.color)return;
  const position=attributes.position,color=attributes.color;
  if(!position?.array||color.itemSize!==3||position.itemSize!==3||position.count!==color.count)return;
  const {width,height,data}=layer.image;
  const bytes=new Uint8Array(data.length);
  // Reserve headroom for positive variation using the mesh's linear tint.
  // The texture remains valid sRGB and filters normally through its mip chain.
  const curve=Uint8Array.from({length:256},(_,i)=>{
    const gain=(layer.floor+Math.min(layer.cap,i/255)*layer.scale)/layer.peak;
    return Math.round(255*(1.055*gain**(1/2.4)-.055));
  });
  const extra=layer.secondary,weights=extra&&Uint8Array.from({length:65536},(_,i)=>{
    const gain=(layer.floor+Math.min(layer.cap,(i>>8)/255)*layer.scale)/layer.peak;
    const mult=extra.min+(extra.max-extra.min)*(i&255)/255;
    return Math.round(255*(1.055*(gain*mult/extra.max)**(1/2.4)-.055));
  });
  const ripple=layer.ripple,fine=layer.fine;
  const limit=ripple?1+(1-ripple.bias)*ripple.gain:1;
  if(ripple)layer.height=new Float32Array(width*height);
  for(let i=0;i<bytes.length;i+=4){
    const k=data[i+layer.channel];
    let code=extra?weights[k*256+data[i+extra.channel]]:curve[k];
    if(fine){
      const x=(i/4%width+.5)/width,z=(Math.floor(i/(4*width))+.5)/height;
      const u=fine.a*x-fine.b*z+fine.offset,v=fine.b*x+fine.a*z+fine.offset;
      const q=Math.floor((u-Math.floor(u))*width)+width*Math.floor((v-Math.floor(v))*height);
      const signal=Math.min(fine.cap,data[q*4+fine.channel]/255);
      code=Math.round((code+255*.055)*((fine.floor+signal*fine.scale)/fine.peak)**(1/2.4)-255*.055);
    }
    const baseCode=code;
    if(ripple){
      const t=i/4;
      const phase=2*Math.PI*(ripple.x*(t%width+.5)/width+ripple.z*(Math.floor(t/width)+.5)/height);
      const value=(.5+.5*Math.sin(phase+data[i+ripple.channel]*ripple.warp/255))**ripple.power;
      const gain=(1+(value-ripple.bias)*ripple.gain)/limit;
      code=Math.round((code+255*.055)*gain**(1/2.4)-255*.055);
      layer.height[t]=value*ripple.relief;
    }
    bytes[i]=bytes[i+1]=bytes[i+2]=code;
    // Opaque materials can store the non-directional grain in alpha. This
    // keeps the original modulation on the diffuse mip chain for fallback.
    bytes[i+3]=ripple?.envelope?Math.round(255*((baseCode/255+.055)/1.055)**2.4/limit):255;
  }
  const texture=new T.Texture({width,height,data:bytes});
  texture.colorSpace='srgb';texture.flipY=false;texture.wrapS=texture.wrapT=1000;
  texture.anisotropy=Math.min(16,Math.max(1,Number(layer.sampler.match(/aniso(\d+)/i)?.[1])||1));
  const uv=new Float32Array(position.count*2);
  for(let i=0,j=0;i<position.array.length;i+=3,j+=2){
    uv[j]=position.array[i]/layer.period;
    uv[j+1]=position.array[i+2]/layer.period;
    if(!Number.isFinite(uv[j]+uv[j+1]))return;
  }
  geometry.setAttribute('uv',new T.BufferAttribute(uv,2));
  const peak=layer.peak*(extra?.max??1)*limit*(fine?.peak??1);
  const tint=layer.elevation;
  const smooth=(a,b,h)=>{
    const t=Math.max(0,Math.min(1,(h-a)/(b-a)));
    return t*t*(3-2*t);
  };
  for(let i=0,j=0;i<color.array.length;i+=3,j+=2){
    let gain=peak;
    if(tint&&position.array[i+1]<tint.high){
      const x=Math.floor((uv[j]-Math.floor(uv[j]))*width)%width;
      const z=Math.floor((uv[j+1]-Math.floor(uv[j+1]))*height)%height;
      const noise=tint.channel!=null?data[4*(x+z*width)+tint.channel]/255:.5;
      const h=position.array[i+1];
      const weight=smooth(tint.high,tint.low,h+noise*tint.delta)*(tint.min+(tint.max-tint.min)*noise);
      const film=tint.saturated?smooth(tint.saturated[0],tint.saturated[1],h):0;
      gain*=1-(1-tint.factor)*Math.max(weight,film);
    }
    color.array[i]*=gain;color.array[i+1]*=gain;color.array[i+2]*=gain;
  }
  return texture;
}

export function detailNormal(T,layer,map){
  if(!layer?.relief||!map)return;
  const {width:w,height:h,data}=layer.image;
  const result=new Uint8Array(data.length);
  const sample=(x,y)=>{
    const k=(y+h)%h*w+(x+w)%w;
    return Math.min(layer.cap,data[4*k+layer.channel]/255)*layer.relief+(layer.height?.[k]??0);
  };
  const half=1/(2*layer.period);
  for(let y=0,j=0;y<h;y++)for(let x=0;x<w;x++,j+=4){
    const a=(sample(x-1,y)-sample(x+1,y))*w*half;
    const b=(sample(x,y-1)-sample(x,y+1))*h*half;
    const inv=127.5/Math.sqrt(1+a*a+b*b);
    result[j]=Math.round(127.5+a*inv);
    result[j+1]=Math.round(127.5+b*inv);
    result[j+2]=Math.round(127.5+inv);
    result[j+3]=255;
  }
  const texture=new T.Texture({width:w,height:h,data:result});
  texture.colorSpace='';texture.flipY=false;texture.wrapS=texture.wrapT=1000;
  texture.anisotropy=map.anisotropy;
  return texture;
}
