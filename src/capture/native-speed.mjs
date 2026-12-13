// A multiplier label alone can mean magnification or another unrelated option.
// Verify its effect on per-frame changes at a controlled clock in a fresh copy.
export async function measureSpeed(writer,scene,selector,initial,rows,matchNodes,close){
  if(!rows.length||!initial||!rows.every(r=>r.multiplier>0&&r.multiplier<=32))return;
  const frame=document.createElement('iframe');
  frame.name='three-native-motion-probe';
  frame.setAttribute('sandbox','allow-scripts allow-same-origin');
  frame.style.cssText='position:fixed;inset:0;border:0;z-index:-2147483647;pointer-events:none;width:'+innerWidth+'px;height:'+innerHeight+'px';
  frame.src=location.href;
  const wait=ms=>new Promise(r=>setTimeout(r,ms));
  try{
    document.body.append(frame);
    const win=frame.contentWindow;
    let app,button;
    for(let i=0;i<50&&!app;i++){
      await wait(80);win.__threeUnityStep?.(0);
      button=win.document.querySelector(selector);
      if(button)app=win.__threeUnityScenes?.find(c=>c.renderer&&c.scene?.type===scene.type&&c.scene.children.length===scene.children.length);
    }
    if(!app||!button||!win.__threeUnityStep)return;
    for(const item of win.__threeUnityScenes||[])if(item.renderer)item.renderer.render=()=>{};
    let t=0;
    const step=()=>win.__threeUnityStep(t+=1000/60);
    for(let i=0;i<22;i++)if(!step())return;
    const nodes=matchNodes(app).filter(([o])=>!o.isCamera&&!o.isLight&&!o.isBone);
    const pose=()=>{
      const data=new Map();
      for(const [o,id] of nodes){
        const row=writer.nodes[+id.slice(1)];
        if((row?.instanceMotion||row?.instanceDrivers)&&o.instanceMatrix)data.set('instances/'+id,o.instanceMatrix.array.slice(0,16*o.count));
        if(row?.program?.timeLabels?.length)data.set('clock/'+id,row.program.timeLabels.map(k=>o.material.uniforms?.[k]?.value));
        data.set('transform/'+id,[...o.position.toArray(),...o.quaternion.toArray()]);
      }
      return data;
    };
    const measure=()=>{
      const before=pose();step();const out=new Map();
      for(const [key,values] of pose()){
        const a=before.get(key);
        if(!a||a.length!==values.length)continue;
        let sum=0;
        for(let i=0;i<a.length;i++)sum+=(values[i]-a[i])**2;
        if(sum>1e-13)out.set(key,Math.sqrt(sum));
      }
      return out;
    };
    const votes=new Map();
    for(let i=0;i<rows.length;i++){
      const previous=i?rows[i-1].multiplier:initial,ratio=rows[i].multiplier/previous;
      if(Math.abs(1-ratio)<.08)return;
      step();const a=measure();button.click();step();const b=measure();
      for(const [key,value] of a){
        const measured=b.get(key)/value;
        if(Math.abs(measured-ratio)<Math.min(.12*ratio,.45*Math.abs(1-ratio)))
          votes.set(key,1+(votes.get(key)||0));
      }
    }
    const confirmed=[...votes].filter(([,count])=>count>=Math.max(2,rows.length*.7));
    // A queued assembly may be stationary during the click. Its retained
    // pivots and descendants share the verified batch's simulation clock.
    const retained=new Set(confirmed.map(([k])=>k));
    for(const [key] of confirmed)if(key.startsWith('instances/')){
      const entry=writer.nodes[+key.split('/')[1].slice(1)];
      const pivots=new Set(entry?.instanceDrivers);
      if(!pivots.size)continue;
      for(const node of writer.nodes){
        if(pivots.has(node.parent))pivots.add(node.id);
        if(pivots.has(node.id))retained.add('transform/'+node.id);
      }
    }
    for(const row of rows){
      row.state.speeds=[...retained].map(k=>{
        const [kind,node]=k.split('/');
        return {kind,node,factor:row.multiplier/initial};
      });
    }
  }finally{close(frame);}
}
