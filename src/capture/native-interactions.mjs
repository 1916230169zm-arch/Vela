import {bindEntryOverlay,captureTutorial} from './native-entry-flow.mjs';
const text = value => String(value ?? '').replace(/\s+/g,' ').trim().slice(0,2048);
const clear={r:0,g:0,b:0,a:0}, white={r:1,g:1,b:1,a:1};
function rgba(css,fallback=clear) {
  const parts=/^rgba?\(([^)]+)\)/.exec(css||'')?.[1].match(/[\d.]+/g);
  return parts?.length>=3?{r:+parts[0]/255,g:+parts[1]/255,b:+parts[2]/255,a:parts[3]===undefined?1:+parts[3]}:fallback;
}
function localLink(value,base) {
  if(!value||value==='#')return '';
  try{const u=new URL(value,base);
    if(u.origin!==location.origin||!/^https?:$/.test(u.protocol))return '';
    const known=window.__threeUnityScenePlan?.pages||[];
    const path=known.find(p=>u.pathname.endsWith('/')&&(p===u.pathname+'index.html'||p===u.pathname+'index.htm'))||u.pathname;
    return path+u.search+u.hash;
  }catch{return '';}
}
function inlinePlan(el,event) {
  const body=(el.getAttribute('on'+event)||'').trim();
  if(!body)return [];
  const src='HTML on'+event, rules=[];
  const receiver=String.raw`document\.(getElementById|querySelector)\(\s*(['"])([^'"]+)\2\s*\)`;
  for(const st of body.split(';').map(x=>x.trim()).filter(Boolean)){
    let m=new RegExp('^'+receiver+String.raw`\.classList\.(toggle|add|remove)\(\s*(['"])([^'"]+)\5\s*\)$`).exec(st);
    if(m){rules.push({kind:'class',targetType:m[1]==='getElementById'?'id':'css',target:m[3],property:m[4],value:m[6]});continue;}
    m=new RegExp('^'+receiver+String.raw`\.(play|pause)\(\s*\)$`).exec(st);
    if(m){rules.push({kind:m[4]==='play'?'audioPlay':'audioPause',targetType:m[1]==='getElementById'?'id':'css',target:m[3]});continue;}
    m=new RegExp('^'+receiver+String.raw`\.(hidden|textContent|innerText|style\.(?:display|visibility|color|backgroundColor|opacity))\s*=\s*(?:(['"])(.*?)\5|(true|false))$`).exec(st);
    if(m){const type=m[1]==='getElementById'?'id':'css',prop=m[4],value=m[6]??m[7];
      if(prop==='hidden'&&!m[7]){rules.push({kind:'unsupported',detail:'hidden 需要布尔值'});continue;}
      rules.push({targetType:type,target:m[3],kind:prop==='hidden'?'hidden':prop.startsWith('style.')?'style':'text',property:prop.split('.')[1],value,prefix:value});continue;}
    m=/^(?:window\.)?location\.(href|hash)\s*=\s*(['"])(.*?)\2$/.exec(st);
    if(m){rules.push({kind:'navigate',value:m[1]==='hash'?'#'+m[3].replace(/^#/,''):m[3]});continue;}
    m=/^(?:(?:window\.)?location\s*=\s*(['"])(.*?)\1|(?:window\.)?location\.(?:assign|replace)\(\s*(['"])(.*?)\3\s*\))$/.exec(st);
    if(m){rules.push({kind:'navigate',value:m[2]??m[4]});continue;}
    if(/^return\s+false$/.test(st)){rules.push({kind:'preventDefault'});continue;}
    rules.push({kind:'unsupported',detail:'未识别的内联语句'});break;
  }
  return rules.map(rule=>({...rule,event,source:src}));
}
function rulesFor(el) {
  const records=Array.isArray(el.__threeUnityUiRules)?el.__threeUnityUiRules:[];
  return [...records,...['click','input','change'].flatMap(e=>inlinePlan(el,e))];
}
function targetOf(rule,el,doc) {
  try{return rule.targetType==='self'?el:rule.targetType==='id'?doc.getElementById(rule.target):rule.targetType==='css'?doc.querySelector(rule.target):null;}
  catch{return null;}
}
function controlKind(el,force,hasHandler) {
  const tag=el.localName,type=(el.type||'').toLowerCase();
  if(tag==='svg'||tag==='img'||tag==='input'&&type==='image'){
    return hasHandler||el.matches('[role="button"],input[type="image"]')?'imageButton':'image';
  }
  if(tag==='canvas')return 'canvas2d';
  if(tag==='summary'&&el.parentElement?.localName==='details')return 'button';
  if(['details','dialog'].includes(tag)||el.hasAttribute('popover'))return 'panel';
  if(tag==='input' && type==='range')return 'slider';
  if(tag==='select')return 'select';
  if(tag==='input' && ['checkbox','radio'].includes(type))return 'toggle';
  if(tag==='textarea'||tag==='input'&&['text','search','email','number','url','tel'].includes(type))return 'field';
  if(el.matches('button,a[href],[role="button"],input[type="button"],input[type="submit"]')||hasHandler&&el.hasAttribute('onclick'))return 'button';
  if(tag==='audio')return el.controls?'audio':null;
  if(tag==='source')return null;
  if(['script','style','option','br','wbr'].includes(tag))return null;
  if(hasHandler&&!el.querySelector('button,a,input,select,textarea,summary'))return 'button';
  if(!el.children.length && text(el.textContent))return 'label';
  if(force||el.id||el.childElementCount||el.classList.length)return 'panel';
  return null;
}
const edges=['Top','Right','Bottom','Left'];
function borderData(st){
  return edges.map(side=>({size:parseFloat(st?.['border'+side+'Width'])||0,color:rgba(st?.['border'+side+'Color'])}));
}
function decoration(st){
  return st&&(rgba(st.backgroundColor).a>0||/^(linear|radial)-gradient\(/.test(st.backgroundImage)||borderData(st).some(b=>b.size>0&&b.color.a>0));
}

// Repeated labels in a hidden settings tree must not push an active
// overlay or its ancestors out of the capture budget. Preserve DOM paint
// order even when reserving slots for visible controls near the end.
export function prioritizeInterface(rows,priority,limit){
  if(rows.length<=limit)return rows;
  const eligible=new Set(rows.map(([el])=>el)),keep=new Set();
  for(const [el,kind] of rows){
    if(keep.size>=limit)break;
    if(!priority(el,kind))continue;
    const chain=[];
    for(let n=el;n&&!keep.has(n);n=n.parentElement)if(eligible.has(n))chain.push(n);
    if(keep.size+chain.length<=limit)for(const n of chain)keep.add(n);
  }
  for(const [el] of rows){if(keep.size>=limit)break;keep.add(el);}
  return rows.filter(([el])=>keep.has(el));
}

export function gradientStops(args){
  const stops=[];
  for(const s of args){
    // CSS allows two positions per colour, equivalent to repeating a
    // stop. Browsers may serialize a zero as either 0%, 0 or 0px.
    const stop=/^(rgba?\([^)]+\))((?:\s+(?:-?[\d.]+%|0(?:px)?)){0,2})$/.exec(s.trim());
    if(!stop)return;
    const positions=stop[2].trim().split(/\s+/);
    for(const pos of positions)stops.push({color:rgba(stop[1]),p:pos?Math.max(0,Math.min(1,parseFloat(pos)/100)):null});
  }
  if(stops.length<2||stops.length>64)return;
  stops[0].p??=0;stops.at(-1).p??=1;
  for(let last=0,i=1;i<stops.length;i++){
    if(stops[i].p==null)continue;
    stops[i].p=Math.max(stops[last].p,stops[i].p);
    for(let j=last+1;j<i;j++)stops[j].p=stops[last].p+(stops[i].p-stops[last].p)*(j-last)/(i-last);
    last=i;
  }
  return stops;
}
// Retain a CSS gradient as a small transparent image on its own element.
// No scene pixels, text or descendants are included in this layer.
export function radialLayout(descriptor,w,h){
  const m=/^(?:(circle|ellipse)\s*)?(?:(\d*\.?\d+)(%|px)\s*(?:(\d*\.?\d+)(%|px))?\s*)?(?:at\s+(\d*\.?\d+)%\s+(\d*\.?\d+)%)?$/.exec(descriptor);
  if(!m)return;
  const x=m[6]!=null?+m[6]/100:.5,y=m[7]!=null?+m[7]/100:.5;
  let rx=m[2]?+m[2]/(m[3]==='%'?100:w):0,ry=m[4]?+m[4]/(m[5]==='%'?100:h):0;
  if(!m[2]){
    const a=Math.max(x,1-x),b=Math.max(y,1-y);
    if(m[1]==='circle'){rx=Math.hypot(a*w,b*h)/w;ry=rx*w/h;}
    else {rx=a*Math.SQRT2;ry=b*Math.SQRT2;}
  }else if(!m[4])ry=rx*w/h;
  if(rx>0&&ry>0)return {x,y,rx,ry};
}
async function gradientBackground(doc,el,e,rect,write){
  const st=doc.defaultView.getComputedStyle(el);
  const match=/^(linear|radial)-gradient\((.*)\)$/.exec(st.backgroundImage);
  if(!match||!rect.width||!rect.height||st.backgroundClip==='text')return;
  const args=match[2].split(/,\s*(?![^(]*\))/);
  let angle=180,radial;
  if(match[1]==='radial'){
    radial=radialLayout(args[0].startsWith('rgb')?'':args.shift(),rect.width,rect.height);
    if(!radial)return;
  }else if(/^-?[\d.]+deg$/.test(args[0]))angle=parseFloat(args.shift());
  else if(['to right','to left','to top','to bottom'].includes(args[0]))
    angle={'to right':90,'to left':270,'to top':0,'to bottom':180}[args.shift()];
  const stops=gradientStops(args);if(!stops)return;
  const x=Math.sin(angle*Math.PI/180),y=-Math.cos(angle*Math.PI/180);
  const canvas=doc.createElement('canvas'),scale=Math.min(1,512/Math.max(rect.width,rect.height));
  const w=canvas.width=!radial&&Math.abs(x)<1e-5?2:Math.max(2,Math.ceil(rect.width*scale));
  const h=canvas.height=!radial&&Math.abs(y)<1e-5?2:Math.max(2,Math.ceil(rect.height*scale));
  const ctx=canvas.getContext('2d'),img=ctx.createImageData(w,h);
  const span=Math.abs(w*x)+Math.abs(h*y);
  for(let j=0,k=0;j<h;j++)for(let i=0;i<w;i++){
    const p=radial?Math.hypot(((i+.5)/w-radial.x)/radial.rx,((j+.5)/h-radial.y)/radial.ry):
      .5+((i+.5-w/2)*x+(j+.5-h/2)*y)/span;
    let a=0;while(a<stops.length-2&&p>=stops[a+1].p)a++;
    const from=stops[a],to=stops[a+1];
    const t=Math.min(1,Math.max(0,(p-from.p)/Math.max(1e-6,to.p-from.p)));
    const u=from.color.a*(1-t),v=to.color.a*t,total=Math.max(1e-6,u+v);
    img.data[k++]=255*(from.color.r*u+to.color.r*v)/total;
    img.data[k++]=255*(from.color.g*u+to.color.g*v)/total;
    img.data[k++]=255*(from.color.b*u+to.color.b*v)/total;
    img.data[k++]=255*(u+v);
  }
  ctx.putImageData(img,0,0);
  const blob=await new Promise(done=>canvas.toBlob(done,'image/png'));
  if(blob){const path='textures/'+e.key+'.png';await write(path,blob);e.image=path;}
}
function transformed(value,st){
  switch(st?.textTransform){
    case 'uppercase':return value.toLocaleUpperCase();
    case 'lowercase':return value.toLocaleLowerCase();
    case 'capitalize':return value.replace(/(^|\s)(\S)/gu,(_,a,b)=>a+b.toLocaleUpperCase());
    default:return value;
  }
}
// A CSS line may contain several styled inline elements. Keep direct DOM text
// with its own measured line box so it is neither repeated nor inherited as a label.
function measureRuns(node,style){
  const out=[],doc=node.ownerDocument,range=doc.createRange(),value=node.nodeValue;
  if(!text(value))return out;
  const vertical=style.writingMode.startsWith('vertical');
  const rtl=style.direction==='rtl',limit=Math.min(4096,value.length);
  let line;
  for(let i=0;i<limit;){
    const char=String.fromCodePoint(value.codePointAt(i)),end=i+char.length;
    range.setStart(node,i);range.setEnd(node,end);i=end;
    const rect=range.getBoundingClientRect();if(rect.width<.01||rect.height<.01)continue;
    const sideways=vertical&&(style.textOrientation==='sideways'||style.textOrientation!=='upright'&&/[\u0020-\u024f\u0370-\u052f]/u.test(char));
    const newLine=vertical?(!sideways||!line?.sideways||Math.abs(line.left-rect.left)>1):
      (!line||Math.abs(line.top-rect.top)>.8||(!rtl&&rect.right<line.left-1));
    if(newLine){
      line={left:rect.left,top:rect.top,right:rect.right,bottom:rect.bottom,value:'',sideways};out.push(line);
    }
    line.value+=char;line.left=Math.min(line.left,rect.left);line.right=Math.max(line.right,rect.right);
    line.bottom=Math.max(line.bottom,rect.bottom);
  }
  return out.filter(b=>text(b.value));
}
export async function pixelImage(el,entry,rect,doc,write){
  let source=el,sourceW,sourceH,objectUrl;
  if(el.localName==='input'&&el.type==='image'){
    source=new Image();source.src=el.src;await source.decode();sourceW=source.naturalWidth;sourceH=source.naturalHeight;
  }else if(el.localName==='img'){
    if(!el.complete||!el.naturalWidth)return false;
    sourceW=el.naturalWidth;sourceH=el.naturalHeight;
  }else if(el.localName==='canvas'){
    if(!el.getContext('2d')||!el.width||!el.height)return false;
    sourceW=el.width;sourceH=el.height;
  }else{
    sourceW=Math.max(1,Math.round(rect.width));sourceH=Math.max(1,Math.round(rect.height));
    if(!rect.width||!rect.height)return false;
    const clone=el.cloneNode(true),original=[el,...el.querySelectorAll('*')],copy=[clone,...clone.querySelectorAll('*')];
    if(original.length>6000)return false;
    const paint=['fill','fill-opacity','fill-rule','stroke','stroke-width','stroke-linejoin','stroke-linecap',
      'stroke-opacity','stroke-dasharray','stroke-dashoffset','stroke-miterlimit','color','opacity','display','visibility',
      'clip-rule','paint-order','font-family','font-size','font-weight','text-anchor','stop-color','stop-opacity'];
    for(let i=0;i<copy.length;i++){
      const child=copy[i],st=doc.defaultView.getComputedStyle(original[i]);
      if(['script','foreignObject','image','style','animate','set'].includes(child.localName)){child.remove();continue;}
      for(const attr of [...child.attributes])if(/^on/i.test(attr.name)||attr.localName==='href'&&!attr.value.startsWith('#'))child.removeAttributeNode(attr);
      child.removeAttribute('style');
      for(const p of paint){const v=st.getPropertyValue(p);if(v&&!v.includes('url('))child.style.setProperty(p,i===0&&p==='opacity'?'1':v);}
    }
    // Standalone SVGs cannot resolve symbols in the source document's sprite.
    // Bring over the referenced local vector geometry without external links.
    const defs=doc.createElementNS(el.namespaceURI,'defs');
    for(const use of clone.querySelectorAll('use')){
      const href=use.getAttribute('href')||use.getAttributeNS('http://www.w3.org/1999/xlink','href');
      if(!href?.startsWith('#')||clone.querySelector('#'+CSS.escape(href.slice(1)))||defs.querySelector('#'+CSS.escape(href.slice(1))))continue;
      const ref=doc.getElementById(href.slice(1));
      if(!ref||!['symbol','path','g'].includes(ref.localName)||ref.querySelectorAll('*').length>1024)continue;
      const part=ref.cloneNode(true);
      for(const child of [part,...part.querySelectorAll('*')]){
        if(!['symbol','g','path','rect','line','circle','ellipse','polygon','polyline'].includes(child.localName)){child.remove();continue;}
        for(const a of [...child.attributes])if(/^on/i.test(a.name)||['href','style'].includes(a.localName)||/url\(/i.test(a.value))child.removeAttributeNode(a);
      }
      defs.appendChild(part);
    }
    if(defs.children.length)clone.prepend(defs);
    clone.setAttribute('width',String(sourceW));clone.setAttribute('height',String(sourceH));
    objectUrl=URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(clone)],{type:'image/svg+xml'}));
    source=new Image();source.src=objectUrl;
  }
  try{
    if(objectUrl)await source.decode();
    const ratio=Math.min(1,2048/Math.max(sourceW,sourceH)),canvas=doc.createElement('canvas');
    canvas.width=Math.max(1,Math.round(sourceW*ratio));canvas.height=Math.max(1,Math.round(sourceH*ratio));
    canvas.getContext('2d').drawImage(source,0,0,canvas.width,canvas.height);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));if(!blob)return false;
    const path='textures/'+entry.key+'.png';await write(path,blob);entry.image=path;return true;
  }finally{if(objectUrl)URL.revokeObjectURL(objectUrl);}
}
function viewState(style){
  return {display:style.display, visibility:style.visibility, opacity:style.opacity,
    color:style.color,backgroundColor:style.backgroundColor};
}
// The inert copy permits measuring controls hidden on first paint and probing CSS
// classes without dispatching app events, changing live DOM, or loading scripts.
function createMirror(doc,elements) {
  const frame=doc.createElement('iframe');
  frame.setAttribute('sandbox','allow-same-origin');
  frame.setAttribute('aria-hidden','true');
  frame.style.cssText='position:fixed!important;left:-40000px!important;top:0!important;width:'+doc.defaultView.innerWidth+'px!important;height:'+doc.defaultView.innerHeight+'px!important;border:0!important;visibility:hidden!important;pointer-events:none!important';
  doc.body.appendChild(frame);
  try {
    const clone=frame.contentDocument, win=frame.contentWindow, map=new Map();
    clone.open();
    clone.write('<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; style-src &apos;unsafe-inline&apos;"></head><body></body></html>');
    clone.close();
    const css=[];
    for(const sheet of doc.styleSheets)try{for(const rule of sheet.cssRules)if(rule.type!==3&&rule.type!==5)css.push(rule.cssText);}catch{}
    const style=clone.createElement('style');style.textContent=css.join('\n');clone.head.appendChild(style);
    function attrs(old,node){
      for(const a of old.attributes)if(!/^on/i.test(a.name)&&!['src','srcset','href','poster','data','srcdoc','action','formaction','is'].includes(a.name))try{node.setAttribute(a.name,a.value);}catch{}
    }
    attrs(doc.documentElement,clone.documentElement);attrs(doc.body,clone.body);map.set(doc.body,clone.body);
    let count=0;
    function copy(source,target) {
      for(const el of source.childNodes){
        if(++count>12000)throw Error('页面超过镜像布局上限');
        if(el.nodeType===3){const t=clone.createTextNode(el.nodeValue);target.appendChild(t);map.set(el,t);continue;}
        if(el.nodeType===1&&el.localName==='svg'){const svg=clone.createElementNS(el.namespaceURI,'svg');attrs(el,svg);target.appendChild(svg);map.set(el,svg);continue;}
        if(el.nodeType!==1||el===frame||el.namespaceURI!=='http://www.w3.org/1999/xhtml'||['script','style','link','iframe','object','embed','video','audio','template','noscript'].includes(el.localName))continue;
        const node=clone.createElement(el.localName.includes('-')?'div':el.localName);attrs(el,node);
        target.appendChild(node);map.set(el,node);copy(el,node);
      }
    }
    copy(doc.body,clone.body);
    const info={map,win,dispose:()=>frame.remove()};
    return info;
  }catch(e){frame.remove();throw e;}
}
function cssChanges(before,after) {
  const updates=[];
  for(const k of Object.keys(before))if(before[k]!==after[k])updates.push({property:k,off:before[k],on:after[k]});
  return updates;
}
export async function extractPage(doc,base,live,warnings,options,pageIndex) {
  const path=live && window.__threeUnityScenePlan?.route || new URL(base).pathname, rules=new Map(), targetSet=new Set(), forced=new Set();
  const media=[],audioByElement=new Map(),audioByConstructor=new Map(),files=new Map();
  async function localMedia(raw){
    if(!raw)return null;
    let u;
    try{u=new URL(raw,base);}catch{return null;}
    if(u.origin!==location.origin||!/^https?:$/.test(u.protocol)||!/[.](wav|ogg|mp3|aif|aiff)$/i.test(u.pathname))return null;
    if(files.has(u.href))return files.get(u.href);
    const work=(async()=>{
      const response=await fetch(u.href,{cache:'force-cache'});
      if(!response.ok||Number(response.headers.get('content-length'))>64*1024*1024)return null;
      const bytes=await response.arrayBuffer();
      if(bytes.byteLength>64*1024*1024||!bytes.byteLength)return null;
      const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
      return {path:decodeURIComponent(u.pathname).replace(/^\/+/,''),sha256:Array.from(digest,v=>v.toString(16).padStart(2,'0')).join('')};
    })().catch(()=>null);
    files.set(u.href,work);return work;
  }
  async function addMedia(raw,el,identity){
    const info=await localMedia(raw);
    if(!info){warnings.add((el?.id||identity||'audio')+' · 音源未能导入。支持包内 WAV、OGG、MP3、AIFF，单个音源上限 64 MiB。');return null;}
    const a={key:'audio-'+pageIndex+'-'+media.length,page:path,name:text(el?.id||el?.getAttribute('aria-label')||info.path.split('/').pop()),
      ...info,autoplay:!!el?.autoplay,loop:!!el?.loop,muted:!!el?.muted,volume:el?.volume??1,rate:el?.playbackRate||1,controls:!!el?.controls,workerCues:[...(el?.__threeUnityWorkerCues||[])]};
    media.push(a);return a;
  }
  const scope=options.fragment;
  for(const el of scope?[]:new Set([...doc.querySelectorAll('audio'),...(doc.defaultView?.__threeUnityAudioElements||[])])){
    if(!el.isConnected&&!el.currentSrc&&!el.getAttribute('src'))continue;
    const firstSource=Array.from(el.querySelectorAll('source[src]')).find(s=>!s.type||el.canPlayType(s.type));
    const a=await addMedia(el.currentSrc||el.getAttribute('src')||firstSource?.getAttribute('src'),el);
    if(a)audioByElement.set(el,a);
  }
  const width=doc.defaultView?.innerWidth||innerWidth,height=doc.defaultView?.innerHeight||innerHeight;
  const scroller=doc.scrollingElement||doc.documentElement;
  const scrolling=(style,axis)=>!['hidden','clip'].includes(style?.['overflow'+axis]);
  const pageStyle=live?doc.defaultView.getComputedStyle(scroller):null;
  const bodyStyle=live?doc.defaultView.getComputedStyle(doc.body):null;
  const mainCanvas=live&&[options.context?.renderer?.domElement,options.context?.canvas,options.canvas].find(el=>el?.isConnected&&el.ownerDocument===doc);
  const pageLayout={id:path,clientW:live?scroller.clientWidth||width:width,clientH:height,
    scrollW:live?Math.max(scroller.scrollWidth,doc.body.scrollWidth):width,scrollH:live?Math.max(scroller.scrollHeight,doc.body.scrollHeight):height,
    offsetX:live?scroller.scrollLeft:0,offsetY:live?scroller.scrollTop:0};
  pageLayout.scrollX=live&&scrolling(pageStyle,'X')&&scrolling(bodyStyle,'X')&&pageLayout.scrollW>pageLayout.clientW+2;
  pageLayout.scrollY=live&&scrolling(pageStyle,'Y')&&scrolling(bodyStyle,'Y')&&pageLayout.scrollH>pageLayout.clientH+2;
  pageLayout.background=rgba(bodyStyle?.backgroundColor);
  if(!pageLayout.background.a)pageLayout.background=rgba(pageStyle?.backgroundColor);
  if(!pageLayout.scrollX)pageLayout.scrollW=pageLayout.clientW;
  if(!pageLayout.scrollY)pageLayout.scrollH=pageLayout.clientH;
  const candidates=(scope?[scope,...scope.querySelectorAll('*')]:Array.from(doc.body?.querySelectorAll('*')||[]))
    .filter(el=>(el.namespaceURI==='http://www.w3.org/1999/xhtml'||el.localName==='svg'&&!el.parentElement?.closest('svg'))&&!el.closest('script,style,template,noscript'));
  // Bind global shortcuts to one element on the owning page. Do not mark a
  // label or panel as a pointer target just because it has a keyboard route.
  const shortcuts=!scope&&live?[doc,doc.defaultView].flatMap(owner=>{
    const records=owner?.__threeUnityUiRules;
    return Array.isArray(records)?records.filter(r=>/^key(?:up|down)(?:Lower|Upper)?:[A-Za-z0-9]+$/.test(r.event)):[];
  }):[];
  for(const r of shortcuts){
    const target=targetOf(r,null,doc);if(target)targetSet.add(target);
  }
  for(const el of candidates){
    const list=rulesFor(el);
    if(!list.length)continue;
    rules.set(el,list);
    for(const r of list){const target=targetOf(r,el,doc);if(target)targetSet.add(target);}
  }
  const hashes=new Set();
  for(const el of candidates){
    const routes=[el.getAttribute('href'),...(rules.get(el)||[]).filter(r=>r.kind==='navigate').map(r=>r.value)];
    for(const value of routes){const link=localLink(value,base);if(link.startsWith(path+'#')){
      try{const t=doc.getElementById(decodeURIComponent(link.slice(path.length+1)));if(t){targetSet.add(t);hashes.add(t);}}catch{}
    }}
  }
  for(const target of targetSet)forced.add(target);
  for(const placeholder of doc.querySelectorAll('dialog [id]:empty'))forced.add(placeholder);
  const entries=[],byNode=new Map(),used=new Set(),kinds=new Map();
  for(const el of candidates){
    if(el.parentElement?.closest('select,textarea')&&!forced.has(el))continue;
    let kind=el===mainCanvas?'viewport':controlKind(el,forced.has(el),rules.has(el));
    // Empty inline children can be the entire fill of a CSS meter.
    // Their selector can be inherited from the container's class.
    if(!kind&&live&&!el.children.length&&el.namespaceURI==='http://www.w3.org/1999/xhtml'&&
       !el.matches('input,source,option,br,wbr,audio,video,iframe,link,meta')&&
       decoration(doc.defaultView.getComputedStyle(el)))kind='panel';
    if(!kind)continue;
    kinds.set(el,kind);
    if(kind==='panel'&&!el.childElementCount&&live&&decoration(doc.defaultView.getComputedStyle(el)))forced.add(el);
    if(kind!=='panel'||forced.has(el)||rules.has(el)||[...el.childNodes].some(n=>n.nodeType===3&&text(n.nodeValue)))
      for(let parent=el;parent&&parent!==doc.body;parent=parent.parentElement)forced.add(parent);
  }
  const eligible=[...kinds].filter(([el,kind])=>kind!=='panel'||forced.has(el));
  const priority=(el,kind)=>{
    if(kind==='viewport'||targetSet.has(el))return true;
    if(!live)return false;
    if(el.checkVisibility&&!el.checkVisibility({opacityProperty:true,visibilityProperty:true}))return false;
    const r=el.getBoundingClientRect();
    return r.width>0&&r.height>0&&r.right>0&&r.bottom>0&&r.left<width&&r.top<height;
  };
  const selected=prioritizeInterface(eligible,priority,live&&!scope?1200:500);
  if(selected.length<eligible.length)warnings.add('页面超过原生控件上限，优先保留可见区域和关联控件。');
  for(const [el,kind] of selected){
    let id=el.id||el.getAttribute('name')||el.getAttribute('data-action')||'element-'+entries.length;
    if(used.has(id))id+=(('-'+entries.length));used.add(id);
    const key='ui-'+pageIndex+'-'+entries.length;
    let owner=el.parentElement;while(owner&&!byNode.has(owner))owner=owner.parentElement;
    const page=path,p=owner&&byNode.get(owner);
    const rich=(kind==='button'&&el.childElementCount>0)||kind==='panel'&&el.childElementCount>0;
    const label=kind==='label'||kind==='button'&&!rich?text(el.textContent||el.value):'';
    const st=live?doc.defaultView.getComputedStyle(el):null, r=el.getBoundingClientRect();
    const popover=el.hasAttribute('popover'),dialog=el.localName==='dialog';
    const closed=popover?!el.matches(':popover-open'):dialog&&!el.open;
    const displayHidden=el.hidden||st?.display==='none'||el.style.display==='none'||closed;
    let fixed=live&&st.position==='fixed'&&(!scope||el===scope);
    if(fixed)for(let ancestor=el.parentElement;ancestor&&ancestor!==doc.body;ancestor=ancestor.parentElement){
      const a=byNode.get(ancestor);if(a&&(a.fixed||a.closed||a.disclosure||a.overlay||!a.visible||a.opacity<1||targetSet.has(ancestor))){fixed=false;break;}
    }
    const entry={id,key,parent:fixed?'':p?.key||'',fixed,kind,label:transformed(label,st),rich,page,target:localLink(el.getAttribute('href'),base),
      accessible:text(el.getAttribute('aria-label')||el.title||el.getAttribute('alt')),borders:borderData(st),spacing:parseFloat(st?.letterSpacing)||0,
      italic:st?.fontStyle==='italic',wrap:!['nowrap','pre'].includes(st?.whiteSpace),fit:st?.objectFit||'fill',
      nativeRange:kind==='slider'&&st&&st.appearance!=='none',accent:rgba(st?.accentColor),
      visible:!displayHidden,hiddenAttr:el.hidden,cssHidden:!el.hidden&&!closed&&displayHidden,visibility:st?.visibility||'visible',
      opacity:st?parseFloat(st.opacity):1,passThrough:st?.pointerEvents==='none',disabled:el.disabled||el.getAttribute('aria-disabled')==='true',
      flow:!live||!r.width||!r.height,x:0,y:0,w:0,h:0,
      fontSize:parseFloat(st?.fontSize)||14,fontFamily:st?.fontFamily||'',color:rgba(st?.color,white),background:rgba(st?.backgroundColor),
      border:rgba(st?.borderTopColor),borderWidth:parseFloat(st?.borderTopWidth)||0,
      radius:(parseFloat(st?.borderTopLeftRadius)||0)*(st?.borderTopLeftRadius?.endsWith('%')?Math.min(r.width,r.height)/100:1),
      bold:parseInt(st?.fontWeight)>=600,fontWeight:parseInt(st?.fontWeight)||400,align:st?.textAlign||'',
      min:kind==='slider'?Number(el.min||0):0,max:kind==='slider'?Number(el.max||100):0,
      value:kind==='slider'?Number(el.value):0,step:kind==='slider'?Number(el.step||1)||0:0,
      padLeft:parseFloat(st?.paddingLeft)||0,padRight:parseFloat(st?.paddingRight)||0,
      radioGroup:kind==='toggle'&&el.type==='radio'?JSON.stringify([pageIndex,el.form?[...doc.forms].indexOf(el.form):-1,el.name||null,el.name?'':key]):'',
      multiline:el.localName==='textarea',limit:el.maxLength??-1,placeholder:el.placeholder||'',
      textValue:kind==='field'||kind==='toggle'?el.value:'',checked:!!el.checked,audioKey:audioByElement.get(el)?.key||'',
      choices:Array.from(el.options||[],o=>({label:text(o.textContent),value:o.value})),selected:el.selectedIndex||0,rules:[],
      disclosure:el.localName==='details',closed:el.localName==='details'?!el.open:!!closed,
      overlay:popover||dialog,disclosureParent:p?.disclosure&&el!==owner.querySelector(':scope > summary')?p.key:'',
      scrollX:live&&['auto','scroll'].includes(st.overflowX)&&el.scrollWidth>el.clientWidth+2,
      scrollY:live&&['auto','scroll'].includes(st.overflowY)&&el.scrollHeight>el.clientHeight+2,
      scrollW:el.scrollWidth||0,scrollH:el.scrollHeight||0,clientW:el.clientWidth||0,clientH:el.clientHeight||0,
      offsetX:el.scrollLeft||0,offsetY:el.scrollTop||0,clip:live&&['hidden','clip'].includes(st.overflowX)&&['hidden','clip'].includes(st.overflowY),
      positioned:!!st&&st.position!=='static',zIndex:Number.parseInt(st?.zIndex)||0};
    if(kind==='viewport'){entry.background=clear;entry.borderWidth=0;entry.borders=[];entry.label='';}
    entries.push(entry);byNode.set(el,entry);if(live)options.controlKeys?.set(el,id);
  }
  if(shortcuts.length){
    const owner=byNode.has(mainCanvas)?mainCanvas:byNode.keys().next().value;
    if(owner)rules.set(owner,[...(rules.get(owner)||[]),...shortcuts]);
    else warnings.add('未找到可绑定全局快捷键的页面元素。');
  }
  const measured=new Map(),classCache=new Map();
  let mirror;
  const needMirror=live&&!scope&&([...rules.values()].some(r=>r.some(a=>a.kind==='class'))||entries.some(e=>e.closed||e.flow&&(!e.visible||e.parent)));
  try {
    if(needMirror)try{mirror=createMirror(doc,byNode);}catch{warnings.add('隐藏布局或 CSS class 的效果无法完整测量。');}
    const byKey=new Map(entries.map(e=>[e.key,e]));
    for(const [el,e] of byNode){
      if(el.localName==='label'&&byNode.has(el.control))e.labelFor=byNode.get(el.control).key;
      if(el.localName==='summary'&&el.parentElement?.localName==='details'&&el===el.parentElement.querySelector(':scope > summary')){
        const panel=byNode.get(el.parentElement);
        if(panel)e.rules.push({event:'click',kind:'disclosure',target:panel.key,property:'toggle',source:'HTML details/summary'});
      }
      if(el.hasAttribute('popovertarget')){
        const panel=byNode.get(doc.getElementById(el.getAttribute('popovertarget')));
        if(panel?.overlay)e.rules.push({event:'click',kind:'disclosure',target:panel.key,property:el.getAttribute('popovertargetaction')||'toggle',source:'HTML popovertarget'});
      }
      for(const action of rules.get(el)||[]){
        if(action.kind==='unsupported'){warnings.add(e.id+' · '+action.source+' · '+action.detail);continue;}
        if(action.kind==='preventDefault'){e.target='';continue;}
        if(action.kind==='navigate'){
          const target=localLink(action.value,base);if(target)e.rules.push({...action,target});else warnings.add(e.id+' · '+action.source+' · 外部导航未导入。');continue;
        }
        if(action.kind==='audioPlay'||action.kind==='audioPause'){
          let sound;
          if(action.targetType==='audioConstructor'){
            if(!audioByConstructor.has(action.target))audioByConstructor.set(action.target,await addMedia(action.value,null,action.target));
            sound=audioByConstructor.get(action.target);
          }else sound=audioByElement.get(targetOf(action,el,doc));
          if(sound)e.rules.push({...action,target:sound.key});
          else warnings.add(e.id+' · '+action.source+' · 播放或暂停的目标未能绑定到本地音源。');
          continue;
        }
        const target=targetOf(action,el,doc), dst=byNode.get(target);
        if(!dst){warnings.add(e.id+' · '+action.source+' · 找不到动作目标 '+action.target);continue;}
        if(action.kind==='disclosure'&&!dst.overlay&&!dst.disclosure){warnings.add(e.id+' · '+action.source+' · 源控件不具备 disclosure/open 语义。');continue;}
        const plan={...action,target:dst.key};
        if(action.kind==='class'){
          const node=mirror?.map.get(target), token=action.value;
          if(!node||!token||/\s/.test(token)){warnings.add(e.id+' · '+action.source+' · 无法解析 class '+token);continue;}
          plan.initial=target.classList.contains(token);
          const cacheKey=JSON.stringify([dst.key,token]);
          if(!classCache.has(cacheKey)){
            const watch=[...byNode].map(([real,control])=>[mirror.map.get(real),control]).filter(([n])=>n);
            node.classList.remove(token);
            const off=watch.map(([n])=>viewState(mirror.win.getComputedStyle(n)));
            node.classList.add(token);
            const changes=[];
            watch.forEach(([n,control],i)=>{for(const item of cssChanges(off[i],viewState(mirror.win.getComputedStyle(n))))changes.push({...item,target:control.key});});
            node.classList.toggle(token,plan.initial);classCache.set(cacheKey,changes);
          }
          plan.effects=classCache.get(cacheKey);
          if(!plan.effects.length){warnings.add(e.id+' · '+action.source+' · class '+token+' 未产生可转换的显隐、颜色或透明度变化。');continue;}
        }
        e.rules.push(plan);
      }
    }
    if(mirror)for(const [el] of byNode){
      const n=mirror.map.get(el);if(!n)continue;
      if(el.localName==='details'||el.localName==='dialog')n.open=true;
      if(n.hasAttribute('popover')){try{n.showPopover();}catch{}}
      if(n.hidden)n.hidden=false;
      if(mirror.win.getComputedStyle(n).display==='none')n.style.setProperty('display','block','important');
    }
    for(const [el,e] of byNode){
      let r=el.getBoundingClientRect();
      const elDetails=el.closest('details:not([open])');
      const mirrored=(!r.width||!r.height||(elDetails&&elDetails!==el&&!el.closest('summary')))&&mirror?.map.has(el);
      if(mirrored)r=mirror.map.get(el).getBoundingClientRect();
      measured.set(e.key,r);
      const p=byKey.get(e.parent),pr=measured.get(e.parent);
      const sx=pr&&p?.scrollX,sy=pr&&p?.scrollY;
      const [bt,br,bb,bl]=(p?.borders||[]).map(b=>b.size);
      const pw=(sx?p.scrollW:sy?p.clientW:pr?.width-(bl||0)-(br||0))||(e.fixed?width:pageLayout.scrollW);
      const ph=(sy?p.scrollH:sx?p.clientH:pr?.height-(bt||0)-(bb||0))||(e.fixed?height:pageLayout.scrollH);
      if(live&&r.width>0&&r.height>0){
        e.flow=false;e.x=(r.left-(pr?.left||0)-(bl||0)+(sx?p.offsetX:!pr&&!e.fixed?pageLayout.offsetX:0))/pw;
        e.y=(r.top-(pr?.top||0)-(bt||0)+(sy?p.offsetY:!pr&&!e.fixed?pageLayout.offsetY:0))/ph;e.w=r.width/pw;e.h=r.height/ph;
      }
      if((e.kind==='image'||e.kind==='imageButton'||e.kind==='canvas2d')&&live&&!options.skipImages){
        try{if(!await pixelImage(el,e,r,doc,options.write)&&e.visible)warnings.add(e.id+' · 源图像或附加画布像素未能读取。');}
        catch{warnings.add(e.id+' · 源图像像素无法读取。');}
      }
      if(live&&!options.skipImages&&!e.image&&['panel','label','button'].includes(e.kind)){
        try{await gradientBackground(doc,el,e,r,options.write);}
        catch{warnings.add(e.id+' · 界面渐变背景未能生成。');}
      }
      if(!['label','panel','button'].includes(e.kind))continue;
      const sourceText=[...el.childNodes].filter(node=>node.nodeType===3&&text(node.nodeValue));
      if(!sourceText.length)continue;
      const st=live?doc.defaultView.getComputedStyle(el):null;
      const lines=sourceText.flatMap(node=>{
        const n=mirrored?mirror.map.get(node):node;
        return live&&n?measureRuns(n,st):[{value:node.nodeValue}];
      });
      if(!e.rich&&lines.length<2&&!st?.writingMode.startsWith('vertical')){if(lines.length===1)e.wrap=false;continue;}
      if(!lines.length)continue;
      if(e.kind==='label')e.kind='panel';
      e.label='';e.rich=true;
      const [top,right,bottom,left]=e.borders.map(b=>b.size);
      const boxW=e.scrollX?e.scrollW:r.width-(left||0)-(right||0),boxH=e.scrollY?e.scrollH:r.height-(top||0)-(bottom||0);
      for(const ln of lines){
        if(entries.length>=3000){warnings.add('单页原生文字行数达到上限。');break;}
        const key='ui-'+pageIndex+'-'+entries.length,label=transformed(text(ln.value),st);
        const absolute=live&&boxW>0&&boxH>0&&Number.isFinite(ln.left);
        const w=ln.right-ln.left,h=ln.bottom-ln.top,dx=ln.sideways?(w-h)/2:0,dy=ln.sideways?(h-w)/2:0;
        (e.textRuns??=[]).push(key);
        entries.push({id:key,key,kind:'label',parent:e.key,page:path,label,visible:true,visibility:'visible',opacity:1,
          flow:!absolute,x:absolute?(ln.left+dx-r.left-(left||0)+(e.scrollX?e.offsetX:0))/boxW:0,
          y:absolute?(ln.top+dy-r.top-(top||0)+(e.scrollY?e.offsetY:0))/boxH:0,
          w:absolute?(ln.sideways?h:w)/boxW:1,h:absolute?(ln.sideways?w:h)/boxH:0,sideways:!!ln.sideways,
          fontSize:e.fontSize,fontFamily:e.fontFamily,fontWeight:e.fontWeight,spacing:e.spacing,italic:e.italic,bold:e.bold,color:e.color,align:'left',wrap:false,
          background:clear,border:clear,borders:[],rules:[],run:true});
      }
    }
  }finally{mirror?.dispose();}
  if(live&&!scope&&mainCanvas)bindEntryOverlay(doc,byNode,mainCanvas);
  for(const el of candidates)if(!scope&&el.matches('canvas,video,iframe,textarea,input[type=file]')){
    if(el.localName==='canvas' && live){if(el!==mainCanvas)warnings.add('附加画布已采集初始像素。后续绘制与指针逻辑的支持情况请核对行为报告。');}
    else if(!byNode.has(el))warnings.add('存在未转换的 DOM 媒体、嵌入页或文件选择控件。');
  }
  if(live&&!scope&&bodyStyle&&pageStyle&&scroller!==doc.body&&!pageLayout.scrollX&&!pageLayout.scrollY){
    const root=rgba(pageStyle.backgroundColor),body=rgba(bodyStyle.backgroundColor);
    if(root.a&&body.a&&bodyStyle.backgroundColor!==pageStyle.backgroundColor){
      const r=doc.body.getBoundingClientRect(),key='native-body-'+pageIndex;
      pageLayout.background=root;
      entries.unshift({id:key,key,kind:'panel',page:path,visible:true,visibility:'visible',opacity:1,zIndex:-100000,
        x:r.left/width,y:r.top/height,w:r.width/width,h:r.height/height,background:body,border:clear,borders:[],rules:[]});
    }
  }
  // A custom dropdown often overlays a transparent select on an equally
  // positioned text preview. Replace the matched pair with one native field
  // so keyboard and pointer changes always display the current value.
  for(const [el,field] of byNode){
    if(field.kind!=='select'||field.opacity!==0||field.disabled||!live||!field.visible||field.w<=0)continue;
    const label=field.choices[field.selected]?.label;
    if(!label)continue;
    const previews=[...el.parentElement.children].map(n=>byNode.get(n)).filter(p=>
      p?.kind==='label'&&p.parent===field.parent&&p.visible&&p.opacity>0&&
      p.label===label&&!p.rules?.length&&p.x>=field.x-.02&&p.x+p.w<=field.x+field.w+.02&&
      Math.abs((p.y+p.h/2)-(field.y+field.h/2))<field.h*.25);
    if(previews.length!==1)continue;
    const preview=previews[0];
    field.opacity=preview.opacity;field.background=preview.background;field.color=preview.color;
    preview.visible=false;preview.cssHidden=true;
  }
  return {entries,media,pageLayout,nodeEntries:byNode,anchors:[...hashes].filter(el=>byNode.has(el)).map(el=>({route:path+'#'+encodeURIComponent(el.id),page:path,target:byNode.get(el).key})),
    mainCanvasKey:byNode.get(mainCanvas)?.key||'',pages:[path]};
}
function textPage(path, contents, index) {
  const width=innerWidth,height=innerHeight,lines=contents.replace(/\r\n?/g,'\n').split('\n');
  const charsPerLine=Math.max(12,Math.floor((width-64)/17));
  const entries=[],ink={r:.12,g:.12,b:.12,a:1};
  let top=55;
  const add=(kind,label,y,h,rules=[])=>{
    const key='document-'+index+'-'+entries.length;
    entries.push({key,id:key,page:path,kind,label,visible:true,opacity:1,color:ink,fontSize:18,
      wrap:true,x:24/width,y,w:(width-48)/width,h,background:kind==='button'?{r:.91,g:.91,b:.91,a:1}:clear,rules});
  };
  add('button','← 返回',10,36,[{kind:'documentBack',event:'click'}]);
  for(const line of lines){const h=Math.max(1,Math.ceil(Array.from(line).length/charsPerLine))*26;
    if(line)add('label',line,top,h);top+=h;}
  const scrollH=Math.max(height,top+20);
  for(const e of entries){e.y/=scrollH;e.h/=scrollH;}
  return {entries,media:[],anchors:[],pages:[path],pageLayout:{id:path,clientW:width,clientH:height,
    scrollW:width,scrollH,scrollY:scrollH>height,background:white}};
}
export async function writeNativeInteractions(three,options,nodeIds,scene,camera) {
  const warnings=new Set(), start=window.__threeUnityScenePlan?.route || new URL(location.href).pathname, seen=new Set([start]);
  const scenePages=new Set(window.__threeUnityScenePlan?.pages||[]);
  const queue=[{doc:document,base:location.href,live:true}],pages=new Set(),elements=[],audio=[],anchors=[],pageLayouts=[];
  let mainCanvasKey='',initial;
  for(let i=0;i<queue.length;i++){
    const {doc,base,live}=queue[i];let result;
    if(queue[i].plainText!==undefined){const url=new URL(base);result=textPage(url.pathname+url.search,queue[i].plainText,i);}
    else if(live&&options.context?.initialUI){
      const {snapshotLiveUI,prepareInitialUI}=await import('./native-initial-ui.mjs');
      const active=await snapshotLiveUI(options);
      initial=await prepareInitialUI(options.context.initialUI,active,options,warnings);
      if(initial){
        result=initial.base;
        // Initial UI is captured before the first stroke / generated example. Retain
        // sound cues discovered when the same audio instances later receive a Worker result.
        const later=new Map(active.result.media.map(a=>[a.key,a]));
        for(const a of result.media){const row=later.get(a.key);if(row?.sha256===a.sha256)a.workerCues=row.workerCues;}
      }
      else{
        result=active.result;
        for(const [file,blob] of active.files)await options.write(file,blob);
        for(const msg of active.warnings)warnings.add(msg);
      }
    }else result=await extractPage(doc,base,live,warnings,options,i);
    if(live)options.liveControls=result.nodeEntries;
    // Each of these auxiliary probes opens another instance of the entire
    // page. Respect the shared, single-world budget here as well as in the
    // controller probes. Plain DOM bindings and live modal probes still run.
    const allowReload=live&&!options.context?.singleWorldProbe;
    if(allowReload){
      const {captureBufferControls}=await import('./native-media-controls.mjs');
      try{await captureBufferControls(result,options,warnings);}catch(error){warnings.add('Web Audio 采集未完成：'+error.message);}
    }
    if(allowReload && result.media?.length){
      const {captureMediaControls}=await import('./native-media-controls.mjs');
      try{await captureMediaControls(result);}catch(error){warnings.add('音频控件运行采集未完成：'+error.message);}
    }
    if(allowReload && (window.__threeUnitySetsPageLanguage || doc.querySelector('dialog'))){
      const {writePresentationStates}=await import('./native-ui-states.mjs');
      try { await writePresentationStates(result,options,extractPage,warnings); }
      catch(error){warnings.add('原作的界面语言状态未能导出：'+error.message);}
    }
    if(live&&!initial&&result.mainCanvasKey){
      try{
        const cards=await captureTutorial(doc,result,options,extractPage,warnings);
        if(cards)await options.progress?.('已采集可交互的说明页 '+cards+' 页');
      }
      catch{warnings.add('说明对话框的交互未能确认。');}
    }
    // Resolve only after all DOM probes have matched the original audio URLs.
    for(const a of result.media)if(options.opusHashes?.has(a.sha256)){
      a.path='opus-'+a.sha256+'.wav';
      a.sha256=options.opusHashes.get(a.sha256);
    }
    result.pages.forEach(p=>pages.add(p));elements.push(...result.entries);audio.push(...result.media);
    pageLayouts.push(result.pageLayout);anchors.push(...result.anchors);if(result.mainCanvasKey)mainCanvasKey=result.mainCanvasKey;
    for(const e of result.entries){
      for(const target of [e.target,...e.rules.filter(r=>r.kind==='navigate').map(r=>r.target)]){
        const path=target?.split('#')[0];if(!path||seen.has(path)||scenePages.has(target)||scenePages.has(path)||!/[.](?:html?|txt)(?:[?].*)?$/i.test(path))continue;
        seen.add(path);if(queue.length>=12){warnings.add('本地页面超过 12 页，后续链接未导入。');continue;}
        try{const rsp=await fetch(path);if(!rsp.ok)throw Error();
          const html=await rsp.text();if(html.length>2e6)throw Error();
          if(/[.]txt$/i.test(new URL(path,base).pathname)){
            if(html.length>128*1024 || html.split('\n').length>2500 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(html) || /text\/html/i.test(rsp.headers.get('content-type')||''))throw Error();
            queue.push({base:new URL(path,base).href,live:false,plainText:html});continue;
          }
          queue.push({doc:new DOMParser().parseFromString(html,'text/html'),base:new URL(path,base).href,live:false});
          warnings.add('本地链接可切换到目标页面的原生 UI。该页独立的 3D 场景、样式和外部脚本需另外核对。');
        }catch{warnings.add('无法读取本地页面 '+path);}
      }
    }
  }
  const routes=new Set([...pages,...anchors.map(a=>a.route)]);
  // Evaluated links from JS-created controls can name worlds absent from static HTML.
  const sceneRoutes=new Set();
  for(const element of elements){
    for(const route of [element.target,...element.rules.filter(rule=>rule.kind==='navigate').map(rule=>rule.target)]){
      if(!route)continue;
      const url=new URL(route,location.origin);
      if(scenePages.has(url.pathname) && (url.search || url.hash.startsWith('#/'))){
        sceneRoutes.add(url.pathname+url.search+(url.hash.startsWith('#/')?url.hash:''));
      }
    }
  }
  for(const route of sceneRoutes)scenePages.add(route);
  const converted=route=>routes.has(route)||scenePages.has(route)||scenePages.has(route.split('#')[0]) && route.split('#')[0]!==start;
  for(const e of elements){
    if(e.target&&!converted(e.target)){warnings.add(e.id+' · 本地链接目标未能导入 '+e.target);e.target='';}
    e.rules=e.rules.filter(r=>{if(r.kind!=='navigate'||converted(r.target))return true;warnings.add(e.id+' · 未能导入导航目标 '+r.target);return false;});
  }
  const activeHash=start+location.hash,first=routes.has(activeHash)?activeHash:start;
  const doc={kind:'generic',sceneRoutes:[...sceneRoutes],title:document.title,elements,pages:[...pages],initialPage:first,audio,anchors,pageLayouts,mainCanvasKey,
    translatedUiActions:elements.reduce((n,e)=>n+e.rules.length+(e.target?1:0),0),warnings:[...warnings],viewportWidth:innerWidth,viewportHeight:innerHeight};
  try{
    const {writeLocalFaces}=await import('./native-fonts.mjs');
    await writeLocalFaces(options,doc,warnings);
  }catch(e){warnings.add('网页字体采集未完成：'+e.message);}
  const save=async()=>{
    if(initial)doc.initialStates=initial.finish();doc.warnings=[...warnings];
    await options.write('native-interactions.json',new Blob([JSON.stringify(doc)],{type:'application/json'}));
  };
  if(initial)options.finishInitialUI=save;else await save();
  return [...warnings];
}
