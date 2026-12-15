// Only recover numeric, linear WGSL literals. Do not evaluate shader code,
// sample GPU-only textures or synthesize colours from the site's name.
const number=String.raw`(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?`;
const component='('+number+')f?';
const rgb=new RegExp(String.raw`\bvec3(?:f|\s*<\s*f32\s*>)\s*\(\s*${component}\s*,\s*${component}\s*,\s*${component}\s*\)`,'g');
const words=id=>id.replace(/([a-z\d])([A-Z])/g,'$1_$2').toLowerCase().split('_').filter(Boolean);
const strip=src=>src.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,' ');
function literalColor(source){
  const values=Array.from(source.matchAll(rgb));
  const mix=/^mix\s*\(/.test(source);
  if(values.length!==(mix?2:1))return;
  const skeleton=source.replace(rgb,'#').trim();
  if(mix?!/^mix\s*\(\s*#\s*,\s*#\s*,/.test(skeleton):skeleton!=='#')return;
  const colors=values.map(match=>match.slice(1).map(Number));
  if(colors.every(c=>c.every(n=>n>=0&&n<=1)))return average(colors);
}
function average(list){
  if(!list.length)return;
  const c=[0,0,0];
  for(const item of list)for(let i=0;i<3;i++)c[i]+=item[i]/list.length;
  return c;
}
function palette(material){
  const result=new Map();
  const mixes=new Map();
  const sources=[material.surface];
  if(Array.isArray(material.modules))for(const m of material.modules.slice(0,64))sources.push(m?.code);
  let budget=1<<20;
  for(const source of sources){
    if(typeof source!=='string'||source.length>budget)continue;
    budget-=source.length;
    // Restrict palette inference to colour literals or the endpoints of a mix.
    const decl=/\b(?:let|var|const)\s+(\w+)\s*(?::\s*vec3(?:f|\s*<\s*f32\s*>))?\s*=\s*((?:mix\s*\(|vec3(?:f|\s*<\s*f32\s*>))[^;{}]{1,1024});/g;
    const body=strip(source);
    // Explicit mix(base, layer, weight) use links a weight channel to its
    // colour even if their names differ. Discard ambiguous associations.
    for(const [,id,weight] of body.matchAll(/\bmix\s*\(\s*\w+\s*,\s*(\w+)\s*,\s*(\w+?)(?:_?(?:W|Mask|Weight|Coverage))\s*\)/gi)){
      const key=weight.toLowerCase(),input=id.toLowerCase();
      if(mixes.has(key)&&mixes.get(key)!==input)mixes.set(key,null);
      else mixes.set(key,input);
    }
    for(const [,id,expr] of body.matchAll(decl)){
      const tokens=words(id);
      if(tokens.some(k=>/^(normal|dir|direction|offset|position|tangent|axis|scale|uv|light)$/.test(k)))continue;
      const c=literalColor(expr);
      if(!c||!tokens.length)continue;
      for(const key of new Set([...tokens,id.toLowerCase()])){
        if(!result.has(key))result.set(key,[]);
        result.get(key).push(c);
      }
    }
  }
  for(const [key,input] of mixes){
    if(input&&result.has(input)&&!result.has(key))result.set(key,result.get(input));
  }
  return result;
}
function asColor(v){
  const c=v?.color??v;
  const rgb=[c?.r??c?.x??c?.[0],c?.g??c?.y??c?.[1],c?.b??c?.z??c?.[2]];
  if(rgb.every(n=>n>=0&&n<=1&&Number.isFinite(n)))return rgb;
}

// A narrow WGSL data-flow reader. Keep bindings, not a bag of identifier
// fragments: a branch-local colour and an unrelated module constant must not
// contribute to one another. Unresolved expressions use the old mask path.
function bindings(material){
  if(typeof material.surface!=='string'||material.surface.length>262144)return;
  const global={names:new Map()},functions=new Map(),surface=[];
  let budget=1<<20;
  function read(source,module){
    const body=strip(source).replace(/^[ \t]*#[^\n]*/gm,'')+';';
    const stack=[module?global:{names:new Map(),parent:global}];
    for(const [,text,stop] of body.matchAll(/([^;{}]*)([;{}])/g)){
      const scope=stack.at(-1);
      if(stop==='}'){
        if(stack.length===1)return false;
        stack.pop();continue;
      }
      if(stop==='{'){
        if(stack.length>48)return false;
        const child={names:new Map(),parent:scope};
        stack.push(child);
        const fn=module&&scope===global&&text.match(/\bfn\s+(\w+)\s*\(([^()]*)\)/);
        if(fn){
          for(const [,arg] of fn[2].matchAll(/(\w+)\s*:/g))child.names.set(arg,null);
          functions.set(fn[1],functions.has(fn[1])?null:child);
          child.results=new Map();
        }
        continue;
      }
      if(text.length>8192)return false;
      const src=text.trim().replace(/\s+/g,' ').replace(/^\(\s*\*\s*(\w+)\s*\)\s*\./,'$1.');
      const uninitialized=src.match(/^var (\w+)\s*:[^=]+$/);
      if(uninitialized){scope.names.set(uninitialized[1],null);continue;}
      if(scope.results&&/^return /.test(src)){
        scope.returned=scope.returned!==undefined?null:src.slice(7).trim();continue;
      }
      const m=src.match(/^(?:(let|var|const) )?(\w+)(?:\s*\.\s*(\w+))?(?:\s*:\s*[^=]+)?\s*=\s*(.+)$/);
      if(!m)continue;
      const [,decl,id,member,rhs]=m;
      const entry={scope,id,member,rhs:rhs.replace(/\s/g,''),pos:module?-1:surface.length};
      if(decl)scope.names.set(id,scope.names.has(id)?null:entry);
      if(scope.results&&member){
        const key=id+'.'+member;
        scope.results.set(key,scope.results.has(key)?null:entry);
      }
      if(!module)surface.push(entry);
    }
    return stack.length===1;
  }
  for(const m of Array.isArray(material.modules)?material.modules.slice(0,64):[]){
    if(typeof m?.code!=='string')continue;
    if((budget-=m.code.length)<0||!read(m.code,true))return;
  }
  if(!read(material.surface,false)||surface.length>4096)return;
  return {surface,functions};
}
function binding(at,name){
  for(let s=at.scope;s;s=s.parent){
    if(!s.names.has(name))continue;
    const ref=s.names.get(name);
    if(!ref||ref.pos<=at.pos)return ref;
  }
}
function argsOf(expr,op){
  if(!expr.startsWith(op+'('))return;
  let start=op.length+1,depth=0;
  const args=[];
  for(let i=start;i<expr.length;i++){
    if(expr[i]==='(')depth++;
    if(!depth&&(expr[i]===','||expr[i]===')')){
      args.push(expr.slice(start,i));
      if(expr[i]===')')return args;
      start=i+1;
    }
    if(expr[i]===')')depth--;
  }
}
function smooth(a,b,x){
  const t=Math.min(1,Math.max(0,(x-a)/(b-a)));
  return t*t*(3-2*t);
}
const scalar=new RegExp('^-?'+number+'f?$');
const numeric=s=>scalar.test(s)?Number(s.replace(/f$/,'')):NaN;
// Recover the initial colour of a layer before per-pixel detail. Resolve
// exact struct return members and local mix inputs. Unknown detail weights
// use the midpoint of the two declared colours, as in the literal path.
function layerColor(entry,functions){
  let budget=64;
  function resolve(expr,at,depth){
    if(--budget<0||depth>12||!expr)return;
    if(expr.startsWith('vec3'))return literalColor(expr);
    const mix=argsOf(expr,'mix');
    if(mix?.length===3){
      const a=resolve(mix[0],at,depth+1),b=resolve(mix[1],at,depth+1);
      if(!a||!b)return;
      let w=numeric(mix[2]);
      if(!(w>=0&&w<=1))w=.5;
      return a.map((v,i)=>v+(b[i]-v)*w);
    }
    const ref=expr.match(/^(\w+)(?:\.(\w+))?(?:\*.*)?$/);
    if(!ref)return;
    let source=binding(at,ref[1]);
    if(!source)return;
    if(ref[2]){
      const call=source.rhs.match(/^(\w+)\(/);
      const fn=call&&functions.get(call[1]);
      source=fn?.results.get(fn.returned+'.'+ref[2]);
      if(!source)return;
    }
    const c=resolve(source.rhs,source,depth+1);
    if(!c)return;
    // Retain a multiplicative linear tint applied to a helper's result.
    const tint=expr.match(/^[\w.]+\*(vec3(?:f|<f32>)\([^()]+\))(?:\*|$)/);
    if(!tint)return c;
    const scale=literalColor(tint[1]);
    if(scale)return c.map((v,i)=>v*scale[i]);
  }
  return entry&&resolve(entry.rhs,entry,0);
}
function normFactor(data){
  if(data instanceof Uint8Array||data instanceof Uint8ClampedArray)return 1/255;
  if(data instanceof Uint16Array)return 1/65535;
  if(data instanceof Float32Array||data instanceof Float64Array)return 1;
}
// Resolve the low frequency scalar field in a centered altitude perturbation.
// Only reuse the same validated, repeating CPU texture as the fine detail.
// Unsupported expressions keep their neutral contribution.
function macroField(entry,layer){
  if(!layer?.fn||!layer.image?.data||!entry)return;
  const mix=entry.rhs.match(/^(\w+)\*([\d.]+)\+(\w+)\*([\d.]+)$/);
  if(!mix||Math.abs(Number(mix[2])+Number(mix[4])-1)>1e-5)return;
  const {width:w,height:h,data}=layer.image;
  function read(id,weight){
    const ref=binding(entry,id);
    if(!ref||!Number.isFinite(weight)||weight<=0)return;
    const m=ref.rhs.match(/^(\w+)\(\(mat2x2f\(([-+\d.eE]+),([-+\d.eE]+),([-+\d.eE]+),([-+\d.eE]+)\)\*\((\w+)\)\)\/([\d.]+)\)\.([rgbaxyzw])$/);
    if(!m||m[1]!==layer.fn||m[6]!==layer.uv||!(+m[7]>layer.period))return;
    const coord=binding(ref,m[6]),pos=coord?.rhs.match(/^(\w+)\.xz$/);
    if(!pos||!/^\w+\.(?:P|worldPos|worldPosition)$/.test(binding(coord,pos[1])?.rhs))return;
    const [a,b,c,d]=m.slice(2,6).map(Number);
    if(![a,b,c,d,+m[7]].every(Number.isFinite)||Math.abs(a*d-b*c)<1e-6)return;
    const channel='xyzwrgba'.indexOf(m[8])%4,period=+m[7];
    const get=(x,z)=>data[4*((z%h)*w+x%w)+channel];
    return (x,z)=>{
      let u=(a*x+c*z)/period,v=(b*x+d*z)/period;
      u=(u-Math.floor(u))*w+w-.5;v=(v-Math.floor(v))*h+h-.5;
      const ix=Math.floor(u),iz=Math.floor(v);u-=ix;v-=iz;
      return weight/255*((1-v)*((1-u)*get(ix,iz)+u*get(ix+1,iz))+
        v*((1-u)*get(ix,iz+1)+u*get(ix+1,iz+1)));
    };
  }
  const f=read(mix[1],+mix[2]),g=read(mix[3],+mix[4]);
  if(f&&g)return (x,z)=>f(x,z)+g(x,z);
}
function terrainWeight(entry,field,count,layer){
  const expr=entry?.rhs;
  if(!expr)return;
  const clamp=argsOf(expr,'clamp');
  const body=clamp?.length===3&&numeric(clamp[1])===0&&numeric(clamp[2])===1&&expr==='clamp('+clamp.join(',')+')'
    ?clamp[0]:expr.match(/^(?:sat|saturate)\((.+)\)$/)?.[1]??expr;
  let elevation,incline,extra,macro;
  function height(id){
    const h=id.includes('.')?{scope:entry.scope,pos:entry.pos,rhs:id}:binding(entry,id);
    const p=h?.rhs.match(/^(\w+(?:\.\w+)?)\.y$/)?.[1];
    return !!p&&/^\w+\.(?:P|position|worldPos|worldPosition)$/.test(p.includes('.')?p:binding(h,p)?.rhs);
  }
  // Split additive terms only at top level, never inside smoothstep().
  const terms=[];
  let start=0,level=0;
  for(let i=0;i<body.length;i++){
    if(body[i]==='(')level++;
    if(body[i]===')')level--;
    if(body[i]==='+'&&!level){terms.push(body.slice(start,i));start=i+1;}
  }
  terms.push(body.slice(start));
  if(level!==0||terms.length>3||(terms.length>1&&body===expr))return;
  for(const term of terms){
    const ramp=argsOf(term,'smoothstep');
    if(ramp?.length===3&&term==='smoothstep('+ramp.join(',')+')'){
      const a=numeric(ramp[0]),b=numeric(ramp[1]);
      if(!Number.isFinite(a)||!Number.isFinite(b)||a===b)return;
      // Neutral offset when the shader's texture cannot be reconstructed.
      const input=ramp[2].match(/^([\w.]+)(?:\+\((\w+)-(?:0?\.50*)\)\*([\d.]+))?$/);
      if(!input)return;
      if(height(input[1])&&!elevation){
        if(input[2]){
          const perturb=binding(entry,input[2]);
          if(!perturb||scalar.test(perturb.rhs)||!Number.isFinite(numeric(input[3])))return;
          const signal=macroField(perturb,layer);
          if(signal)macro=(x,z)=>(signal(x,z)-.5)*Number(input[3]);
        }
        elevation=[a,b];continue;
      }
      const slope=binding(entry,input[1]);
      const n=slope?.rhs.match(/^1(?:\.0*)?-(\w+(?:\.\w+)?)\.y$/)?.[1];
      const normal=n&&(n.includes('.')?n:binding(slope,n)?.rhs);
      if(incline||input[2]||!normal||!(/^\w+\.(?:normal|worldNormal|N)$/.test(normal)||
        /^normalize\(vec3f\((\w+)\.x,sqrt\(max\(1(?:\.0*)?-\1\.x\*\1\.x-\1\.y\*\1\.y,[\d.]+\)\),\1\.y\)\)$/.test(normal)))return;
      incline=[a,b];continue;
    }
    const scaled=term.match(/^(\w+)\*([\d.]+)$/);
    if(!scaled||extra)return;
    const channel=binding(entry,scaled[1]);
    const gate=channel?.rhs.match(/^\w+\.[xyzw]\*smoothstep\(([^,]+),([^,]+),(\w+)\)$/);
    const data=field[scaled[1]],factor=normFactor(data);
    if(!gate||!height(gate[3])||!factor||data.length!==count||data===field.heights)return;
    const a=numeric(gate[1]),b=numeric(gate[2]),gain=numeric(scaled[2]);
    if(![a,b,gain].every(Number.isFinite)||a===b)return;
    extra={a,b,gain,data,factor};
  }
  if(!elevation&&!incline)return;
  return {elevation,incline,extra,macro};
}

// Trace only assignments contributing to the declared surface colour.
// Only the first operand of a sequence of overlays can be the substrate.
function substrate(material,field,count,layer){
  const graph=bindings(material);
  if(!graph)return;
  const {surface,functions}=graph;
  const outputs=surface.filter(x=>/^(?:albedo|baseColor|diffuseColor)$/.test(x.member));
  if(outputs.length!==1)return;
  const sink=outputs[0],live=new Map(),masks=new Map(),ramps=new Map();
  let result;
  function link(at,input,primary){
    const id=input.match(/^(\w+)(?:\*.*)?$/)?.[1];
    const ref=id&&binding(at,id);
    if(ref)live.set(ref,primary||live.get(ref)||false);
    return ref;
  }
  for(let i=sink.pos;i>=0;i--){
    const at=surface[i],target=binding(at,at.id);
    if(at!==sink&&(at.member||!live.has(target)))continue;
    const primary=at===sink||live.get(target);
    // Branch-local assignments may be skipped. Only an unconditional
    // assignment kills the preceding definition outside that branch.
    if(target?.scope===at.scope)live.delete(target);
    const mix=argsOf(at.rhs,'mix');
    if(mix?.length!==3){link(at,at.rhs,primary);continue;}
    const low=link(at,mix[0],primary),high=link(at,mix[1],false);
    const mask=argsOf(mix[2],'max')?.[0]??mix[2];
    const channel=mask.match(/^(\w+?)(?:_?(?:W|Mask|Weight|Coverage))$/i);
    const factor=channel&&binding(at,mask);
    if(factor&&high){
      let color=layerColor(high,functions);
      // A conditional overlay may initialize a colour and its mask to
      // placeholders, then compute both in the same guarded block.
      if(!color&&numeric(factor.rhs)===0){
        const writers=surface.slice(high.pos+1,i).filter(w=>!w.member&&w.id===high.id&&binding(w,w.id)===high);
        if(writers.length===1&&surface.some(w=>w.scope===writers[0].scope&&w.id===mask&&
          w.pos>factor.pos&&w.pos<i&&binding(w,mask)===factor))color=layerColor(writers[0],functions);
      }
      if(color){
        const key=channel[1].toLowerCase(),others=masks.get(key);
        masks.set(key,others===undefined||others?.every((x,j)=>x===color[j])?color:null);
        // Preserve authored thresholds when a coverage channel passes through
        // smoothstep. Require each unknown perturbation to be centered.
        const ramp=argsOf(factor.rhs,'smoothstep');
        if(ramp?.length===3&&/^\w+\.[xyzw](?:\+\(\w+(?:\.[xyzw])?-(?:0?\.50*)\)\*[\d.]+)*$/.test(ramp[2])){
          const a=numeric(ramp[0]),b=numeric(ramp[1]);
          if(a>=0&&a<b&&b<=1)ramps.set(key,ramps.has(key)?null:[a,b]);
        }
      }
    }
    if(!primary||!low||!high||(at!==target&&at!==sink)||at.rhs!=='mix('+mix.join(',')+')')continue;
    const control=/^\w+$/.test(mix[2])?binding(at,mix[2]):{scope:at.scope,pos:at.pos,rhs:mix[2]};
    const weight=terrainWeight(control,field,count,layer);
    if(!weight)continue;
    const base=layerColor(low,functions),top=layerColor(high,functions);
    if(!base||!top)continue;
    if(result)return;
    result={base,top,...weight,masks,ramps};
  }
  return result;
}
function layers(field,material,count,layer){
  const explicit=asColor(field.baseColor);
  const blend=!explicit&&substrate(material,field,count,layer);
  const table=blend?null:palette(material);
  const lookup=key=>asColor(field.palette?.[key])??(blend?blend.masks.get(key.toLowerCase()):average(table.get(key.toLowerCase())||[]));
  const layers=[];
  for(const [key,data] of Object.entries(field)){
    if(data===field.heights||!ArrayBuffer.isView(data)||data.length!==count)continue;
    const factor=normFactor(data);
    if(!factor||data===blend?.extra?.data)continue;
    const name=key.replace(/_?(mask|weight|coverage)$/i,'');
    const color=lookup(name);
    if(color&&name.length>1)layers.push({data,factor,color,ramp:!field.palette&&blend?.ramps?.get(name.toLowerCase())});
    if(layers.length>16)return;
  }
  if(!layers.length&&!blend)return;
  // Mask channels need an independently known substrate for uncovered samples.
  // Never assign a guessed RGB to a missing material.
  let base=explicit??blend?.base;
  for(const name of ['base','ground','grass','vegetation','meadow','soil','earth','dirt','sand','rock']){
    if(base)break;
    const candidate=lookup(name);
    if(candidate&&!layers.some(l=>l.color.every((x,i)=>x===candidate[i])))base=candidate;
  }
  if(!base)return;
  return {base,layers,blend};
}
function layout(field){
  const size=field.res??field.resolution,step=field.texel??field.cellSize;
  const x0=field.origin?.x??field.origin,z0=field.origin?.z??field.origin;
  if(!Number.isSafeInteger(size)||size<3||!Number.isFinite(step)||step<=0||
    !Number.isFinite(x0)||!Number.isFinite(z0)||!ArrayBuffer.isView(field.heights)||
    field.heights.length!==size*size||typeof field.heightAt!=='function')return;
  // Verify both storage order and sample positions against the author's own
  // sampler. Support texel-centred fields as well as samples placed on corners.
  const edge=size-2,mid=Math.floor(edge/2);
  for(const offset of [.5,0]){
    let ok=true;
    for(const [x,z] of [[0,0],[edge,0],[0,edge],[mid,mid],[edge,mid],[mid,edge]]){
      const h=field.heights[z*size+x],actual=field.heightAt(x0+(x+offset)*step,z0+(z+offset)*step);
      if(!Number.isFinite(h)||!Number.isFinite(actual)||Math.abs(actual-h)>1e-4*(1+Math.abs(h))){ok=false;break;}
    }
    if(ok)return {size,step,x0,z0,offset};
  }
}
function sample(data,k,size,u,v){
  const a=data[k]*(1-u)+data[k+1]*u;
  const b=data[k+size]*(1-u)+data[k+size+1]*u;
  return a*(1-v)+b*v;
}
export function terrainSurface(field,material,geometry,T,layer){
  const grid=layout(field);
  if(!grid)return;
  const {size,step,x0,z0,offset}=grid;
  const splat=layers(field,material,size*size,layer);
  if(layer&&splat?.blend?.macro)layer.macroResolved=true;
  const positions=geometry.attributes.position.array;
  const normals=new Float32Array(positions.length);
  let colors=splat&&new Float32Array(positions.length);
  for(let j=0;j<positions.length;j+=3){
    const fx=Math.min(size-1,Math.max(0,(positions[j]-x0)/step-offset));
    const fz=Math.min(size-1,Math.max(0,(positions[j+2]-z0)/step-offset));
    const x=Math.min(size-2,Math.floor(fx)),z=Math.min(size-2,Math.floor(fz));
    const u=fx-x,v=fz-z,k=z*size+x;
    // Compute derivatives in the source lattice, independent of the LOD tile.
    // Identical edge positions now yield identical shading on both tiles.
    const sx=x>0?1:0,ex=x<size-2?1:0,sz=z>0?1:0,ez=z<size-2?1:0;
    const dx=(sample(field.heights,k-sx,size,u,v)-sample(field.heights,k+ex,size,u,v))/(step*(sx+ex));
    const dz=(sample(field.heights,k-sz*size,size,u,v)-sample(field.heights,k+ez*size,size,u,v))/(step*(sz+ez));
    const length=Math.sqrt(dx*dx+1+dz*dz);
    if(!Number.isFinite(length))return;
    normals[j]=dx/length;normals[j+1]=1/length;normals[j+2]=dz/length;
    if(!colors)continue;
    let sum=0,r=0,g=0,b=0;
    for(const {data,factor,color,ramp} of splat.layers){
      let w=sample(data,k,size,u,v)*factor;
      if(!(w>=0&&w<=1)){colors=undefined;break;}
      if(ramp)w=smooth(ramp[0],ramp[1],w);
      sum+=w;r+=w*color[0];g+=w*color[1];b+=w*color[2];
    }
    if(!colors)continue;
    const rest=Math.max(0,1-sum),denom=Math.max(1,sum);
    const {base,blend}=splat;
    if(blend&&rest>0){
      const {elevation,incline,extra,top}=blend;
      const h=sample(field.heights,k,size,u,v);
      const dh=blend.macro?blend.macro(positions[j],positions[j+2]):0;
      let w=elevation?smooth(elevation[0],elevation[1],h+dh):0;
      if(incline)w+=smooth(incline[0],incline[1],1-1/length);
      if(extra){
        const value=sample(extra.data,k,size,u,v)*extra.factor;
        if(!(value>=0&&value<=1)){colors=undefined;break;}
        w+=smooth(extra.a,extra.b,h)*extra.gain*value;
      }
      const t=rest*Math.min(1,Math.max(0,w));
      r+=(top[0]-base[0])*t;g+=(top[1]-base[1])*t;b+=(top[2]-base[2])*t;
    }
    colors[j]=(r+base[0]*rest)/denom;
    colors[j+1]=(g+base[1]*rest)/denom;
    colors[j+2]=(b+base[2]*rest)/denom;
  }
  geometry.setAttribute('normal',new T.BufferAttribute(normals,3));
  if(colors)geometry.setAttribute('color',new T.BufferAttribute(colors,3));
  return !!colors;
}
