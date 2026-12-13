// Recover only behaviors confirmed in an isolated, fixed-clock copy of the application.
// The source's ray-plane hit, snapped destination and moving group must agree.
const vec=p=>({x:p.x,y:p.y,z:-p.z});
const planar=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);
const reduceAngle=x=>Math.atan2(Math.sin(x),Math.cos(x));
const delay=ms=>new Promise(r=>setTimeout(r,ms));
export async function probeVisibility({win,el},options,s,buttons,path,keyEvent){
  for(const [o,row] of buttons){
    const title=[o.title,o.ariaLabel].join(' ');
    const key=title.match(/[（(]\s*([a-z])\s*[)）]/i)?.[1];
    if(!key||!/(?:隐藏|界面|hide|interface|toggle ui)/i.test(title))continue;
    const test=win.document.querySelector(path(o));
    if(!test)continue;
    const widgets=[];
    for(const [element,item] of options.liveControls){
      if(!element.isConnected||item.kind==='viewport')continue;
      const copy=win.document.querySelector(path(element));
      if(copy)widgets.push([copy,item.key]);
    }
    const visible=element=>{
      if(!element.getClientRects().length)return false;
      for(let x=element;x&&x!==win.document.body;x=x.parentElement){
        const css=win.getComputedStyle(x);
        if(css.visibility==='hidden'||Number(css.opacity)<.02)return false;
      }
      return true;
    };
    const before=widgets.filter(([e])=>visible(e));
    test.click();await delay(650);
    const gone=before.filter(([e])=>!visible(e));
    keyEvent(win,el,key.toLowerCase(),'Key'+key.toUpperCase());await delay(650);
    if(gone.length>=2&&gone.every(([e])=>visible(e))&&gone.some(([e])=>e===test)){
      s.toggleControl=row.id;s.toggleKey=key.toUpperCase();s.toggleElements=gone.map(([,k])=>k);
      return;
    }
  }
}

export function probePointNavigation({win,app,el},nodes,target,radius,tick){
  const eye=app.camera,rect=el.getBoundingClientRect();
  const roots=nodes.filter(([o])=>o.parent===app.scene&&o.isGroup&&o.children.length);
  const marks=nodes.filter(([o])=>o.parent===app.scene&&o.isMesh&&!o.isInstancedMesh);
  if(!roots.length||!marks.length)return;
  const save=items=>items.map(([o,id])=>({o,id,p:o.position.clone()}));
  const before=save(roots);
  for(let i=0;i<5;i++)tick();
  const stable=before.filter(({o,p})=>p.distanceTo(o.position)<1e-6);
  const click=(x,y)=>{
    const init={clientX:x,clientY:y,pointerType:'mouse',pointerId:7,isPrimary:true,bubbles:true,cancelable:true,button:0};
    for(const type of ['pointerdown','pointerup'])el.dispatchEvent(new win.PointerEvent(type,{...init,buttons:type==='pointerup'?0:1}));
  };
  const project=p=>{
    const v=p.clone().project(eye);
    return [rect.x+rect.width*(1+v.x)/2,rect.y+rect.height*(1-v.y)/2];
  };
  const first=save(marks);
  click(rect.x+.55*rect.width,rect.y+.58*rect.height);
  const jumps=first.filter(({o,p})=>planar(p,o.position)>radius*.005&&Math.abs(p.y-o.position.y)<radius*.02);
  if(!jumps.length||jumps.length>8)return;
  for(let i=0;i<8;i++)tick();
  const movers=stable.filter(({o,p})=>planar(p,o.position)>radius*.0002&&Math.abs(o.position.y-p.y)<1e-5);
  if(movers.length!==1)return;
  const [{o:actor,id,p:origin}]=movers;
  const marker=jumps.find(({o})=>planar(o.position,actor.position)<planar(o.position,origin)&&Math.abs(o.position.y-origin.y)<radius*.01);
  if(!marker)return;
  const point=marker.o.position;
  // Verify a second destination and independently measure speed and camera follow.
  const aim=origin.clone();aim.x+=radius*.095;aim.z-=radius*.07;
  click(...project(aim));
  if(planar(point,aim)>radius*.038||planar(point,actor.position)<radius*.045)return;
  const descendants=new Set();actor.traverse(o=>descendants.add(o));
  const bones=nodes.filter(([o])=>o!==actor&&descendants.has(o)).slice(0,220).map(([o,node])=>({o,node,keys:[]}));
  const speeds=[],turns=[],facings=[];
  let still=0;
  for(let i=0;i<270&&still<5;i++){
    const prev=actor.position.clone(),angle=actor.rotation.y;
    tick(25);
    const pos=actor.position,v=planar(pos,prev)*40;
    if(v<1e-5){still++;continue;}
    still=0;speeds.push(v);
    const a=Math.atan2(pos.x-prev.x,pos.z-prev.z),da=reduceAngle(a-angle);
    if(Math.abs(da)>.01)turns.push(Math.abs(reduceAngle(actor.rotation.y-angle)/da));
    facings.push(reduceAngle(actor.rotation.y-a));
    for(const b of bones)b.keys.push(b.o.quaternion.clone());
  }
  if(speeds.length<12||still<4||planar(actor.position,point)>radius*.004)return;
  const median=a=>a.slice().sort((a,b)=>a-b)[Math.floor(a.length/2)];
  const speed=median(speeds);
  if(speeds.filter(v=>Math.abs(v-speed)<speed*.035).length<speeds.length*.8)return;
  const limbs=[];
  for(const {o,node,keys} of bones){
    if(!keys.some(q=>q.angleTo(o.quaternion)>.07))continue;
    let best=Infinity,period;
    for(let n=7;n<=keys.length*.7;n++){
      const error=keys.slice(n).reduce((v,q,i)=>v+q.angleTo(keys[i]),0)/(keys.length-n);
      if(error<best){best=error;period=n;}
      if(error<.028)break;
    }
    if(best<.06)limbs.push({node,frames:keys.slice(0,period).map(q=>({x:-q.x,y:-q.y,z:q.z,w:q.w}))});
  }
  const focus=()=>eye.getWorldDirection(eye.position.clone()).multiplyScalar(radius).add(eye.position);
  const a=focus();for(let i=0;i<10;i++)tick();const b=focus();
  for(let i=0;i<135;i++)tick();
  const end=focus(),gain=axis=>Math.abs(actor.position[axis]-origin[axis])>radius*.003?
    (end[axis]-target[axis])/(actor.position[axis]-origin[axis]):0;
  const fx=gain('x'),fz=gain('z'),lag=b.distanceTo(end)/a.distanceTo(end);
  if(Math.abs(fx)>2||Math.abs(fz)>2)return;
  const result={node:id,origin:vec(origin),marker:marker.id,speed,follow:{x:fx,y:0,z:fz},
    response:lag>0&&lag<1?-Math.log(lag)/.4:0,heading:median(facings.slice(-6))*180/Math.PI,
    turn:turns.length?-Math.log(Math.max(.001,1-Math.min(1,median(turns))))*40:0,limbs,step:.025};
  // Quantization must be repeatable along both axes. Sample a bounded map
  // through actual pointer events, including holes around scene obstacles.
  const samples=[],start=performance.now();
  for(let i=-15;i<=15;i++){
    const p=origin.clone();p.x+=i*radius*.004;p.z+=i*radius*.0028;
    click(...project(p));samples.push(point.clone());
  }
  const deltas=[];
  for(let i=1;i<samples.length;i++)for(const k of ['x','z']){
    const d=Math.abs(samples[i][k]-samples[i-1][k]);if(d>radius*.0001)deltas.push(d);
  }
  if(deltas.length<4)return;
  const pitch=Math.min(...deltas);
  if(!deltas.every(d=>Math.abs(d/pitch-Math.round(d/pitch))<.001)||pitch<radius/200)return;
  const zero=point.clone();zero.y=origin.y;
  const grid=new Map();
  const scan=(i,k)=>{
    const p=zero.clone();p.x+=i*pitch;p.z+=k*pitch;
    click(...project(p));
    const x=Math.round((point.x-zero.x)/pitch),z=Math.round((point.z-zero.z)/pitch);
    if(Math.abs(z)>80||Math.abs(x)>80)return;
    if(Math.hypot(point.x-zero.x-x*pitch,point.z-zero.z-z*pitch)<pitch*.01)
      grid.set(x+','+z,{x,y:-z});
  };
  for(const i of [-36,0,36])for(const k of [-36,0,36])scan(i,k);
  const boundary=[...grid.values()],range=f=>[Math.min(...boundary.map(f))-2,Math.max(...boundary.map(f))+2];
  const [x0,x1]=range(p=>p.x),[z0,z1]=range(p=>-p.y);
  if((x1-x0)*(z1-z0)>5200)return;
  for(let i=x0;i<=x1;i++)for(let k=z0;k<=z1;k++){
    if(performance.now()-start>7000)return;
    scan(i,k);
  }
  if(grid.size<20)return;
  return {...result,pitch,zero:vec(zero),cells:[...grid.values()]};
}
