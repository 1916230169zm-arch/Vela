// Recognize a repeated second perspective draw into the uncleared colour
// target of a world camera. Exclude post-process quads, alternative views,
// reflection passes, and separate worlds with lights or backgrounds.
export function nearView(draw,primary){
  const c=draw?.camera,s=draw?.scene;
  if(!primary?.isPerspectiveCamera||!c?.isPerspectiveCamera||c===primary||!s?.isScene||
      s.background||s.environment||s.fog||c.view?.enabled||primary.view?.enabled||
      !(draw.repeats>=3&&c.near>0&&c.near<primary.near&&c.far>c.near&&c.far<primary.far*.25)||
      Math.abs(c.aspect/primary.aspect-1)>.015)return;
  let draws=0,objects=0,invalid=false;
  s.traverse(o=>{
    objects++;
    if(o.isLight||o.isSkinnedMesh||o.isInstancedMesh||o.isCamera||o.isLOD)invalid=true;
    if(o.visible&&o.isMesh&&o.geometry?.attributes?.position?.count>=3)draws++;
  });
  if(invalid||draws<2||objects>512)return;
  const a=c.projectionMatrix?.elements,b=primary.projectionMatrix?.elements;
  if(!a||!b||[a[8],a[9],b[8],b[9]].some(x=>Math.abs(x)>1e-6))return;
  const x=a[0]/b[0],y=a[5]/b[5];
  if(!(x>.2&&x<5&&y>.2&&y<5))return;
  return {x,y};
}

export async function appendNearView(writer,draw,camera){
  const scale=nearView(draw,camera);
  if(!scale||!writer.objects.has(camera))return;
  const s=draw.scene,c=draw.camera;
  s.updateMatrixWorld(true);c.updateWorldMatrix(true,false);
  let overlap=false;
  s.traverse(o=>{if(writer.objects.has(o))overlap=true;});
  if(overlap)return;
  // Keep authored meshes editable. Their parent follows the primary eye.
  // XY projection scales match the second camera, Z remains in eye space.
  const projection=c.matrixWorld.clone().makeScale(scale.x,scale.y,1);
  const local=projection.multiply(c.matrixWorld.clone().invert()).multiply(s.matrixWorld);
  const queue=[[s,writer.objects.get(camera)]];
  while(queue.length){
    const [o,p]=queue.pop(),row=writer.record(o,p,camera);
    if(o===s){
      row.name=s.name||'Camera foreground';
      row.matrix=local.toArray();
    }
    if(o.isMesh||o.isPoints||o.isLine||o.isSprite){
      // A translated foreground shader can undo the parent XY scale in
      // eye space and apply it in clip space, preserving its own normals,
      // view-dependent highlights and camera-facing particle sizes.
      if(o.material?.isShaderMaterial)(writer.foregroundProjections??=new WeakMap()).set(o,scale);
      const visible=((o.layers?.mask??1)&(c.layers?.mask??1))!==0;
      row.layers=visible?(camera.layers?.mask??1):0;
      row.castShadow=false;
    }
    for(let i=o.children.length-1;i>=0;i--)queue.push([o.children[i],row.id]);
    await writer.bin.flush();
  }
  writer.warn('叠加透视场景已转换为主相机子级。近裁剪、深度、独立动画和视角相关着色可能存在差异。');
  return true;
}
