import {openControlProbe,closeControlProbe,domPath,preserveProbeStorage} from './native-control-effects.mjs';

// A screen-space label is a world anchor only when the same 3D point can
// explain its placement from independent camera positions.
function read(camera,canvas,element){
  const box=element.getBoundingClientRect(),area=canvas.getBoundingClientRect();
  if(!box.width||!box.height||!area.width||!area.height)return null;
  return {x:box.left-area.left,y:box.top-area.top,w:box.width,h:box.height,
    width:area.width,height:area.height,camera};
}
function ray(s,u,v){
  const ndc=s.camera.position.clone().set((s.x+u*s.w)*2/s.width-1,1-(s.y+v*s.h)*2/s.height,0);
  const origin=s.camera.position.clone(),direction=ndc.unproject(s.camera).sub(origin).normalize();
  return {origin,direction};
}
function triangulate(views){
  if(views.some(v=>!v)||views.every(v=>Math.hypot(v.x-views[0].x,v.y-views[0].y)<2))return null;
  let best=null;
  for(const u of [.5,0,1])for(const v of [.5,0,1]){
    const a=ray(views[0],u,v), b=ray(views[1],u,v);
    const dot=a.direction.dot(b.direction),den=1-dot*dot;
    if(den<.001)continue;
    const relative=b.origin.clone().sub(a.origin);
    const depth=(relative.dot(a.direction)-dot*relative.dot(b.direction))/den;
    if(!(depth>0))continue;
    const world=a.origin.addScaledVector(a.direction,depth);
    let error=0;
    for(const view of views){
      const ndc=world.clone().project(view.camera);
      if(Math.abs(ndc.z)>1){error=Infinity;break;}
      const dx=(ndc.x+1)*.5*view.width-view.x-u*view.w;
      const dy=(1-ndc.y)*.5*view.height-view.y-v*view.h;
      error=Math.max(error,Math.hypot(dx,dy));
    }
    if(error<1.25&&(!best||error<best.error))best={error,u,v,world};
  }
  return best;
}

export async function captureProjectedLabels(options,scene,camera){
  if(!camera?.isPerspectiveCamera||!options.orbitCameras?.has(camera)||options.context?.navigationPage)return;
  const sources=[];
  for(const [el,row] of options.liveControls||[]){
    if(!el.isConnected||!row.visible||row.flow||!['button','label','panel','image'].includes(row.kind))continue;
    const style=getComputedStyle(el);
    if(!['absolute','fixed'].includes(style.position)||(!el.style.transform&&!el.style.left&&!el.style.top))continue;
    if(!el.getClientRects().length)continue;
    sources.push({key:row.key,path:domPath(el),tag:el.localName});
    if(sources.length===512)break;
  }
  if(!sources.length)return;
  let probe;
  const restore=preserveProbeStorage();
  try{
    const start=options.context?.activatedControl;
    probe=await openControlProbe(scene,sources[0].path,start?.isConnected?domPath(start):null,[],48);
    const {win,app}=probe,cam=app.camera,canvas=app.renderer.domElement;
    const orbit=win.__threeUnityProbeOrbits?.get(cam);
    if(!orbit||!cam.isPerspectiveCamera||cam.parent&&!cam.parent.isScene)return;
    const items=sources.map(r=>({...r,el:win.document.querySelector(r.path)})).filter(r=>r.el?.localName===r.tag);
    const labels=await measureLabelAnchors(items,orbit,cam,canvas);
    if(labels.length){
      await options.write('native-projected-labels.json',JSON.stringify({labels}));
      // A flight may place a projected element outside the canvas. Its inner
      // text disappears as well, but neither should be hidden permanently.
      const roots=new Set(labels.map(label=>label.element));
      const projected=options.projectedLabels=new Set(roots);
      for(const [element,row] of options.liveControls){
        for(let el=element.parentElement;el;el=el.parentElement){
          if(roots.has(options.liveControls.get(el)?.key)){projected.add(row.key);break;}
        }
      }
    }
  }finally{
    if(probe)closeControlProbe(probe.frame);
    restore();
  }
}

export async function measureLabelAnchors(items,orbit,cam,canvas){
  if(!items.length||!orbit||!cam.isPerspectiveCamera||cam.parent&&!cam.parent.isScene)return [];
  const center=orbit.target.clone(),offset=cam.position.clone().sub(center);
  const pose=cam.position.clone(),right=pose.clone().set(1,0,0).applyQuaternion(cam.quaternion);
  const {autoRotate,enableDamping}=orbit;
  orbit.autoRotate=false;orbit.enableDamping=false;
  const settled=()=>new Promise(done=>setTimeout(done,180));
  try{
    for(const item of items)item.views=[];
    for(const [azimuth,pitch] of [[0,0],[.16,0],[-.1,.11],[.02,-.09]]){
      cam.position.copy(offset).applyAxisAngle(cam.up,azimuth).applyAxisAngle(right,pitch).add(center);
      orbit.update();await settled();cam.updateMatrixWorld(true);
      const view=cam.clone(false);
      view.matrixWorld.copy(cam.matrixWorld);view.matrixWorldInverse.copy(cam.matrixWorldInverse);
      view.position.setFromMatrixPosition(cam.matrixWorld);
      for(const item of items)item.views.push(read(view,canvas,item.el));
    }
    const labels=[];
    for(const item of items){
      const hit=triangulate(item.views);if(!hit)continue;
      const {u,v,world}=hit;
      labels.push({element:item.key,anchor:{x:world.x,y:world.y,z:-world.z},pivot:{x:u,y:v}});
    }
    return labels;
  }finally{
    cam.position.copy(pose);orbit.target.copy(center);orbit.update();
    orbit.autoRotate=autoRotate;orbit.enableDamping=enableDamping;
  }
}
