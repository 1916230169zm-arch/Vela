// Only advance a local application's explicitly advertised entry gesture.
// Re-evaluate the visible prompt after every step. No matching by asset,
// scene identity, URL, control id, actor or coordinate.
export function entryIntent(value){
  const text=String(value||'').trim().replace(/\s+/g,' ');
  if(!text||text.length>120)return false;
  return /(?:press|hit)\s+(?:any key|enter|space)(?:\s+to\s+(?:play|start|begin|explore))?\b|(?:click|tap|touch)(?:\s+anywhere)?\s+(?:to\s+)?(?:start|begin|play|enter|explore)\b|(?:按任意[键鍵]|按下任意[键鍵])|(?:[点點][击擊]|[轻輕][触觸])(?:以|屏幕|画面)?(?:[开開]始|[进進]入|体[验驗]|探索)/i.test(text);
}
function visible(e){
  if(!e||e.closest('a[href],form,[hidden],[inert],input,textarea,[contenteditable=true]'))return false;
  const rect=e.getBoundingClientRect();
  if(!rect.width||!rect.height||rect.right<=0||rect.bottom<=0||rect.left>=innerWidth||rect.top>=innerHeight)return false;
  for(let p=e;p;p=p.parentElement){
    const s=getComputedStyle(p);
    if(s.display==='none'||s.visibility!=='visible'||+s.opacity<.04)return false;
  }
  return true;
}

// Only reuse shortcuts explicitly accepted by the same one-shot gesture
// that dismisses this visible layer. Do not map unrelated gameplay keys.
function plainLiterals(src){
  // Template literals without substitutions compile to the same constant
  // event names, selectors and codes as ordinary single-quoted strings.
  return src.replace(/\x60([.#\w$-]{1,100})\x60/g,"'$1'");
}
export function dismissalKeys(sources,classes){
  const hits=[];
  for(const raw of sources||[]){
    if(typeof raw!=='string'||raw.length>65536)continue;
    const source=plainLiterals(raw);
    const click=/\.removeEventListener\(\s*['"]click['"]\s*,\s*([\w$]+)\s*[,)]/.exec(source);
    const key=/\.removeEventListener\(\s*['"]keydown['"]\s*,\s*([\w$]+)\s*[,)]/.exec(source);
    if(!click||!key||click[1]!==key[1])continue;
    const removed=[...source.matchAll(/\.classList\.remove\(\s*['"]([^'"]+)['"]\s*\)/g)];
    if(!removed.some(m=>classes.contains(m[1])))continue;
    const guard=/if\s*\(\s*([\w$]+)\.(?:code|key)\s*!==?\s*['"](\w+)['"]\s*&&\s*\1\.(?:code|key)\s*!==?\s*['"](\w+)['"]\s*\)\s*\{?\s*return\b/.exec(source);
    if(!guard)continue;
    const codes=guard.slice(2).map(k=>k==='Enter'?'Return':k.replace(/^Key([A-Z])$/,'$1'));
    if(codes.every(k=>/^(Return|Space|Escape|[A-Z]|F\d{1,2})$/.test(k)))hits.push(codes);
  }
  return hits.length===1?[...new Set(hits[0])]:[];
}

// A scene can already be rendering behind its own start sheet. Preserve
// the editable overlay and bind just its sole, explicit start button. No
// full-screen element becomes a pointer target or captures gameplay input.
export function bindEntryOverlay(doc,entries,canvas){
  const win=doc.defaultView;
  if(!canvas||!win||!entries.has(canvas))return;
  const choices=[];
  for(const [button,row] of entries){
    if(row.kind!=='button'||row.disabled||row.passThrough||row.target||row.rules.length||
       !entryIntent(button.textContent)||button.closest('form,a[href],dialog')||!visible(button))continue;
    for(let p=button.parentElement;p&&p!==doc.body&&!p.contains(canvas);p=p.parentElement){
      const layer=entries.get(p),style=win.getComputedStyle(p);
      if(!layer||layer.kind!=='panel'||!['absolute','fixed'].includes(style.position))continue;
      const rect=p.getBoundingClientRect();
      if(rect.width<win.innerWidth*.85||rect.height<win.innerHeight*.85)continue;
      if([...p.querySelectorAll('button,[role=button],input,select,textarea,a[href]')].filter(visible).length!==1)break;
      if(p.querySelector('canvas,video,iframe'))break;
      choices.push({row,layer,keys:dismissalKeys(win.__tuKeyboardSources,p.classList)});
      break;
    }
  }
  if(choices.length!==1)return;
  const {row,layer,keys}=choices[0];
  for(const event of ['click',...keys.map(k=>'keydown:'+k)]){
    row.rules.push({event,kind:'hidden',target:layer.key,value:'true',source:'visible entry overlay'});
  }
  return layer.key;
}
export function pendingEntry(){
  // Some game loops do not schedule their first frame until GPU compilation
  // reveals a start gesture that is already present in the DOM.
  for(const e of document.querySelectorAll('[hidden],[aria-hidden="true"]')){
    if(!e.closest('form,template,script,style')&&entryIntent(e.textContent))return true;
  }
  return false;
}

export function tutorialKeys(sources){
  const hits=[];
  for(const raw of sources||[]){
    const src=plainLiterals(raw);
    if(!/this\.close\(\s*\)/.test(src)||!/this\.next\(\s*\)/.test(src))continue;
    const keys={close:[],next:[]};
    for(const m of src.matchAll(/if\s*\(([^()]{1,240})\)\s*\{?\s*this\.(close|next)\(\s*\)/g)){
      for(const v of m[1].matchAll(/\.(?:code|key)\s*===?\s*['"](\w+)['"]/g)){
        const name=v[1].replace(/^Arrow/,'')+(v[1].startsWith('Arrow')?'Arrow':'');
        if(/^(Return|Enter|Space|Escape|LeftArrow|RightArrow)$/.test(name))keys[m[2]].push(name==='Enter'?'Return':name);
      }
    }
    // A declared, clamped previous-page key can be represented without
    // ever firing a reverse gesture in the source application.
    const back=/if\s*\(\s*[\w$]+\.(?:key|code)\s*===?\s*['"]ArrowLeft['"]\s*\)\s*\{?\s*this\.(?:show|render|setStep|setPage|goTo)\(\s*Math\.max\(\s*0\s*,\s*this\.[\w$]+\s*-\s*1\s*\)\s*\)/;
    if(back.test(src)&&!keys.next.includes('LeftArrow')&&!keys.close.includes('LeftArrow'))keys.back=['LeftArrow'];
    if(keys.close.length&&keys.next.length)hits.push(keys);
  }
  return hits.length===1?hits[0]:null;
}

export function boundedTutorial(src,close,next){
  // The source-action analyser wraps event receivers before the browser
  // sees them. Strip only our passive registration with inert diagnostics
  // or a self dismissal. Never skip arbitrary code before a click.
  src=plainLiterals(src).replace(
    /globalThis\.__threeUnityEventLedger\.receiver\(\((this\.[\w$]+(?:\.querySelector\(\s*['"]\.[\w-]+['"]\s*\))?)\),"addEventListener",(?:null|"[^"\\]{0,256}"),(\[[^\]\n]{0,4096}\])(?:,\(\)=>this)?\)(?=\.addEventListener\()/g,
    (raw,element,json)=>{
      let records;
      try{records=JSON.parse(json);}catch{return raw;}
      return records.every(r=>r?.event==='click'&&(r.kind==='unsupported'||
        r.kind==='disclosure'&&r.targetType==='self'&&r.property==='hide'))?element:raw;
    });
  const limit=/\bnext\s*\(\s*\)\s*\{\s*(?:return\s+)?this\.([\w$]+)\s*<\s*[\w$]+\.length\s*-\s*1\s*\?\s*this\.(?:show|render|setStep|setPage|goTo)\(\s*this\.\1\s*\+\s*1\s*\)\s*:\s*this\.close\(\s*\)\s*;?\s*\}/;
  const branch=/\bnext\s*\(\s*\)\s*\{\s*if\s*\(\s*this\.([\w$]+)\s*<\s*[\w$]+\.length\s*-\s*1\s*\)\s*this\.(?:show|render|setStep|setPage|goTo)\(\s*this\.\1\s*\+\s*1\s*\)\s*;\s*else\s*this\.close\(\s*\)\s*;?\s*\}/;
  if(!limit.test(src)&&!branch.test(src))return false;
  function wired(button,operation){
    for(const c of button.classList){
      if(!/^[\w-]+$/.test(c))continue;
      const binding=new RegExp("(?:this\\.([\\w$]+)\\s*=\\s*)?this\\.[\\w$]+\\.querySelector\\(\\s*['\"]\\."+c+"['\"]\\s*\\)").exec(src);
      if(!binding)continue;
      const suffix=binding[1]?src.split('this.'+binding[1]+'.addEventListener').slice(1).map(v=>'.addEventListener'+v):
        [src.slice(binding.index+binding[0].length)];
      const handler=new RegExp("^\\s*\\.addEventListener\\(\\s*['\"]click['\"]\\s*,\\s*\\(?\\s*([\\w$]+)\\s*\\)?\\s*=>\\s*\\{\\s*(?:\\1\\.stopPropagation\\(\\s*\\)\\s*[,;]\\s*)?this\\."+operation+"\\(\\s*\\)\\s*;?\\s*\\}");
      if(suffix.some(v=>handler.test(v)))return true;
    }
    return false;
  }
  return wired(close,'close')&&wired(next,'next');
}

async function tutorialSource(doc,close,next,options){
  const win=doc.defaultView;
  const scriptNodes=Array.from(doc.scripts||[]);
  for(const s of scriptNodes)if(!s.src&&s.textContent?.length<=8000000&&boundedTutorial(s.textContent,close,next))return s.textContent;
  const sources=[...scriptNodes.map(s=>s.src),...win.performance.getEntriesByType('resource')
    .filter(r=>r.initiatorType==='script').map(r=>r.name)];
  const urls=[...new Set(sources.filter(s=>s?.startsWith(win.location.origin+'/')&&
    !s.startsWith(win.location.origin+'/__three_unity__/')&&/\.[cm]?js(?:[?#]|$)/i.test(s)))].slice(0,240);
  const deadline=new Date().getTime()+4500;
  let read=0;
  for(let i=0;i<urls.length&&new Date().getTime()<deadline;i+=8){
    const scripts=await Promise.all(urls.slice(i,i+8).map(async url=>{
      try{
        if(options.servedScript)return await options.servedScript(url);
        const res=await win.fetch(url,{cache:'force-cache',mode:'same-origin',redirect:'error',credentials:'omit',
          signal:win.AbortSignal?.timeout?.(3500)});
        if(!res.ok||+res.headers.get('content-length')>8000000)return '';
        return (await res.text()).slice(0,8000000);
      }catch{return '';}
    }));
    read+=scripts.filter(Boolean).length;
    const source=scripts.find(s=>s&&boundedTutorial(s,close,next));
    if(source){
      await options.progress?.('已验证本地说明页的点击处理及页数边界');
      return source;
    }
  }
  await options.progress?.('说明页脚本核对未通过，已读取 '+read+' / '+urls.length+' 份本地脚本');
}

const modalSelector='[role="dialog"][aria-modal="true"]';
function tutorialControls(dialog,hidden=false){
  const cover=dialog.parentElement;
  if(dialog.closest('form')||dialog.querySelector('input,select,textarea,form,a[href],[contenteditable=true],iframe,video'))return;
  const controls=[...dialog.querySelectorAll('button')].filter(el=>hidden||visible(el));
  if(controls.length!==2||controls.some(b=>b.disabled||b.form))return;
  const close=controls.find(b=>/^(?:skip|dismiss|跳过|跳過|略過)$/i.test(b.textContent.trim()));
  const next=controls.find(b=>/^(?:next|continue|下一步|下一页|下一頁|继续|繼續)$/i.test(b.textContent.trim()));
  if(!close||!next||cover.childElementCount!==1)return;
  return {dialog,cover,close,next};
}

// An already-rendering page can still be behind a one-use entry panel.
// Only advance the same entry gesture the normal page scanner accepts,
// never a guessed control. Require both the registered dismissal handler
// and a verified, dormant tutorial in the same live document.
async function followEntry(doc,result,options,extract,warnings,dialogs){
  const win=doc.defaultView;
  if(options.context?.activationSteps?.length||!win.__threeUnityKeyboard||win.__threeUnityScenePlan?.steps?.length)return;
  const entries=[...result.nodeEntries].filter(([,r])=>r.rules.some(t=>t.source==='visible entry overlay'&&t.event==='click'));
  if(entries.length!==1)return;
  const [button,row]=entries[0];
  const action=row.rules.find(r=>r.event==='click');
  const layer=[...result.nodeEntries].find(([,r])=>r.key===action.target)?.[0];
  if(!layer||!layer.contains(button)||button.form||button.disabled||button.localName!=='button'||
    !dismissalKeys(win.__tuKeyboardSources,layer.classList).length||!visible(button))return;
  const pending=dialogs.map(d=>tutorialControls(d,true)).filter(Boolean);
  if(pending.length!==1)return;
  const {dialog,cover,close,next}=pending[0];
  if(layer.contains(dialog)||!result.nodeEntries.has(cover)||visible(dialog))return;
  const source=await tutorialSource(doc,close,next,options);
  const keys=tutorialKeys(win.__tuKeyboardSources)||source&&tutorialKeys([source]);
  if(!keys||!source||!keys.close.length||!keys.next.length)return;
  const choice=nextGesture([]);
  if(choice?.button!==button||!visible(button)||!button.isConnected||visible(dialog)||
    button.disabled||button.form||!layer.contains(button)||!dialog.isConnected)return;
  triggerGesture(choice);
  // Observe the transition through normal frame scheduling. Do not call
  // app methods directly, clone a running scene or advance its clock here.
  const deadline=new Date().getTime()+5500;
  while(new Date().getTime()<deadline){
    await new Promise(ok=>setTimeout(ok,85));
    if(!dialog.isConnected)return;
    if(visible(layer)||!visible(dialog)||+win.getComputedStyle(cover).opacity<.95)continue;
    const active=tutorialControls(dialog);
    if(active?.next!==next||active.close!==close||[...doc.querySelectorAll(modalSelector)].filter(visible).length!==1)return;
    const view=await extract(doc,doc.location.href,true,warnings,{...options,fragment:cover,controlKeys:new Map()},'guide0');
    const sheet=view.nodeEntries.get(cover);
    if(!sheet||sheet.kind!=='panel'||sheet.w<.75||sheet.h<.75)return;
    const count=await readTutorial(doc,view,options,extract,warnings,active,source,keys);
    if(!count)return;
    sheet.hiddenAttr=true;sheet.cssHidden=false;sheet.visible=false;sheet.fixed=true;sheet.parent='';
    for(const r of view.entries){r.id=r.key;result.entries.push(r);}
    for(const r of row.rules)if(r.source==='visible entry overlay'&&r.target===action.target){
      r.kind='tutorialOpen';r.value=sheet.key;
    }
    return count;
  }
}

// A single, non-form instructional modal. Require an advertised pair of
// actions and corroborate it against a registered keyboard callback.
export async function captureTutorial(doc,result,options,extract,warnings){
  const dialogs=[...doc.querySelectorAll(modalSelector)];
  const active=dialogs.filter(visible);
  if(!active.length&&dialogs.length)return followEntry(doc,result,options,extract,warnings,dialogs);
  if(active.length!==1)return;
  const controls=tutorialControls(active[0]);
  if(controls)return readTutorial(doc,result,options,extract,warnings,controls);
}

async function readTutorial(doc,result,options,extract,warnings,{dialog,cover,close,next},source,keys){
  const win=doc.defaultView;
  const sheet=result.nodeEntries.get(cover);
  if(!sheet||sheet.w<.75||sheet.h<.75||sheet.kind!=='panel')return;
  keys??=tutorialKeys(win.__tuKeyboardSources);
  const pages=[];
  function append(view){
    const root=view.nodeEntries.get(dialog),skip=view.nodeEntries.get(close),advance=view.nodeEntries.get(next);
    if(!root||!skip||!advance||skip.rules.length||advance.rules.length)return false;
    pages.push({root,skip,advance});return true;
  }
  if(!append(result))return;
  // Match the actual local source. A bounded next() branch must advance
  // an index without submitting a form, closing or saving the last card.
  const groups=[...dialog.querySelectorAll('*')].filter(el=>{
    const a=[...el.children];
    return a.length>=2&&a.length<=8&&a.every(v=>!v.textContent.trim()&&!v.children.length)&&
      a[0].className!==a[1].className&&a.slice(1).every(v=>v.className===a[1].className);
  });
  let complete=false;
  try{
    if(groups.length!==1)await options.progress?.('说明页进度指示器不唯一，未自动翻页');
    if(groups.length===1){
      const dots=[...groups[0].children],active=dots[0].className;
      source??=await tutorialSource(doc,close,next,options);
      const verified=!!source;
      if(source&&!keys)keys=tutorialKeys([source]);
      for(let i=1;verified&&keys&&i<dots.length;i++){
        if(dots[i-1].className!==active||!visible(next))break;
        next.click();
        await new Promise(ok=>setTimeout(ok,60));
        if(dots[i].className!==active||!visible(dialog))break;
        const page=await extract(doc,doc.location.href,true,warnings,{...options,fragment:dialog,controlKeys:new Map()},'guide'+i);
        if(!append(page))break;
        const root=pages.at(-1).root,base=pages[0].root;
        root.parent=base.parent;root.fixed=false;root.hiddenAttr=true;root.visible=false;root.cssHidden=false;
        const r=dialog.getBoundingClientRect(),parent=cover.getBoundingClientRect();
        root.x=(r.left-parent.left)/parent.width;root.y=(r.top-parent.top)/parent.height;
        root.w=r.width/parent.width;root.h=r.height/parent.height;
        for(const row of page.entries){row.id=row.key;result.entries.push(row);}
      }
      complete=verified&&pages.length===dots.length;
    }
  }catch{warnings.add('说明对话框的后续页面未能完整采集。');}
  if(!keys)return;
  for(const [i,page] of pages.entries()){
    if(i>0)for(const key of keys.back||[]){
      page.advance.rules.push({event:'keydown:'+key,kind:'tutorialBack',source:'tutorial dialog',
        target:sheet.key,property:page.root.key,value:pages[i-1].root.key});
    }
    for(const [button,action] of [[page.skip,'close'],[page.advance,'next']]){
      if(action==='next'&&!pages[i+1]&&!complete)continue;
      for(const event of ['click',...keys[action].map(k=>'keydown:'+k)]){
        const dest=action==='next'&&pages[i+1]?.root;
        button.rules.push({event,kind:dest?'tutorialNext':'tutorialClose',source:'tutorial dialog',
          target:sheet.key,property:page.root.key,value:dest?.key||''});
      }
    }
  }
  return pages.length;
}
export function nextGesture(steps){
  if(steps.length>=18||document.querySelector('input:focus,textarea:focus,[contenteditable=true]:focus'))return;
  const keys=[...document.querySelectorAll('kbd,[aria-keyshortcuts]')].filter(e=>visible(e)&&
    /^(?:enter|return|↵|回车|回車)$/i.test(e.getAttribute('aria-keyshortcuts')||e.textContent.trim()));
  let el=keys.find(e=>entryIntent(e.parentElement?.textContent));
  if(!el&&!steps.length){
    const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
    let text,n=0;
    while((text=walker.nextNode())&&++n<7000)if(entryIntent(text.nodeValue)&&visible(text.parentElement)){
      el=text.parentElement;break;
    }
  }
  if(!el&&steps.length){
    el=keys.find(e=>/(?:confirm|select|continue|skip|next|begin|deploy|play|start|确定|確認|决定|決定|跳过|略過|繼續|继续|出发|出發)/i.test(e.parentElement.innerText));
  }
  if(!el)return;
  const label=(el.parentElement?.innerText||el.innerText||'').trim().slice(0,150);
  if(/delete|overwrite|purchase|pay\b|submit|save\b|购买|付费|刪除|删除|覆盖|提交/i.test(label))return;
  const buttons=[...document.querySelectorAll('button,[role=button]')].filter(visible)
    .slice(0,36).map(b=>b.textContent.trim().slice(0,45)).join('|');
  // A multi-page introduction can reuse the same Enter / Next control.
  // Never repeat a generic confirm action solely because a counter changed.
  const progress=/\bnext\b|下一[页頁步]/i.test(label)?document.body.innerText.trim().replace(/\d+(?:\.\d+)?(?:\s*fps)?/gi,'').slice(0,380):'';
  const signature=label+'#'+buttons+'#'+progress;
  if(steps.some(s=>s.signature===signature))return;
  const button=el.closest('button,[role=button]');
  const parts=[];
  for(let p=el;p&&p!==document.body;p=p.parentElement)parts.unshift(p.localName+':nth-child('+([...p.parentElement.children].indexOf(p)+1)+')');
  return {el,button,record:{selector:'body > '+parts.join(' > '),signature,wait:1800,code:button?'click':'Enter'}};
}
export function triggerGesture(choice){
  if(choice.button){choice.button.click();return;}
  const target=document.activeElement||document.body;
  for(const type of ['keydown','keyup'])target.dispatchEvent(new KeyboardEvent(type,{key:'Enter',code:'Enter',keyCode:13,which:13,bubbles:true,cancelable:true}));
}
