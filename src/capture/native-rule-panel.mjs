import {openControlProbe,closeControlProbe,preserveProbeStorage,domPath} from './native-control-effects.mjs';
import {probeKeyCodes,eventKey} from './native-probe-keys.mjs';
import {probeRules} from './native-rules.mjs';

// Probe the author's own callbacks in a disposable document. Labels, button
// ids, metric positions and transition names are data, never runtime guesses.
export async function panelController(writer,scene,camera,navigation){
  if(!globalThis.__tuHasRulePanel||!camera.isPerspectiveCamera||!writer.options.liveControls)return;
  const restore=preserveProbeStorage();
  const rows=[...writer.options.liveControls].filter(([e])=>e.isConnected).map(([e,r])=>({path:domPath(e),r,source:e}));
  const buttons=rows.filter(({r,source:e})=>r.kind==='button'&&e.getClientRects().length&&!e.disabled);
  const canvas=writer.options.context?.renderer?.domElement||document.querySelector('canvas');
  if(!canvas)return;
  const rect=canvas.getBoundingClientRect();
  const onTop=e=>{const b=e.getBoundingClientRect();return b.left>=rect.left-1&&b.right<=rect.right+1&&b.top>=rect.top-1&&b.bottom<=rect.bottom+1;};
  const reload=navigation?.links?.find(l=>l.target===navigation.key);
  const candidates=buttons.filter(x=>x.r.id!==reload?.input&&onTop(x.source));
  try{
    for(const trigger of candidates.slice(0,4)){
      let p;
      try{
        p=await openControlProbe(scene,trigger.path,null,[],180,true,true);
        const {win,app,el}=p,controls=rows.map(({path,r})=>({path,r}));
        const controller=win.__tuController;
        if(!controller?.setHud||!controller.data.includes(app.camera))continue;
        const live=x=>x&&win.document.querySelector(x.path),shown=e=>!!e?.getClientRects().length;
        const read=e=>e?.textContent?.trim().replace(/\s+/g,' ')||'';
        const find=e=>controls.find(c=>live(c)===e);
        const snapshot=()=>controls.map(c=>{
          const node=live(c),b=node?.getBoundingClientRect();
          if(!node)return;
          const text=!node.children.length?read(node):'';
          const s={key:c.r.key,show:shown(node),disabled:!!node.disabled,text};
          if(s.show&&!c.r.parent){
            Object.assign(s,{layout:true,x:b.x/win.innerWidth,y:b.y/win.innerHeight,w:b.width/win.innerWidth,h:b.height/win.innerHeight});
          }else if(s.show&&c.r.parent){
            const parent=live(controls.find(t=>t.r.key===c.r.parent));
            if(parent){
              const pb=parent.getBoundingClientRect(),st=win.getComputedStyle(parent);
              const l=parseFloat(st.borderLeftWidth),t=parseFloat(st.borderTopWidth);
              const w=pb.width-l-parseFloat(st.borderRightWidth),h=pb.height-t-parseFloat(st.borderBottomWidth);
              if(w>0&&h>0)Object.assign(s,{layout:true,x:(b.left-pb.left-l)/w,y:(b.top-pb.top-t)/h,w:b.width/w,h:b.height/h});
            }
          }
          return s;
        }).concat([bodyRect(win)]);
        function bodyRect(w){
          const b=w.document.body.getBoundingClientRect();
          return {key:'native-body-0',layout:true,x:b.x/w.innerWidth,y:b.y/w.innerHeight,w:b.width/w.innerWidth,h:b.height/w.innerHeight};
        }
        const initial=snapshot();
        const hidden=controls.filter(x=>!shown(live(x)));
        el.click();
        if(shown(el)||!app.renderer?.domElement?.isConnected)continue;
        let time=0;
        const tick=()=>win.__threeUnityStep(time+=25);
        const step=n=>{for(let j=0;j<n;j++)tick();};
        const frame=app.renderer.domElement;
        const keys=await probeKeyCodes(win);
        const input=(code,on)=>frame.dispatchEvent(new win.KeyboardEvent(on?'keydown':'keyup',{bubbles:true,cancelable:true,code,key:eventKey(code)}));
        const active=snapshot();
        const initialText=controls.map(c=>live(c)?.textContent??'');
        // Measure reflow with each HTML details element in its other state.
        // Only change native details, never invoke arbitrary buttons here.
        const folds=[];
        for(const c of controls.filter(c=>c.r.disclosure&&live(c)?.localName==='details'&&shown(live(c))).slice(0,16)){
          const node=live(c),open=node.open;
          try{
            node.open=!open;
            folds.push({key:c.r.key,open,layout:snapshot()});
          }finally{node.open=open;}
        }
        const profile={start:trigger.r.id,startLabel:read(el),reveal:[],keys:[],yaw:app.camera.rotation.y,pitch:app.camera.rotation.x};
        const result=probeRules({writer,scene,camera,app,profile,read,live,step,controls,shown,win,input,hidden});
        if(!result)continue;
        const ui={reset:reload?.input,slots:[]};
        // A re-created DOM node may have a different generated id after a
        // reload. Reconcile event targets by the stable captured control key.
        for(const event of profile.rules.events||[]){
          const record=controls.find(c=>c.r.key===event.key);
          if(record)event.id=record.r.id;
        }
        const select=msg=>controls.find(c=>read(live(c))===msg&&!live(c).children.length);
        const index=c=>controls.indexOf(c);
        if(typeof controller.announce==='function'){
          controller.announce('__tu_message__');
          const c=select('__tu_message__');
          if(c){ui.message=c.r.key;ui.initial=active[index(c)].text;controller.announce(ui.initial);}
        }
        const values=hidden.filter(c=>shown(live(c))&&c.r.kind==='label'&&!live(c).children.length&&read(live(c)));
        const pairs=new Map();
        for(const c of values){let a=pairs.get(live(c).parentElement);if(!a)pairs.set(live(c).parentElement,a=[]);a.push(c);}
        const metrics=[...pairs.values()].filter(a=>a.length===2);
        if(metrics.length){
          controller.setHud(metrics.map((_,i)=>['__tu_label_'+i,'__tu_value_'+i]));
          metrics.forEach((_,i)=>{
            const k=select('__tu_label_'+i),v=select('__tu_value_'+i);
            if(k&&v)ui.slots.push({index:i,label:k.r.key,value:v.r.key,
              initialLabel:initialText[index(k)],initialValue:initialText[index(v)]});
          });
          controller.setHud(metrics.map(a=>a.map(c=>initialText[index(c)])));
        }
        let paused;
        for(const c of controls.filter((x,i)=>x.r.kind==='button'&&initial[i]?.disabled&&active[i]?.show&&!active[i].disabled)){
          live(c).click();
          if(shown(el)&&read(el)!==initial[index(find(el))]?.text){
            paused=snapshot();ui.pause=c.r.id;
            el.click();
            if(shown(el))throw Error('恢复后开始面板仍然可见');
            break;
          }
        }
        if(ui.pause){
          for(const code of keys.filter(k=>!profile.keys.some(b=>b.source===k)).slice(0,16)){
            input(code,true);input(code,false);
            if(shown(el)&&read(el)===paused?.[index(find(el))]?.text){
              ui.pauseKey=code;el.click();break;
            }
          }
          // Blur is opt-in. Detect the same panel transition in the disposable
          // probe without shifting desktop focus.
          if(!shown(el)){
            win.dispatchEvent(new win.Event('blur'));
            if(shown(el)){
              ui.pauseOnBlur=read(el)===paused?.[index(find(el))]?.text;
              el.click();
            }
          }
        }
        controller.finish?.('__tu_title__','__tu_body__');
        const finish=snapshot();
        ui.title=select('__tu_title__')?.r.key;ui.body=select('__tu_body__')?.r.key;
        const detail=live(select('__tu_body__')),title=live(select('__tu_title__'));
        const layouts={active,paused:paused||active,finish};
        if(detail){
          const css=win.getComputedStyle(detail),ctx=win.document.createElement('canvas').getContext('2d');
          ctx.font=css.fontWeight+' '+css.fontSize+' '+css.fontFamily;
          const glyphs=Array.from(new Set(('0123456789 .-/+%'+profile.rules.program.nodes.filter(n=>n.op==='str').map(n=>n.s).join('')).split(''))).slice(0,2048);
          const width=ch=>ctx.measureText(ch).width;
          ui.glyphs=glyphs.join('');ui.widths=glyphs.map(width);ui.unit=width('文');
          const titles=new Set(['']);
          const nodes=profile.rules.program.nodes;
          if(title)for(const call of nodes){
            if(call.op!=='call'||call.a?.length!==3)continue;
            const [fn,arg]=call.a.map(i=>nodes[i]);
            if(fn?.s==='finish'&&arg?.op==='str'&&arg.s&&titles.size<12)titles.add(arg.s);
          }
          for(const heading of titles){
            if(title)title.textContent=heading||'__tu_title__';
            const sizes=new Map();
            for(let n=1;n<=120;n+=n<40?1:4){
              detail.textContent='文'.repeat(n);
              const box=detail.getBoundingClientRect(),extent=width(detail.textContent);
              const hash=[box.width,box.height].join('x');
              if(sizes.has(hash))continue;
              sizes.set(hash,true);
              const key='fit'+(ui.samples?.length||0);
              layouts[key]=snapshot();
              (ui.samples??=[]).push({extent,key,heading,wrap:!!title&&win.getComputedStyle(title).whiteSpace!=='nowrap'});
            }
          }
          if(title)title.textContent='__tu_title__';
          detail.textContent='__tu_body__';
        }
        for(let i=0;i<folds.length;i++)layouts['fold'+i]=folds[i].layout;
        const states=[initial,...Object.values(layouts)];
        const dynamic=new Set([ui.message,...ui.slots.flatMap(s=>[s.label,s.value]),
          ...profile.rules.bindings.filter(b=>b.kind==='text').map(b=>b.node)]);
        const changed=(i,fn)=>states.some(s=>s[i]&&fn(s[i])!==fn(initial[i]));
        for(const [n,row] of Object.entries(layouts)){
          ui[n]=row.flatMap((x,i)=>{
            if(!x||!initial[i])return [];
            const label=!dynamic.has(x.key)&&changed(i,a=>a.text);
            const display=changed(i,a=>a.show)&&!controls[i]?.r.disclosureParent,enable=changed(i,a=>a.disabled);
            const layout=x.layout&&changed(i,a=>[a.x,a.y,a.w,a.h].map(v=>Math.round(v*10000)).join());
            if(!(display||enable||label||layout))return [];
            return [{...x,label,layout:!!layout,display,enable}];
          });
        }
        for(const item of ui.samples||[]){
          item.layout=ui[item.key].filter(x=>x.layout).map(({key,x,y,w,h})=>({key,x,y,w,h,layout:true}));
          delete ui[item.key];delete item.key;
        }
        const geometry=list=>list.filter(r=>r.layout).map(({key,x,y,w,h})=>({key,x,y,w,h,layout:true}));
        ui.folds=folds.map(({key,open},i)=>{
          const other=layouts['fold'+i],result=ui['fold'+i];
          delete ui['fold'+i];
          const affected=new Set(other.flatMap((r,j)=>{
            const a=active[j];
            return r&&a&&r.layout&&a.layout&&['x','y','w','h'].some(k=>Math.abs(r[k]-a[k])>.00001)?[r.key]:[];
          }));
          const subset=list=>geometry(list).filter(r=>affected.has(r.key));
          return {key,open:subset(open?ui.active:result),closed:subset(open?result:ui.active)};
        });
        if(ui.reset){
          // Confirm that a keyboard shortcut really replaces this scene.
          el.click();
          const wait=ms=>new Promise(r=>setTimeout(r,ms));
          async function replacement(current){
            for(let i=0;i<60;i++){
              if(win.__tuController!==current)return true;
              await wait(30);
            }
            return false;
          }
          if(await replacement(controller)){
            const current=win.__tuController;
            for(let i=0;i<80&&(!shown(live(find(frame)))||live(controls.find(c=>c.r.id===ui.pause))?.disabled);i++){tick();await wait(40);}
            for(const code of keys.filter(k=>k!==ui.pauseKey&&!profile.keys.some(b=>b.source===k)).slice(0,12)){
              input(code,true);input(code,false);
              for(let i=0;i<6&&win.__tuController===current;i++)await wait(30);
              if(win.__tuController!==current){ui.resetKey=code;break;}
            }
          }
        }
        profile.rules.ui=ui;
        return result;
      }finally{if(p)closeControlProbe(p.frame);}
    }
  }finally{restore();}
}
