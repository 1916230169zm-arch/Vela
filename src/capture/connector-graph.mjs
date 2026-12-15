// Conversion-only. Observe the topology exposed by an actual path check.
// Neither source functions nor user-defined objects cross the export boundary.
const same=(a,b)=>Math.abs(a-b)<1e-5;
export const requireShape=(ok,s)=>{if(!ok)throw new Error('连接图验证失败 · '+s);};
const vector=v=>Array.isArray(v)&&v.length===3&&v.every(Number.isFinite);
function captureMaps(win,invoke){
  const maps=[],Base=win.Map;
  try{
    win.Map=new Proxy(Base,{construct(t,args,ctor){
      const m=Reflect.construct(t,args,ctor);
      if(m.size>256||maps.length>=128)return m;
      const log=[],get=m.get;
      maps.push({m,log});
      Object.defineProperty(m,'get',{value(k){if(log.length<1024)log.push(k);return get.call(this,k);},configurable:true});
      return m;
    }});
    invoke();
  }finally{
    win.Map=Base;
    for(const {m} of maps)delete m.get;
  }
  return maps;
}
export function topology(win,invoke,slots){
  const maps=captureMaps(win,invoke);
  const lookup=maps.find(({m,log})=>m.size<=256&&log.length>=2&&[...slots.keys()].every(k=>m.has(k))&&
    [...m.values()].every(v=>Array.isArray(v)&&v.every(p=>p.length===2&&p.every(Number.isFinite))));
  if(!lookup)return;
  const ports=lookup.m,objects=Array.from(ports.keys()),start=lookup.log[0];
  const positions=maps.find(({m,log})=>log.length&&m.size===objects.length&&[...m.values()].every(x=>ports.has(x)));
  requireShape(positions&&start&&ports.get(start)?.length>=2,'无法推断邻接方向');
  const at=Object.keys(start).find(k=>objects.every(o=>vector(o[k])));
  requireShape(at,'缺少节点坐标');
  const axes=new Map();
  ports.get(start).forEach(([port],i)=>{
    const k=positions.log[i], v=positions.m.get(k)?.[at]||String(k).match(/-?\d+(?:\.\d+)?/g)?.map(Number);
    const dx=v?.[0]-start[at][0],dz=v?.[1]-start[at][1];
    requireShape(Number.isFinite(dx+dz)&&Math.abs(dx)+Math.abs(dz)>0,'方向测量不一致');
    axes.set(port,{dx,dz});
  });
  // Unity uses integer graph coordinates. Infer each lattice spacing from
  // queried neighbours, preserving physical height and arbitrary origins.
  const step=k=>Math.min(...[...axes.values()].map(a=>Math.abs(a[k])).filter(v=>v>1e-6));
  const sx=step('dx'),sz=step('dz');
  const quantize=(d,s)=>{
    if(!Number.isFinite(s)){requireShape(same(d,0),'未观测到该坐标方向');return 0;}
    const v=Math.round(d/s);
    requireShape(same(v,d/s)&&Math.abs(v)<1000000,'节点步长不一致');
    return v;
  };
  for(const v of axes.values()){v.dx=quantize(v.dx,sx);v.dz=quantize(v.dz,sz);}
  requireShape(new Set([...axes.values()].map(a=>a.dx+','+a.dz)).size===ports.get(start).length,'方向不唯一');
  const fixed=objects.filter(o=>!slots.has(o)&&o!==start);
  const keys=[...new Set(fixed.flatMap(o=>Object.keys(o)))];
  const marker=keys.find(k=>{
    const values=fixed.map(o=>o[k]).filter(x=>x!=null).sort((a,b)=>a-b);
    return values.length&&values.every((v,i)=>Number.isInteger(v)&&v===values[0]+i);
  });
  const finish=fixed.filter(o=>keys.some(k=>o[k]===true&&objects.filter(p=>p[k]===true).length===1));
  requireShape(finish.length===1,'终点不唯一');
  const count=fixed.filter(o=>marker&&o[marker]!=null).length;
  const offset=marker?Math.min(...fixed.map(o=>o[marker]).filter(Number.isInteger)):0;
  const read=(pairs,o)=>pairs.map(([d,h])=>{
    requireShape(axes.has(d),'遇到未经验证的端口');
    return {...axes.get(d),height:h-o[at][2]};
  });
  const nodes=objects.map(o=>{
    const [x,z,y]=o[at],s=slots.get(o);
    return {x:quantize(x-start[at][0],sx),z:quantize(z-start[at][1],sz),y,start:o===start,
      goal:finish[0]===o?count+1:marker&&o[marker]!=null?o[marker]-offset+1:0,
      number:s?.number||0,ports:s?[]:read(ports.get(o),o)};
  });
  return {nodes,portAt(o){
    const table=captureMaps(win,invoke).find(({m})=>m.size===objects.length&&Array.isArray(m.get(o)));
    requireShape(table,'无法验证端口');
    return read(table.m.get(o),o);
  }};
}

// Search geometry first, then propagate allowed ports along the candidate.
// Retain each distinct route only once. Rotational symmetries are equivalent.
export function pathsFor(nodes,pieces,budget,tolerance){
  const last=Math.max(...nodes.map(n=>n.goal)),paths=[],seen=new Set();
  const variants=pieces.flatMap((p,kind)=>p.variants.map((v,turn)=>({...v,kind,turn})));
  const directions=new Set([...nodes,...variants].flatMap(n=>(n.ports||[]).map(p=>p.dx+','+p.dz)));
  const adj=nodes.map(n=>nodes.map((m,i)=>directions.has((m.x-n.x)+','+(m.z-n.z))?i:-1).filter(i=>i>=0));
  let operations=0;
  function fit(path,i,fromHeight,choices){
    const n=nodes[path[i]],prev=nodes[path[i-1]],next=nodes[path[i+1]];
    const port=(v,to)=>v.ports.find(p=>p.dx===to.x-n.x&&p.dz===to.z-n.z);
    for(const v of n.number?variants:[n]){
      if(++operations>300000)throw Error('连接状态分支超过测量上限');
      if(prev){
        const back=port(v,prev);
        if(!back||Math.abs(n.y+back.height-fromHeight)>tolerance)continue;
      }
      if(!next)return choices;
      const forward=port(v,next);
      if(!forward)continue;
      const result=fit(path,i+1,n.y+forward.height,n.number?[...choices,{number:n.number,kind:v.kind,turn:v.turn}]:choices);
      if(result)return result;
    }
  }
  function visit(i,path,goal,left){
    if(++operations>300000)throw Error('连接图超过测量上限');
    if(path.includes(i))return;
    const n=nodes[i];
    if(n.number&&--left<0||n.goal>goal)return;
    path=[...path,i];
    if(n.goal===last){
      const choices=fit(path,0,0,[]);
      if(!choices)return;
      const k=JSON.stringify(choices.slice().sort((a,b)=>a.number-b.number));
      if(!seen.has(k)){paths.push({path,choices});seen.add(k);}
      requireShape(paths.length<=32,'有效路径超过测量上限');
      return;
    }
    for(const next of adj[i])visit(next,path,n.goal===goal?goal+1:goal,left);
  }
  visit(nodes.findIndex(n=>n.start),[],1,budget);
  return paths.sort((a,b)=>a.choices.length-b.choices.length);
}
