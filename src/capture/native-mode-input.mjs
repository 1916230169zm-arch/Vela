// Probe motion only in the isolated page, after a native orbit-mode change.
import {probeKeyCodes,eventKey} from './native-probe-keys.mjs';
// A key is exported only for a sustained, equal translation of eye and target.
export function orbitState(orbit){
  if(!orbit)return;
  const num=(n,d)=>Number.isFinite(n)?n:d;
  return {pan:orbit.enablePan!==false,rotate:orbit.enableRotate!==false,zoom:orbit.enableZoom!==false,
    near:num(orbit.minDistance,0),far:num(orbit.maxDistance,1e20),
    min:num(orbit.minPolarAngle,0)*180/Math.PI,max:num(orbit.maxPolarAngle,Math.PI)*180/Math.PI};
}
export async function probeModeInput(win,app){
  const cam=app.camera,o=win.__threeUnityProbeOrbits?.get(cam);
  if(!o?.enabled||o.autoRotate||o._domElementKeyEvents||!cam.isPerspectiveCamera)return [];
  const canvas=app.renderer.domElement,keys=[];
  const frame=()=>new Promise(ok=>{
    const id=setTimeout(()=>ok(win.performance.now()),150);
    win.requestAnimationFrame(t=>{clearTimeout(id);ok(t);});
  });
  const send=(type,key,code)=>canvas.dispatchEvent(new win.KeyboardEvent(type,{key,code,cancelable:true,bubbles:true}));
  const eye=cam.position.clone(),target=o.target.clone();
  const up=cam.up.clone().normalize(),front=target.clone().sub(eye).projectOnPlane(up).normalize();
  if(front.lengthSq()<.99||up.y<.999)return [];
  const right=front.clone().cross(up);
  const restore=()=>{cam.position.copy(eye);o.target.copy(target);o.update();};
  await frame();await frame();
  if(cam.position.distanceTo(eye)>1e-4||o.target.distanceTo(target)>1e-4)return [];
  const candidates=await probeKeyCodes(win);
  const letters=candidates.filter(code=>/^(Key[A-Z]|Arrow\w+)$/.test(code));
  const physical=letters.length?letters:[...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map(v=>'Key'+v)
    .concat(['ArrowUp','ArrowLeft','ArrowDown','ArrowRight']);
  for(const code of physical){
    const key=eventKey(code);
    let elapsed=0;
    try{
      restore();await frame();
      send('keydown',key,code);
      let first=await frame(),prev=first;
      const p=cam.position.clone(),t=o.target.clone(),previous=p.clone(),samples=[];
      for(let i=0;i<18&&elapsed<.18;i++){
        const now=await frame(),dt=Math.max(0,Math.min(.06,(now-prev)/1000));
        elapsed+=dt;prev=now;
        if(dt>.005)samples.push(previous.distanceTo(cam.position)/dt);
        previous.copy(cam.position);
      }
      const delta=cam.position.clone().sub(p),move=o.target.clone().sub(t);
      if(elapsed<.065||delta.length()<.001||delta.distanceTo(move)>delta.length()*.03||Math.abs(delta.y)>delta.length()*.03)continue;
      const active=samples.filter(x=>x>.001).sort((x,y)=>x-y);
      if(active.length<2)continue;
      // At a boundary the last step is shortened or zero. Use the median of
      // moving frames and reject one-shot shortcuts and easing tails.
      const speed=active[Math.floor(active.length/2)];
      if(active.filter(x=>Math.abs(x-speed)<.18*speed).length<Math.ceil(active.length*.5))continue;
      const direction=delta.normalize(),x=right.dot(direction),z=front.dot(direction);
      keys.push({key:code,x,z,speed});
    }finally{send('keyup',key,code);restore();}
  }
  return keys;
}
