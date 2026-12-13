// Read discrete model choices from the running application. Only geometry membership
// or visibility changes are translated. An input label alone never creates a model.
import {confirmModelChoice,preserveProbeStorage,probeChoiceSequence,readControlStyle as read} from './native-control-effects.mjs';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const selectable = 'button,[role=tab],[role=radio],[role=option],[role=button]';
const explicitChoice = '[role=radio],[role=tab],[role=option],[data-preset],[data-example],[data-variant]';
const currentChoice = '[aria-pressed=true],[aria-selected=true],[aria-checked=true],.selected,.is-selected,.active,.is-active';
const isDrawable = o => (o.isMesh || o.isLine || o.isSprite || o.isPoints) && o.geometry?.attributes?.position?.count;

function choiceGroups(keys) {
  const parents = new Map();
  for (const el of document.querySelectorAll(selectable)) {
    if (!keys.has(el) || el.disabled || el.closest('form,a[href],[inert],[hidden]') || !el.getClientRects().length) continue;
    const parent = el.parentElement;
    if (!parent) continue;
    if (!parents.has(parent)) parents.set(parent, []);
    parents.get(parent).push(el);
  }
  const declared=[],inferred=[];
  for(const [parent,group] of parents) {
    const explicit=parent.matches('[role=radiogroup],[role=tablist],[role=listbox],[data-presets],[data-variants]')
      ?group:group.filter(el=>el.matches(explicitChoice));
    if(explicit.length>1){declared.push({group:explicit});continue;}
    // A delegated selector need not declare ARIA roles. Require a single
    // current item and a shared data attribute with a unique value per button.
    if(group.length<3||parent.closest('nav,[role=navigation],dialog,[data-scenes],[data-worlds]'))continue;
    if(group.some(el=>el.localName!=='button'||el.matches('[popovertarget],[data-scene],[data-scene-id]')||
      window.__threeUnitySceneInputs?.has(el)||el.__threeUnityUiRules?.some(r=>r.kind==='navigate')))continue;
    const active=group.filter(el=>el.matches(currentChoice));
    if(active.length!==1)continue;
    const key=Object.keys(group[0].dataset).find(k=>group.every(el=>el.dataset[k]?.trim()) &&
      new Set(group.map(el=>el.dataset[k])).size===group.length);
    if(key)inferred.push({group,active:active[0]});
  }
  return declared.concat(inferred);
}

function visibleMeshes(scene) {
  const out = new Set();
  scene.traverseVisible(o => { if (isDrawable(o) && o.material && (Array.isArray(o.material) ? o.material : [o.material]).some(m=>m?.visible!==false && !m.isShadowMaterial)) out.add(o); });
  return out;
}
function sameMeshes(a,b) {
  return a.size === b.size && [...a].every(o => b.has(o));
}
function meshStamp(mesh) {
  return mesh.geometry.uuid+'/'+(Array.isArray(mesh.material)?mesh.material:[mesh.material]).map(m=>m?.uuid||'').join('/');
}
function signature(scene) {
  return [...visibleMeshes(scene)].map(mesh=>mesh.uuid+'/'+meshStamp(mesh)).sort().join('|');
}

// Some applications replace the source label subtree on every selection.
// Remember its original DOM address while it is still attached.
function choiceLabels(rows) {
  const labels=[];
  for(const [el,row] of rows||[]) {
    if(!el.isConnected||row.kind!=='label'||el.childElementCount||!row.visible)continue;
    const path=[];
    for(let n=el;n&&n!==document.body;n=n.parentElement)path.unshift([n.localName,n.id,[...n.parentElement.children].indexOf(n)]);
    labels.push({el,key:row.key,path});
  }
  return (doc=document)=>{
    const values=new Map();
    for(const {el,key,path} of labels) {
      let current=el;
      if(doc!==document||!el.isConnected) {
        current=doc.body;
        for(const [tag,id,index] of path) {
          current=current?.children[index];
          if(current?.localName!==tag||current.id!==id){current=null;break;}
        }
      }
      if(!current||current.childElementCount||!current.getClientRects().length)continue;
      const value=current.textContent.trim().replace(/\s+/g,' ');
      if(value.length<=220)values.set(key,value);
    }
    return values;
  };
}

// Derive a template from a single varying integer token. Require a complete
// walk of the group, a return to the initial choice and an independent series
// of first, consecutive and nonconsecutive repeat clicks to agree exactly.
async function choiceCounters(scene,options,observed,buttons,labels,restored) {
  if(observed.length<3||observed.length!==buttons.length)return [];
  const candidates=[];
  for(const [target,initial] of observed[0].labels){
    const second=observed[1].labels.get(target);
    if(!initial||!second||initial===second)continue;
    for(const token of initial.matchAll(/\d+/g)){
      const prefix=initial.slice(0,token.index),suffix=initial.slice(token.index+token[0].length);
      if(!second.startsWith(prefix)||!second.endsWith(suffix))continue;
      const next=second.slice(prefix.length,second.length-suffix.length);
      if(!/^\d+$/.test(next))continue;
      const start=Number(token[0]),step=Number(next)-start;
      if(!step||Math.max(start,Math.abs(start+step*observed.length))>2147483647)continue;
      const digits=token[0].startsWith('0')?token[0].length:1;
      if(digits>10)continue;
      const format=n=>prefix+String(start+n*step).padStart(digits,'0')+suffix;
      if(!observed.every((s,i)=>s.labels.get(target)===format(i)))continue;
      const prepaid=restored.get(target)===format(observed.length-1);
      if(!prepaid&&restored.get(target)!==format(observed.length))continue;
      const expected=(prepaid?[0,0,0,1,1,2,2,2]:[0,1,1,2,2,3,3,3]).map(format);
      candidates.push({expected,rule:{target,start,step,digits,prefix,suffix,initialChoice:prepaid?observed[0].input:''}});
    }
  }
  if(!candidates.length)return [];
  const sequence=await probeChoiceSequence(scene,options.context?.activatedControl,buttons.slice(0,3),labels,options.liveControls);
  if(!sequence)return [];
  const {values:samples,dialogs}=sequence;
  const rules=candidates.filter(({expected,rule})=>expected.every((v,i)=>samples[i].get(rule.target)===v)).map(c=>c.rule);
  // A dialog populated on demand can repeat the same score in a text block.
  // Match an individual line through the full experiment, including revisits.
  for(const {control,fields} of dialogs)for(const field of fields){
    const {target}=field;
    const lines=samples.map(sample=>sample.get(control+'\0'+target)?.split('\n'));
    for(const [line,initial] of field.prefix.split('\n').entries()){
      for(const token of initial.matchAll(/\d+/g)){
        const prefix=initial.slice(0,token.index),suffix=initial.slice(token.index+token[0].length);
        const match=candidates.find(({rule,expected})=>rules.includes(rule)&&expected.every((v,i)=>
          lines[i]?.[line]===prefix+v.slice(rule.prefix.length,v.length-rule.suffix.length)+suffix));
        if(match){
          (match.rule.dialogs??=[]).push({control,target,line,prefix,suffix});
          break;
        }
      }
    }
  }
  if(rules.length)for(const state of observed){
    const keys=(options.choiceCounterTargets??=new Map()).get(state.input)??new Set();
    for(const r of rules)keys.add(r.target);
    options.choiceCounterTargets.set(state.input,keys);
  }
  return rules;
}

function saveChoiceLabels(options,observed,restored) {
  // Store absolute values, including the initial selection. Ignore counters and
  // clocks whose text did not return to its starting value on re-selection.
  const targets=[...observed[0].labels].filter(([key,value])=>restored.get(key)===value&&
    observed.every(s=>s.labels.has(key))&&observed.some(s=>s.labels.get(key)!==value));
  if(!targets.length)return;
  for(const state of observed)(options.choiceLabels??=new Map()).set(state.input,
    targets.map(([target])=>({target,setText:true,text:state.labels.get(target)})));
}

// Measure the selected and idle CSS for each button and its nested text.
// Restore only attributes that changed with this particular model choice.
function choiceStyles(group,rows){
  const targets=group.map(button=>[button,...button.querySelectorAll('*')].filter(el=>rows.has(el)));
  const initial=new Map(targets.flat().map(el=>[el,read(el)]));
  const changes=[];
  return index=>{
    const capture=(i,selected)=>{
      const control=rows.get(group[i]).id;
      for(const el of targets[i]){
        if(!el.isConnected)continue;
        const a=initial.get(el),b=read(el),on=selected?b:a,off=selected?a:b;
        const values={target:rows.get(el).key,control};
        for(const name of ['color','background','border']){
          if(!on[name]||!off[name]||JSON.stringify(on[name])===JSON.stringify(off[name]))continue;
          values[name]=true;values[name+'On']=on[name];values[name+'Off']=off[name];
        }
        if(values.color||values.background||values.border)changes.push(values);
      }
    };
    if(index===1)capture(0,false);
    if(index>0)capture(index,true);
    return changes;
  };
}

// A selection can replace entire Object3Ds, toggle a parent Group, or assign a
// different geometry/material to the same Mesh. Keep the source Transform stable
// for other bindings and split the renderer into children only when necessary.
function collectViews(writer,camera) {
  const versions=new WeakMap();
  function ensureObject(object) {
    const missing=[];
    for(let owner=object;owner&&!writer.objects.has(owner);owner=owner.parent)missing.push(owner);
    for(const child of missing.reverse()){
      const row=writer.record(child,writer.objects.get(child.parent),camera);row.visible=false;
    }
    return writer.objects.get(object);
  }
  function identityClone(mesh,parentId){
    const child=mesh.clone(false);
    child.name=mesh.geometry?.name || mesh.material?.name || mesh.geometry?.type || mesh.name;
    child.position.set(0,0,0);child.quaternion.identity();child.scale.set(1,1,1);child.updateMatrix();
    const row=writer.record(child,parentId,camera);row.visible=false;
    return row.id;
  }
  return meshes=>{
    const view=new Set();
    for(const mesh of meshes){
      const id=ensureObject(mesh);
      const stamp=meshStamp(mesh);
      let entries=versions.get(mesh);
      if(!entries){entries=new Map([[stamp,{id}]]);versions.set(mesh,entries);}
      if(!entries.has(stamp) && mesh.isSkinnedMesh){view.add(entries.values().next().value);continue;}
      if(!entries.has(stamp)){
        if(entries.size===1) {
          const base=writer.nodes[Number(id.slice(1))],child={...base};
          child.id='n'+writer.nodes.length;child.parent=id;
          child.name=base.name+' · '+(writer.geometries.find(g=>g.id===base.geometry)?.name||'Mesh');
          child.matrix=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
          writer.nodes.push(child);
          entries.values().next().value.id=child.id;
          base.kind='group';base.geometry=null;base.materials=[];base.instances=null;base.instanceColors=null;
        }
        entries.set(stamp,{id:identityClone(mesh,id)});
      }
      view.add(entries.get(stamp));
    }
    return view;
  };
}
async function waitForChoice(scene,before) {
  let previous = before, quiet = performance.now(), lastVersion;
  const start = quiet;
  while (performance.now()-start < 8300) {
    await pause(120);
    const now = performance.now(), current = visibleMeshes(scene);
    let version=0;
    for(const o of current)version+=(o.geometry.attributes.position.version||0)+(o.geometry.attributes.color?.version||0);
    if (!sameMeshes(current,previous) || lastVersion!==version) {quiet=now;previous=current;lastVersion=version;}
    if (now-quiet>750 && !window.__THREE_UNITY_WORK_PENDING__?.() &&
        (!sameMeshes(before,current) || now-start>1600)) return current;
  }
  return previous;
}

export async function captureVariants(scene,camera,writer) {
  const groups=choiceGroups(writer.options.controlKeys), states=[], domains=[];
  const context=writer.options.context;
  const beforeActivation=context?.initialSceneVisibility;
  const beforeScene=beforeActivation?.get(scene);
  const generated=beforeActivation ? [...visibleMeshes(scene)].filter(o=>!beforeScene?.has(o)).map(o=>writer.objects.get(o)).filter(Boolean) : [];
  const collect=collectViews(writer,camera);
  // Bound probing time for large swatch palettes; the rest stay editable as controls.
  let budget=16, inferredBudget=32, probes=3;
  for (const {group,active} of groups) {
    if(group.some(el=>!el.isConnected))continue;
    if (group.length>(active?inferredBudget:budget)) {writer.warn('模型选项数量较多，未逐项采集全部按钮状态。');continue;}
    if(active){
      if(probes--<=0||!await confirmModelChoice(scene,active,group.find(el=>el!==active),context?.activatedControl,currentChoice,signature))continue;
      inferredBudget-=group.length;
    }else budget-=group.length;
    const selected=active||group.find(el=>el===writer.options.context?.activatedControl || el.matches('[aria-pressed=true],[aria-selected=true],[aria-checked=true]'));
    const order=group.slice().sort((a,b)=>Number(a!==selected)-Number(b!==selected));
    const observed=[];
    let before=visibleMeshes(scene);
    const baseline=collect(before);
    const labels=selected&&!writer.options.captureChoiceUI?choiceLabels(writer.options.liveControls):null;
    const styleProbe=labels&&order.every(el=>writer.options.liveControls.has(el))?choiceStyles(order,writer.options.liveControls):null;
    let styles=[];
    const restore=(active||labels)&&preserveProbeStorage();
    try{for (const el of order) {
      const beforeWorker=new Map([...window.__THREE_UNITY_WORKERS__?.values()||[]].map(r=>[r.url,r.sequence]));
      if(el!==selected || observed.length) {
        el.click();
        before=await waitForChoice(scene,before);
        // Verify the selection actually moved before probing any more siblings.
        if(active&&(!el.isConnected||!el.matches(currentChoice)||active.matches(currentChoice)))break;
      }
      // Read each object's data while that view exists. Many generators dispose and
      // reuse their geometries as soon as the next option is selected.
      scene.updateMatrixWorld(true);
      const input=writer.options.controlKeys.get(el);
      const members=collect(before);
      if(active&&observed.length===1&&sameMeshes(members,baseline))break;
      if(styleProbe&&el.matches(currentChoice))styles=styleProbe(observed.length);
      observed.push({input,members,labels:labels?.()});
      const latest=new Map();
      for(const r of window.__THREE_UNITY_WORKERS__?.values()||[]){
        if(r.request && r.response && (el===selected&&observed.length===1 || r.sequence>(beforeWorker.get(r.url)||0)) &&
          (!latest.has(r.url)||latest.get(r.url).sequence<r.sequence))latest.set(r.url,r);
      }
      for(const r of latest.values())try{
        (writer.options.workerInputVariants??=[]).push({id:input,url:new URL(r.url).pathname,input:structuredClone(r.request)});
      }catch{}
      await writer.options.captureChoiceUI?.(el);
      await writer.bin.flush();
    }}finally{
      if(selected && order[order.length-1]!==selected) {
        selected.click();
        await waitForChoice(scene,before);
      }
      restore?.();
    }
    const all=new Set([...baseline,...observed.flatMap(s=>[...s.members])]);
    const different=[...all].filter(mesh=>observed.some(s=>s.members.has(mesh)!==observed[0].members.has(mesh)));
    if(different.length) {
      // Include changing ancestors, e.g. named Group objects switched by setting
      // their visible flag. Shared ancestors retain their initial transform/visibility.
      // Parents may have been detached during later source calls. Recover their
      // original captured ancestry from the serialized node table.
      const paths=members=>{
        const result=new Set();
        for(const item of different)if(members.has(item)){
          let id=item.id;
          while(id) {result.add(id);id=writer.nodes[Number(id.slice(1))].parent;}
        }
        return result;
      };
      const snapshots=observed.map(s=>paths(s.members)),initial=paths(baseline);
      const union=new Set([...initial,...snapshots.flatMap(s=>[...s])]);
      const controlled=[...union].filter(id=>snapshots.some(s=>s.has(id)!==snapshots[0].has(id)) || snapshots[0].has(id)!==initial.has(id));
      if(controlled.length) {
        let counters=[];
        if(labels&&selected.matches(currentChoice)){
          const restored=labels();
          saveChoiceLabels(writer.options,observed,restored);
          counters=await choiceCounters(scene,writer.options,observed,order,labels,restored);
        }
        const domain=domains.length;
        domains.push({nodes:controlled,counters,styles,initialControl:writer.options.controlKeys.get(selected)||''});
        for(let i=0;i<observed.length;i++)states.push({domain,input:observed[i].input,nodes:controlled.filter(id=>snapshots[i].has(id))});
        for(const id of controlled)writer.nodes[Number(id.slice(1))].visible=initial.has(id);
      }
    }
  }
  const startup=[];
  for(const id of generated){
    const row=writer.nodes[Number(id.slice(1))];
    if(row?.visible && row.geometry){startup.push(id);row.visible=false;}
  }
  const trigger=writer.options.controlKeys.get(context?.initialProbeControl || context?.activatedControl) || '';
  return states.length || startup.length ? {states,domains,startup,trigger}:null;
}
