// Observe reversible language controls in a disposable copy of the original
// application. The delivered UI consists of native labels and layout data.
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function nodePath(el){
  const parts=[];
  for(;el&&el.localName!=='body';el=el.parentElement){
    let i=0;
    for(let p=el.previousElementSibling;p;p=p.previousElementSibling)i++;
    parts.push(i);
  }
  return parts.reverse();
}
function locate(doc,path){return path.reduce((el,i)=>el?.children[i],doc.body);}
function directText(el){
  return Array.from(el.childNodes).filter(n=>n.nodeType===3).map(n=>n.nodeValue.trim()).join(' ').trim();
}
function viewMark(doc){return [doc.body.className,doc.querySelectorAll('dialog[open],[aria-modal="true"]:not([hidden])').length,doc.location.href].join('|');}
export async function loadProbe(){
  const frame=document.createElement('iframe');
  frame.name='three-native-presentation-probe';
  frame.setAttribute('sandbox','allow-scripts allow-same-origin');
  frame.setAttribute('aria-hidden','true');
  frame.style.cssText='position:fixed;left:-40000px;top:0;pointer-events:none;border:0;width:'+innerWidth+'px;height:'+innerHeight+'px';
  const loaded=new Promise(resolve=>frame.addEventListener('load',resolve,{once:true}));
  frame.src=location.href;document.body.appendChild(frame);
  try{
    await Promise.race([loaded,wait(4500)]);
    for(let i=0;i<12&&!frame.contentDocument?.body?.querySelector('button');i++)await wait(100);
    return frame;
  }catch(e){frame.remove();throw e;}
}
function runs(rows,key){
  return rows.filter(e=>e.run&&e.parent===key).map(e=>({text:e.label,x:e.x,y:e.y,w:e.w,h:e.h,
    size:e.fontSize,bold:e.bold,italic:e.italic,spacing:e.spacing,color:e.color}));
}
export async function writePresentationStates(base,options,extract,warnings){
  const sourceLang=document.documentElement.lang;
  if(!base.nodeEntries)return;
  const dialogs=[...document.querySelectorAll('dialog')].filter(el=>!el.open&&base.nodeEntries.has(el));

  let languageDone=!window.__threeUnitySetsPageLanguage||!sourceLang;
  const controls=[...base.nodeEntries].filter(([el,e])=>e.kind==='button'&&el.localName==='button'&&
    !el.disabled&&!el.form&&!el.hasAttribute('popovertarget')&&el.getClientRects().length);
  const saved=Object.entries(localStorage);
  let frame,doc;
  try{
    for(const [origin,entry] of controls.slice(0,24)){
      if(!frame){frame=await loadProbe();doc=frame.contentDocument;}
      if(!doc?.body || doc.documentElement.lang!==sourceLang)break;
      const other=locate(doc,nodePath(origin));
      if(!other || other.localName!=='button' || other.disabled)continue;
      const before=viewMark(doc);
      const initiallyOpen=new Set(doc.querySelectorAll('dialog[open]'));
      other.click();await wait(45);
      for(const dialog of dialogs){
        const open=locate(doc,nodePath(dialog));if(!open?.open||initiallyOpen.has(open))continue;
        const view=base.nodeEntries.get(dialog),target=view.key;
        if(open.matches(':modal')){
          const r=open.getBoundingClientRect(),win=doc.defaultView;
          if(r.width>0&&r.height>0)Object.assign(view,{fixed:true,flow:false,x:r.left/win.innerWidth,y:r.top/win.innerHeight,
            w:r.width/win.innerWidth,h:r.height/win.innerHeight,zIndex:2147483600});
          const rgba=win.getComputedStyle(open,'::backdrop').backgroundColor.match(/[\d.]+/g);
          view.modal=true;
          view.scrim=rgba?.length>=3?{r:+rgba[0]/255,g:+rgba[1]/255,b:+rgba[2]/255,a:rgba.length>3?+rgba[3]:1}:{r:0,g:0,b:0,a:0};
        }
        const rule=property=>({event:'click',kind:'disclosure',target,property,source:'Observed HTML dialog'});
        if(!entry.rules.some(r=>r.kind==='disclosure'&&r.target===target))entry.rules.push(rule('show'));
        for(const initial of dialog.querySelectorAll('[id]:empty')){
          const placeholder=base.nodeEntries.get(initial),changed=doc.getElementById(initial.id);
          if(!placeholder||!changed||!open.contains(changed))continue;
          const displayText=changed.innerText?.trim()||'';
          if(changed.querySelector('button,input,select,textarea,a[href]'))
            warnings.add(entry.id+' · 弹窗运行时生成的控件已提取文字，其独立操作尚未导入。');
          entry.rules.push({event:'click',kind:'text',target:placeholder.key,prefix:displayText,source:'Observed HTML dialog text'});
        }
        for(const close of open.querySelectorAll('button')){
          if(close.disabled||!close.getClientRects().length)continue;
          const receiver=base.nodeEntries.get(locate(document,nodePath(close)));
          if(!receiver)continue;
          close.click();await wait(20);
          if(!open.open){
            if(!receiver.rules.some(r=>r.kind==='disclosure'&&r.target===target))receiver.rules.push(rule('hide'));
            break;
          }
        }
        if(open.open)open.close();
      }
      if(languageDone && !dialogs.length)break;
      const altLang=doc.documentElement.lang;
      if(languageDone||altLang===sourceLang||!altLang){
        if(viewMark(doc)!==before){frame.remove();frame=null;}
        continue;
      }
      const originalCanvas=[...base.nodeEntries].find(([,e])=>e.key===base.mainCanvasKey);
      const canvas=originalCanvas&&locate(doc,nodePath(originalCanvas[0]));
      const alternate=await extract(doc,doc.location.href,true,new Set(),{canvas,write:async()=>{}},0);
      const items=[];
      for(const [el,initial] of base.nodeEntries){
        if(!['button','label','panel'].includes(initial.kind))continue;
        const translated=locate(doc,nodePath(el)),changed=alternate.nodeEntries.get(translated);
        if(!changed||translated.localName!==el.localName||(!initial.visible&&!initial.cssHidden))continue;
        const oldText=directText(el),newText=directText(translated);
        const tooltip=translated.getAttribute('title')||translated.getAttribute('aria-label')||'';
        const originalTooltip=el.getAttribute('title')||el.getAttribute('aria-label')||'';
        const textChanged=!!oldText&&!!newText&&oldText!==newText;
        if(!textChanged && tooltip===originalTooltip)continue;
        items.push({target:initial.key,tooltip,tooltipChanged:tooltip!==originalTooltip,tooltipOnly:!textChanged,baseLabel:initial.label||'',baseRuns:base.entries.filter(e=>e.run&&e.parent===initial.key).map(e=>e.key),
          label:changed.label||'',runs:runs(alternate.entries,changed.key),rect:!initial.flow&&!changed.flow&&
            ['x','y','w','h'].some(f=>Math.abs(initial[f]-changed[f])>.0002),
          baseX:initial.x,baseY:initial.y,baseW:initial.w,baseH:initial.h,
          x:changed.x,y:changed.y,w:changed.w,h:changed.h});
      }
      // Translate stateful media button labels in both positions in the alternate language.
      for(const [el,initial] of base.nodeEntries){
        const labels=initial.rules?.filter(r=>r.kind==='text'&&(r.source==='Observed HTML audio'||r.source==='Observed Web Audio')&&r.press>0);
        if(!labels?.length)continue;
        const button=locate(doc,nodePath(el));if(!button)continue;
        const audio=new Set([...doc.querySelectorAll('audio'),...(doc.defaultView.__threeUnityAudioElements||[])]);
        for(const a of audio)a.play=()=>Promise.resolve();
        if(labels.some(r=>r.source==='Observed Web Audio')){
          const win=doc.defaultView,connect=win.AudioNode.prototype.connect;
          win.AudioNode.prototype.connect=function(to,...args){
            return to===this.context.destination?to:connect.call(this,to,...args);
          };
        }
        for(const press of [1,2]){
          button.click();await wait(45);
          for(const rule of labels.filter(r=>r.press===press)){
            const source=[...base.nodeEntries].find(([,row])=>row.key===rule.target)?.[0];
            if(source)rule.alternateText=locate(doc,nodePath(source))?.textContent?.trim();
          }
        }
      }
      const reverse=locate(doc,nodePath(origin));
      if(!reverse)break;
      reverse.click();await wait(65);
      if(doc.documentElement.lang!==sourceLang || items.length<2)break;
      options.languageControl=entry.id;
      await options.write('native-presentations.json',JSON.stringify({control:entry.id,baseLanguage:sourceLang,alternateLanguage:altLang,items}));
      languageDone=true;
      if(!dialogs.length)break;
    }
  }finally{
    frame?.remove();
    const keep=new Map(saved);
    for(const key of Object.keys(localStorage))if(!keep.has(key))localStorage.removeItem(key);
    for(const [key,value] of saved)if(localStorage.getItem(key)!==value)localStorage.setItem(key,value);
  }
}
