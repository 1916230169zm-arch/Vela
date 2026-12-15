// Observe only real responses of an isolated copy to camera controls. Never
// dispatch input into the document whose authored assets are being exported.
import {openControlProbe,closeControlProbe,domPath,preserveProbeStorage} from './native-control-effects.mjs';
import {probeKeyCodes,eventKey} from './native-probe-keys.mjs';
const axis=p=>({x:p.x,y:p.y,z:-p.z});
export async function measureOrbitExtras(scene,camera,canvas,settings){
  if(!canvas?.isConnected||!camera.isPerspectiveCamera||settings.autoRotate||!settings.active)return;
  const restore=preserveProbeStorage();
  let probe;
  try{
    probe=await openControlProbe(scene,domPath(canvas),null,[],85,true);
    const {win,app,el}=probe,eye=app.camera,c=win.__threeUnityProbeOrbits?.get(eye);
    if(!c?.target||!c.enabled||el!==app.renderer.domElement||!eye.isPerspectiveCamera)return;
    for(const row of win.__threeUnityScenes)if(row.renderer)row.renderer.render=()=>{};
    let now=0;
    const tick=()=>{win.__threeUnityStep(now+=16);eye.updateMatrixWorld(true);};
    const read=()=>({center:c.target.clone(),pos:eye.position.clone(),radius:eye.position.distanceTo(c.target),
      dir:eye.position.clone().sub(c.target).normalize(),zoom:eye.zoom});
    tick();const home=read();tick();
    const eps=home.radius*1e-5;
    const matches=(a,b)=>a.pos.distanceTo(b.pos)<eps&&a.center.distanceTo(b.center)<eps&&Math.abs(a.zoom-b.zoom)<1e-5;
    if(!(eps>1e-10)||!matches(read(),home)||home.pos.distanceTo(camera.position)>eps)return;
    settings.homePosition=axis(home.pos);settings.homeTarget=axis(home.center);settings.restoreCenter=true;
    const restorePose=()=>{c.target.copy(home.center);eye.position.copy(home.pos);eye.zoom=home.zoom;eye.updateProjectionMatrix();c.update();};
    const keys=(key,code)=>{for(const type of ['keydown','keyup'])el.dispatchEvent(new win.KeyboardEvent(type,
      {bubbles:true,cancelable:true,key,code,shiftKey:key==='+'}));};
    const shifted=()=>{
      restorePose();
      const right=home.dir.clone().cross(eye.up).normalize().multiplyScalar(home.radius*.012);
      c.target.add(right);eye.position.add(right).addScaledVector(home.dir,-home.radius*.08);c.update();
      return !matches(read(),home);
    };
    const reset=fn=>{
      if(!shifted())return false;
      fn();const result=matches(read(),home);restorePose();return result;
    };
    settings.homeKey=reset(()=>keys('Home','Home'));
    settings.zeroKey=reset(()=>keys('0','Digit0'));
    const possible=await probeKeyCodes(win);
    const candidates=possible.filter(code=>/^Key[A-Z]$/.test(code));
    for(const code of candidates.length?candidates:[...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map(k=>'Key'+k)){
      const trial=()=>keys(eventKey(code),code);
      if(reset(trial)&&reset(trial)){settings.resetKey=code;break;}
    }
    for(const [key,code,name] of [['=','Equal','equalZoom'],['+','Equal','plusZoom'],['-','Minus','minusZoom']]){
      restorePose();keys(key,code);const p=read(),factor=p.radius/home.radius;
      if(p.center.distanceTo(home.center)<eps&&p.dir.distanceTo(home.dir)<1e-5&&factor>.1&&factor<10&&
         Math.abs(factor-1)>1e-4&&Math.abs(p.zoom-home.zoom)<1e-6)settings[name]=factor;
    }
    const rect=el.getBoundingClientRect(),at={bubbles:true,cancelable:true,button:0,clientX:rect.x+rect.width*.5,clientY:rect.y+rect.height*.5};
    settings.doubleClick=reset(()=>el.dispatchEvent(new win.MouseEvent('dblclick',{...at,detail:2})));
    el.setPointerCapture=el.releasePointerCapture=()=>{};
    let clock=0;
    const testTaps=(duration=55,interval=180,motion=0,taps=2)=>reset(()=>{
      clock+=2000;
      for(let i=0;i<taps;i++){
        const end=clock+i*interval;
        for(const type of ['pointerdown','pointerup']){
          const down=type==='pointerdown';
          const e=new win.PointerEvent(type,{...at,pointerType:'touch',pointerId:21+i,isPrimary:true,buttons:down?1:0,
            clientX:at.clientX+(down?0:motion)});
          Object.defineProperty(e,'timeStamp',{value:end-(i===0?duration:24)*(down?1:0)});
          el.dispatchEvent(e);
        }
      }
    });
    // A single tap that already restores the view is not a double-tap binding.
    settings.doubleTap=!testTaps(55,180,0,1)&&testTaps();
    if(settings.doubleTap){
      // Estimate the first duration, separation or travel rejected by the
      // application. Repeating the base gesture catches time-of-day handlers
      // that cannot be characterised by synthetic pointer timestamps.
      const limit=(start,end,test)=>{
        if(!test(start)||test(end))return 0;
        while(start+1<end){
          const mid=(start+end)>>1;
          if(test(mid))start=mid;else end=mid;
        }
        return test(start)&&!test(end)?end:0;
      };
      settings.tapMilliseconds=limit(55,900,n=>testTaps(n));
      settings.tapInterval=limit(180,1400,n=>testTaps(55,n));
      settings.tapMotion=limit(0,128,n=>testTaps(55,180,n));
    }
    restorePose();
    if(!settings.enableRotate||Math.abs(eye.up.y-1)>1e-5||c.autoRotate)return;
    const direction=(theta,phi)=>home.dir.clone().setFromSphericalCoords(1,phi,theta);
    const poseTo=dir=>{
      const distance=eye.position.distanceTo(c.target);
      eye.position.copy(c.target).addScaledVector(dir,distance);
      c.update();tick();return read();
    };
    const theta=Math.atan2(home.dir.x,home.dir.z),phi=Math.acos(home.dir.y);
    const check=direction(theta+.34,Math.min(c.maxPolarAngle-.002,phi+.19));
    const view=poseTo(check);
    if(view.dir.distanceTo(check)>.0001||Math.abs(view.radius/home.radius-1)<.002&&view.center.distanceTo(home.center)<eps)return;
    // A responsive frame must depend on the direction alone, preserve
    // manual pan offsets and be reversible in a single scene update.
    tick();
    if(!matches(view,read())||!matches(poseTo(home.dir),home))return;
    const shift=home.dir.clone().cross(eye.up).normalize().multiplyScalar(home.radius*.003);
    c.target.add(shift);eye.position.add(shift);
    const moved=poseTo(check);
    if(moved.center.clone().sub(shift).distanceTo(view.center)>eps||!matches(poseTo(home.dir),{...home,
        center:home.center.clone().add(shift),pos:home.pos.clone().add(shift)}))return;
    restorePose();
    const response=[];
    for(let k=1;k<=20;k++){
      const ratio=k/20;
      if(home.radius*ratio<c.minDistance){response.push(0);continue;}
      eye.position.copy(home.center).addScaledVector(home.dir,home.radius*ratio);
      const sample=poseTo(check);
      const base=view.center.clone().sub(home.center);
      const weight=base.lengthSq()>eps*eps?sample.center.clone().sub(home.center).dot(base)/base.lengthSq():
        (sample.radius/ratio-home.radius)/(view.radius-home.radius);
      if(!(weight>=-.01&&weight<=1.01))return;
      response.push(Math.max(0,Math.min(1,weight)));
      poseTo(home.dir);restorePose();
    }
    const min=Math.max(.001,c.minPolarAngle),max=Math.min(Math.PI-.001,c.maxPolarAngle);
    if(!(max>min)||settings.limitAzimuth)return;
    const cols=96,rows=Math.min(50,Math.max(4,Math.ceil((max-min)*cols/Math.PI/2))),grid=[];
    const start=performance.now();
    for(let j=0;j<=rows;j++){
      if(performance.now()-start>3800)return;
      for(let i=0;i<cols;i++){
        const dir=direction(theta+2*Math.PI*i/cols,min+(max-min)*j/rows),p=poseTo(dir);
        if(p.dir.distanceTo(dir)>.0005||!(p.radius>0&&Number.isFinite(p.radius)))return;
        grid.push({x:p.center.x,y:p.center.y,z:-p.center.z,w:p.radius});
      }
    }
    if(!matches(poseTo(home.dir),home))return;
    settings.framing={cols,rows,min,max,theta,grid,response};
  }finally{if(probe)closeControlProbe(probe.frame);restore();}
}
