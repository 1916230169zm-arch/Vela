// Isolated execution only. Match the observed mixer root and clip identity
// before attaching an event. A control label is never a binding.
export function observeClipCommands(writer,win,nodes,widgets){
  const commands=[],weights=[],actions=new Map(),ids=new Map(nodes.map(([node,id])=>[node,id]));
  for(const a of win.__threeUnityClipActions||[]){
    const root=ids.get(a.getRoot()),name=a.getClip().name||'Animation';
    const found=writer.clipIndex.filter(c=>c.root===root&&c.name===name);
    if(found.length===1)actions.set(a,found[0]);
  }
  const shapes=nodes.filter(([o,id])=>o.morphTargetInfluences?.length &&
    [...writer.morphs.values()].some(row=>row.node===id));
  // Probe numeric text boxes as well as native range controls. Confirm the
  // slope with a third input and verify that restoring the input reverses it.
  for(const [el,row] of widgets.filter(([el,row])=>['slider','field'].includes(row.kind)&&el.localName==='input'&&
    !el.disabled&&!el.closest('form,a,[inert]')&&el.value.trim()!==''&&Number.isFinite(+el.value)).slice(0,20)){
    if(!shapes.length)break;
    const initial=el.value,lo=el.min!==''?+el.min:0,hi=el.max!==''?+el.max:1;
    if(!Number.isFinite(lo)||!Number.isFinite(hi)||hi<=lo)continue;
    const read=()=>shapes.flatMap(([obj])=>Array.from(obj.morphTargetInfluences));
    function set(v){
      el.value=String(v);
      for(const type of ['input','change'])el.dispatchEvent(new win.Event(type,{bubbles:true}));
      return read();
    }
    const prev=read(),a=set(lo),b=set(hi),mid=set((lo+hi)/2),again=set(initial);
    let i=0;
    for(const [obj,node] of shapes)for(let j=0;j<obj.morphTargetInfluences.length;j++,i++){
      const scale=(b[i]-a[i])/(hi-lo),offset=a[i]-lo*scale;
      if(Math.abs(b[i]-a[i])>.001&&Math.abs(again[i]-prev[i])<.001&&
         Math.abs(+initial*scale+offset-prev[i])<.001&&Math.abs((a[i]+b[i])/2-mid[i])<.001)
        weights.push({control:row.id,node,index:j,scale:scale*100,offset:offset*100});
    }
  }
  if(!actions.size)return {commands,weights};
  const events=[],fades=new Map(),outgoing=new Map();
  const clear=()=>{events.length=0;fades.clear();outgoing.clear();};
  function timing(a){
    const scale=Math.abs(a.getMixer().timeScale)||1;
    const fade=Math.max(0,fades.get(a)||0)/scale;
    const exits=[...outgoing].filter(([other])=>other!==a&&other.getMixer()===a.getMixer())
      .map(([,v])=>v).filter(v=>Number.isFinite(v)&&v>=0);
    return {fade,fadeOut:exits.length?Math.max(...exits)/scale:fade};
  }
  for(const a of actions.keys()){
    const play=a.play,fade=a.fadeIn,exit=a.fadeOut;
    a.play=function(...args){events.push(a);return play.apply(this,args);};
    a.fadeIn=function(t){fades.set(a,t);return fade.call(this,t);};
    if(exit)a.fadeOut=function(t){outgoing.set(a,t);return exit.call(this,t);};
  }
  function probe(el,row,value,selection){
    clear();
    if(selection){
      el.value=value;
      for(const type of ['input','change'])el.dispatchEvent(new win.Event(type,{bubbles:true}));
    }else el.click();
    if(new Set(events).size!==1)return;
    const a=events[0],source=actions.get(a),mixer=a.getMixer();
    if(!a.isRunning()||!Number.isFinite(a.timeScale*mixer.timeScale))return;
    const command={root:source.root,control:row.id,selection,value,name:source.name,
      timed:true,...timing(a),time:a.time||0,speed:a.timeScale*mixer.timeScale,weight:a.weight};
    if(source.loop==='once'&&Math.abs(command.speed)>1e-6){
      clear();
      // Let the author's finished callback run in the disposable copy.
      const remaining=command.speed>0?a.getClip().duration-command.time:command.time;
      mixer.update((Math.max(0,remaining)+.01)/Math.abs(command.speed));
      const after=events[0],next=actions.get(after);
      if(new Set(events).size===1&&after!==a&&next?.root===source.root){
        const {fade,fadeOut}=timing(after);
        Object.assign(command,{restore:next.name,restoreFade:fade,restoreFadeOut:fadeOut,
          restoreSpeed:after.timeScale*after.getMixer().timeScale,restoreWeight:after.weight,
          restoreTime:after.time||0});
      }
    }
    commands.push(command);
    return command;
  }
  for(const [el,row] of widgets){
    if(el.localName!=='select'||el.disabled||el.options.length>16||el.closest('form,a,[inert]'))continue;
    const initial=el.value;
    for(const value of [...el.options].map(o=>o.value).filter(v=>v!==initial).concat(initial))probe(el,row,value,true);
  }
  for(const [el,row] of widgets.filter(([el,row])=>el.localName==='button'&&!el.disabled&&!row.target&&
    !el.closest('form,a,[inert]')&&!el.hasAttribute('popovertarget')&&!row.rules?.length&&el.getClientRects().length).slice(0,32)){
    const c=probe(el,row,'',false);
    if(!c?.restore)continue;
    // Distinguish "return to my selected mode" from a fixed exit clip.
    // Prove it with a different selection on the same mixer and replay.
    const defaults=commands.filter(x=>x.selection&&x.root===c.root&&x.name===c.restore);
    if(defaults.length!==1)continue;
    const home=defaults[0],alt=commands.find(x=>x.selection&&x.control===home.control&&x.root===c.root&&x.name!==c.restore&&
      writer.clipIndex.some(clip=>clip.root===x.root&&clip.name===x.name&&clip.loop==='loop'));
    const pair=widgets.find(([,item])=>item.id===home.control);
    if(!alt||!pair)continue;
    const n=commands.length;
    probe(pair[0],pair[1],alt.value,true);
    const check=probe(el,row,'',false);
    if(check?.name===c.name&&check.root===c.root&&check.restore===alt.name)c.restoreControl=home.control;
    probe(pair[0],pair[1],home.value,true);
    commands.length=n;
  }
  return {commands,weights};
}
