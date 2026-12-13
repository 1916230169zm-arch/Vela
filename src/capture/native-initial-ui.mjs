import {extractPage} from './native-interactions.mjs';

// Keep live element identities alongside the DOM addresses. Frameworks may replace
// a subtree on click; the address also lets an independent first-stroke probe match it.
function address(el){
  const parts=[];
  for(;el&&el!==el.ownerDocument.body;el=el.parentElement){
    let index=0;for(let n=el.previousElementSibling;n;n=n.previousElementSibling)index++;
    parts.push(index);
  }
  return parts.reverse().join('/');
}
function locate(doc,path){return path===''?doc.body:path.split('/').reduce((node,i)=>node?.children[+i],doc.body);}
function makeSnapshot(doc,canvas,options={}){
  const files=new Map(),warnings=new Set();
  return extractPage(doc,doc.location.href,true,warnings,{...options,canvas,write:async(p,b)=>files.set(p,b)},0)
    .then(result=>{
      const paths=new Map([...result.nodeEntries.keys()].map(el=>[el,address(el)]));
      return {result,files,warnings,paths};
    });
}
export function snapshotInitialUI(canvas){return makeSnapshot(document,canvas);}
export function snapshotLiveUI(options){return makeSnapshot(document,options.context?.canvas,options);}

const props={label:'text',visible:'display',hiddenAttr:'display',cssHidden:'display',disabled:'enabled',opacity:'opacity',
  color:'color',background:'background',visibility:'visibility',value:'value',checked:'checked',textValue:'field',
  x:'rect',y:'rect',w:'rect',h:'rect'};
const equal=(a,b)=>typeof a==='number'&&typeof b==='number'?Math.abs(a-b)<.0001:JSON.stringify(a)===JSON.stringify(b);
const digestCache=new WeakMap();
async function digest(blob){
  if(!blob)return '';
  if(!digestCache.has(blob))digestCache.set(blob,(async()=>Array.from(new Uint8Array(
    await crypto.subtle.digest('SHA-256',await blob.arrayBuffer())),v=>v.toString(16).padStart(2,'0')).join(''))());
  return digestCache.get(blob);
}
function lineMap(rows){
  const map=new Map();
  for(const row of rows)if(row.run){if(!map.has(row.parent))map.set(row.parent,[]);map.get(row.parent).push(row);}
  return map;
}
export async function prepareInitialUI(before,active,options,warnings){
  const base=before.result,ctx=options.context,states=[],assets=new Map();
  if(!base?.entries?.length||!ctx.activatedControl)return null;
  for(const [file,blob] of before.files){await options.write(file,blob);assets.set(await digest(blob),file);}
  for(const warning of before.warnings)warnings.add(warning);
  const sources=[...base.nodeEntries],byAddress=new Map(sources.map(([el,row])=>[before.paths.get(el),{el,row}]));
  const byId=new Map();
  for(const [el,row] of sources)if(el.id){
    byId.set(el.id,byId.has(el.id)?null:{el,row});
  }
  function match(el,snapshot){
    const same=base.nodeEntries.get(el);if(same)return same;
    if(el.id){
      const known=byId.get(el.id);
      if(known&&known.el.localName===el.localName&&el.ownerDocument.getElementById(el.id)===el)return known.row;
    }
    const other=byAddress.get(snapshot.paths.get(el));
    if(other&&other.el.localName===el.localName&&el.id===other.el.id)return other.row;
    return null;
  }
  // Startup handlers can remove the clicked element before the active snapshot is taken.
  for(const [el,row] of sources)options.controlKeys?.set(el,row.id);
  for(const [el,row] of active.result.nodeEntries){
    const original=match(el,active);if(original)options.controlKeys?.set(el,original.id);
    if(row.key===active.result.mainCanvasKey&&original){base.mainCanvasKey=original.key;original.kind='viewport';original.image='';}
  }
  const baseLines=lineMap(base.entries),baseByKey=new Map(base.entries.map(e=>[e.key,e]));
  async function stateOf(control,snapshot,drawing=false){
    if(!control||states.some(s=>s.control===control&&s.drawing===drawing))return;
    const rows=new Map(),lines=lineMap(snapshot.result.entries),paired=new Map();
    for(const [el,row] of snapshot.result.nodeEntries){
      const target=match(el,snapshot);if(!target)continue;
      paired.set(target.key,row);
      const old=baseLines.get(target.key)||[],next=lines.get(row.key)||[];
      old.forEach((line,i)=>paired.set(line.key,next[i]||{...line,label:'',visible:false}));
    }
    // A removed DOM control has no active row to diff. Hide its native equivalent
    // so a dismissed splash cannot continue intercepting pointer input in Unity.
    for(const [el,original] of sources){
      if(!paired.has(original.key)&&!el.isConnected){
        paired.set(original.key,{...original,visible:false,cssHidden:true});
      }
    }
    for(const [target,row] of paired){
      const original=baseByKey.get(target),flags=[];
      for(const [prop,flag] of Object.entries(props)){
        if(flag==='rect'&&(original.flow||row.flow))continue;
        if(!equal(original[prop],row[prop])&&!flags.includes(flag))flags.push(flag);
      }
      let image=original.image||'';
      if(!drawing&&['canvas2d','image','imageButton'].includes(original.kind)&&row.image){
        const blob=snapshot.files.get(row.image),hash=await digest(blob);
        if(hash&&hash!==await digest(before.files.get(original.image))){
          image=assets.get(hash);
          if(!image){image='textures/ui-state-'+hash.slice(0,24)+'.png';await options.write(image,blob);assets.set(hash,image);}
          flags.push('image');
        }
      }
      rows.set(target,{...row,target,flags,image});
    }
    states.push({control,drawing,rows});
  }
  const trigger=options.controlKeys.get(ctx.activatedControl);
  if(trigger&&ctx.activatedControl.localName!=='canvas')await stateOf(trigger,active);
  options.captureChoiceUI=async el=>{
    const key=options.controlKeys.get(el);
    if(key&&!states.some(s=>s.control===key&&!s.drawing)){
      try{await stateOf(key,await snapshotLiveUI({...options,controlKeys:null}));}
      catch(error){warnings.add('未能记录控件切换后的界面：'+key+' · '+error.message);}
    }
  };
  options.captureDrawingUI=async (canvas,workerUrl)=>{
    const component=match(canvas,active);
    if(!component||states.some(s=>s.drawing&&s.control===component.key))return;
    let frame;
    try{
      const {loadProbe}=await import('./native-ui-states.mjs');frame=await loadProbe();
      const doc=frame.contentDocument,win=frame.contentWindow,node=locate(doc,before.paths.get(canvas)??active.paths.get(canvas));
      if(node?.localName!=='canvas')return;
      const main=sources.find(([,e])=>e.key===base.mainCanvasKey),view=main?locate(doc,before.paths.get(main[0])):null;
      const rect=node.getBoundingClientRect();if(!rect.width||!rect.height)return;
      const workerCalls=[],send=win.Worker?.prototype?.postMessage;
      if(send)win.Worker.prototype.postMessage=function(...args){
        const url=win.__threeUnityProbeWorkerUrls?.get(this);
        if(url===workerUrl)try{workerCalls.push(structuredClone(args[0]));}catch{}
        return send.apply(this,args);
      };
      const sleep=ms=>new Promise(ok=>setTimeout(ok,ms));
      const samples=[];
      for(const [type,x,y] of [['down',.18,.64],['move',.31,.3],['move',.6,.41],['up',.76,.55]]){
        const ev=new win.PointerEvent('pointer'+type,{pointerId:1,pointerType:'mouse',isPrimary:true,button:0,buttons:type==='up'?0:1,bubbles:true,cancelable:true,
          clientX:rect.x+rect.width*x,clientY:rect.y+rect.height*y,pressure:.5});
        samples.push({x:(ev.clientX-rect.x)/rect.width,y:(ev.clientY-rect.y)/rect.height});
        node.dispatchEvent(ev);
        await sleep(24);
      }
      await sleep(850);
      await stateOf(component.key,await makeSnapshot(doc,view),true);
      if(workerCalls.length===1)return {request:workerCalls[0],samples};
    }catch(error){warnings.add('未能记录首笔后的界面：'+error.message);}
    finally{frame?.remove();}
  };
  function finish(){
    const union=new Map();
    for(const state of states)for(const [key,row] of state.rows)for(const flag of row.flags){
      if(!union.has(key))union.set(key,new Set());union.get(key).add(flag);
    }
    return states.map(s=>({control:s.control,drawing:s.drawing,items:[...union].map(([target,fields])=>{
      const original=baseByKey.get(target),row=s.rows.get(target)||original;
      const flags=[...fields].filter(f=>!s.drawing||f!=='image');
      return {target,flags,label:row.label,visible:row.visible,hidden:row.hiddenAttr,cssHidden:row.cssHidden,
        disabled:row.disabled,opacity:row.opacity,color:row.color,background:row.background,visibility:row.visibility,
        value:row.value,checked:row.checked,textValue:row.textValue,x:row.x,y:row.y,w:row.w,h:row.h,image:row.image};
    }).filter(e=>e.flags.length)}));
  }
  return {base,finish};
}
