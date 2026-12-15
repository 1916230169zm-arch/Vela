import {domPath,closeControlProbe,preserveProbeStorage} from './native-control-effects.mjs';
import { probePairTable } from './native-pair-table.mjs';
const wait=t=>new Promise(r=>setTimeout(r,t));
const shown=e=>e?.isConnected&&e.getClientRects().length&&!e.disabled;
const label=e=>[e.id,e.textContent,e.title,e.getAttribute('aria-label'),...Object.values(e.dataset)].join(' ');
const scalar=e=>Object.values(e.dataset).filter(v=>v&&v.length<128);
const children=o=>{const result=[];o.traverse(n=>{if(!n.isCamera&&!n.isLight)result.push(n);});return result;};
const number=x=>Math.round(x*1e5)/1e5;
const transform=o=>[...o.position.toArray(),...o.quaternion.toArray(),...o.scale.toArray(),+o.visible,
  ...(o.material?.color?.isColor?o.material.color.toArray():[])].map(number);
const numbered=t=>t?.replace(/\d+(?:\.\d+)?/g,'#');
const snapshot=(nodes,ids)=>nodes.map((o,i)=>({node:ids[i],values:transform(o)})).filter(r=>r.node);
const textRows=(list,needle)=>list.filter(r=>r.kind==='label'&&r.label?.includes(needle)).map(r=>r.key);
const formWords=/(?:\b(?:rename|edit[\s_-]*name)\b|重命名|改名|命名)/i;
const removeWords=/(?:\b(?:remove|delete)\b|删除|移除|铲除)/i;

// Replay in a disposable local view. A fresh instance and explicit animation
// clock are essential: changing one card must never mutate the source scene.
export async function workflows(dp,scene,rows,key,dangerous,closing){
  const all=[...rows],pages=[...dp.pages.values()].filter(p=>p.children.some(c=>c.preview));
  if(!pages.length||dp.writer.options.context?.activatedControl)return;
  const frame=document.createElement('iframe'),restore=preserveProbeStorage();
  frame.name='three-native-motion-probe';
  frame.setAttribute('sandbox','allow-scripts allow-same-origin');
  frame.style.cssText='position:fixed;inset:0;z-index:-2147483647;border:none;pointer-events:none;width:'+innerWidth+'px;height:'+innerHeight+'px';
  frame.src=location.href;
  const start=performance.now();
  try{
    document.body.append(frame);const w=frame.contentWindow;
    let main;
    for(let n=0;n<60&&!main;n++){
      await wait(65);w.__threeUnityStep?.(0);
      main=w.__threeUnityScenes?.find(c=>c.renderer&&c.camera&&c.scene.children.length===scene.children.length);
    }
    if(!main||!w.__threeUnityStep)return;
    const doc=w.document,paths=new Map(all.filter(([o])=>o?.isConnected).map(([o,r])=>[r.key,domPath(o)]));
    const live=r=>{
      const src=all.find(([,a])=>a===r)?.[0];
      if(src&&scalar(src).length){
        const matches=[...doc.getElementsByTagName(src.localName)].filter(o=>Object.keys(src.dataset).every(k=>o.dataset[k]===src.dataset[k]));
        if(matches.length===1)return matches[0];
      }
      return paths.has(r.key)?doc.querySelector(paths.get(r.key)):null;
    };
    let t=0,boundaryClock=false;
    const step=async(n=1,onTick)=>{
      if(onTick)boundaryClock=true;
      for(let i=0;i<n;i++){
        // A page may accumulate its own fractional simulation steps against
        // an existing absolute clock. Sample just inside a boundary so a
        // rounding error does not defer an inclusive comparison by a frame.
        // Keep the exported clock on integer milliseconds (drift < 1 µs).
        t+=100;
        const now=boundaryClock?t*(1+1e-10):t;
        if(!w.__threeUnityStep(now)||performance.now()-start>26000)throw Error('交互探针超时或源页面已停止更新');
        await Promise.resolve();
        if(onTick)onTick(i+1);
      }
    };
    main.renderer.render=()=>{};
    const flow={cards:[],items:[],timeline:[],modes:[],targets:[]};
    // Require a stable numeric cadence across a run of ten ticks before
    // treating an integer label as the application's own monotonic clock.
    const clocksToCheck=all.filter(([o,r])=>o.id&&r.kind==='label'&&r.label?.match(/\d+/g)?.length===1&&!/[.,:]\d/.test(r.label))
      .map(([o,r])=>({r,o:doc.getElementById(o.id),times:[]})).filter(e=>e.o);
    const sampleClocks=()=>{
      for(const e of clocksToCheck){
        if(!e.o.isConnected||e.times.length>10)continue;
        const value=e.o.textContent.trim();
        if(numbered(value)!==numbered(e.r.label))continue;
        const n=Number(value.match(/\d+/)?.[0]);
        if(!e.times.length||n!==e.times.at(-1)[1])e.times.push([t,n]);
      }
    };
    const pagesByKey=new Map(),objects=[...dp.writer.objects];
    let scope,first;
    const restoreList=async page=>{
      const returns=dp.returnToBase.get(page.base);
      const ctrl=all.find(([,r])=>returns?.has(r.id)&&shown(live(r)));
      if(ctrl){live(ctrl[1]).click();await step(2);}
    };
    // Limit optional confirmation probes to local dialog openers. Never
    // press a confirmation or submit a form during conversion.
    const dialogs=new Set();
    for(const e of doc.querySelectorAll('script[type=module][src]')){
      if(new URL(e.src).origin!==location.origin)continue;
      try{
        const js=(await (await fetch(e.src,{cache:'force-cache'})).text()).slice(0,350000);
        for(const m of js.matchAll(/if\s*\(\s*[\w$]+\s*===?\s*['"]([\w-]+)['"][^)]*\)?\)\s*\{\s*([\w$]*(?:dialog|sheet|modal)[\w$]*)\s*\([^\n]*?<button[^>]*?confirm[-_]/gi))dialogs.add(m[1]);
      }catch{}
    }
    for(const page of pages){
      if(first)await restoreList(first);
      const ctrl=all.filter(([o,r])=>page.controls.has(r.id)&&o.isConnected);
      const trigger=ctrl.find(([o])=>scalar(o).length===1&&o.querySelector('small'))||ctrl.at(-1);
      const el=ctrl.map(([,r])=>live(r)).find(shown);
      if(!shown(el))continue;
      el.click();await step(2);
      const base=live({key:page.base});if(!base)continue;
      const get=button=>[...base.querySelectorAll('button')].find(b=>key(b)===button.key);
      const card={root:page.root,base:page.base,open:[...page.controls],extras:page.extra.map(e=>e.key),items:[]};
      const token=scalar(trigger[0])[0];
      const source=token&&objects.find(([o])=>o.isGroup&&Object.values(o.userData||{}).includes(token));
      if(source)card.node=source[1];
      for(const b of page.buttons){
        const btn=get(b);if(!btn||!b.control||!btn.closest('body')||btn.closest('form,a'))continue;
        const rename=formWords.test(label(btn)),remove=removeWords.test(label(btn));
        // Opening a destructive button must not trigger its operation. Only
        // inspect confirmation dialogs after verifying the handler opens one.
        if(!rename&&!remove)continue;
        if(remove){
          const value=scalar(btn).find(v=>/^[\w-]+$/.test(v));
          if(!value||!dialogs.has(value)||!source)continue;
        }
        btn.click();await step();
        const modal=doc.querySelector('dialog[open]');if(!modal)continue;
        try{
          const input=modal.querySelector('form input:not([type]),form input[type=text]');
          if(rename&&(!input?.value||!textRows(page.entries,input.value).length))continue;
          const dialog=await dp.fragment(modal,page.entries[0].page);
          if(!dialog)continue;
          const submit=rename?input.form.querySelector('button[type=submit],button:not([type])'):
            [...modal.querySelectorAll('button')].find(o=>removeWords.test(label(o)));
          const ok=dialog.rows.get(submit)?.key;
          if(!ok)continue;
          const root=dialog.entries[0];root.overlay=false;root.zIndex=4096;
          const entry={open:b.control,root:root.key,ok,cancel:[...modal.querySelectorAll('button')].filter(o=>o!==submit).map(o=>dialog.rows.get(o)?.key).filter(Boolean)};
          dp.elements.push(...dialog.entries);
          if(rename){
            entry.field=dialog.rows.get(input)?.key;entry.limit=Math.max(1,input.maxLength>0?input.maxLength:256);
            const name=input.value;
            entry.name=name;
            entry.targets=textRows([...page.entries,...page.children.flatMap(c=>c.entries)],name);
            entry.controls=ctrl.filter(([o])=>o.textContent.includes(name)).map(([,e])=>e.key);
            card.edit=entry;
          }else card.remove=entry;
        }finally{modal.close();}
      }
      flow.cards.push(card);pagesByKey.set(page.root,card);
      if(!first){first=page;scope=base;}
    }
    if(!first)return;
    const view=dp.views.find(v=>v.camera===first.children[0]?.preview?.camera);
    const choice=first.buttons.find(b=>b.control===first.children[0].control);
    if(!view||!choice)return;
    await restoreList(first);
    const replay=[...all].find(([,r])=>first.controls.has(r.id)&&shown(live(r)))?.[1];
    if(replay)live(replay).click();
    else if(first!==pages.at(-1))return;
    await step(2);
    const button=[...scope.querySelectorAll('button')].find(b=>key(b)===choice.key);if(!button)return;
    button.click();await step(4);
    const sub=w.__threeUnityScenes.find(c=>c.camera&&c.renderer&&c!==main&&shown(c.renderer.domElement)&&c.renderer.domElement!==main.renderer.domElement);
    if(!sub)return;
    sub.renderer.render=()=>{};
    const canvas=sub.renderer.domElement,nodes=children(sub.scene),ids=view.ids;
    if(nodes.length!==ids.length)return;
    let panel=canvas.parentElement;
    const safe=o=>shown(o)&&!closing(o)&&!dangerous(o)&&!o.closest('form,a[href]')&&!o.hasAttribute('formaction');
    while(panel&&panel!==doc.body&&!panel.querySelector('h1,h2,h3,h4,[role=heading]'))panel=panel.parentElement;
    if(!panel||panel===doc.body)return;
    const title=panel.querySelector('h1,h2,h3,h4,[role=heading]');
    const heading=()=>title.innerText.trim();
    const source=first.children[0].entries;
    const zone=[...panel.children].find(o=>!o.contains(canvas)&&!o.contains(title)&&o.querySelector('button[aria-pressed]')&&[...o.querySelectorAll('button')].some(b=>!b.hasAttribute('aria-pressed')&&safe(b)));
    if(!zone){dp.flows.push(flow);return;}
    const head=heading(),root=source.find(r=>r.label===head);
    const command=()=>[...zone.querySelectorAll('button')].find(b=>!b.hasAttribute('aria-pressed')&&safe(b));
    const modes=()=>[...zone.querySelectorAll('button[aria-pressed]')].filter(safe);
    const initial=command(),buttons=modes();
    const commandRow=source.find(r=>r.kind==='button'&&r.label===initial.innerText.trim());
    let zoneRow=commandRow;
    while(zoneRow&&zoneRow.parent!==source[0].key)zoneRow=source.find(r=>r.key===zoneRow.parent);
    if(!root||!zoneRow)return;
    const offset=r=>source.indexOf(r),modeRows=buttons.map(b=>source.find(r=>r.kind==='button'&&r.label===b.innerText.trim()));
    const actions=all.filter(([o])=>o.localName==='button'&&o.closest('[role=toolbar]')&&o.hasAttribute('aria-pressed'));
    const reset=source.filter(r=>r.kind==='button'&&/(?:恢复|复位|重置|reset|home)/i.test((r.accessible||'')+r.label));
    const rowHeading=first.entries.find(r=>r.parent&&r.kind==='label'&&head.endsWith(r.label)&&r.label.length>1)?.label;
    const group=source.find(r=>r.parent===source.find(q=>q.key===first.children[0].preview.canvas)?.parent&&r.kind==='panel'&&
      source.filter(x=>x.parent===r.key&&x.accessible&&x.kind==='panel').length>2);
    const paragraph=source.find(r=>r.label===zone.querySelector('p')?.innerText);
    const header=source.find(r=>r.kind==='label'&&r.label===canvas.parentElement.querySelector('strong')?.innerText);
    for(const p of pages){
      const card=pagesByKey.get(p.root);if(!card)continue;
      for(const c of p.children){
        const a=c.entries;if(!c.preview||c.preview.camera!==view.camera||a.length!==source.length)continue;
        const id=r=>a[offset(r)]?.key;
        const item={root:c.root,open:[c.control,...c.aliases.map(r=>r.id)],close:c.back,zone:id(zoneRow),title:id(root),
          modes:modeRows.map(id),reset:reset.map(id),start:id(commandRow),canvas:c.preview.canvas,
          caption:id(paragraph),markers:id(group),startLabel:rowHeading,header:id(header),
          status:p.entries.find(r=>r.label===rowHeading&&+r.key.split('-').at(-1)>+c.control.split('-').at(-1))?.key};
        card.items.push(c.root);flow.items.push(item);
      }
    }
    const init=snapshot(nodes,ids);
    const switches=[...panel.querySelectorAll('input[type=checkbox]')];
    for(const toggle of switches){
      if(!shown(toggle))continue;
      const count=()=>canvas.parentElement.querySelectorAll('[aria-label]').length;
      const before=count();toggle.click();await step(2);
      const delta=before-count();toggle.click();await step(2);
      if(delta>0&&before===count())for(const item of flow.items){
        const c=pages.flatMap(p=>p.children).find(c=>c.root===item.root);
        item.markerToggle=c.entries.filter(e=>e.kind==='toggle')[switches.indexOf(toggle)]?.key;
      }
    }
    flow.returns=[...new Set([...dp.returnToBase.values()].flatMap(s=>[...s]))];
    flow.openText=head;
    const state=()=>snapshot(nodes,ids).slice(1).filter((r,i)=>r.values.some((v,j)=>Math.abs(v-init[i+1].values[j])>.015));
    const restoreButton=buttons.find(b=>b.getAttribute('aria-pressed')==='true');
    const handle=()=>[...canvas.parentElement.querySelectorAll('button')].find(o=>shown(o)&&w.getComputedStyle(o).cursor==='grab');
    for(const b of buttons){
      const id=key(b),trigger=modes().find(x=>key(x)===id);
      if(!trigger)continue;
      trigger.click();await step(3);
      const ref=actions.find(([o])=>scalar(o).some(x=>scalar(b).includes(x)));
      const mode={control:ref?.[1].id,poses:state(),caption:zone.querySelector('p')?.textContent};
      const h=handle();
      if(h){
        mode.tool=mode.poses.find(r=>!init[ids.indexOf(r.node)].values[10]&&r.values[10])?.node;
        mode.grip=h.innerText;
        const tip=canvas.parentElement.querySelector('[class*="tip" i]');
        const box=h.getBoundingClientRect(),p=tip?.getBoundingClientRect();
        if(p?.width){mode.dx=box.x+box.width/2-p.x-p.width/2;mode.dy=box.y+box.height/2-p.y-p.height/2;}
      }
      flow.modes.push(mode);
    }
    if(restoreButton)modes().find(x=>key(x)===key(restoreButton))?.click();
    await step(2);
    const trigger=command();
    if(!trigger||key(trigger)!==key(initial))return;
    const clocks=all.filter(([o])=>o.localName==='select'&&o.options.length>=2&&[...o.options].every(opt=>Number(opt.value)>0&&/^[\d.]+\s*[x×]$/i.test(opt.text)));
    if(clocks.length===1)flow.rate=clocks[0][1].id;
    const pauses=all.filter(([o,r])=>r.kind==='button'&&/(?:\bpause\b|暂停)/i.test(label(o)));
    if(pauses.length===1)flow.pause=pauses[0][1].id;
    const baseline=new Map([...doc.querySelectorAll('button')].map(b=>[key(b),b]));
    const take=async()=>{
      const part=await dp.fragment(zone,first.entries[0].page);
      if(!part)return;
      const prefix=rowHeading&&head.endsWith(rowHeading)?head.slice(0,-rowHeading.length):null;
      const entry={root:part.root,title:heading(),status:prefix&&numbered(heading()).startsWith(numbered(prefix))?
        heading().slice(prefix.length):'',poses:state(),time:t/1000};
      const subTitle=canvas.parentElement.querySelector('strong')?.innerText;
      if(subTitle)entry.heading=subTitle;
      const bar=[...zone.querySelectorAll('[style]')].find(o=>o.style.width.endsWith('%'));
      entry.bar=part.rows.get(bar)?.key;
      const timer=[...zone.querySelectorAll('p,small,span')].find(o=>/\d+\.\d+/.test(o.textContent)&&!o.childElementCount);
      if(timer){entry.timer=part.rows.get(timer)?.key;entry.text=timer.textContent;}
      const button=command();if(button)entry.next=part.rows.get(button)?.key;
      const back=[...zone.querySelectorAll('button')].find(b=>closing(b)||/close/i.test(label(b)));if(back)entry.back=part.rows.get(back)?.key;
      if(flow.timeline.length){const prev=flow.timeline.at(-1);prev.duration=number(entry.time-prev.time);}
      dp.elements.push(...part.entries);flow.timeline.push(entry);return entry;
    };
    // Capture projected drag targets from a different item so the primary
    // action stays in its original state. Read actual pointer outcomes.
    const peer=first.children[1],other=first.buttons.find(o=>o.control===peer?.control);
    const choose=b=>[...scope.querySelectorAll('button')].find(o=>key(o)===b.key)?.click();
    if(other&&flow.modes.some(m=>m.tool)&&group){
      try{
        choose(other);await step(9);
        await probeGestures({dp,flow,handle,canvas,w,step,key,modes,buttons,zone,group,source,nodes,ids,sub,heading,command,take,state,actions,all,live});
      }catch(e){dp.writer.warn('拖动流程未完成：'+e.message);}
      // A partially recorded optional path must not prepend stages to the primary action.
      flow.timeline.length=0;
      choose(choice);await step(3);
      if(restoreButton)modes().find(x=>key(x)===key(restoreButton))?.click();
      await step(2);
    }
    const liveCommand=command();
    if(!liveCommand||key(liveCommand)!==key(trigger))return;
    liveCommand.click();let previous=head,stable=0;
    for(let i=0;i<1000&&flow.timeline.length<10;i++){
      await step();
      sampleClocks();
      if(heading()!==previous){
        previous=heading();stable=0;
        const row=await take();if(!row)break;
      }else stable++;
      if(stable===6&&flow.timeline.length)flow.timeline.at(-1).poses=state();
      if(stable>30&&!flow.timeline.length)break;
      if(stable>=10&&flow.timeline.length&&!flow.timeline.at(-1).timer){
        const next=command();
        if(!next||flow.timeline.at(-1).clicked)break;
        flow.timeline.at(-1).clicked=true;next.click();await step(24);
        if(heading()===previous)break;
        const final=await take();if(final){flow.timeline.at(-2).duration=0;await step(10);final.poses=state();}
        break;
      }
      if(!(i%45))await wait(0);
    }
    if(flow.timeline.length){
      const last=flow.timeline.at(-1);
      const added=[...doc.querySelectorAll('button')].filter(b=>shown(b)&&!panel.contains(b)&&!scope.contains(b)&&!baseline.has(key(b))&&scalar(b).length);
      const extra=added.find(b=>[...b.parentElement.children].some(o=>o!==b&&baseline.has(key(o))));
      if(extra){
        const parent=all.find(([o])=>o.id&&o.id===extra.parentElement.id);
        const packet=await dp.fragment(extra,first.entries[0].page);
        if(packet&&parent){
          const prev=parent[1],group=packet.entries[0];group.fixed=false;group.parent=prev.key;
          const box=extra.parentElement.getBoundingClientRect(),rect=extra.getBoundingClientRect();
          group.x=(rect.x-box.x)/box.width;group.y=(rect.y-box.y)/box.height;group.w=rect.width/box.width;group.h=rect.height/box.height;
          last.reward=packet.root;dp.elements.push(...packet.entries);
          try{await probePlacement({dp,main,all,actions,extra,packet,flow,step,live,objects,scope,first,key,shown,w,safe});}
          catch(e){dp.writer.warn('新增物品放置路径采样未完成：'+e.message);}
        }
      }
    }
    for(const {r,times} of clocksToCheck){
      if(times.length<11)continue;
      const ms=(times.at(-1)[0]-times[1][0])/9;
      if(ms<200||!times.slice(1).every(([stamp,n],i)=>n===times[0][1]+i+1&&Math.abs(stamp-times[1][0]-i*ms)<=150))continue;
      flow.clock={key:r.key,text:r.label,duration:ms/1000};break;
    }
    const changes=new Set([...flow.timeline,...flow.branch||[],...flow.modes].flatMap(o=>o.poses.map(p=>p.node)));
    flow.base=init.filter(r=>changes.has(r.node));
    const text=dp.elements.filter(e=>e.key.startsWith((flow.indicator||'--').slice(0,-1))).find(e=>e.label?.includes(flow.cards[0].edit?.name));
    const reward=flow.timeline.at(-1)?.reward,output=reward&&dp.elements.filter(e=>e.key.startsWith(reward.slice(0,-1))).find(e=>e.label?.includes(flow.cards[0].edit?.name));
    if(text){flow.feedback=text.key;flow.feedbackText=text.label;}
    if(output){flow.rewardText=output.label;flow.rewardLabel=output.key;}
    if(flow.placement&&flow.modes.some(m=>m.transfer)){
      try{
        const table=await probePairTable(w,flow,all,dp.elements);
        if(table){
          flow.pairTable=table;
          try{
            const candidate=all.find(([,r])=>table.open?.includes(r.id)&&shown(live(r)));
            if(candidate&&!dangerous(live(candidate[1]))){
              live(candidate[1]).click();await step();
              const dialog=doc.querySelector('dialog[open],[role=dialog][aria-modal=true]');
              if(shown(dialog)&&dialog.innerText.includes(table.title)){
                const layout=readReportLayout(dialog,w);
                if(layout&&layout.rows.every(name=>table.actors.some(a=>name===a.category))
                  &&layout.columns.slice(1).every(name=>table.actors.some(a=>name.split(/[\s·]+/)[0]===a.code))){
                  table.layout=layout;
                  const boxes=[...dialog.querySelectorAll('label input[type=checkbox]')].filter(shown);
                  const before=dialog.querySelectorAll('table').length;
                  if(boxes.length===2&&boxes[0].checked&&!boxes[1].checked){
                    boxes[1].click();await step();
                    const tables=dialog.querySelectorAll('table');
                    if(tables.length===before+1){
                      const last=tables[tables.length-1];
                      layout.matrixTitle=last.parentElement?.querySelector('h4')?.innerText?.trim();
                      layout.corner=last.tHead?.rows[0].cells[0].innerText?.trim();
                    }
                  }
                }
              }
            }
          }catch(e){dp.writer.warn('统计表排版未确认：'+e.message);}
          dp.writer.warn('已从源模型提取 '+table.pairs.length+' 个有序组合及其概率分布，动态统计按每组已完成的记录累计。');
        }
      }catch(e){dp.writer.warn('未确认可用的组合概率表：'+e.message);}
    }
    dp.flows.push(flow);
    dp.writer.warn('动态视口已测得 '+flow.items.length+' 个独立项目、'+flow.modes.length+' 种工具模式和 '+flow.timeline.length+' 个连续操作阶段。未采到的分支和自定义拖动判定仍需核对。');
  }finally{closeControlProbe(frame);restore();}
}

// Infer summary panels by their accessible structure. Save typography, grid
// dimensions and captions only. All numbers and actions remain live in Unity.
function readReportLayout(dialog,w){
  const css=e=>w.getComputedStyle(e);
  const rect=e=>e.getBoundingClientRect();
  const label=e=>e?[...e.childNodes].filter(n=>n.nodeType===3).map(n=>n.nodeValue).join('').trim():'';
  const text=e=>e?.innerText?.trim()||'';
  const rgb=(e,prop='backgroundColor')=>{
    const m=e&&css(e)[prop]?.match(/[.\d]+/g);
    if(!m||m.length<3||m[3]==='0')return '';
    return '#'+m.slice(0,3).map(v=>(+v).toString(16).padStart(2,'0')).join('');
  };
  const labels=grid=>[...grid.children].map(n=>label(n)||text(n.firstElementChild));
  const list=s=>[...dialog.querySelectorAll(s)].filter(shown);
  const grids=list('div,ol,ul,section').filter(e=>css(e).display==='grid'&&e.children.length>1&&e.children.length<=16);
  const data=list('table').filter(e=>e.tHead&&e.tBodies.length);
  const summary=grids.find(e=>!e.closest('article')&&[...e.children].every(c=>c.querySelector('b small')));
  const groups=grids.find(e=>e.querySelector('button')&&e.querySelector('span'));
  const tabs=grids.find(e=>e.closest('article')&&e!==summary&&[...e.children].every(c=>c.querySelector('b small')));
  const sequence=grids.find(e=>e.localName==='ol');
  const highlights=grids.find(e=>e.querySelector('strong')&&e.querySelector('small'));
  const flags=list('label').filter(b=>b.querySelector('input[type=checkbox]'));
  if(!summary||!tabs||!groups||!data.length||!highlights||flags.length!==2)return;
  const header=dialog.querySelector('header'),grid=data[0],ink=summary.querySelector('b');
  const widths=e=>[...e.tHead.rows[0].cells].map(c=>number(rect(c).width/rect(e).width*100));
  const titles=e=>e?[...e.tHead.rows[0].cells].map(text):[];
  const rows=e=>e?[...e.tBodies[0].rows].map(r=>text(r.cells[0])):[];
  const colors=list('[style]').filter(e=>e.style.width?.endsWith('%')).map(e=>rgb(e)).filter(Boolean);
  const actions=list('button').filter(e=>!e.closest('header')&&!e.closest('article')&&!groups.contains(e)&&rect(e).top<rect(summary).top);
  const panel=header?.nextElementSibling;
  const gridHeading=grid.closest('section')?.querySelector('h3');
  return {width:rect(dialog).width,height:rect(dialog).height,header:header&&rect(header).height,
    padding:parseFloat(panel&&css(panel).paddingLeft)||0,paper:rgb(dialog),ink:rgb(ink,'color'),accent:rgb(groups.firstElementChild),
    groupHeight:rect(groups).height,tileHeight:rect(summary).height,numberSize:parseFloat(css(ink).fontSize),
    pale:rgb(highlights.firstElementChild),tone:rgb(grid.tHead),border:rgb(summary,'borderTopColor'),
    row:rect(grid.tHead.rows[0]).height,size:parseFloat(css(grid).fontSize),colors,
    subtitle:text(actions[0]?.parentElement?.parentElement?.querySelector('p')),actions:actions.map(text),
    overview:labels(summary),units:[...summary.children].map(n=>text(n.querySelector('small'))),
    groups:labels(groups),notes:[...groups.children].map(n=>text(n.querySelector(':scope > small'))),
    sequence:sequence?[...sequence.children].map(n=>label(n.querySelector('b'))):[],
    footer:text(grid.closest('section')?.lastElementChild?.matches('p')?grid.closest('section').lastElementChild:null),
    counts:labels(tabs),highlights:labels(highlights),flags:flags.map(text),
    headings:titles(grid),widths:widths(grid),rows:rows(grid),
    caption:text(gridHeading),columns:titles(data[1]),legend:rows(data[1]),
    subheading:text(grid.closest('section')?.querySelector('h4')),columnWidths:data[1]?widths(data[1]):[]};
}

// Locate an inventory-like list and a set of empty projected slots from
// observed markup. Require both a decrement and a new 3D subtree at the
// indicated slot before emitting a placement rule.
async function probePlacement({dp,main,all,actions,extra,packet,flow,step,live,objects,scope,first,key,shown,w,safe}){
  const candidates=all.filter(([o,r])=>o.localName==='button'&&r.visible&&!r.rich&&o.style.transform&&
    (o.title||o.hasAttribute('aria-label')));
  let slots=[];
  for(const [o,r] of candidates){
    const text=o.textContent.trim();if(!text||text.length>12)continue;
    const obj=objects.find(([node])=>node.isMesh&&Object.values(node.userData||{}).includes(text));
    if(!obj)continue;
    const aliases=all.filter(([el])=>el.localName==='button'&&el.textContent.trim()===text);
    slots.push({node:obj[1],open:aliases.map(([,e])=>e.id),widget:r.key,row:r});
  }
  if(slots.length<2)return;
  const selected=slots.find(s=>shown(live(s.row)));if(!selected)return;
  const siblings=[...extra.parentElement.children].filter(b=>b.localName==='button'&&shown(b));
  const products=siblings.map(b=>{
    if(b===extra)return {id:packet.root,widget:packet.root,entries:packet.entries};
    const found=all.find(([o])=>o.localName==='button'&&scalar(o).length&&scalar(o).some(v=>scalar(b).includes(v)));
    if(!found)return;
    const [o,r]=found;return {id:r.id,widget:r.key,entries:all.filter(([x])=>o.contains(x)).map(([,e])=>e)};
  });
  const oldNodes=new Set();main.scene.traverse(o=>oldNodes.add(o));
  const labels=all.filter(([o,r])=>o.id&&r.kind==='label'&&r.label?.match(/\d+/g)?.length===2);
  const parent=extra.parentElement;
  extra.click();await step(2);
  const trigger=actions.find(([,r])=>live(r)?.getAttribute('aria-pressed')==='true');
  if(!trigger||!shown(live(selected.row)))return;
  live(selected.row).click();
  const roots=[];
  const discover=()=>main.scene.traverse(o=>{if(!oldNodes.has(o)&&oldNodes.has(o.parent)&&o.isGroup&&o.children.length)roots.push(o);});
  discover();
  if(!roots.length){await step();discover();}
  if(roots.length!==1)return;
  const node=roots[0],slot=objects.find(([,id])=>id===selected.node)?.[0];
  const anchor=slot?.getWorldPosition(node.position.clone()),pos=node.getWorldPosition(node.position.clone());
  if(!anchor||anchor.distanceTo(pos)>Math.max(.01,slot.geometry?.parameters?.width||.01))return;
  const replacement=parent.children[siblings.indexOf(extra)];
  if(!replacement)return;
  const oldLeaves=[...extra.querySelectorAll('*')].filter(e=>!e.childElementCount);
  const nowLeaves=[...replacement.querySelectorAll('*')].filter(e=>!e.childElementCount);
  const idx=oldLeaves.findIndex((e,i)=>e.textContent!==nowLeaves[i]?.textContent&&numbered(e.textContent)===numbered(nowLeaves[i]?.textContent));
  if(idx<0)return;
  const left=oldLeaves[idx].textContent,right=nowLeaves[idx].textContent;
  const values=s=>s.match(/\d+/g)||[],index=values(left).findIndex((v,i)=>+v===+values(right)[i]+1);
  if(index<0)return;
  const inventory=[];
  for(const product of products){
    if(!product)continue;
    const line=product.entries.filter(e=>e.kind==='label'&&/\d+/.test(e.label)&&e.label.match(/\d+/g)?.length===1).at(-1);
    if(!line)continue;
    const count=+values(line.label)[0];if(!(count>0))continue;
    inventory.push({control:product.id,widget:product.widget,label:line.key,caption:line.label,count});
  }
  if(!inventory.some(p=>p.widget===packet.root))return;
  const parentNode=objects.find(([o])=>o.name===node.parent.name&&o.type===node.parent.type)?.[1];
  if(!parentNode)return;
  // Sample when the added assembly is stable and no longer changing scale.
  const began=performance.now();let stable=0,previous='',ticks=0;
  const clip=beginAssembly(node);
  while(ticks<1200&&stable<75&&performance.now()-began<7500){
    const stride=ticks<20||stable>=65?1:5;
    await step(stride,i=>{if(i<stride)clip?.boundary(ticks+i);});ticks+=stride;
    const branch=children(node);
    const signature=branch.map(o=>[+o.visible,...o.scale.toArray().map(x=>x.toFixed(2))].join(',')).join('|');
    if(signature===previous)stable+=stride;else stable=0;previous=signature;
    clip?.sample(branch,ticks);
    if(!(ticks%60))await wait(0);
  }
  let count=0;node.traverse(o=>count+=o.geometry?.attributes.position?.count||0);
  if(count<=0||count>1000000||children(node).length>1200)return;
  node.updateWorldMatrix(true,true);
  const writer=dp.writer,base=writer.textures.length,parts=children(node);
  let model;
  try{
    for(const child of parts){
      const rec=writer.record(child,child===node?parentNode:writer.objects.get(child.parent),null);
      if(child===node){model=rec.id;rec.visible=false;}
    }
    await writer.writeTextures(base);
  }finally{for(const child of parts)writer.objects.delete(child);}
  flow.placement={model,inventory,slots:slots.map(({row,...data})=>data),trigger:trigger[1].id,offset:[pos.x-anchor.x,pos.y-anchor.y,anchor.z-pos.z],duration:Math.max(.1,(ticks-stable)/10)};
  const extraBase=writer.textures.length;
  const motion=clip?.finish(writer,parentNode,flow.placement.duration);
  if(motion){
    flow.placement.motion=motion;
    if(motion.end>0)flow.placement.duration=motion.end;
    await writer.writeTextures(extraBase);
  }
  for(const [o,r] of labels){
    const text=w.document.getElementById(o.id)?.textContent?.trim();
    if(!text||numbered(text)!==numbered(r.label))continue;
    const delta=values(text).map((n,i)=>Number(n)-Number(values(r.label)[i]));
    if(delta[0]*delta[1]===-1)flow.placement.counts={key:r.key,text:r.label,duration:delta[0]};
  }
  if(motion?.end&&inventory.length>1&&flow.placement.counts){
    // Replay alternative choices side by side, inside the same disposable
    // frame. Never infer a different shape by scaling a completed object.
    const runs=[],remaining=slots.filter(s=>s!==selected);
    for(const item of inventory.filter(i=>i.widget!==packet.root).slice(0,4)){
      const entry=all.find(([,r])=>r.key===item.widget);
      const select=entry&&live(entry[1]);
      if(!select||select.parentElement!==parent||!safe(select))continue;
      const target=remaining.shift(),pick=target&&live(target.row);
      if(!pick||!safe(pick))continue;
      const before=new Set(node.parent.children);
      select.click();
      if(!shown(pick)||live(trigger[1])?.getAttribute('aria-pressed')!=='true')continue;
      pick.click();
      const created=node.parent.children.filter(c=>!before.has(c)&&c.isGroup&&c.children.length);
      if(created.length!==1)continue;
      const source=created[0],ref=objects.find(([,id])=>id===target.node)?.[0];
      const expected=ref?.getWorldPosition(pos.clone()).add(pos.clone().sub(anchor));
      if(!expected||expected.distanceTo(source.getWorldPosition(pos.clone()))>.005)continue;
      const recording=beginAssembly(source);
      if(recording)runs.push({source,recording,widget:item.widget});
    }
    if(runs.length){
      const variants=[],start=writer.textures.length;
      for(let tick=0;tick<motion.end*10+5;){
        const stride=tick<20||Math.abs(tick/10-motion.end)<1?1:5;
        await step(stride,i=>{
          if(i<stride)for(const run of runs)run.recording.boundary(tick+i);
        });tick+=stride;
        for(const run of runs)run.recording.sample(children(run.source),tick);
        if(!(tick%60))await wait(0);
      }
      for(const {recording,widget} of runs){
        const result=recording.finish(writer,parentNode,motion.end,true);
        if(result)variants.push({...result,widget});
      }
      if(variants.length){
        flow.placement.variants=variants;
        await writer.writeTextures(start);
      }
    }
  }
}

// A placed object may contain an articulated hierarchy that is replaced
// altogether by a compact static mesh when its timer expires. Keep references
// to its original parts, including those that have since been detached.
function beginAssembly(node){
  const parts=children(node);
  if(parts.length<2||parts.length>650||parts.reduce((a,o)=>a+(o.geometry?.attributes.position?.count||0),0)>800000)return;
  const rows=parts.map(o=>({o,parent:o.parent,keys:[],prev:null}));
  let end=0,previous=0;
  const sample=(branch,tick)=>{
    if(end)return;
    const present=new Set(branch);
    if(rows.slice(1).some(r=>!present.has(r.o)||r.o.parent!==r.parent)){
      end=tick/10;return;
    }
    if(tick*parts.length>450000)return;
    for(const r of rows){
      if(r.o===node)continue;
      const pose=transform(r.o).slice(0,11);
      if(!pose.every(Number.isFinite))return;
      if(r.prev&&pose.every((n,i)=>n===r.prev[i]))continue;
      if(r.prev&&r.last<previous){
        r.keys.push(previous/10,...r.prev);
      }
      r.keys.push(tick/10,...pose);r.last=tick;r.prev=pose;
    }
    previous=tick;
  };
  sample(parts,0);
  // The scene advances every tick. Keep dense discrete events without
  // serializing all continuous transforms at the same frequency.
  const boundary=tick=>{
    if(end)return;
    for(let i=1;i<rows.length;i++){
      const r=rows[i];
      if(r.o.parent!==r.parent){end=tick/10;return;}
      if(r.prev&&+r.o.visible!==r.prev[10]){
        sample(children(node),tick);return;
      }
    }
  };
  return {sample,boundary,finish(writer,parentNode,duration,matchEnd=false){
    if(matchEnd&&(!end||Math.abs(end-duration)>.6))return;
    const animated=rows.filter(r=>r.keys.length>12);
    if(!animated.length||animated.reduce((a,r)=>a+r.keys.length,0)>450000||end&&end<duration*.65)return;
    const motion={end,tracks:[]};
    try{
      for(const r of rows){
        r.o.updateMatrix();
        const rec=writer.record(r.o,r.o===node?parentNode:writer.objects.get(r.parent),null);
        if(r.o===node){rec.visible=false;motion.model=rec.id;}
        else if(r.keys.length>12)motion.tracks.push({node:rec.id,keys:r.keys});
      }
    }finally{for(const o of parts)writer.objects.delete(o);}
    return motion;
  }};
}

async function probeGestures({dp,flow,handle,canvas,w,step,key,modes,buttons,zone,group,source,nodes,ids,sub,heading,command,take,state,actions,all,live}){
  const center=o=>{const b=o.getBoundingClientRect();return [b.x+b.width/2,b.y+b.height/2];};
  const dots=()=>[...canvas.parentElement.querySelectorAll('[aria-label]')].filter(o=>shown(o)&&o.style.transform&&o.offsetWidth<=10&&o.offsetWidth>0);
  const numberedDots=()=>dots().filter(o=>scalar(o).some(v=>/^\d+$/.test(v)));
  const initial=numberedDots();
  if(initial.length<2||initial.length>24)return;
  const points=initial.map(o=>center(o)),view=canvas.getBoundingClientRect();
  const offset=source.findIndex(r=>r.parent===group.key&&r.accessible===initial[0].getAttribute('aria-label'));
  if(offset<0)return;
  const projected=o=>{
    const v=o.getWorldPosition(sub.camera.position.clone()).project(sub.camera);
    return [view.left+(v.x+1)*view.width/2,view.top+(1-v.y)*view.height/2];
  };
  const marker=([x,y])=>nodes.map((o,i)=>({o,i,p:projected(o)})).sort((a,b)=>
    Math.hypot(a.p[0]-x,a.p[1]-y)-Math.hypot(b.p[0]-x,b.p[1]-y))[0];
  const targets=points.map(pt=>marker(pt));
  if(targets.some(({p},i)=>Math.hypot(p[0]-points[i][0],p[1]-points[i][1])>2))return;
  const origin=heading();
  const drag=async(mode,dot,brush=false)=>{
    const h=handle();if(!h||!dot)return;
    const [x,y]=center(h),[u,v]=center(dot),[a,b]=projected(nodes[ids.indexOf(mode.tool)]);
    const event=(type,x,y)=>h.dispatchEvent(new w.PointerEvent(type,{button:0,buttons:type==='pointerup'?0:1,isPrimary:true,pointerId:1,pointerType:'mouse',bubbles:true,cancelable:true,clientX:x,clientY:y}));
    event('pointerdown',x,y);await step();
    event('pointermove',x+u-a,y+v-b);await step(2);
    if(brush)for(const delta of [-4,4,-4,4]){event('pointermove',x+u-a+delta,y+v-b);await step();}
    else event('pointermove',x+u-a+view.width*.13,y+v-b+view.height*.07);
    await step(2);event('pointerup',x,y);await step(3);
  };
  const touch=flow.modes.map((m,i)=>({m,i})).filter(o=>o.m.tool);
  const activate=async i=>{modes().find(x=>key(x)===key(buttons[i]))?.click();await step(3);};
  for(const {m,i} of touch.reverse()){
    await activate(i);
    const before=numberedDots().length;
    const initiallyHidden=[...w.document.querySelectorAll('[hidden]')].filter(o=>o.id);
    await drag(m,numberedDots().at(-1),true);
    if(numberedDots().length===before){
      const added=initiallyHidden.find(o=>shown(o)&&o.innerText.length>0);
      if(added){
        const x=await dp.fragment(added,source[0].page);
        if(x){flow.indicator=x.root;dp.elements.push(...x.entries);m.collect=true;}
      }
    }
    if(numberedDots().length===before&&!m.collect)await drag(m,numberedDots().at(-1));
    if(numberedDots().length>=before)continue;
    m.pull=true;
    const changes=[];
    for(let k=0;k<initial.length+2&&numberedDots().length>0;k++){
      const current=numberedDots(),dot=current.reduce((a,b)=>center(a)[0]>center(b)[0]?a:b);
      await drag(m,dot);
      if(numberedDots().length===current.length)break;
      changes.push(zone.innerText);
    }
    const parts=targets.map(({o,i},j)=>{
      let parent=o;
      while(parent.parent&&!parent.parent.visible)parent=parent.parent;
      return {node:ids[nodes.indexOf(parent)],anchor:ids[i],x:(points[j][0]-view.left)/view.width,y:(points[j][1]-view.top)/view.height};
    });
    if(parts.every(p=>p.node)&&new Set(parts.map(p=>p.node)).size===parts.length){
      flow.targets=parts;
      flow.gestures=changes.length+1;
      const counter=source.find(r=>r.kind==='label'&&r.label.endsWith('0/'+parts.length));
      const dots=source.filter(r=>r.parent===group.key&&r.kind==='panel'&&r.accessible);
      for(const item of flow.items){
        const id=r=>r?.key?.replace(source[0].key.slice(0,-1),item.root.slice(0,-1));
        item.counter=id(counter);item.dots=dots.map(id);item.countText=counter?.label;
      }
    }
    if(heading()!==origin&&command()){
      const first=await take();
      const waitChange=async()=>{const prev=heading();for(let i=0;i<100&&prev===heading();i++)await step();};
      command().click();await waitChange();
      const after=await take();await waitChange();
      const last=await take();flow.timeline.splice(0,3);
      if(first&&after&&last&&last.title!==after.title){
        first.duration=0;first.clicked=true;flow.branch=[first,after,last];
        last.mode=dp.elements.find(r=>r.key.startsWith(last.root.slice(0,-1))&&r.kind==='button'&&r.label!==buttons[0].innerText)?.key;
        const use=modes().find(b=>b.getAttribute('aria-pressed')==='false'&&!buttons.some(x=>key(x)===key(b)));
        const brush=flow.modes.find(m=>m.collect);
        if(use&&brush&&dots().length===1){
          const tip=marker(center(dots()[0]));
          use.click();await step(6);
          const transfer={...brush,collect:false,control:actions.find(([o])=>scalar(o).some(x=>scalar(use).includes(x)))?.[1].id,poses:state(),transfer:true};
          const current=heading();await drag(transfer,dots()[0],true);
          if(current!==heading()){flow.endpoint=ids[tip.i];flow.modes.push(transfer);}
        }
      }
    }
    break;
  }
}
