const pause=ms=>new Promise(done=>setTimeout(done,ms));
export function isWorld(item){
  if(!item.scene?.isScene)return false;
  let mesh=0,verts=0,custom=true;
  item.scene.traverseVisible(o=>{
    if(!o.geometry?.attributes?.position)return;
    mesh++;verts+=o.geometry.attributes.position.count;
    if(!o.material?.isShaderMaterial)custom=false;
  });
  const camera=item.camera;
  return mesh>0 && !(custom && mesh<=2 && verts<=8 && (!camera || camera.isOrthographicCamera));
}
function shape(scene){
  let first='';
  scene.traverse(o=>{
    if(first.length>240 || !o.geometry)return;
    const mat=Array.isArray(o.material)?o.material[0]:o.material;
    first+='|'+o.type+':'+(o.name||o.geometry.name||o.geometry.type)+':'+(o.geometry.attributes?.position?.count||0)+':'+(mat?.name||mat?.color?.getHexString()||'');
  });
  return (scene.name||'')+first;
}
export function worldKey(scene,all){
  if(!scene)return '';
  const signature=shape(scene);
  const peers=(all.initial||all).filter(c=>shape(c.scene)===signature);
  const index=peers.findIndex(c=>c.scene===scene);
  return signature+'@'+(index<0 && peers.length>1?'dynamic':Math.max(0,index));
}
function current(win){
  // When a composer presents a full-screen quad, the world is drawn only to
  // render targets. Prefer direct presentation within the same frame.
  const items=(win.__threeUnityScenes||[]).filter(c=>c.lastDraw!=null && c.camera && isWorld(c));
  return items.sort((a,b)=>b.lastDraw-a.lastDraw||(b.lastScreen??0)-(a.lastScreen??0))[0];
}
function selector(el){
  if(el.id && document.querySelectorAll('#'+CSS.escape(el.id)).length===1)return '#'+CSS.escape(el.id);
  const parts=[];
  for(;el && el!==document.body;el=el.parentElement)
    parts.unshift(el.localName+':nth-child('+([...el.parentElement.children].indexOf(el)+1)+')');
  return 'body > '+parts.join(' > ');
}
async function settle(win){
  // Also accepts a one-shot renderer that only draws in response to a click.
  await pause(220);
  let same=0,last;
  for(let i=0;i<16;i++){
    const c=current(win);
    if(c && c.scene===last){if(++same>=2)return c;}
    else {last=c?.scene;same=0;}
    await pause(90);
  }
  return current(win);
}
export async function replay(win,steps,target){
  await settle(win);
  const list=win.__threeUnityScenes;
  list.initial||=list.slice();
  for(const step of steps){
    const el=win.document.querySelector(step);
    if(!el || el.disabled)throw Error('无法重放原作的场景切换控件 '+step);
    el.click();await settle(win);
  }
  const c=current(win);
  if(!c || (target && worldKey(c.scene,win.__threeUnityScenes)!==target))throw Error('原作切换后的 3D 场景未能复现。');
  win.__threeUnityScenePlan.activeScene=c.scene;
  return c;
}
export function localNavigation(pages){
  return [...document.querySelectorAll('a[href],button,[role=button],[onclick]')].some(e=>{
    const inline=e.getAttribute('onclick')||'';
    const routes=[e.getAttribute('href'),/location(?:(?:\.href)?\s*=|\.(?:replace|assign)\s*\()\s*['"]([^'"]+)/.exec(inline)?.[1],
      ...(e.__threeUnityUiRules||[]).filter(r=>r.kind==='navigate').map(r=>r.value)];
    return routes.some(href=>{
      if(!href)return false;
      try{const url=new URL(href,document.baseURI);
        return url.origin===location.origin && pages.some(p=>p===url.pathname+url.search+url.hash || p===url.pathname+url.search ||
          url.pathname.endsWith('/') && p===url.pathname+'index.html');
      }catch{return false;}
    });
  });
}
async function freshProbe(){
  const frame=document.createElement('iframe');
  frame.name='three-native-scene-probe';
  frame.setAttribute('sandbox','allow-scripts allow-same-origin');
  frame.setAttribute('aria-hidden','true');
  frame.style.cssText='position:fixed;pointer-events:none;border:0;left:0;top:0;z-index:-9999;width:'+innerWidth+'px;height:'+innerHeight+'px';
  frame.src=location.href;document.body.appendChild(frame);
  try{
    for(let i=0;i<60;i++){
      const win=frame.contentWindow;
      if(win?.document?.readyState==='complete' && current(win))return frame;
      await pause(100);
    }
    throw Error('独立预览未捕捉到已绘制的场景。');
  }catch(e){frame.remove();throw e;}
}
export async function discoverLinks(ctx,options){
  const plan=window.__threeUnityScenePlan||{};
  const record={key:ctx.worldKey||'',name:ctx.scene.name||'',links:[],warnings:[]};
  if(ctx.navigationPage)return record;
  let controls=[...document.querySelectorAll('button,[role=tab],[role=button]')].filter(el=>
    options.controlKeys?.has(el) && !el.disabled && !el.closest('a[href],form,[inert],[hidden]') && el.getClientRects().length);
  if(!ctx.hasSceneChoices && (controls.length>5||ctx.activatedControl))controls=controls.filter(el=>window.__threeUnitySceneInputs?.has(el) ||
    el.matches('[data-scene],[data-scene-id]') || el.closest('[data-scenes],[data-worlds]'));
  if(controls.length>24)record.warnings.push('同页场景切换控件超过 24 个，本次只探测前 24 个。');
  for(const el of controls.slice(0,24)){
    let frame;
    try{
      frame=await freshProbe();
      const win=frame.contentWindow;
      const before=await replay(win,plan.steps||[],plan.target);
      if(worldKey(before.scene,win.__threeUnityScenes)!==record.key)continue;
      const css=selector(el),other=win.document.querySelector(css);
      if(!other || other.disabled)continue;
      other.click();
      const after=await settle(win);
      if(after && after.scene!==before.scene){
        record.links.push({input:options.controlKeys.get(el),selector:css,target:worldKey(after.scene,win.__threeUnityScenes),
          title:after.scene.name||el.getAttribute('aria-label')||el.textContent.trim()});
      }
    }catch(e){
      record.warnings.push('探测同页场景切换失败 '+(el.id||el.textContent.trim())+' · '+e.message);
      if(!frame)break;
    }finally{frame?.remove();}
  }
  return record;
}
