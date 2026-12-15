export class MotionBuffer {
  constructor() { this.parts=[]; this.size=0; }
  add(array) {
    const offset=this.size;
    this.parts.push(array); this.size+=array.byteLength;
    return offset;
  }
}

export function skinRecord(mesh,writer,buf) {
  const skeleton=mesh.skeleton, g=mesh.geometry;
  const bones=skeleton.bones.map(b=>writer.objects.get(b));
  if (bones.some(id=>!id)) throw Error('蒙皮骨架节点不完整：'+mesh.name);
  const binds=new Float32Array(bones.length*16);
  skeleton.boneInverses.forEach((inverse,i)=>inverse.clone().multiply(mesh.bindMatrix).toArray(binds,i*16));
  const count=g.attributes.position.count;
  const indices=new Uint16Array(count*4), weights=new Float32Array(count*4);
  for(let i=0;i<count;i++) {
    const idx=g.attributes.skinIndex, wt=g.attributes.skinWeight, k=i*4;
    indices.set([idx.getX(i),idx.getY(i),idx.getZ(i),idx.getW(i)],k);
    weights.set([wt.getX(i),wt.getY(i),wt.getZ(i),wt.getW(i)],k);
  }
  return {node:writer.objects.get(mesh), bones, count, binds:buf.add(binds), indices:buf.add(indices), weights:buf.add(weights)};
}

// Only dense, matching point streams are eligible. Keep an unsupported
// deformer on the established static capture path.
export function canMorph(obj) {
  const g=obj.geometry, count=g?.attributes.position?.count, p=g?.morphAttributes?.position;
  return obj.isMesh && !obj.isInstancedMesh && p?.length>0 && count>0 &&
    obj.morphTargetInfluences?.length===p.length && p.length<=256 &&
    p.length*count<=8000000 && p.every(a=>a.count===count&&a.itemSize===3);
}
function deltas(a,base,relative){
  const result=new Float32Array(a.count*3);
  for(let i=0,k=0;i<a.count;i++,k+=3){
    result[k]=a.getX(i)-(relative?0:base.getX(i));
    result[k+1]=a.getY(i)-(relative?0:base.getY(i));
    result[k+2]=-(a.getZ(i)-(relative?0:base.getZ(i)));
  }
  if(!result.every(Number.isFinite))throw Error('变形目标包含无效顶点。');
  return result;
}
export function morphRecord(obj,node,buffer){
  const g=obj.geometry,base=g.attributes,attrs=g.morphAttributes;
  const names=Object.entries(obj.morphTargetDictionary||{}),seen=new Set();
  const shapes=attrs.position.map((p,i)=>{
    let name=String(names.find(([,idx])=>idx===i)?.[0]||p.name||('Target '+i)).replace(/[./\\]/g,'_');
    while(seen.has(name))name+='_';
    seen.add(name);
    const n=attrs.normal?.[i];
    return {name,weight:obj.morphTargetInfluences[i]*100,
      position:buffer.add(deltas(p,base.position,g.morphTargetsRelative)),
      normal:base.normal&&n?.count===p.count?buffer.add(deltas(n,base.normal,g.morphTargetsRelative)):-1};
  });
  return {node,count:base.position.count,shapes};
}

export async function writeNativeSkins(writer) {
  const buffer = new MotionBuffer();
  const skins = [],morphs=[];
  writer.morphs=new Map();
  for (const [object,id] of writer.objects) {
    if (writer.rigs.has(object) && writer.nodes[Number(id.slice(1))].geometry)
      skins.push(skinRecord(object, writer, buffer));
    if(canMorph(object)&&(!object.isSkinnedMesh||writer.rigs.has(object))&&writer.nodes[Number(id.slice(1))].geometry){
      const record=morphRecord(object,id,buffer);
      morphs.push(record);writer.morphs.set(object,record);
    }
  }
  if (skins.length||morphs.length) {
    await writer.options.write('native-skins.bytes',new Blob(buffer.parts));
    await writer.options.write('native-skins.json',JSON.stringify({version:1,skins,morphs}));
  }
  return skins.length;
}
