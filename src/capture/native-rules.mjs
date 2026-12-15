import {matchNodes} from './native-control-effects.mjs';
import {panelData} from './native-collection.mjs';
import {progressData} from './native-course.mjs';

function serialize(writer,scene,camera,app,win,source,find){
  const p=source.program, nodes=p.nodes.slice(),vars=p.vars.slice(),values=[],bindings=[];
  const accesses=new Set(p.nodes.filter(n=>n.op==='get').map(n=>p.nodes[n.a[1]]?.s));
  const queries=new Set();
  for(const call of p.nodes)if(call.op==='call'){
    const target=p.nodes[call.a[0]],arg=p.nodes[call.a[1]];
    if(target?.op==='get'&&p.nodes[target.a[1]]?.s==='querySelector'&&arg?.op==='str')queries.add(arg.s);
  }
  const cached=new Map(), links=new Map(), native=new Map(matchNodes(writer,scene,camera,app).map(([v,id])=>[v,id]));
  const vec=v=>({x:v.x,y:v.y,z:v.z}),rgb=v=>({r:v.r,g:v.g,b:v.b});
  let missing=0;
  const groups=new Map(),uniforms=new Map(),uniformSets=new Map();
  native.set(app.camera,writer.objects.get(camera));
  app.scene.traverse(o=>{
    if(!native.get(o))return;
    const id=native.get(o),program=writer.nodes?.[+id.slice(1)]?.program;
    if(o.material?.uniforms){
      const table=o.material.uniforms;
      const list=uniformSets.get(table)||{};
      uniformSets.set(table,list);
      for(const [name,u] of Object.entries(table)){
        const v=u?.value;
        const size=Number.isFinite(v)?1:v?.isVector2?2:v?.isVector3||v?.isColor?3:v?.isVector4?4:0;
        if(!size)continue;
        const clock=size===1&&!!program?.timeLabels?.includes(name);
        const property=program?.uniforms?.find(x=>x.label===name&&x.size===size)?.property;
        list[name]=u;
        if(!clock&&!property)continue;
        uniforms.set(u,{name,value:v});
        if(!links.has(u))links.set(u,[]);
        // The same uniform can occupy different slots in multiple materials.
        links.get(u).push({node:id,isClock:clock,property:property||'',size});
      }
    }
    for(const k of [o.geometry,o.geometry?.attributes?.position,o.material]){
      if(!k)continue;
      if(!links.has(k))links.set(k,[]);
      links.get(k).push(native.get(o));
    }
  });
  const emit=node=>nodes.push(node)-1, ref=n=>emit({op:'ref',n});
  // Serialise each lexical environment once. A pulse and a following update must
  // see the same counter even when both are reached through nested callbacks.
  function closure({group:g,key},depth){
    if(!groups.has(g)){
      const memo=emit({op:'memo'}),offset=nodes.length,f=g.program;
      groups.set(g,memo);
      // Include transitive helpers of active methods, but don't capture the
      // large setup buffers held only by unrelated construction methods.
      const helpers=new Map(f.nodes[f.root].a.map(i=>[f.nodes[i].s,i]));
      const live=new Set(),seen=new Set(),stack=[];
      f.methodNames.forEach((k,i)=>{if(k===key||accesses.has(k))stack.push(f.methods[i]);});
      while(stack.length){
        const i=stack.pop(),n=f.nodes[i];
        if(!n||seen.has(i))continue;
        seen.add(i);
        if(n.op==='id'){
          live.add(n.s);
          if(helpers.has(n.s))stack.push(helpers.get(n.s));
        }
        if(n.op==='get')accesses.add(f.nodes[n.a[1]]?.s);
        for(const child of n.a||[])stack.push(child);
      }
      for(const n of f.nodes)emit({...n,a:n.a?.map(i=>i<0?i:i+offset)});
      const methods=emit({op:'obj',keys:f.methodNames,a:f.methods.map(i=>i+offset)});
      const ret=emit({op:'return',a:[methods]});
      const factory=emit({op:'fn',keys:f.vars,a:[emit({op:'block',a:[offset+f.root,ret]})]});
      nodes[memo].a=[emit({op:'call',a:[factory,...g.data.map((x,i)=>live.has(f.vars[i])?value(x,depth+1):-1)]})];
    }
    return emit({op:'get',a:[groups.get(g),emit({op:'str',s:key})]});
  }
  function value(v,depth=0){
    if(nodes.length>85000||depth>28)throw Error('原生表达式数据超限');
    if(v==null)return emit({op:'null'});
    if(typeof v==='number')return emit({op:'num',n:Number.isFinite(v)?v:0});
    if(typeof v==='boolean')return emit({op:'bool',n:+v});
    if(typeof v==='string')return emit({op:'str',s:v});
    if(typeof v==='function'){
      const f=win.__tuClosures?.get(v);
      if(!f){missing++;return emit({op:'null'});}
      return closure(f,depth);
    }
    if(cached.has(v))return ref(cached.get(v));
    if(typeof v.Vector3==='function'&&v.MathUtils&&v.REVISION)return emit({op:'id',s:'THREE'});
    const type=Object.prototype.toString.call(v);
    if(type==='[object Promise]')return emit({op:'null'});
    const array=Array.isArray(v)||ArrayBuffer.isView(v);
    const node={op:array?'arr':'obj',s:'data'},index=emit(node);
    cached.set(v,index);
    let data=v,bind='';
    if(type==='[object Set]'){
      node.op='setData';
      node.a=Array.from(v,x=>value(x,depth+1));
      return index;
    }else if(v.nodeType===1&&v.ownerDocument===win.document){
      const key=find(v)?.r?.key;
      if(key){bind='text';links.set(v,[key]);}
      data=v.childElementCount?{}:{textContent:v.textContent};
      if(accesses.has('hidden'))data.hidden=!!v.hidden;
      if(accesses.has('disabled')&&'disabled' in v)data.disabled=!!v.disabled;
      if(queries.size&&v.querySelector){
        const matches=Object.create(null);
        for(const selector of queries)try{
          const el=v.querySelector(selector);
          if(el&&el!==v)matches[selector]=el;
        }catch{}
        if(Object.keys(matches).length)data['#query']=matches;
      }
    }else if(uniformSets.has(v))data=uniformSets.get(v);
    else if(uniforms.has(v)){bind='uniform';data=uniforms.get(v);}
    else if(v.isScene){
      bind='scene'; data={fog:v.fog?{color:rgb(v.fog.color),density:v.fog.density,near:v.fog.near,far:v.fog.far}:null,
        background:{...(v.background?.isColor?rgb(v.background):{}),isTexture:!!(v.background?.isTexture||scene.background?.isTexture)},environmentIntensity:v.environmentIntensity,
        backgroundIntensity:v.background?.isTexture?v.backgroundIntensity:scene.backgroundIntensity};
    }else if(v.isObject3D){
      bind=v.isCamera?'camera':v.isLight?'light':'transform';
      data={position:v.position,rotation:v.rotation,scale:v.scale,visible:v.visible};
      if(accesses.has('material')&&v.material?.isMaterial)data.material=v.material;
      if(accesses.has('geometry')&&v.geometry)data.geometry=v.geometry;
      if(v.isInstancedMesh)Object.assign(data,{count:v.count,capacity:v.instanceMatrix.count,instanceMatrix:{}});
      if(v.isCamera)data.fov=v.fov;
      if(v.isLight)Object.assign(data,{intensity:v.intensity,color:v.color,decay:v.decay,target:v.target,shadow:{}});
    }else if(v.isMaterial){
      bind='material';data={color:v.color,emissive:v.emissive,emissiveIntensity:v.emissiveIntensity,opacity:v.opacity};
      if(uniformSets.has(v.uniforms))data.uniforms=v.uniforms;
    }else if(v.isBufferAttribute){
      bind='attribute';data={array:v.array,count:v.count,itemSize:v.itemSize};
    }else if(v.isBufferGeometry){
      bind='geometry';data={drawRange:{start:v.drawRange.start,count:Number.isFinite(v.drawRange.count)?
          v.drawRange.count:v.index?.count??v.attributes.position?.count??0}};
      if(accesses.has('attributes')&&v.attributes?.position)data.attributes={position:v.attributes.position};
    }else if(v.isEuler)data={...vec(v),order:v.order};
    else if(v.isVector3)data=vec(v);
    else if(v.isVector4)data={...vec(v),w:v.w};
    else if(v.isVector2)data={x:v.x,y:v.y};
    else if(v.isColor)data=rgb(v);
    else if(!array&&type!=='[object Object]')throw Error('不支持的控制器对象 '+type);
    if(bind){
      const targets=native.has(v)?[native.get(v)]:links.get(v)||[];
      const key='#bound'+bindings.length;
      if(!targets.length)bindings.push({kind:bind,key});
      else for(const id of targets)bindings.push({kind:bind,key,...(typeof id==='object'?id:{node:id})});
      vars.push(key); // append bindings after all ordinary graph initializers
      bindings[bindings.length-1].index=index;
    }
    if(array){
      if(type==='[object Float32Array]')node.op='float32';
      node.a=Array.from(v,x=>value(x,depth+1));
    }
    else{
      node.keys=Object.keys(data).filter(k=>typeof data[k]!=='function'||accesses.has(k));
      node.a=node.keys.map(k=>value(data[k],depth+1));
    }
    return index;
  }
  for(const x of source.data)values.push(value(x));
  for(const b of bindings)if(b.index!==undefined){values.push(ref(b.index));delete b.index;}
  if(source.graphics&&typeof source.graphics.requestShadow==='function'){
    vars.push('graphics');
    // Mirror the primitive options actually read by the expression graph.
    const settings={'#requestShadow':false};
    for(const k of accesses){
      const descriptor=Object.getOwnPropertyDescriptor(source.graphics,k);
      if(descriptor&&['boolean','number','string'].includes(typeof descriptor.value))settings[k]=descriptor.value;
    }
    values.push(value(settings));
  }
  if(missing)writer.warn('控制器中有 '+missing+' 个外部回调不在可转换表达式子集中。');
  const events=[];
  for(const {target,type,method} of source.events||[]){
    if(!target)continue;
    const row=find(target)?.r;
    if(row?.key)events.push({key:row.key,id:row.id,type,method});
    else writer.warn('未找到 '+type+' 事件对应的原生界面控件。');
  }
  return {program:{nodes,vars,values,root:p.root},bindings,events,preview:p.methodNames.includes('preview'),
    maxDelta:win.__tuFrameLimits?.update||0,previewDelta:win.__tuFrameLimits?.preview||0,
    previewInterval:win.__tuFrameLimits?.previewInterval||0,
    environment:scene.environmentIntensity??1,background:scene.backgroundIntensity??1};
}
// Measure how flex layout reallocates space as the status string grows.
// Length samples are in CSS pixels. At runtime use per-glyph advances from
// the source font, so translated labels and changing counters reflow too.
function flexRows(win,fields,bar,find,program){
  if(fields.length!==3||fields[0].parentElement!==fields[1].parentElement||fields[2].parentElement!==bar.parentElement)return;
  const [label,value,hint]=fields,host=bar.parentElement,line=label.parentElement;
  if(!find(line)||!find(host)||value.children.length||label.children.length)return;
  const ctx=win.document.createElement('canvas').getContext('2d'),style=win.getComputedStyle(value);
  ctx.font=style.fontWeight+' '+style.fontSize+' '+style.fontFamily;
  const width=s=>ctx.measureText(s).width,original=value.textContent;
  const chars=Array.from(new Set(('0123456789 .-/+%'+original+program.nodes.filter(x=>x.op==='str').map(x=>x.s).join('')).split(''))).slice(0,2048);
  const samples=[],css=win.getComputedStyle(host);
  function sample(){
    const bounds=host.getBoundingClientRect();
    const boxes=[line,label,value,bar,hint].map(e=>{
      const b=e.getBoundingClientRect(),p=e.parentElement.getBoundingClientRect(),s=win.getComputedStyle(e.parentElement);
      return {x:b.left-p.left-parseFloat(s.borderLeftWidth),y:b.top-p.top-parseFloat(s.borderTopWidth),w:b.width,h:b.height};
    });
    samples.push({extent:width(value.textContent),height:bounds.height,boxes});
  }
  try{
    sample();
    const parts=original.match(/^(.*?)(\d+)(.*)$/);
    if(parts)for(const n of [1,2,3,4]){value.textContent=parts[1]+'0'.repeat(n)+parts[3];sample();}
    for(let i=1;i<=22;i++){value.textContent=original+'0'.repeat(i);sample();}
  }finally{value.textContent=original;}
  if(!samples.every(s=>s.height>0&&s.boxes.every(b=>b.h>0&&b.w>0)))return;
  return {host:find(host).r.key,line:find(line).r.key,chars:chars.join(''),widths:chars.map(width),samples};
}
export function probeRules({writer,scene,camera,app,profile,read,live,step,controls,shown,win,input,hidden}){
  const controller=win.__tuController;
  if(!controller?.data.includes(app.camera)||(!controller.setHud&&!controller.data.includes(app.scene)))return;
  const find=e=>controls.find(c=>live(c)===e);
  const rules=serialize(writer,scene,camera,app,win,controller,find);
  const bar=win.document.querySelector('progress'),host=bar?.parentElement;
  const fields=host?[...host.querySelectorAll('span,strong,p')].filter(x=>shown(x)&&read(x)):[];
  if(host&&find(host))rules.progress=progressData(bar,find(host));
  if(bar)rules.flex=flexRows(win,fields,bar,find,controller.program);
  rules.fields=fields.map(el=>{
    const b=el.getBoundingClientRect(),parent=el.parentElement.getBoundingClientRect(),s=win.getComputedStyle(el);
    return {key:find(el)?.r.key,owner:find(el.parentElement)?.r.key,font:parseFloat(s.fontSize),bold:+s.fontWeight>=600,
      right:s.textAlign==='right',x:(b.left-parent.left)/parent.width,y:(b.top-parent.top)/parent.height,
      w:b.width/parent.width,h:b.height/parent.height,color:s.color.match(/[\d.]+/g)?.map((v,i)=>+v/(i<3?255:1))};
  });
  profile.keys=controller.program.keys.map(source=>({source,code:source===' '?'Space':source.toLowerCase().startsWith('arrow')?
    'Arrow'+source[5].toUpperCase()+source.slice(6):/^Key[A-Z]$/.test(source)?source[3]:/^Digit\d$/.test(source)?source[5]:
    /^Shift(?:Left|Right)$/.test(source)?source.slice(5)+'Shift':source.length===1?source.toUpperCase():source}));
  if(!profile.keys.length)return;
  profile.rules=rules;
  if(controller.setHud)return {profile,motion:[]};
  // Exercise a held direction only after copying all initialization values.
  const key=profile.keys.find(k=>/^Arrow/.test(k.code));
  if(key){input(key.code,true);step(14);input(key.code,false);}
  if(typeof controller.finish==='function'){
    for(const success of [false,true]){
      controller.finish(success,'__title__','__detail__');
      const button=hidden.find(c=>c.r.kind==='button'&&shown(live(c))&&live(c).parentElement?.textContent.includes('__title__'));
      if(!button)break;
      const el=live(button),panel=el.parentElement,layer=panel?.parentElement;
      if(!find(panel)||!find(layer))break;
      Object.assign(rules,{again:button.r.id,againKey:button.r.key,panel:find(panel).r.key,overlay:find(layer).r.key});
      rules.backdrop=win.getComputedStyle(layer).backgroundColor.match(/[\d.]+/g)?.map((x,i)=>+x/(i<3?255:1));
      rules[success?'win':'loss']=panelData(el,read,[],NaN);
      const detail=[...panel.children].find(e=>read(e)==='__detail__');
      if(detail&&rules[success?'win':'loss']){
        const style=win.getComputedStyle(detail),ctx=docCanvas(win);
        ctx.font=style.fontWeight+' '+style.fontSize+' '+style.fontFamily;
        const width=detail.getBoundingClientRect().width;
        // Use one and two lines of the actual font to derive line height
        // and the automatic panel size without binding to a result string.
        detail.textContent='文'.repeat(Math.min(512,Math.ceil(width/Math.max(1,ctx.measureText('文').width)*1.4)));
        const tall=panelData(el,read,[],NaN);
        if(tall){tall.labels.forEach((b,i)=>b.text=rules[success?'win':'loss'].labels[i]?.text);rules[success?'winTall':'lossTall']=tall;}
      }
    }
  }
  return {profile,motion:[]};
}
function docCanvas(win){return win.document.createElement('canvas').getContext('2d');}
