import {openControlProbe,closeControlProbe,domPath,preserveProbeStorage,matchNodes} from './native-control-effects.mjs';

const wait=ms=>new Promise(r=>setTimeout(r,ms));
const az=d=>Math.atan2(-d.x,-d.z), elevation=d=>Math.asin(Math.max(-1,Math.min(1,-d.y)));
const turn=(a,b)=>Math.atan2(Math.sin(az(b.d)-az(a.d)),Math.cos(az(b.d)-az(a.d)));
const axis=p=>({x:p.x,y:p.y,z:-p.z});
const keyEvent=(win,canvas,key,code=key)=>{
  for(const type of ['keydown','keyup'])canvas.dispatchEvent(new win.KeyboardEvent(type,{key,code,bubbles:true,cancelable:true}));
};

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
    probe=await openControlProbe(scene,domPath(canvas),null,[],stepped?140:65,stepped);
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
      win.document.querySelector(domPath(home[0]))?.click();await advance(stepped?1750:840);
      if(restored())settings.resetControl=home[1].id;
    }
    if(ortho&&!restored()){
      // Probe a reset after both an orbit and a change of projection.
      const resetZoom=settings.enableZoom && Math.abs((await wheel(-110)).half/a.half-1)>.005;
      el.dispatchEvent(new win.MouseEvent('dblclick',{clientX:x,clientY:y,button:0,detail:2,bubbles:true,cancelable:true}));
      await advance(stepped?1750:810);
      if(restored()){
        settings.doubleClick=true;settings.homeTarget=axis(target);settings.restoreCenter=true;
        if(resetZoom&&Math.abs(read().half/a.half-1)<.002)settings.homeHalf=a.half;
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
    for(const [o,row] of buttons){
      if(!/^space$|^空格键?$/i.test(o.querySelector('kbd')?.textContent?.trim()||''))continue;
      const button=win.document.querySelector(domPath(o)),state=()=>button?.getAttribute('aria-pressed');
      const before=state();if(before==null)continue;
      keyEvent(win,el,' ','Space');await wait(120);
      if(state()===before||state()==null)continue;
      keyEvent(win,el,' ','Space');await wait(120);
      if(state()===before)settings.spaceButton=row.key;
    }
    if(stepped&&restored())try{
      const {probePointNavigation,probeVisibility}=await import('./native-point-navigation.mjs');
      await probeVisibility(probe,options,settings,buttons,domPath,keyEvent);
      if(settings.resetControl){
        await drag(28,0);keyEvent(win,el,'r','KeyR');await advance(1750);
        if(restored())settings.resetKey='R';
        else{win.document.querySelector(domPath(home[0]))?.click();await advance(1750);}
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
