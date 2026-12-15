import {openControlProbe,closeControlProbe,domPath,preserveProbeStorage,matchNodes} from './native-control-effects.mjs';
import {probeKeyCodes,eventKey} from './native-probe-keys.mjs';

const wait=ms=>new Promise(r=>setTimeout(r,ms));
const az=d=>Math.atan2(-d.x,-d.z), elevation=d=>Math.asin(Math.max(-1,Math.min(1,-d.y)));
const turn=(a,b)=>Math.atan2(Math.sin(az(b.d)-az(a.d)),Math.cos(az(b.d)-az(a.d)));
const axis=p=>({x:p.x,y:p.y,z:-p.z});
const keyEvent=(win,canvas,key,code=key)=>{
  for(const type of ['keydown','keyup'])canvas.dispatchEvent(new win.KeyboardEvent(type,{key,code,bubbles:true,cancelable:true}));
};

const degrees=180/Math.PI;
const polar=v=>Math.acos(Math.max(-1,Math.min(1,-v.d.y)))*degrees;
const xyz=v=>[v.x,v.y,v.z];
const difference=(a,b)=>a.map((x,i)=>x-b[i]);
const norm=v=>Math.hypot(...v);
const dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0);
const vector=v=>({x:v[0],y:v[1],z:-v[2]});

// Additional measurements only run on an isolated camera whose pointer handlers
// respond synchronously and for which a repeatable reset has been demonstrated.
// Keep each inference independent. An unbounded or animated property does not
// invalidate a verified button mapping or another axis's limits.
export function measureOrthographicProfile(settings,ops){
  const {reset,drag,wheel,height,radius}=ops,home=reset();
  if(!home||!(home.half>0&&height>0&&radius>0))return {};
  const eps=radius*1e-4,near=(a,b)=>Math.abs(a-b)<1e-4;
  const center=v=>xyz(v.p).map((p,i)=>p+radius*xyz(v.d)[i]);
  const base=center(home);
  const sameAngle=v=>norm(difference(xyz(v.d),xyz(home.d)))<.0002;
  const sameCenter=v=>norm(difference(center(v),base))<eps;
  const restored=v=>sameAngle(v)&&sameCenter(v)&&near(v.half/home.half,1);
  const dx=29,dy=17;
  const test=drag(0,dx,0);
  if(!sameCenter(test)||Math.abs(turn(home,test)-dx*settings.customAngles.x)>.002||!restored(reset()))return {};
  const result={};
  const angularStep=settings.customAngles.y*degrees;
  const tilt=pixels=>drag(0,0,pixels);
  const fixed=v=>sameCenter(v)&&Math.abs(turn(home,v))<.002&&v.half>0&&Number.isFinite(v.half);
  if(Math.abs(angularStep)>.0001){
    // Confirm saturation from two distances, then inspect the entire interval
    // in both directions to distinguish auto-framing from temporary easing.
    const edge=sign=>{
      reset();const one=tilt(sign*195/angularStep),two=tilt(sign*36/angularStep);
      return fixed(one)&&fixed(two)&&near(polar(one),polar(two))?polar(two):null;
    };
    const min=edge(-1),max=edge(1),initial=polar(home);
    if(min!=null&&max!=null&&min<=initial+.001&&max>=initial-.001&&max-min>.2){
      result.minPolarAngle=min;result.maxPolarAngle=max;
      const count=Math.min(160,Math.max(12,Math.ceil((max-min)/.75)));
      const curve=[];let stable=true;
      // Some pointer handlers round client coordinates to whole CSS pixels.
      // Sample integer displacements and retain the actual measured angles.
      reset();let current=tilt(-195/angularStep);
      const positions=[0];
      for(let i=1;i<count;i++){
        const next=Math.round((max-min)*i/count/angularStep);
        if(positions.at(-1)!==next&&min+next*angularStep<max-.0001)positions.push(next);
      }
      for(let i=0;i<positions.length;i++){
        if(i)current=tilt(positions[i]-positions[i-1]);
        const angle=polar(current);
        if(!fixed(current)||Math.abs(angle-min-positions[i]*angularStep)>.01){stable=false;break;}
        curve.push({x:angle,y:current.half/home.half});
      }
      for(let i=positions.length-2;stable&&i>=0;i--){
        current=tilt(positions[i]-positions[i+1]);
        if(!fixed(current)||Math.abs(curve[i].x-polar(current))>.01||
          Math.abs(curve[i].y-current.half/home.half)>.001)stable=false;
      }
      if(stable){
        current=tilt(195/angularStep);
        if(!fixed(current)||!near(polar(current),max))stable=false;
        else curve.push({x:max,y:current.half/home.half});
      }
      if(stable&&curve.some(k=>Math.abs(k.y-1)>.001)){
        if(!curve.some(k=>near(k.x,initial)))curve.push({x:initial,y:1});
        result.orthoFraming=curve.sort((a,b)=>a.x-b.x);
      }
    }
  }
  if(settings.enableZoom&&Math.abs(settings.wheelExponent)>1e-6){
    const limit=sign=>{
      reset();const delta=sign*Math.log(1024)/settings.wheelExponent;
      const one=wheel(delta),two=wheel(delta*.25);
      return sameAngle(one)&&sameCenter(one)&&sameAngle(two)&&sameCenter(two)&&one.half>0&&
        near(two.half/one.half,1)?settings.orthoHalf/one.half:null;
    };
    const min=limit(1),max=limit(-1),initial=settings.orthoHalf/home.half;
    if(min>0&&min<=initial+.0001)result.minZoom=min;
    if(max>=initial-.0001&&max>0)result.maxZoom=max;
  }
  const unit=2*home.half/height;
  const expectedPan=(x,y)=>xyz(home.right).map((v,i)=>(-v*x+xyz(home.up)[i]*y)*unit*settings.panSpeed);
  const classify=v=>{
    if(!sameAngle(v)&&sameCenter(v)&&Math.abs(turn(home,v)-dx*settings.customAngles.x)<.002)return 0;
    if(!sameAngle(v))return null;
    const delta=difference(center(v),base);
    if(near(v.half/home.half,1)){
      if(norm(delta)<eps)return -1;
      if(settings.enablePan&&norm(difference(delta,expectedPan(dx,dy)))<Math.max(eps,unit*.5))return 2;
    }
    return null;
  };
  // The physical button and the modifier chord can independently select an
  // action. In particular, Ctrl+pan need not be the inverse of Ctrl+rotate.
  if(home.right&&home.up){
    const buttons=[];
    for(let mask=0;mask<8;mask++)for(let i=0;i<3;i++){
      reset();const action=classify(drag(i,dx,dy,mask));
      buttons.push(action??settings.mouse[i]);
    }
    if(buttons.slice(0,3).every((a,i)=>a===settings.mouse[i])){
      result.pointerActions=buttons;
      const alternate=buttons.findIndex((action,index)=>index>=3&&action!==buttons[index%3]);
      if(alternate>=0){
        const button=alternate%3,mask=Math.floor(alternate/3);
        reset();const pressedLater=classify(drag(button,dx,dy,0,'mouse',mask));
        reset();const releasedLater=classify(drag(button,dx,dy,mask,'mouse',0));
        result.livePointerModifiers=pressedLater===buttons[alternate]&&releasedLater===buttons[button];
      }
    }
    if(ops.pinch){
      reset();const single=classify(drag(0,dx,dy,0,'touch'));
      reset();const spread=ops.pinch(1.25,0,0);
      reset();const reverse=ops.pinch(.8,0,0);
      reset();const moved=ops.pinch(1,dx,dy);
      const power=Math.log(home.half/spread.half)/Math.log(1.25);
      if(single!=null&&sameAngle(spread)&&sameAngle(reverse)&&sameAngle(moved)&&
        Math.abs(spread.half*reverse.half/(home.half*home.half)-1)<.002&&power>=0&&power<8){
        const pan=classify(moved);
        if(pan===2||pan===-1){
          result.touch=[single===2?1:single,pan===2?2:-1];
          result.pinchMeasured=true;result.pinchPower=power;
        }
      }
    }
    // Validate a world-space box against diagonal and horizontal trials.
    // A radial limit, unconstrained pan, or a clamp in screen space must fail.
    const button=settings.mouse.indexOf(2);
    if(button>=0&&settings.panSpeed>0){
      const shift=(x,y)=>{reset();return center(drag(button,x,y));};
      const travel=Math.max(radius,home.half)*8/(unit*settings.panSpeed);
      const lo=shift(0,-travel),hi=shift(0,travel);
      const lower=lo.map((v,i)=>Math.min(v,hi[i])),upper=lo.map((v,i)=>Math.max(v,hi[i]));
      const check=(x,y)=>{
        const want=expectedPan(x,y).map((v,i)=>Math.max(lower[i],Math.min(upper[i],base[i]+v)));
        return norm(difference(shift(x,y),want))<eps*3;
      };
      if(lower.every((v,i)=>v<=base[i]&&upper[i]>=base[i]&&upper[i]-v>eps)&&
        check(0,-2*travel)&&check(0,2*travel)&&check(travel,0)&&check(-travel,0)&&check(.7*travel,-.36*travel)){
        result.limitTargetBox=true;
        result.minTarget=vector([lower[0],lower[1],upper[2]]);
        result.maxTarget=vector([upper[0],upper[1],lower[2]]);
      }
    }
  }
  // A press which changes only depth, without altering the image, can select
  // the surface at the centre of an orthographic view as the next pivot.
  if(ops.press&&settings.enableZoom&&settings.wheelExponent>0&&result.maxZoom){
    const high=result.maxZoom*home.half/settings.orthoHalf;
    const depth=ratio=>{
      reset();const before=wheel(-Math.log(ratio)/settings.wheelExponent),after=ops.press();
      const delta=difference(xyz(after.p),xyz(before.p)),forward=xyz(before.d);
      const amount=dot(delta,forward);
      return sameAngle(after)&&near(before.half/after.half,1)&&Math.abs(amount)>eps&&Math.abs(amount)<radius&&
        norm(difference(delta,forward.map(v=>v*amount)))<eps;
    };
    if(high>1.05&&!depth(1)&&depth(high)){
      let lo=1,hi=high;
      for(let i=0;i<12;i++){const mid=(lo+hi)/2;if(depth(mid))hi=mid;else lo=mid;}
      if(depth(hi)&&!depth(lo))result.depthPivotZoom=hi*settings.orthoHalf/home.half;
    }
  }
  return restored(reset())?result:{};
}

// Custom cameras without an OrbitControls instance. A real orbit must keep both
// a common pivot and constant radius through independent drags on both axes.
export async function probeCustomOrbit(writer,scene,camera){
  if(camera.isPerspectiveCamera&&writer.options.context?.renderer?.domElement?.isConnected){
    for(let retry=0;retry<2;retry++)try{
      const spec=await measureOrbit(writer,scene,camera,true);
      if(spec)return spec;
      break;
    }catch(e){
      if(retry===0)await wait(240);
      else writer.warn('固定步长视角测试未完成，改用实时测量。'+e.message);
    }
  }
  return measureOrbit(writer,scene,camera,false);
}
async function measureOrbit(writer,scene,camera,stepped){
  const {options,objects}=writer,canvas=options.context?.renderer?.domElement;
  const ortho=!!camera.isOrthographicCamera;
  if(!canvas?.isConnected||!objects.has(camera)||(!camera.isPerspectiveCamera&&!ortho)||
    camera.parent&&!camera.parent.isScene||Math.abs(camera.up.y-1)>.0001||options.context.activatedControl)return;
  let probe;
  const restore=preserveProbeStorage();
  try{
    probe=await openControlProbe(scene,domPath(canvas),null,[],stepped?180:65,stepped,false,stepped);
    const {app,win}=probe,eye=app.camera,el=app.renderer.domElement;
    if(!(ortho?eye?.isOrthographicCamera:eye?.isPerspectiveCamera)||el!==probe.el||eye.parent&&!eye.parent.isScene)return;
    const rect=el.getBoundingClientRect(),center=ortho?.5:.48,x=rect.x+rect.width*center,y=rect.y+rect.height*center;
    if(rect.width<180||rect.height<160)return;
    const read=()=>({p:eye.getWorldPosition(eye.position.clone()),d:eye.getWorldDirection(eye.position.clone()),f:eye.fov,
      half:ortho?(eye.top-eye.bottom)/(2*eye.zoom):0});
    let time=0;
    const tick=(ms=40)=>{
      if(!win.__threeUnityStep(time+=ms))throw Error('无可用动画帧');
      eye.updateMatrixWorld(true);
    };
    const advance=async ms=>{
      if(!stepped)return wait(ms);
      for(let i=0;i<ms;i+=40)tick();
    };
    if(stepped){
      for(const obj of win.__threeUnityScenes)if(obj.renderer)obj.renderer.render=()=>{};
      await advance(280);
    }else await wait(280);
    let start=read();await advance(200);let a=read();
    if(stepped&&start.d.distanceTo(a.d)<1e-5&&start.p.distanceTo(a.p)>1e-5){
      await advance(7500);start=read();await advance(200);a=read();
    }
    if(start.d.distanceTo(a.d)>.00001||start.p.distanceTo(a.p)>1e-5||Math.abs(a.f-camera.fov)>.01||
      ortho&&(!(a.half>0)||Math.abs(start.half/a.half-1)>.0001))return;
    const drag=async(dx,dy,button=0)=>{
      const pointer=(type,r)=>el.dispatchEvent(new win.PointerEvent(type,{clientX:x+dx*r,clientY:y+dy*r,
        pointerType:'mouse',pointerId:7,isPrimary:true,bubbles:true,cancelable:true,
        buttons:type==='pointerup'?0:[1,4,2][button],button:type==='pointermove'?-1:button}));
      el.setPointerCapture=el.releasePointerCapture=()=>{};
      pointer('pointerdown',0);pointer('pointermove',1);pointer('pointerup',1);
      await advance(stepped?1750:810);return read();
    };
    const b=await drag(90,0);
    const axisDelta=a.d.clone().sub(b.d);
    if(axisDelta.length()<.01||Math.abs(elevation(b.d)-elevation(a.d))>.003)return;
    const radius=b.p.clone().sub(a.p).dot(axisDelta)/axisDelta.lengthSq();
    if(!(radius>1e-5&&Number.isFinite(radius)))return;
    const target=a.p.clone().addScaledVector(a.d,radius);
    const fit=v=>v.f===a.f&&v.p.clone().addScaledVector(v.d,radius).distanceTo(target)<radius*.003;
    const c=await drag(0,60);
    if(!fit(b)||!fit(c)||Math.abs(turn(b,c))>.004||Math.abs(elevation(c.d)-elevation(b.d))<.01)return;
    const wheel=async(deltaY,clientX=x)=>{
      el.dispatchEvent(new win.WheelEvent('wheel',{clientX,clientY:y,deltaY,bubbles:true,cancelable:true}));
      await advance(stepped?1750:810);return read();
    };
    const d=await wheel(-160),dist=d.p.distanceTo(target);
    if(d.f!==a.f||d.d.distanceTo(c.d)>.003||!(dist>0)||d.p.clone().addScaledVector(d.d,dist).distanceTo(target)>.003*radius)return;
    const settings={node:objects.get(camera),target:axis(target),up:{x:0,y:1,z:0},cursor:{x:0,y:0,z:0},
      active:true,enableRotate:true,enablePan:false,enableZoom:Math.abs(Math.log(dist/radius))>.001,
      mouse:[0,-1,-1],touch:[0,2],minDistance:radius*.001,maxDistance:radius*1000,maxTargetRadius:1e20,
      minPolarAngle:.1,maxPolarAngle:179.9,rotateSpeed:1,zoomSpeed:1,
      customAngles:{x:turn(a,b)/90,y:(elevation(b.d)-elevation(c.d))/60},
      wheelExponent:Math.log(dist/radius)/-160,homePosition:axis(a.p)};
    if(ortho){
      // An orthographic dolly changes the projection scale, not the orbit radius.
      // Verify the cursor anchor and each alternate mouse binding independently.
      if(!(d.half>0&&Number.isFinite(d.half))||Math.abs(dist/radius-1)>.003)return;
      const half=(camera.top-camera.bottom)/2,ratio=d.half/c.half;
      settings.orthoHalf=half;
      settings.minZoom=.0001;settings.maxZoom=1e4;
      settings.enableZoom=Math.abs(Math.log(ratio))>.001;
      settings.wheelExponent=Math.log(ratio)/-160;
      let previous=d;
      const localDelta=(from,to)=>to.p.clone().sub(from.p).applyQuaternion(eye.quaternion.clone().invert())
        .multiplyScalar(rect.height/(2*from.half));
      if(settings.enableZoom){
        const dx=rect.width*.12;
        const e=await wheel(160,x+dx),travel=localDelta(d,e);
        settings.zoomToCursor=e.d.distanceTo(d.d)<.001&&Math.abs(travel.x-dx*(1-e.half/d.half))<.75&&Math.hypot(travel.y,travel.z)<.75;
        previous=e;
      }
      for(const key of [2,1]){
        const dx=36,dy=20,next=await drag(dx,dy,key);
        const delta=localDelta(previous,next);
        if(next.d.distanceTo(previous.d)<.001&&Math.abs(next.half/previous.half-1)<.001&&
          -delta.x/dx>.01&&Math.abs(-delta.x/dx-delta.y/dy)<.02&&Math.abs(delta.z)<.1){
          settings.enablePan=true;settings.screenSpacePanning=true;
          settings.panSpeed=-delta.x/dx;settings.mouse[key]=2;
        }
        previous=next;
      }
    }
    const buttons=[...(options.liveControls||[])].filter(([o,row])=>o.isConnected&&o.localName==='button'&&row.id);
    const home=buttons.find(([o])=>/复位|重置视|重设视|reset|home view/i.test([o.title,o.ariaLabel,o.textContent].join(' ')));
    const restored=()=>{const back=read();return back.p.distanceTo(a.p)<radius*.002&&back.d.distanceTo(a.d)<.002;};
    if(home){
      const changedSize=ortho&&settings.enableZoom&&Math.abs((await wheel(-110)).half/a.half-1)>.005;
      win.document.querySelector(domPath(home[0]))?.click();await advance(stepped?1750:840);
      if(restored()){
        settings.resetControl=home[1].id;
        if(ortho){
          settings.homeTarget=axis(target);settings.restoreCenter=true;
          if(changedSize&&Math.abs(read().half/a.half-1)<.002)settings.homeHalf=a.half;
          // A reset button and double-click can coexist. Disturb the camera
          // once more to verify the latter independently.
          await drag(39,0);
        }
      }
    }
    if(ortho&&!restored()){
      // Probe a reset after both an orbit and a change of projection.
      const resetZoom=settings.enableZoom && Math.abs((await wheel(-110)).half/a.half-1)>.005;
      el.dispatchEvent(new win.MouseEvent('dblclick',{clientX:x,clientY:y,button:0,detail:2,bubbles:true,cancelable:true}));
      await advance(stepped?1750:810);
      if(restored()){
        settings.doubleClick=true;settings.homeTarget=axis(target);settings.restoreCenter=true;
        if(resetZoom&&Math.abs(read().half/a.half-1)<.002)settings.homeHalf=a.half;
      }else if(settings.resetControl){
        win.document.querySelector(domPath(home[0]))?.click();await advance(840);
      }
    }
    if(restored()){
      keyEvent(win,el,'ArrowLeft');await advance(700);const left=read();
      keyEvent(win,el,'ArrowUp');await advance(700);const up=read();
      if(fit(left)&&fit(up)&&Math.abs(turn(a,left))>.001&&Math.abs(turn(left,up))<.001&&Math.abs(elevation(a.d)-elevation(left.d))<.001){
        const dx=turn(a,left),dy=elevation(left.d)-elevation(up.d);
        keyEvent(win,el,'Home');await advance(780);settings.homeKey=restored();
        if(settings.homeKey){
          keyEvent(win,el,'ArrowRight');keyEvent(win,el,'ArrowDown');await advance(780);const other=read();
          if(fit(other)&&Math.abs(turn(a,other)+dx)<.002&&Math.abs(elevation(a.d)-elevation(other.d)+dy)<.002)
            settings.keyAngles={x:dx,y:dy};
        }
      }
    }
    if(ortho&&(settings.doubleClick||settings.resetControl))try{
      const snapshot=()=>{
        eye.updateMatrixWorld(true);
        return {...read(),right:eye.position.clone().setFromMatrixColumn(eye.matrixWorld,0).normalize(),
          up:eye.position.clone().setFromMatrixColumn(eye.matrixWorld,1).normalize()};
      };
      const reset=()=>{
        if(settings.doubleClick)el.dispatchEvent(new win.MouseEvent('dblclick',{clientX:x,clientY:y,button:0,detail:2,bubbles:true,cancelable:true}));
        else win.document.querySelector(domPath(home[0]))?.click();
        return snapshot();
      };
      const point=(type,dx,dy,button,mask=0,pointerType='mouse',id=11)=>{
        el.dispatchEvent(new win.PointerEvent(type,{clientX:x+dx,clientY:y+dy,pointerType,pointerId:id,
          isPrimary:id===11,bubbles:true,cancelable:true,shiftKey:!!(mask&1),ctrlKey:!!(mask&2),metaKey:!!(mask&4),
          buttons:type==='pointerup'?0:[1,4,2][button],button:type==='pointermove'?-1:button}));
      };
      const swipe=(button,dx,dy,mask=0,pointerType='mouse',moveMask=mask)=>{
        point('pointerdown',0,0,button,mask,pointerType);
        try{if(dx||dy)point('pointermove',dx,dy,button,moveMask,pointerType);}
        finally{point('pointerup',dx,dy,button,moveMask,pointerType);}
        return snapshot();
      };
      const pinch=(factor,dx,dy)=>{
        const touch=(type,side,t)=>point(type,t*dx+side*rect.width*.18*(1+t*(factor-1)),t*dy,0,0,'touch',side<0?11:12);
        for(const side of [-1,1])touch('pointerdown',side,0);
        try{for(let i=1;i<=8;i++)for(const side of [-1,1])touch('pointermove',side,i/8);}
        finally{for(const side of [-1,1])touch('pointerup',side,1);}
        return snapshot();
      };
      const scroll=deltaY=>{
        el.dispatchEvent(new win.WheelEvent('wheel',{clientX:x,clientY:y,deltaY,bubbles:true,cancelable:true}));
        return snapshot();
      };
      Object.assign(settings,measureOrthographicProfile(settings,{reset,drag:swipe,wheel:scroll,pinch,
        press:()=>swipe(0,0,0),radius,height:rect.height}));
    }catch(e){writer.warn('正交相机的输入与限位探测未完成：'+e.message);}
    for(const [o,row] of buttons){
      const hint=(o.getAttribute('aria-keyshortcuts')||o.querySelector('kbd')?.textContent||'').trim();
      const code=/^[a-z]$/i.test(hint)?'Key'+hint.toUpperCase():/^[0-9]$/.test(hint)?'Digit'+hint:
        /^space$|^空格键?$/i.test(hint)?'Space':/^(?:Enter|Home|End|Arrow(?:Up|Down|Left|Right))$/.test(hint)?hint:'';
      if(!code)continue;
      const button=win.document.querySelector(domPath(o)),state=()=>button?.getAttribute('aria-pressed');
      const before=state();if(before==null)continue;
      keyEvent(win,el,eventKey(code),code);await wait(120);
      if(state()===before||state()==null)continue;
      keyEvent(win,el,eventKey(code),code);await wait(120);
      if(state()===before)(settings.buttonShortcuts??=[]).push({key:code,element:row.key});
    }
    if(stepped&&restored())try{
      const {probePointNavigation,probeVisibility}=await import('./native-point-navigation.mjs');
      await probeVisibility(probe,options,settings,buttons,domPath,keyEvent);
      if(settings.resetControl){
        const possible=(await probeKeyCodes(win)).filter(k=>/^Key[A-Z]$/.test(k));
        for(const code of possible.length?possible:[...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map(k=>'Key'+k)){
          await drag(28,0);if(restored())break;
          keyEvent(win,el,eventKey(code),code);await advance(1750);
          if(restored()){settings.resetKey=code;break;}
          win.document.querySelector(domPath(home[0]))?.click();await advance(1750);
          if(!restored())break;
        }
      }
      if(restored()&&settings.resetControl&&settings.enableZoom&&settings.wheelExponent>0){
        const near=(await wheel(-2200)).p.distanceTo(target);
        const nearCheck=(await wheel(-500)).p.distanceTo(target);
        const far=(await wheel(4400)).p.distanceTo(target);
        const farCheck=(await wheel(500)).p.distanceTo(target);
        if(near>0&&near<radius&&far>radius&&Math.abs(near-nearCheck)<.001*near&&Math.abs(far-farCheck)<.001*far){
          settings.minDistance=near;settings.maxDistance=far;
        }
        win.document.querySelector(domPath(home[0]))?.click();await advance(1750);
      }
      if(restored())settings.walk=probePointNavigation(probe,matchNodes(writer,scene,camera,app),target,radius,tick);
    }catch(e){writer.warn('场景指针控制检测未完成：'+e.message);}
    return settings;
  }finally{if(probe)closeControlProbe(probe.frame);restore();}
}
