// Determine the message schema from actual DOM input and Worker requests. Both axes
// must be independently reproduced by a second gesture before we install a driver.
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const clone = value => JSON.parse(JSON.stringify(value));
const at = (obj, path) => path.reduce((value, key) => value?.[key], obj);
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const records = () => Array.from(window.__THREE_UNITY_WORKERS__?.values() || []);
function latest(url) {
  return records().filter(r => r.request && r.response && new URL(r.url, location.href).pathname === url)
    .sort((a,b) => b.sequence-a.sequence)[0];
}
async function changed(url, before, timeout=7000) {
  const start=performance.now();
  while(performance.now()-start<timeout) {
    const next=latest(url);
    if(next && next.sequence!==before)return next;
    await delay(50);
  }
}
function walk(value, visit, path=[]) {
  if(visit(value,path)===false || !value || typeof value!=='object' || ArrayBuffer.isView(value))return;
  for(const key of Object.keys(value))walk(value[key],visit,[...path,key]);
}
async function gesture(canvas, points) {
  const rect=canvas.getBoundingClientRect(), samples=[];
  for(let i=0;i<points.length;i++) {
    const [x,y]=points[i], end=i===points.length-1;
    const e=new PointerEvent(!i?'pointerdown':end?'pointerup':'pointermove',{
      bubbles:true,cancelable:true,isPrimary:true,pointerId:193,pointerType:'pen',
      button:(!i||end)?0:-1,buttons:end?0:1,pressure:(i%3+1)/4,
      clientX:rect.left+x*rect.width,clientY:rect.top+y*rect.height
    });
    samples.push({x:(e.clientX-rect.left)/rect.width,y:(e.clientY-rect.top)/rect.height,time:e.timeStamp,pressure:e.pressure});
    canvas.dispatchEvent(e);
    await delay(4);
  }
  return samples;
}
function affine(a,b,tolerance) {
  const mean=xs=>xs.reduce((s,x)=>s+x,0)/xs.length, x=mean(a),y=mean(b);
  const variance=a.reduce((s,v)=>s+(v-x)**2,0);
  if(variance<1e-6)return;
  const scale=a.reduce((s,v,i)=>s+(v-x)*(b[i]-y),0)/variance,offset=y-scale*x;
  if(Math.abs(scale)<1e-7)return;
  const span=Math.max(...b)-Math.min(...b);
  if(a.every((v,i)=>Math.abs(v*scale+offset-b[i])<=Math.max(1e-5,tolerance*span)))return {scale,offset};
}
export function inferStroke(before, after, samples) {
  const found=[];
  walk(before,(list,outer)=>{
    if(!Array.isArray(list))return;
    const next=at(after,outer);
    if(!Array.isArray(next)||next.length!==list.length+1 || !list.every((v,i)=>equal(v,next[i])))return false;
    const item=next[next.length-1];
    walk(item,(rows,points)=>{
      if(!Array.isArray(rows)||rows.length!==samples.length)return;
      const fields=[];
      walk(rows[0],(n,path)=>{
        if(typeof n!=='number')return;
        const values=rows.map(p=>at(p,path));
        if(!values.every(Number.isFinite))return;
        for(const source of ['x','y','pressure','time']){
          const fit=affine(samples.map(p=>p[source]),values,source==='time'?0.001:0.006);
          if(fit){fields.push({path,source,...fit});break;}
        }
      });
      if(['x','y'].every(a=>fields.filter(f=>f.source===a).length===1)){
        found.push({outer,points,item:clone(item),sample:clone(rows[0]),fields});
      }
      return false;
    });
    return false;
  });
  return found.length===1?found[0]:null;
}
function makeRequest(input,spec,variants,controls,widths,edits) {
  function get(o,p){for(const k of p)o=o[k];return o;}
  function put(o,p,v){if(!p.length)return v;get(o,p.slice(0,-1))[p[p.length-1]]=v;return o;}
  function copy(o){return JSON.parse(JSON.stringify(o));}
  const active=variants.find(v=>v.id===edits.variant), request=copy(active?active.input:input), list=get(request,spec.outer);
  if(edits.clearBase)list.length=0;
  for(const stroke of edits.paths||[]){
    if(!stroke.samples.length)continue;
    let item=copy(spec.item);
    const points=stroke.samples.map(sample=>{
      let row=copy(spec.sample);
      for(const f of spec.fields)row=put(row,f.path,sample[f.source]*f.scale+f.offset);
      return row;
    });
    const width=widths.find(w=>w.id===stroke.widthInput);
    if(width)item=put(item,width.path,stroke.widthValue*width.scale+width.offset);
    item=put(item,spec.points,points);list.push(item);
  }
  for(const edit of edits.values||[])for(const c of controls)if(c.id===edit.id)put(request,c.path,edit.value*c.scale+c.offset);
  return request;
}
function agrees(first,second){
  return second && equal(first.outer,second.outer)&&equal(first.points,second.points)&&
    first.fields.filter(f=>f.source==='x'||f.source==='y').every(f=>second.fields.some(g=>g.source===f.source&&equal(g.path,f.path)&&Math.abs(f.scale-g.scale)<Math.abs(f.scale)*.025&&Math.abs(f.offset-g.offset)<Math.max(.005,Math.abs(f.scale)*.025)));
}
// The capture bridge may need a preset to discover geometry. Recover the real
// untouched input by removing only our verified probe stroke from an independent
// first-page request to the same source worker. Keep any authored starting strokes.
function startupRequest(probe,spec,fallback){
  if(!probe?.request)return fallback;
  const request=clone(probe.request),list=at(request,spec.outer);
  if(!Array.isArray(list)||!list.length)return fallback;
  const points=at(list[list.length-1],spec.points);
  if(!Array.isArray(points)||points.length!==probe.samples.length)return fallback;
  const axes=spec.fields.filter(f=>f.source==='x'||f.source==='y');
  if(!axes.every(f=>points.every((point,i)=>Math.abs(at(point,f.path)-(probe.samples[i][f.source]*f.scale+f.offset))<=Math.max(.0002,Math.abs(f.scale)*.005))))return fallback;
  list.pop();return request;
}
function inkSamples(canvas,points){
  const ctx=canvas.getContext('2d'), w=canvas.width,h=canvas.height;
  if(!ctx||w<2||h<2)return [];
  try {
    return points.slice(1).map(([x,y],i)=>{
      const [a,b]=points[i], dx=(x-a)*w,dy=(y-b)*h,n=Math.hypot(dx,dy)||1, radius=Math.min(32,Math.ceil(Math.min(w,h)*.075));
      const centerX=(x+a)*w/2,centerY=(y+b)*h/2;
      return Array.from({length:2*radius+1},(_,j)=>Array.from(ctx.getImageData(
        Math.max(0,Math.min(w-1,Math.round(centerX-(j-radius)*dy/n))),
        Math.max(0,Math.min(h-1,Math.round(centerY+(j-radius)*dx/n))),1,1).data));
    });
  }catch{return [];}
}
function inkStyle(before,after,canvas){
  const widths=[],colors=[];
  for(let i=0;i<before.length;i++){
    const row=after[i];if(!row)continue;
    const changed=row.map((p,j)=>p.some((v,k)=>Math.abs(v-before[i][j][k])>10));
    const center=Math.floor(row.length/2);if(!changed[center])continue;
    let lo=center,hi=center;
    while(lo>0&&changed[lo-1])lo--;
    while(hi+1<row.length&&changed[hi+1])hi++;
    widths.push(hi-lo+1);colors.push(row[center]);
  }
  const median=values=>values.sort((a,b)=>a-b)[values.length>>1];
  if(!widths.length)return {};
  const [r,g,b,a]=[0,1,2,3].map(k=>median(colors.map(c=>c[k]))/255);
  return {lineWidth:median(widths)/Math.min(canvas.width,canvas.height),inkColor:{r,g,b,a}};
}
async function bindControls(options,url,spec){
  const controls=[];
  const candidates=[...document.querySelectorAll('input[type=range],input[type=number]')].filter(e=>options.controlKeys.get(e) && !e.disabled).slice(0,16);
  for(const el of candidates){
    const old=el.value,v=el.valueAsNumber,base=latest(url);
    if(!base||!Number.isFinite(v))continue;
    const before=clone(base.request), step=Number(el.step)||1;
    const target=v+step<=Number(el.max||100)?v+step:v-step;
    el.value=String(target);
    const n=el.valueAsNumber;
    if(n===v){el.value=old;continue;}
    const dispatch=()=>{el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));};
    const seq=base.sequence;
    dispatch();
    const next=await changed(url,seq,1100);
    const after=next&&clone(next.request), nextSeq=next?.sequence;
    el.value=old;dispatch();
    if(!after)continue;
    const restored=await changed(url,nextSeq,1600);
    if(!restored)continue;
    walk(before,(value,path)=>{
      if(equal(path,spec.outer))return false;
      if(typeof value!=='number')return;
      const altered=at(after,path),back=at(restored.request,path);
      if(!Number.isFinite(altered)||altered===value||back!==value)return;
      const scale=(altered-value)/(n-v);
      controls.push({id:options.controlKeys.get(el),path,scale,offset:value-v*scale});
    });
  }
  return controls;
}
// Learn per-stroke scalar parameters separately from parameters of the entire worker job.
async function bindPenWidths(options,canvas,url,spec){
  const result=[];
  for(const [el,row] of options.liveControls){
    if(!el.matches('input[type=range]') || !/brush|pen size|笔刷|粗细/i.test([row.accessible,el.id,el.getAttribute('aria-label'),el.closest('label')?.textContent].join(' ')))continue;
    const old=el.value,initial=el.valueAsNumber,min=Number(el.min||0),max=Number(el.max||100);
    if(!Number.isFinite(initial)||initial<=0||max<=min)continue;
    const probes=[];
    try{
      for(const ratio of [.2,.8,.5]){
        el.value=String(min+(max-min)*ratio);el.dispatchEvent(new Event('input',{bubbles:true}));
        const v=el.valueAsNumber,seq=latest(url)?.sequence;
        await gesture(canvas,[[.21,.63],[.34,.37],[.51,.7],[.69,.41]]);
        const row=await changed(url,seq,2200),list=row&&at(row.request,spec.outer);
        if(!list?.length)break;probes.push({v,item:clone(list.at(-1))});
      }
      if(probes.length===3){
        const matches=[];
        walk(probes[0].item,(value,path)=>{
          if(equal(path,spec.points))return false;
          if(typeof value!=='number')return;
          const fit=affine(probes.map(p=>p.v),probes.map(p=>at(p.item,path)),.0001);
          if(fit && fit.scale>0)matches.push({id:options.controlKeys.get(el),path,initial,...fit});
        });
        if(matches.length===1)result.push(matches[0]);
      }
    }finally{el.value=old;el.dispatchEvent(new Event('input',{bubbles:true}));}
  }
  return result;
}
// Verify a repeatable numeric stepping action using the editable source field.
// Restore that field and its worker request before testing another control.
async function bindSteps(options,url,controls){
  const steps=[];
  for(const [field] of options.liveControls){
    if(!field.matches('input[type=number]'))continue;
    const id=options.controlKeys.get(field),links=controls.filter(c=>c.id===id);
    if(links.length!==1)continue;
    const link=links[0],suggest=/regenerat|rebuild|reroll|重新生成|重建/i;
    for(const [button] of options.liveControls){
      if(!button.matches('button')||button.disabled||!suggest.test([button.id,button.dataset.action,button.title,button.textContent].join(' ')))continue;
      const old=field.value,base=Number(old),values=[];
      try{
        for(let i=0;i<2;i++){
          const seq=latest(url)?.sequence;button.click();const row=await changed(url,seq,2300),v=field.valueAsNumber;
          if(!row||!Number.isFinite(v)||at(row.request,link.path)!==v*link.scale+link.offset)break;
          values.push(v);
        }
        const delta=values[0]-base;
        if(values.length===2 && delta!==0 && Math.abs(values[1]-values[0]-delta)<1e-7)
          steps.push({id:options.controlKeys.get(button),input:id,delta,initial:base,min:field.min===''?-3e30:Number(field.min),max:field.max===''?3e30:Number(field.max)});
      }finally{const seq=latest(url)?.sequence;field.value=old;field.dispatchEvent(new Event('change',{bubbles:true}));await changed(url,seq,1800);}
    }
  }
  return steps;
}
// Labels only select inexpensive probe candidates. Bind actions after verifying
// reversible changes to the same stroke list sent to the source worker.
async function bindHistory(options,url,spec) {
  const buttons=[...document.querySelectorAll('button,[role=button]')].filter(b=>options.controlKeys.has(b));
  const find=pattern=>buttons.filter(b=>pattern.test([b.id,b.dataset.action,b.name,b.title,b.getAttribute('aria-label'),b.textContent].join(' ')));
  const undo=find(/\bundo\b|撤销|復原/i),redo=find(/\bredo\b|重做|取消復原/i),clear=find(/\b(clear|erase all)\b|清空|全部清除/i);
  const answer=[];
  const list=record=>record&&at(record.request,spec.outer);
  const press=async b=>{const seq=latest(url)?.sequence;b.click();return changed(url,seq,2300);};
  const add=(button,action)=>answer.push({id:options.controlKeys.get(button),action});
  const first=latest(url),full=clone(list(first)||[]);
  if(full.length<2 || !undo.length || !redo.length)return answer;
  const shorter=full.slice(0,-1);
  let verifiedUndo,verifiedRedo;
  for(const u of undo){
    if(u.disabled || !equal(list(latest(url)),full))continue;
    if(!equal(list(await press(u)),shorter))break;
    const r=redo.find(b=>!b.disabled);if(!r || !equal(list(await press(r)),full))break;
    add(u,'undo');verifiedUndo=u;verifiedRedo=r;
  }
  if(!verifiedUndo)return answer;
  add(verifiedRedo,'redo');
  for(const b of clear){
    if(b.disabled || !equal(list(latest(url)),full))continue;
    const seq=latest(url).sequence;b.click();await delay(180);
    const next=latest(url);
    const emptied=b.disabled || next?.sequence!==seq && equal(list(next),[]);
    if(!emptied || verifiedUndo.disabled)break;
    if(!equal(list(await press(verifiedUndo)),full))break;
    add(b,'clear');
  }
  return answer;
}
export async function captureWorkerInputs(options, acceptedWorkerUrls){
  const warnings=[],programs=[];
  const surfaces=[...document.querySelectorAll('canvas')].filter(c=>options.controlKeys.get(c)&&c.getBoundingClientRect().width>1&&c.getContext('2d'));
  for(const url of acceptedWorkerUrls) {
    const initial=latest(url);
    if(!initial || !surfaces.length){warnings.push('Worker 输出已匹配网格，但未找到可验证的交互画布：'+url);continue;}
    const workerAddress=new URL(initial.url,location.href);
    if(workerAddress.origin!==location.origin)continue;
    const response=await fetch(workerAddress);if(!response.ok){warnings.push('Worker 源码无法读取：'+url);continue;}
    const source=await response.text();
    for(const canvas of surfaces){
      const base=latest(url),input=clone(base.request),seq=base.sequence;
      const trace=[[.13,.23],[.29,.73],[.47,.33],[.62,.86],[.79,.54],[.85,.17]], pixels=inkSamples(canvas,trace);
      const s1=await gesture(canvas,trace);
      const change=await changed(url,seq,4500);if(!change)continue;
      const r1=clone(change.request),nextSeq=change.sequence, first=inferStroke(input,r1,s1),style=inkStyle(pixels,inkSamples(canvas,trace),canvas);
      if(!first)continue;
      const s2=await gesture(canvas,[[.82,.71],[.68,.13],[.55,.49],[.38,.27],[.28,.85],[.12,.56]]);
      const again=await changed(url,nextSeq);
      if(!again||!agrees(first,inferStroke(r1,again.request,s2)))continue;
      const probe=await options.captureDrawingUI?.(canvas,url),initialInput=startupRequest(probe,first,input);
      const controls=await bindControls(options,url,first);
      const steps=await bindSteps(options,url,controls);
      const history=await bindHistory(options,url,first);
      const widths=await bindPenWidths(options,canvas,url,first);
      const variants=[];
      for(const entry of options.workerInputVariants||[])if(entry.url===url && Array.isArray(at(entry.input,first.outer)))variants.push({id:entry.id,input:entry.input});
      const adapter='globalThis.__nativeMakeRequest=edits=>('+makeRequest.toString()+')('+[initialInput,first,variants,controls,widths].map(v=>JSON.stringify(v)).join(',')+',edits);';
      if(options.context?.initialUI&&initialInput===input)warnings.push('未能独立验证首笔之前的 Worker 输入，默认绘制采用采集样本的参数与已有笔迹。');
      (options.exportWorkerCounters??=[]).push({url,path:first.outer});
      programs.push({workerUrl:url,canvasId:options.controlKeys.get(canvas),source,adapter,history,steps,widths,initialCount:at(initialInput,first.outer).length,variantCounts:variants.map(v=>at(v.input,first.outer).length),variantIds:variants.map(v=>v.id),numericIds:[...new Set(controls.map(c=>c.id))],...style});
      break;
    }
    if(!programs.some(p=>p.workerUrl===url))warnings.push('已保留 Worker 生成网格；两次不同的画布手势未能证明原始消息格式：'+url);
  }
  if(programs.length)await options.write('native-workers.json',JSON.stringify({version:1,programs}));
  return {programs:programs.length,canvases:new Set(programs.map(p=>p.canvasId)).size,warnings};
}
