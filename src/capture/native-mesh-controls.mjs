// An authored mesh switch may share its state with an on-screen control.
// Identify the stable pose changes throughout a complete UI cycle. Require an
// actual Three raycast and the same next pose + label before binding the mesh.
export function linkMeshCycle(app,win,nodes,control,label,events){
  if(events.length<2||events.some(e=>!e.before||!e.after))return [];
  const canvas=app.renderer.domElement,rect=canvas.getBoundingClientRect();
  if(!rect.width||!rect.height||!label?.isConnected)return [];
  const byId=new Map(nodes.map(([o,id])=>[id,o])),ids=new Map(nodes.map(([o,id])=>[o,id]));
  const links=[];
  const delta=(a,b)=>Math.hypot(...a.map((x,i)=>x-b[i]));
  const angle=(a,b)=>Math.min(delta(a,b),Math.hypot(...a.map((x,i)=>x+b[i])));
  const unchanged=(a,b)=>a&&b&&angle(a.q,b.q)<.0002&&delta(a.p,b.p)<.0002;
  for(const [id,o] of byId){
    if(!(o.isGroup||o.isMesh)||o.isInstancedMesh||o.isSkinnedMesh)continue;
    const initial=events[0].before.poses.get(id);
    if(!initial||!unchanged(initial,events.at(-1).after.poses.get(id)))continue;
    if(!events.every(({base,before,after,settled})=>{
      const b=before.poses.get(id),c=after.poses.get(id);
      return unchanged(base.poses.get(id),b)&&unchanged(c,settled.poses.get(id))&&
        angle(b.q,c.q)>.005&&delta(b.p,c.p)<.0002;
    }))continue;
    const meshes=[];
    o.traverseVisible(mesh=>{
      if(ids.has(mesh)&&mesh.isMesh&&!mesh.isInstancedMesh&&!mesh.isSkinnedMesh&&
         mesh.geometry?.attributes.position?.count<=12000)meshes.push(mesh);
    });
    if(!meshes.length||meshes.length>12)continue;
    app.scene.updateMatrixWorld(true);app.camera.updateMatrixWorld(true);
    const next=events[0],expected=next.after.poses.get(id).q;
    const test=meshes[0].getWorldPosition(o.position.clone()).project(app.camera);
    if(Math.max(Math.abs(test.x),Math.abs(test.y),Math.abs(test.z))>=1)continue;
    const hits=[];
    const restore=[];
    function override(object,key,fn){
      const old=Object.getOwnPropertyDescriptor(object,key);
      Object.defineProperty(object,key,{value:fn,writable:true,configurable:true});
      restore.push(()=>{if(old)Object.defineProperty(object,key,old);else delete object[key];});
    }
    try{
      for(const mesh of meshes){
        const fn=mesh.raycast;
        override(mesh,'raycast',function(ray,out){
          const count=out.length;
          const result=fn.apply(this,arguments);
          for(let i=count;i<out.length;i++)if(out[i].object===mesh)hits.push(out[i]);
          return result;
        });
      }
      override(canvas,'setPointerCapture',()=>{});
      override(canvas,'releasePointerCapture',()=>{});
      for(const type of ['pointerdown','pointerup']){
        const event=new win.PointerEvent(type,{bubbles:true,cancelable:true,isPrimary:true,
          button:0,buttons:type==='pointerdown'?1:0,pointerId:1,pointerType:'mouse',
          clientX:rect.left+(test.x+1)*rect.width*.5,clientY:rect.top+(1-test.y)*rect.height*.5});
        canvas.dispatchEvent(event);
      }
    }finally{for(const f of restore.reverse())f();}
    if(!hits.length||angle(expected,o.quaternion.toArray())>.0002||
       label.textContent.trim().replace(/\s+/g,' ')!==next.text)continue;
    const hit=hits.sort((a,b)=>a.distance-b.distance)[0].object;
    links.push({control,node:ids.get(hit),pivot:id,rotations:events.map(e=>{
      const [x,y,z,w]=e.after.poses.get(id).q;
      return {x:-x,y:-y,z,w};
    })});
    break;
  }
  return links;
}
