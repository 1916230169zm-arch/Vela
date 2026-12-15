import {fitWalkSurface} from './native-walk-surface.mjs';
// Measure a horizontal walkable band using input and the rendered eye only.
// Two independent traversals start from opposite edges. A stationary eye is
// evidence of a wall only after sustained pressure and a successful retreat.
const norm=v=>Math.hypot(v.x,v.z);
const round=x=>Math.round(x*1e5)/1e5;
const mean=v=>v.reduce((s,x)=>s+x,0)/v.length;

export function measureWalkArea({frame,key,drag,step,scene},profile,home){
  const moves=profile.keys.filter(v=>norm(v)>0&&!v.yaw&&!v.pitch);
  const controls={};
  for(const v of moves){
    const axis=Math.abs(v.x)>Math.abs(v.z)?'x':'z';
    if(Math.abs(v[axis])/norm(v)>.99999)controls[axis+Math.sign(v[axis])]=v;
  }
  if(Object.keys(controls).length!==4||!home||home.duration||profile.response>.35)return;
  const speeds=Object.values(controls).map(norm);
  if(Math.max(...speeds)>Math.min(...speeds)*1.03)return;
  const boost=profile.modifiers.filter(m=>m.gain>1&&m.gain<=3).sort((a,b)=>b.gain-a.gain)[0];
  const unit=mean(speeds),speed=unit*(boost?.gain||1);
  const dt=Math.min(.075,step*3),settle=Math.max(4,Math.ceil(6.5*profile.response/dt));
  const epsilon=unit*step*.24;
  const started=performance.now();let budget=21500;
  const samples=[];
  let pass=0,run=0,dense=false;
  function tick(n,interval=dt){
    if((budget-=n)<0||performance.now()-started>13500)throw Error('walk sampling budget');
    let p;
    if(scene&&pass){
      const count=dense?n:1;
      for(let i=0;i<count;i++){
        p=frame(n/count,interval);
        if(Math.abs(p.y-home.y)>unit*.06)dense=true;
        samples.push({x:p.x,y:p.y,z:p.z,pass,run});
      }
    }else p=frame(n,interval);
    if(![p.x,p.y,p.z,p.yaw].every(Number.isFinite))throw Error('unstable walk');
    return p;
  }
  function start(){
    key(home.code,true);try{tick(1);}finally{key(home.code,false);}
    const p=tick(settle);
    drag(profile.buttons[0],-p.yaw/profile.lookX,0);
    const q=tick(2);
    if(Math.abs(q.yaw)>.001||Math.hypot(q.x-home.x,q.z-home.z)>epsilon)throw Error('unstable heading');
    return q;
  }
  function move(axis,sign,run,fast=true){
    const input=controls[axis+sign].code;
    if(fast&&boost)key(boost.code,true);
    key(input,true);
    try{return run();}
    finally{key(input,false);if(fast&&boost)key(boost.code,false);}
  }
  // Detect a plateau, hold longer, then recheck at the ordinary speed and a
  // shorter time step. This also reduces quantization from rejected steps.
  function seek(axis,sign,limit,precise=true){
    const hit=move(axis,sign,()=>{
      let before=tick(2);
      for(let n=0;n<limit;n+=3){
        const p=tick(3);
        if(Math.abs(p[axis]-before[axis])<epsilon){
          const after=tick(3);
          if(Math.abs(after[axis]-p[axis])<epsilon)return after;
        }
        before=p;
      }
    });
    if(!hit||!precise)return hit;
    const p=move(axis,sign,()=>tick(7,step),false);
    const q=tick(settle);
    if(Math.abs(q[axis]-hit[axis])>speed*dt*1.4||Math.abs(q[axis]-p[axis])>unit*step*1.5)return;
    return q;
  }
  function stride(axis,sign,count){
    move(axis,sign,()=>tick(count));return tick(settle);
  }
  const pairs=[];
  for(const axis of ['x','z']){
    const hits=[];
    for(const sign of [-1,1]){
      const p=start(),q=seek(axis,sign,Math.ceil(4/dt));
      if(!q||(q[axis]-p[axis])*sign<unit*.12)break;
      const back=stride(axis,-sign,3);
      if((q[axis]-back[axis])*sign<unit*step*2)break;
      hits.push(q[axis]);
    }
    if(hits.length===2)pairs.push({axis,width:hits[1]-hits[0]});
  }
  if(!pairs.length)return;
  const {axis:side,width}=pairs.sort((a,b)=>a.width-b.width)[0];
  const along=side==='x'?'z':'x';
  const count=Math.max(3,Math.round(Math.min(width*.32/speed,.5)/dt));
  const spacing=count*dt*speed;
  const sideBudget=Math.ceil(width*1.7/(speed*dt))+9;
  const tol=Math.max(epsilon*3,width*.008);
  const toEdge=(sign,precise=true)=>seek(side,sign,sideBudget,precise);
  function trace(direction,edge){
    start();
    pass=edge;run++;
    const rows=[];
    let previous,closed=false;
    for(let i=0;i<96;i++){
      if(previous){
        const next=stride(along,direction,count);
        const distance=(next[along]-previous[along])*direction;
        if(distance<tol){
          const check=stride(along,direction,count+2);
          closed=Math.abs(check[along]-next[along])<tol;
          break;
        }
        if(distance>spacing*1.2)break;
      }
      const a=toEdge(edge,false),b=a&&toEdge(-edge),c=b&&toEdge(edge,false);
      if(!c||Math.abs(c[side]-a[side])>tol||Math.abs(c[along]-a[along])>tol||
         (a[side]-b[side])*edge<tol||Math.abs(c.y-a.y)>unit*.08)break;
      rows.push({at:c[along],low:Math.min(b[side],c[side]),high:Math.max(b[side],c[side])});
      previous=c;
    }
    pass=0;
    return {rows,closed};
  }
  const sections=[],obstacles=[];
  const area={acrossZ:side==='z',sections,obstacles};
  for(const direction of [-1,1]){
    const left=trace(direction,-1),right=trace(direction,1);
    const n=Math.min(left.rows.length,right.rows.length);
    const samples=[];
    for(let i=0;i<n;i++){
      const a=left.rows[i],b=right.rows[i];
      if(Math.abs(a.at-b.at)>tol)break;
      const row={at:round((a.at+b.at)/2),low:round(a.low),high:round(b.high)};
      if(a.high+tol<b.low)row.gap={low:a.high,high:b.low};
      else if(Math.abs(a.low-b.low)>tol||Math.abs(a.high-b.high)>tol)break;
      if(i&&Math.max(Math.abs(row.low-samples[i-1].low),Math.abs(row.high-samples[i-1].high))>spacing*.85)break;
      samples.push(row);
    }
    if(samples.length<2)continue;
    if(left.closed&&right.closed&&left.rows.length===right.rows.length&&samples.length===n)
      area[direction<0?'minStop':'maxStop']=true;
    // Independent transverse sweeps can reach disjoint intervals. Confirm
    // both longitudinal faces from known clear rows before exporting a hole.
    function face(index,sign,center){
      start();
      for(let k=0;k<index;k++){
        if(!toEdge(-1,false))return;
        stride(along,direction,count);
      }
      const p=toEdge(-1);if(!p)return;
      const distance=center-p[side];
      if(distance<=unit*step)return;
      move(side,1,()=>tick(Math.round(distance/(unit*step)),step),false);
      const q=tick(settle);
      if(Math.abs(q[side]-center)>unit*step*2||Math.abs(q[along]-samples[index].at)>tol*2)return;
      const hit=seek(along,sign,count*2+5);
      if(!hit||Math.abs(hit[side]-center)>unit*step*2||(hit[along]-q[along])*sign<0||
          (hit[along]-q[along])*sign>spacing*1.15)return;
      const back=stride(along,-sign,3);
      if((hit[along]-back[along])*sign>unit*step*2)return hit[along];
    }
    for(let i=1;i<samples.length&&obstacles.length<8;i++){
      if(!samples[i].gap)continue;
      const first=i;while(samples[i+1]?.gap)i++;
      if(i===first||i+1>=samples.length)continue;
      const gaps=samples.slice(first,i+1).map(s=>s.gap);
      const low=Math.max(...gaps.map(g=>g.low)),high=Math.min(...gaps.map(g=>g.high));
      if(high-low<unit*step*5||gaps.some(g=>low-g.low>unit*step*2||g.high-high>unit*step*2))continue;
      const front=face(first-1,direction,(low+high)/2);
      const back=face(i+1,-direction,(low+high)/2);
      if(front==null||back==null||(back-front)*direction<spacing*.8)continue;
      obstacles.push({low:round(low),high:round(high),min:round(Math.min(front,back)),max:round(Math.max(front,back))});
    }
    for(const {at,low,high} of samples)if(direction<0||!sections.length||at>sections[0].at+tol)sections.push({at,low,high});
  }
  sections.sort((a,b)=>a.at-b.at);
  if(sections.length<4||sections.some((v,i)=>i&&v.at<=sections[i-1].at))return;
  // Author-observed bookmarks must all remain reachable.
  for(const p of profile.views){
    const at=p[along],x=p[side];
    if(area.minStop&&at<sections[0].at-tol||area.maxStop&&at>sections.at(-1).at+tol)return;
    const i=sections.findIndex(s=>s.at>=at);
    if(i>0){
      const a=sections[i-1],b=sections[i],t=(at-a.at)/(b.at-a.at);
      if(x<a.low+(b.low-a.low)*t-tol||x>a.high+(b.high-a.high)*t+tol)return;
    }
    if(obstacles.some(b=>at>b.min&&at<b.max&&x>b.low&&x<b.high))return;
  }
  if(dense){
    const surface=fitWalkSurface(scene,area,samples,unit,step,profile.views);
    if(surface)area.surface=surface;
  }
  return area;
}
