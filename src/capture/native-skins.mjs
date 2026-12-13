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

export async function writeNativeSkins(writer) {
  const buffer = new MotionBuffer();
  const skins = [];
  for (const [object,id] of writer.objects) {
    if (writer.rigs.has(object) && writer.nodes[Number(id.slice(1))].geometry)
      skins.push(skinRecord(object, writer, buffer));
  }
  if (skins.length) {
    await writer.options.write('native-skins.bytes',new Blob(buffer.parts));
    await writer.options.write('native-skins.json',JSON.stringify({version:1,skins}));
  }
  return skins.length;
}
