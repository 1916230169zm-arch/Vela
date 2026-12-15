// A free camera turns about its own eye. Use only a disposable document,
// real input callbacks and the camera returned by the renderer. No module
// globals, authored variable names or assumptions about movement bindings.
import {probeKeyCodes,eventKey} from './native-probe-keys.mjs';
import {measureWalkArea} from './native-walk-area.mjs';

const angle=a=>Math.atan2(Math.sin(a),Math.cos(a));
const offset=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);
const turn=(a,b)=>Math.hypot(angle(a.yaw-b.yaw),a.pitch-b.pitch);
const speed=v=>Math.hypot(v.x,v.z);
const dot=(a,b)=>a.x*b.x+a.z*b.z;
const median=a=>a.sort((a,b)=>a-b)[Math.floor(a.length/2)];
const scalar=x=>Math.round(x*1e6)/1e6;
const pose=p=>Object.fromEntries(['x','y','z','yaw','pitch'].map(k=>[k,scalar(p[k])]));
const physical=[...Array.from({length:10},(_,i)=>'Digit'+i),
  ...Array.from({length:26},(_,i)=>'Key'+String.fromCharCode(65+i)),
  'ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Enter','Space','Home','End','PageUp','PageDown'];
const modifier=/^(Shift|Control|Alt)(Left|Right)$/;

// Recover small autonomous motion around a stationary viewpoint. For a
// sinusoid with a constant offset, the centred second difference is affine
// in the original signal. Estimate the frequency on the first part only,
// then require a phase-accurate prediction through the held-out tail.
export function idleHarmonic(samples,step,limit){
  const n=samples.length,lag=Math.round(.25/step),end=Math.floor(n*.72);
  if(lag<1||end<8*lag||!samples.every(Number.isFinite))return;
  let sx=0,sy=0,xx=0,xy=0;
  const count=end-2*lag;
  for(let i=lag;i<end-lag;i++){
    const x=samples[i]-samples[0],y=(samples[i+lag]+samples[i-lag])*.5-samples[0];
    sx+=x;sy+=y;xx+=x*x;xy+=x*y;
  }
  const cosine=(xy-sx*sy/count)/(xx-sx*sx/count);
  if(!(cosine>0&&cosine<1))return;
  const rate=Math.acos(cosine)/(lag*step);
  if(!(rate*n*step>4*Math.PI))return;
  const base=samples[0]+(sy-cosine*sx)/count/(1-cosine);
  const a=samples[0]-base,b=(samples[lag]-base-a*cosine)/Math.sqrt(1-cosine*cosine);
  const amplitude=Math.hypot(a,b);
  if(!(amplitude>1e-5&&amplitude<=limit))return;
  if(samples.some((x,i)=>Math.abs(x-base-a*Math.cos(i*step*rate)-b*Math.sin(i*step*rate))>amplitude*.005+1e-7))return;
  return {base,rate,a,b};
}
function measureIdle(profile,frame,key,step,marks){
  const anchor=profile.views.find(v=>v.code===marks.reset);
  if(!anchor||anchor.duration||!marks.home)return;
  key(anchor.code,true);try{frame(1);}finally{key(anchor.code,false);}
  frame(12);
  const samples=Array.from({length:Math.ceil(10/step)},()=>frame(1));
  if(samples.some(p=>offset(p,marks.home)>.001||turn(p,marks.home)>.015))return;
  const idle={home:anchor.code};
  for(const axis of ['y','pitch','roll']){
    const fit=idleHarmonic(samples.map(v=>v[axis]),step,axis==='y'?.015:.007);
    if(!fit||axis==='roll'&&Math.abs(fit.base)>.00001)continue;
    const {a,b,rate,base}=fit,phase=rate*samples[0].time;
    const cos=a*Math.cos(phase)-b*Math.sin(phase),sin=b*Math.cos(phase)+a*Math.sin(phase);
    const at=t=>cos*Math.cos(t*rate)+sin*Math.sin(t*rate);
    // Compare to measurements made before any keyboard or pointer probe.
    if([marks.home,marks.still].some(p=>Math.abs(p[axis]-base-at(p.time))>Math.hypot(a,b)*.08+2e-6))continue;
    if(axis!=='roll'){
      for(const v of profile.views)if(!v.duration)v[axis]=scalar(v[axis]-at(marks.times.get(v)));
    }
    idle[axis]={cos,sin,rate};
  }
  if(idle.y||idle.pitch||idle.roll)profile.idle=idle;
}

// Infer the one-pole time constant from the residual displacement after
// key-up. This also works with zero latency. The fit includes the discrete
// frame integration used in the source rather than treating lag as a delay.
export function inferResponse(lag,seconds,step){
  if(!(lag>.001&&seconds>0&&step>0))return 0;
  let lo=0,hi=seconds;
  for(let i=0;i<24;i++){
    const tau=(lo+hi)/2;
    const expected=step*(1-Math.exp(-seconds/tau))/Math.expm1(step/tau);
    if(expected<lag)lo=tau;else hi=tau;
  }
  return (lo+hi)/2;
}

function velocity(a,b,seconds){
  const c=Math.cos(a.yaw),s=Math.sin(a.yaw),dx=(b.x-a.x)/seconds,dz=(b.z-a.z)/seconds;
  return {x:dx*c-dz*s,z:dx*s+dz*c,yaw:angle(b.yaw-a.yaw)/seconds,pitch:(b.pitch-a.pitch)/seconds};
}
function clean(v){
  const move=speed(v),rotate=Math.hypot(v.yaw,v.pitch);
  for(const k of ['x','z'])v[k]=Math.abs(v[k])<Math.max(.014,.012*move)?0:scalar(v[k]);
  for(const k of ['yaw','pitch'])v[k]=Math.abs(v[k])<Math.max(.018,.012*rotate)?0:scalar(v[k]);
  return v;
}

export function measureFreeCamera(ops){
  const {frame,key,drag,step,codes}=ops;
  const home=frame(4),still=frame(10);
  if(ops.marks)Object.assign(ops.marks,{home,still});
  if(offset(home,still)>.02||Math.abs(home.y-still.y)>.025||turn(home,still)>.012)return;
  const buttons=[];
  const horizontal=68,vertical=47;
  let lookX=0,lookY=0;
  for(const button of [0,1,2]){
    const before=frame(1),x=drag(button,horizontal,0),y=drag(button,0,vertical);
    const back=drag(button,-horizontal,-vertical);
    if([x,y,back].some(v=>offset(v,before)>.02||Math.abs(v.y-before.y)>.025)||
       Math.abs(x.pitch-before.pitch)>.012||Math.abs(angle(y.yaw-x.yaw))>.012||turn(back,before)>.016)continue;
    const a=angle(x.yaw-before.yaw)/horizontal,b=(y.pitch-x.pitch)/vertical;
    if(Math.abs(a)*horizontal<.03||Math.abs(b)*vertical<.025)continue;
    if(!buttons.length){lookX=a;lookY=b;}
    if(Math.abs(a/lookX-1)<.06&&Math.abs(b/lookY-1)<.06)buttons.push(button);
  }
  if(!buttons.length)return;
  const look=(x,y)=>drag(buttons[0],x/lookX,y/lookY);
  const pitchEdge=sign=>{
    const before=frame(1),a=look(0,sign*2.9),b=look(0,sign*.25);
    look(0,before.pitch-b.pitch);
    return Math.abs(a.pitch-b.pitch)<.006&&Math.abs(angle(before.yaw-b.yaw))<.01?b.pitch:null;
  };
  const low=pitchEdge(-1),high=pitchEdge(1);
  const keys=[...new Set(codes.filter(k=>!modifier.test(k)))];
  const modifiers=[...new Set(codes.filter(k=>modifier.test(k)))];
  function pulse(code){
    key(code,true);let first;
    try{first=frame(1);}finally{key(code,false);}
    return {first,end:frame(7)};
  }
  // Two independent starts must converge to the same absolute view. Disturb
  // yaw before both trials so reset-to-home is observable even from home.
  const views=[];
  for(const code of keys){
    const before=look(.18,0),a=pulse(code);
    if(turn(a.end,before)<.08&&offset(a.end,before)<.12){look(-.18,0);continue;}
    const other=look(-.24,0),b=pulse(code);
    if(turn(other,b.end)<.08||offset(a.end,b.end)>.018||turn(a.end,b.end)>.012||
      Math.abs(a.end.y-b.end.y)>.025)continue;
    const settled=frame(10);
    if(offset(settled,b.end)>.015||turn(settled,b.end)>.012)continue;
    const instant=offset(b.first,b.end)<.01&&turn(b.first,b.end)<.01;
    views.push({code,...pose(settled),duration:instant?0:8*step});
    ops.marks?.times.set(views.at(-1),settled.time);
  }
  if(!views.length)return;
  const distance=v=>offset(v,home)+turn(v,home)+Math.abs(v.y-home.y);
  const anchor=views.reduce((a,b)=>distance(a)<=distance(b)?a:b);
  if(distance(anchor)>.12)return;
  if(ops.marks)ops.marks.reset=anchor.code;
  const reset=()=>pulse(anchor.code).end;
  const held=20,seconds=held*step;
  function sample(chord,yaw=0){
    reset();if(yaw)look(yaw,0);
    const start=frame(1);
    for(const k of chord)key(k,true);
    let release;
    try{release=frame(held);}finally{for(const k of chord.slice().reverse())key(k,false);}
    const coast=frame(20),end=frame(16);
    const v=clean(velocity(start,end,seconds));
    const lag=speed(v)>0?dot(velocity(start,release,1),v)/dot(v,v):0;
    return {v,release,end,tail:offset(coast,end),tau:inferResponse(seconds-lag,seconds,step)};
  }
  const active=[],responses=[],automatic=[];
  for(const code of keys){
    if(views.some(v=>v.code===code))continue;
    const s=sample([code]),v=s.v;
    if(s.tail>.035){automatic.push(code);continue;}
    if(!speed(v)&&!v.yaw&&!v.pitch)continue;
    const check=sample([code],.26);
    if(check.tail>.035||Math.hypot(check.v.x-v.x,check.v.z-v.z)>Math.max(.024,.08*speed(v))||
       Math.hypot(check.v.yaw-v.yaw,check.v.pitch-v.pitch)>.04)continue;
    if(speed(v))responses.push(s.tau);
    active.push({code,...v});
  }
  const moves=active.filter(k=>speed(k)>.04);
  const opposite=moves.find(k=>moves.some(o=>Math.abs(dot(k,o)/(speed(k)*speed(o))+1)<.02));
  if(!opposite)return;
  const transverse=moves.find(k=>Math.abs(dot(opposite,k))<.1*speed(k)*speed(opposite));
  let normalize=false;
  if(transverse){
    const actual=sample([opposite.code,transverse.code]).v;
    normalize=Math.abs(speed(actual)/Math.max(speed(transverse),speed(opposite))-1)<.08;
  }
  const gains=[];
  for(const code of modifiers){
    // A nearby wall may shorten one trial. Prefer a gain corroborated by
    // independent directions, never infer a speed modifier from a single key.
    const ratios=[];
    for(const direction of moves.slice(0,8)){
      const boosted=sample([code,direction.code]).v;
      const ratio=dot(boosted,direction)/dot(direction,direction);
      if(!(ratio>.05&&ratio<20&&Math.abs(ratio-1)>.06))continue;
      if(Math.hypot(boosted.x-ratio*direction.x,boosted.z-ratio*direction.z)<.03*speed(boosted))ratios.push(ratio);
    }
    const consistent=ratios.map(v=>ratios.filter(r=>Math.abs(r/v-1)<.025)).sort((a,b)=>b.length-a.length)[0];
    if(consistent?.length>=2&&consistent.length>moves.slice(0,8).length/2)
      gains.push({code,gain:scalar(median(consistent))});
  }
  const profile={step,buttons,lookX,lookY,views,keys:active,modifiers:gains,normalize,
    response:scalar(median(responses))};
  if(low!=null&&high!=null&&high-low>.1){profile.minPitch=low;profile.maxPitch=high;}
  // A sustained response after key-up must be reversible by the same key.
  // Export only completed, bounded routes; never loop a truncated recording.
  for(const code of automatic.slice(0,4)){
    reset();pulse(code);const a=frame(12),b=frame(14);
    pulse(code);const stopped=frame(22),after=frame(14);
    if(offset(a,b)<.06||offset(stopped,after)>.025)continue;
    const frames=[pose(reset())];let quiet=0,complete=false;
    key(code,true);try{frames.push(pose(frame(1)));}finally{key(code,false);}
    for(let i=0;i<Math.ceil(50/step);i++){
      const v=pose(frame(1)),last=frames.at(-1);
      frames.push(v);
      quiet=offset(v,last)<.001&&turn(v,last)<.001?quiet+1:0;
      if(quiet*step>.65){complete=true;break;}
    }
    if(complete&&frames.length*step>1.4&&offset(frames[0],frames.at(-1))>.25){
      profile.route={code,frames};break;
    }
  }
  reset();
  return profile;
}

// A number near an FPS unit is only a candidate. Prove that changing the
// clock changes this number and nothing else, then return to the old rate.
export function telemetryTemplate(samples){
  const [a,b,back]=samples;
  if(!a||!b||!back||a.text!==back.text||a.text===b.text||a.step===b.step||
    !/\bfps\b/i.test(a.text)||/\{(?:fps|width|height)\}/.test(a.text))return;
  const pattern=/\d+(?:\.\d+)?/g;
  const numbers=samples.map(s=>[...s.text.matchAll(pattern)]);
  if(samples.some(s=>s.text.replace(pattern,'#')!==a.text.replace(pattern,'#')))return;
  const changed=numbers[0].map((m,i)=>m[0]!==numbers[1][i]?.[0]?i:-1).filter(i=>i>=0);
  if(changed.length!==1)return;
  const i=changed[0],m=numbers[0][i],end=m.index+m[0].length;
  if(!/^\s*fps\b/i.test(a.text.slice(end))&&!/\bfps\s*[:=]?\s*$/i.test(a.text.slice(0,m.index)))return;
  if(samples.some((s,k)=>!(Math.abs(+numbers[k][i]?.[0]*s.step-1)<.035)))return;
  const tokens=new Map([[i,'{fps}']]);
  for(let j=1;j<numbers[0].length;j++){
    const [w,h]=numbers[0].slice(j-1,j+1);
    if(j===i||j-1===i||!/^\s*[x×]\s*$/i.test(a.text.slice(w.index+w[0].length,h.index)))continue;
    if(samples.every(s=>s.width===+w[0]&&s.height===+h[0])){
      tokens.set(j-1,'{width}');tokens.set(j,'{height}');break;
    }
  }
  let index=0;
  return {template:a.text.replace(pattern,n=>tokens.get(index++)??n),decimals:Math.min(4,m[0].split('.')[1]?.length||0)};
}

export function measureDisplay({win,controls,codes,key,frame,canvas,step,initial,fullscreenElement=()=>null}){
  const candidates=[];
  for(const [el,row] of controls||[]){
    if(!el.id||!row.fixed||!['label','panel'].includes(row.kind)||el.children.length||
       row.visible&&row.opacity>.02||row.rules?.length)continue;
    const copy=win.document.getElementById(el.id);
    if(copy&&copy.localName===el.localName)candidates.push({copy,target:row.key});
  }
  const read=el=>{
    for(const a of el.getAnimations())if(win.CSSTransition&&a instanceof win.CSSTransition)a.finish();
    const style=win.getComputedStyle(el),box=el.getBoundingClientRect();
    if(!(box.width>0&&box.height>0)||style.visibility!=='visible'||+style.opacity<.02)return;
    const text=el.textContent?.trim();
    if(!text||text.length>1000)return;
    return {text,opacity:+style.opacity,x:box.left/win.innerWidth,y:box.top/win.innerHeight,
      w:box.width/win.innerWidth,h:box.height/win.innerHeight};
  };
  const overlays=[],scales=[],fullscreen=[];
  const state=()=>{
    const box=canvas.getBoundingClientRect();
    return {w:canvas.width,h:canvas.height,cw:box.width,ch:box.height,full:fullscreenElement()};
  };
  const same=(a,b)=>a.w===b.w&&a.h===b.h&&a.full===b.full&&a.cw===b.cw&&a.ch===b.ch;
  const tap=code=>{key(code,true);key(code,false);frame(2);return state();};
  for(const code of codes){
    const hidden=candidates.filter(c=>!read(c.copy));
    const before=state(),first=tap(code);
    const shown=hidden.map(c=>({...c,visible:read(c.copy)})).filter(c=>c.visible);
    if(!shown.length&&same(before,first))continue;
    const restored=tap(code);
    if(!same(before,restored))continue;
    const closed=shown.filter(c=>!read(c.copy));
    const second=tap(code);frame(48);
    const stable=state();
    const found=[];
    for(const c of closed){
      const repeat=read(c.copy);
      if(!repeat)continue;
      const item={code,target:c.target,...repeat};
      if(/\bfps\b/i.test(repeat.text)){
        const samples=[step,step*.625,step].map(dt=>{
          frame(Math.ceil(2.5/dt),dt);
          return {text:read(c.copy)?.text,step:dt,width:canvas.width,height:canvas.height};
        });
        if(samples.every(s=>s.text))Object.assign(item,telemetryTemplate(samples));
      }
      if(item.template||repeat.text===c.visible.text)found.push(item);
    }
    const back=tap(code);
    if(!same(before,back)||!same(first,second)||!same(first,stable))continue;
    overlays.push(...found);
    if(!before.full&&[canvas,win.document.documentElement,win.document.body].includes(first.full)&&first.full)
      fullscreen.push({code});
    // Do not reinterpret a layout change, an aspect crop or a cycle of more
    // than two states as an adjustable drawing-buffer pixel density.
    if(before.full||first.full||before.w!==initial.w||before.h!==initial.h||
      first.cw!==before.cw||first.ch!==before.ch||!(first.w>0&&first.h>0&&before.w>0&&before.h>0))continue;
    const factor=(first.w*before.w+first.h*before.h)/(before.w**2+before.h**2);
    if(factor>=.1&&factor<=2&&Math.abs(factor-1)>.005&&
      Math.abs(first.w-factor*before.w)<.75&&Math.abs(first.h-factor*before.h)<.75)
      scales.push({code,factor:scalar(factor)});
  }
  return {overlays,scales,fullscreen};
}

export async function probeFreeCamera({app,win},node,source,controls){
  const eye=app.camera,canvas=app.renderer.domElement;
  if(!eye.isPerspectiveCamera||eye.parent&&!eye.parent.isScene||Math.abs(eye.up.y-1)>.0001||
     eye.position.distanceTo(source.position)>.15||eye.quaternion.angleTo(source.quaternion)>.12)return;
  const rect=canvas.getBoundingClientRect();
  if(!(rect.width>0&&rect.height>0))return;
  const candidates=await probeKeyCodes(win);
  const codes=[...new Set([...physical,...candidates,'ShiftLeft','ShiftRight','ControlLeft','ControlRight','AltLeft','AltRight'])];
  const step=.025,d=eye.position.clone();
  let time=win.performance.now();
  const firstTime=time,marks={times:new Map()};
  for(const row of win.__threeUnityScenes||[])if(row.renderer)row.renderer.render=()=>{};
  canvas.setPointerCapture=canvas.releasePointerCapture=()=>{};
  // A synthetic event in this isolated frame must not grab the desktop.
  const initial={w:canvas.width,h:canvas.height};
  for(const el of [canvas,win.document.documentElement,win.document.body])el.requestPointerLock=()=>Promise.resolve();
  let full=null;
  // Only this disposable realm sees the simulated fullscreen API. A toggle
  // must request the canvas/page and subsequently exit it twice.
  win.Element.prototype.requestFullscreen=function(){full=this;return Promise.resolve();};
  win.document.exitFullscreen=()=>{full=null;return Promise.resolve();};
  Object.defineProperty(win.document,'fullscreenElement',{configurable:true,get:()=>full});
  const frame=(count,interval=step)=>{
    for(let i=0;i<count;i++)if(!win.__threeUnityStep(time+=interval*1000))throw Error('固定时钟中断');
    eye.updateMatrixWorld(true);eye.getWorldDirection(d);
    const p=eye.position;
    return {x:p.x,y:p.y,z:-p.z,yaw:Math.atan2(d.x,-d.z),pitch:-Math.asin(Math.max(-1,Math.min(1,d.y))),
      roll:eye.rotation?.order==='YXZ'?eye.rotation.z:undefined,time:(time-firstTime)/1000};
  };
  const modifiers=new Set();
  const key=(code,down)=>{
    if(down)modifiers.add(code);else modifiers.delete(code);
    const held=name=>modifiers.has(name+'Left')||modifiers.has(name+'Right');
    canvas.dispatchEvent(new win.KeyboardEvent(down?'keydown':'keyup',{code,key:eventKey(code),
      shiftKey:held('Shift'),ctrlKey:held('Control'),altKey:held('Alt'),cancelable:true,bubbles:true}));
  };
  const drag=(button,dx,dy)=>{
    const event=(type,t)=>canvas.dispatchEvent(new win.PointerEvent(type,{
      clientX:rect.x+rect.width/2+t*dx,clientY:rect.y+rect.height/2+t*dy,pointerId:11,pointerType:'mouse',
      isPrimary:true,bubbles:true,cancelable:true,button:type==='pointermove'?-1:button,
      buttons:type==='pointerup'?0:[1,4,2][button]}));
    event('pointerdown',0);
    try{event('pointermove',1);}finally{event('pointerup',1);}
    return frame(1);
  };
  const profile=measureFreeCamera({key,drag,frame,codes,step,marks});
  if(profile){
    const bound=new Set([...profile.views,...profile.keys,...profile.modifiers,profile.route].filter(Boolean).map(k=>k.code));
    full=null;
    try{Object.assign(profile,measureDisplay({win,controls,codes:codes.filter(k=>!bound.has(k)),key,frame,
      canvas,step,initial,fullscreenElement:()=>full}));}
    catch{profile.overlays=[];}
    // Run last: a slow or non-replayable environment may exhaust its budget.
    // Nothing from the speculative walk is used unless the survey succeeds.
    try{
      const home=profile.views.find(v=>Math.hypot(v.x-source.position.x,v.z+source.position.z)<.025);
      const area=measureWalkArea({key,drag,frame,step,scene:app.scene},profile,home);
      if(area)profile.walkArea=area;
    }catch{ /* retain the independently verified controls */ }
    try{measureIdle(profile,frame,key,step,marks);}catch{ /* keep measured poses when the frame budget is exhausted */ }
    return {...profile,node};
  }
}
