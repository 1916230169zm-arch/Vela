import {extractPage} from './native-interactions.mjs';

const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const visible=el=>!!el?.isConnected&&!!el.getClientRects().length&&el.ownerDocument.defaultView.getComputedStyle(el).visibility!=='hidden';
const buttons=scope=>[...scope.querySelectorAll('button')].filter(b=>visible(b)&&!b.disabled&&!b.closest('form,a[href],[inert]'));
const action=el=>[el.id,el.getAttribute('aria-label'),el.title,el.innerText,...Object.values(el.dataset)].join(' ');
const closing=el=>/(?:\b(?:close|back|dismiss|cancel)\b|关闭|返回|退出|[×✕])/i.test(action(el));
const dangerous=el=>/(?:\b(?:delete|remove|submit|confirm|purchase|send|save|download|export|erase|reset|clear|rename)\b|删除|清空|提交|保存|重置|下载|购买|移除|铲除|付款|确认)/i.test(action(el));
const grouped=el=>buttons(el.parentElement).filter(b=>b.parentElement===el.parentElement);
function key(el){return [el.id,el.localName,el.getAttribute('aria-label'),el.textContent.trim(),...Object.entries(el.dataset).flat()].join('\n');}
function theme(el,row,color){
  const styles=[];
  for(const [node,r] of row){
    if(!node.isConnected||!el.contains(node))continue;
    const value=color(node);
    for(const target of [r.key,...(r.textRuns||[])]){
      const style={target};
      for(const k of ['color','background','border'])if(value[k]&&(target===r.key||k==='color')){
        style[k]=true;style[k+'On']=value[k];
      }
      styles.push(style);
    }
  }
  return styles;
}
function localPosition(camera){const {x,y,z}=camera.position;return [x,y,-z];}
function destination(camera){const {x,y,z,w}=camera.quaternion;return [-x,-y,z,w];}
function orbitPoint(win,camera){const point=win.__threeUnityProbeOrbits?.get(camera)?.target;return point?[point.x,point.y,-point.z]:null;}
function motion(win,camera){return JSON.stringify(localPosition(camera).map(v=>Math.round(v*10000)));}
function children(element){return [...element.children].filter(el=>visible(el)&&!el.matches('style,script'));}
function fingerprint(el){return [el.id,el.innerText,...buttons(el).map(key)].join('\0');}
function hidden(target,visible=false){return {target,setVisible:true,visible};}
function bind(states,control,state){
  states.push({control,press:1,...state},{control,press:2,...state});
}

// Observe replacements inside stable containers. Store each measured tree in
// the native UXML. Binding is by the captured element identity, never by the
// position of a now detached node in the old DOM.
export class DynamicPanels {
  constructor(writer,camera,readStyle){
    this.writer=writer;this.camera=camera;this.readStyle=readStyle;
    this.pages=new Map();this.elements=[];this.states=[];this.views=[];this.index=0;
    this.returnToBase=new Map();this.anchors=[];this.initialStyles=new Map();this.flows=[];
  }
  remember(widgets){
    return widgets.filter(([el,row])=>row.kind==='panel'&&visible(el)&&!el.closest('dialog')&&
      !el.querySelector('canvas')&&el.childElementCount&&el.querySelector('button'))
      .map(([el,row])=>({el,row,signature:fingerprint(el),children:children(el)}));
  }
  async fragment(el,page){
    const id='fragment'+(++this.index);
    const result=await extractPage(el.ownerDocument,el.ownerDocument.location.href,true,new Set(),
        {fragment:el,skipImages:true},id);
    const root=result.nodeEntries.get(el);
    if(!root||root.flow||result.entries.length>260||result.entries.length+this.elements.length>2600)return;
    for(const entry of result.entries){
      entry.id=entry.key;entry.page=page;entry.rules=[];entry.target='';
    }
    root.fixed=true;root.zIndex=100+this.index;root.visible=false;
    return {root:root.key,rows:result.nodeEntries,entries:result.entries};
  }
  async recordView(win,scope){
    const canvas=scope.querySelector('canvas');
    const ctx=win.__threeUnityScenes?.find(c=>c.renderer?.domElement===canvas&&c.scene&&c.camera);
    if(!ctx)return null;
    const {scene,camera}=ctx,w=this.writer;
    // Reuse a secondary scene for equivalent repeated selectors. Include the
    // actual geometry, transforms and material colors in the signature.
    const stamp=[],objects=[];
    scene.updateMatrixWorld(true);camera.updateWorldMatrix(true,false);
    let vertices=0;
    scene.traverse(o=>{
      if(o.isLight||o.isCamera)return;
      const m=o.material,g=o.geometry?.attributes?.position;
      if(g)vertices+=g.count;
      objects.push(o);
      if(g){
        stamp.push(g.count,o.name,m?.color?.getHex?.(),m?.map?.image?.currentSrc,o.visible,
          o.position.toArray().map(v=>v.toFixed(2)).join(','));
        for(let i=0;i<g.count;i+=Math.max(1,Math.floor(g.count/8)))stamp.push(g.getX(i),g.getY(i),g.getZ(i));
      }
    });
    if(!vertices||vertices>1500000||objects.length>2000)return null;
    const signature=stamp.join('|');
    const existing=this.views.find(v=>v.signature===signature);
    if(existing)return existing;
    if(this.views.length>=4||!w.options.writeChunk)return null;
    const base=w.textures.length;
    let view,root;const ids=[];
    try{
      for(const obj of objects){
        const rec=w.record(obj,w.objects.get(obj.parent)||w.objects.get(scene)||null,null);
        ids.push(rec.id);
        if(obj===scene){root=rec.id;rec.name=scene.name||'Detail view '+(this.views.length+1);rec.visible=false;}
      }
      view=w.record(camera,null,null);
    }finally{
      // Detached UI scenes must never enter the main scene's motion probe.
      for(const o of [...objects,camera])w.objects.delete(o);
    }
    view.matrix=camera.matrixWorld.toArray();
    const info={signature,root,camera:view.id,background:scene.background?.isColor?scene.background.toArray():null,
      target:orbitPoint(win,camera),mouse:win.__threeUnityProbeOrbits?.get(camera)?.mouseButtons?.LEFT,
      rightRotate:win.__threeUnityProbeOrbits?.get(camera)?.mouseButtons?.RIGHT===0};
    info.ids=ids;
    this.views.push(info);
    await w.writeTextures(base);
    return info;
  }
  async capture(observed,widgets,parent,primary,win){
    if(!observed?.length||this.elements.length>=2450||this.index>52)return;
    const changes=observed.filter(o=>visible(o.el)&&o.children.length&&o.children.every(c=>!c.isConnected)&&
       o.signature!==fingerprint(o.el));
    for(const {el,row} of changes){
      if(!el.querySelector('h1,h2,h3,h4,[role=heading]'))continue;
      const entryButtons=buttons(el);
      // Only new, visibly grouped choices qualify. Ordinary text updates and
      // repeated lists with identical button identities stay on the old path.
      const group=entryButtons.map(grouped).find(set=>set.length>=2&&set.length<=8&&
        set.every(b=>!dangerous(b)&&!closing(b)&&!b.closest('dialog'))&&new Set(set.map(key)).size===set.length);
      const before=observed.find(o=>o.row===row);
      if(!group||!before.children.some(c=>c.matches('button')||c.querySelector('button')))continue;
      const original=before.children.flatMap(c=>[c,...c.querySelectorAll('button')]).filter(c=>c.localName==='button').map(key);
      if(group.every(b=>original.includes(key(b)))){
        if(!this.returnToBase.has(row.key))this.returnToBase.set(row.key,new Set());
        this.returnToBase.get(row.key).add(parent.id);continue;
      }
      const identity=row.key+'\0'+fingerprint(el);
      const previous=this.pages.get(identity);
      if(previous){previous.controls.add(parent.id);return;}
      if(this.pages.size>=12)return;
      const detail=await this.fragment(el,row.page);
      if(!detail)return;
      const panel={base:row.key,root:detail.root,controls:new Set([parent.id]),children:[],extra:[],styles:[],
        buttons:entryButtons.map(b=>({key:key(b),control:detail.rows.get(b)?.key})),entries:detail.entries};
      this.pages.set(identity,panel);
      this.elements.push(...detail.entries);
      const choices=group.map(b=>({key:key(b),id:detail.rows.get(b)?.id,token:b.innerText.trim().split(/\s+/)[0]}));
      const find=choice=>buttons(el).find(b=>key(b)===choice.key);
      const hiddenPanels=widgets.filter(([node,r])=>r.kind==='panel'&&!visible(node)&&node.isConnected&&!node.closest('dialog')&&
        node.querySelector('button')&&!node.querySelector('canvas'));
      const baseCamera=primary.camera;
      // Some world-space buttons are created in a hidden group and revealed
      // only after choosing an item. Measure those anchors in the selected state.
      const projected=widgets.filter(([button,r])=>button.localName==='button'&&visible(button)&&!r.visible&&
        !el.contains(button)&&button.style.transform&&win.getComputedStyle(button).position==='absolute');
      if(projected.length&&projected.length<=32){
        const {measureLabelAnchors}=await import('./native-projected-labels.mjs');
        const hits=await measureLabelAnchors(projected.map(([el,r])=>({el,key:r.key})),
          win.__threeUnityProbeOrbits?.get(baseCamera),baseCamera,primary.renderer.domElement);
        this.anchors.push(...hits);
        panel.extra=projected.filter(([,r])=>hits.some(h=>h.element===r.key)).map(([,r])=>r);
        const containers=new Set(projected.map(([b])=>b.parentElement));
        for(const [b,r] of widgets)if(containers.has(b.parentElement)&&visible(b)&&r.kind==='button'&&r.rich){
          panel.styles.push(...theme(b,widgets,this.readStyle));
          for(const [sub,element] of widgets)if(b.contains(sub)){
            for(const target of [element.key,...(element.textRuns||[])]){
              this.initialStyles.set(target,{target,color:true,colorOn:element.color,
                background:target===element.key,backgroundOn:element.background,
                border:target===element.key,borderOn:element.border});
            }
          }
        }
      }
      for(const choice of choices){
        const selected=find(choice);if(!selected||!choice.id)continue;
        selected.click();await wait(220);
        const newPanel=hiddenPanels.find(([node])=>visible(node)&&buttons(node).some(closing));
        if(!newPanel)break;
        const [next]=newPanel;
        const fragment=await this.fragment(next,row.page);
        if(!fragment)break;
        const close=buttons(next).find(closing),back=fragment.rows.get(close);
        if(!back)break;
        const viewport=next.querySelector('canvas');
        const link=viewport&&fragment.rows.get(viewport);
        let view;
        if(link){
          view=await this.recordView(win,next);
          if(!view)this.writer.warn('动态面板中的附加三维视口未能完整转换。');
        }
        const selectedRows=new Map(choices.map(c=>[find(c),{key:c.id}]).filter(([o,r])=>o&&r.key));
        const styles=[...selectedRows.keys()].flatMap(b=>theme(b,selectedRows,this.readStyle));
        const heading=()=>next.querySelector('h1,h2,h3,h4,[role=heading]')?.innerText.trim();
        const item={control:choice.id,root:fragment.root,back:back.id,styles,aliases:[],entries:fragment.entries,
          preview:view?{canvas:link.key,camera:view.camera}:null};
        const label=heading();
        const match=panel.extra.filter(r=>r.label&&choice.token===r.label&&choices.filter(c=>c.token===r.label).length===1);
        if(label&&match.length===1){
          const alias=widgets.find(([,r])=>r===match[0])?.[0];
          if(visible(alias)&&!dangerous(alias)){
            // Require a distinct prior choice, then verify that selecting
            // the spatial control actually restores this heading.
            const peer=choices.map(find).find(b=>b&&key(b)!==choice.key);
            if(peer){
              peer.click();await wait(65);
              if(heading()!==label&&visible(alias)){
                alias.click();await wait(90);
                if(visible(next)&&heading()===label)item.aliases.push(match[0]);
              }
              if(heading()!==label)find(choice)?.click();
            }
          }
        }
        this.elements.push(...fragment.entries);panel.children.push(item);
        // A second choice can be made with the first overlay still open.
        // Probe the actual close button before assuming back navigation.
        if(choice===choices.at(-1)){
          close.click();await wait(80);
          if(visible(next))item.back=null;
          else for(const entry of panel.children)entry.returns=true;
        }
      }
      // A non-destructive action that moves the main camera is a view
      // preset. Do not infer a camera change merely from an animated frame.
      for(const b of entryButtons){
        if(group.includes(b)||dangerous(b)||!/(?:\b(?:focus|locate|zoom|inspect)\b|定位|靠近|聚焦|特写|放大)/i.test(action(b)))continue;
        const id=detail.rows.get(b)?.id,live=buttons(el).find(n=>key(n)===key(b));
        if(!id||!live)continue;
        const x=motion(win,baseCamera);await wait(90);if(x!==motion(win,baseCamera))continue;
        live.click();await wait(1250);
        const end=motion(win,baseCamera);if(x===end)continue;
        const pos=localPosition(baseCamera),q=destination(baseCamera),point=orbitPoint(win,baseCamera);
        const node=this.writer.objects.get(this.camera);
        if(node)bind(this.states,id,{duration:1,orbitTarget:point,jumps:[{node,p:pos,q}]});
      }
      return;
    }
  }
  async extend(scene,rows){
    if(!this.views.length)return;
    const {workflows}=await import('./native-detail-workflows.mjs');
    await workflows(this,scene,rows,key,dangerous,closing);
  }
  finish(states){
    if(!this.pages.size)return {};
    const panels=[...this.pages.values()];
    for(const page of panels){
      const targets=panels.filter(other=>other.base===page.base);
      const hide=targets.flatMap(t=>[hidden(t.root),...t.children.map(x=>hidden(x.root)),...t.extra.map(x=>hidden(x.key))]);
      const toggles=new Map(hide.map(c=>[c.target,c]));
      toggles.set(page.base,hidden(page.base));toggles.set(page.root,hidden(page.root,true));
      for(const r of page.extra)toggles.set(r.key,hidden(r.key,true));
      for(const s of states)if(page.controls.has(s.control)){
        s.changes=(s.changes||[]).filter(c=>!toggles.has(c.target)).concat([...toggles.values()]);
        s.styles=(s.styles||[]).concat(page.styles);
        s.setPreview=true;
      }
      for(const child of page.children){
        const changes=page.children.map(c=>hidden(c.root,c===child));
        const open={changes,styles:child.styles,setPreview:true,preview:child.preview};
        bind(this.states,child.control,open);
        for(const alias of child.aliases){
          // Retire a generic probe only if the original trigger was hidden
          // until this exact list became active.
          for(let i=states.length-1;i>=0;i--)if(states[i].control===alias.id)states.splice(i,1);
          bind(this.states,alias.id,open);
        }
        if(child.returns&&child.back)bind(this.states,child.back,{changes:[hidden(child.root)],setPreview:true});
      }
      for(const s of states)if(this.returnToBase.get(page.base)?.has(s.control)&&!targets.some(t=>t.controls.has(s.control))){
        if(!s.setPreview){
          s.changes.push(...hide,hidden(page.base,true));s.setPreview=true;
          s.styles=(s.styles||[]).concat(page.styles.map(r=>this.initialStyles.get(r.target)).filter(Boolean));
        }
      }
    }
    states.push(...this.states);
    this.writer.warn('已采集 '+panels.length+' 个动态面板和 '+panels.reduce((n,o)=>n+o.children.length,0)+' 个下级视图。其他业务操作、动态文本和内部拖动仍需核对。');
    return {elements:this.elements,views:this.views.map(({signature,ids,...v})=>v),anchors:this.anchors,flows:this.flows};
  }
}
