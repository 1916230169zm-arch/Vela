// Standard materials expose emissive colour and intensity separately. Include
// black/off samples so a light that only turns on at night remains observable.
export function emissionOf(mesh){
  const m=mesh.material;
  return m?.emissive?.isColor&&Number.isFinite(m.emissiveIntensity)?
    m.emissive.toArray().map(x=>x*m.emissiveIntensity):null;
}
export function sampleUniforms(nodes){
  const values=new Map();
  for(const [mesh,node,uniforms] of nodes){
    const rgb=emissionOf(mesh);
    if(rgb)values.set(node+'/_Emission',{node,property:'_Emission',value:rgb});
    if(mesh.material?.isMeshStandardMaterial&&!mesh.isInstancedMesh){
      for(const [key,property] of [['roughness','_Roughness'],['metalness','_Metallic']]){
        const scalar=mesh.material[key];
        if(Number.isFinite(scalar))values.set(node+'/'+property,{node,property,value:[scalar]});
      }
    }
    if(!uniforms?.length||!mesh.material?.uniforms)continue;
    for(const u of uniforms){
      if(!(u.size>=1&&u.size<=4))continue;
      const v=mesh.material.uniforms[u.label]?.value;
      const raw=v?.toArray?.()??(v?.x!=null?[v.x,v.y,v.z,v.w]:ArrayBuffer.isView(v)||Array.isArray(v)?v:[v]);
      const value=Array.from(raw).slice(0,u.size).map(Number);
      if(value.length===u.size&&value.every(Number.isFinite))values.set(node+'/'+u.property,{node,property:u.property,value});
    }
  }
  return values;
}
function difference(a,b){
  if(!a||!b)return Infinity;
  return Math.max(...a.value.map((v,i)=>Math.abs(v-b.value[i])/(1+Math.max(Math.abs(v),Math.abs(b.value[i])))));
}
export function observeUniforms(a,b,c,d){
  const changed=[];
  for(const [key,last] of d.uniforms){
    const base=a.uniforms.get(key),before=b.uniforms.get(key),during=c.uniforms.get(key);
    if(!before||!during||!base)continue;
    const drift=difference(base,before)*Math.max(1,(d.time-b.time)/Math.max(1,b.time-a.time));
    if(difference(before,last)>Math.max(.0002,drift*3)&&difference(during,last)<Math.max(.0002,difference(before,last)*.95))
      changed.push(last);
  }
  return changed;
}
// Dropdown options are absolute states. Switching A -> B -> default must
// restore even properties only A touched, including hidden particle emitters.
export function completeOptions(related,start){
  const keys=new Set(related.flatMap(s=>s.uniforms.map(u=>u.node+'/'+u.property)));
  const visible=new Set(related.flatMap(s=>s.visibility.map(u=>u.node)));
  const wire=new Set(related.flatMap(s=>s.wire.map(u=>u.node)));
  const absolute=snap=>({
    uniforms:[...keys].map(k=>snap.uniforms.get(k)).filter(Boolean),
    visibility:[...visible].filter(k=>snap.poses.has(k)).map(node=>({node,visible:snap.poses.get(node).visible})),
    wire:[...wire].filter(k=>snap.poses.has(k)).map(node=>({node,enabled:snap.poses.get(node).wire}))
  });
  for(const state of related)Object.assign(state,absolute(state.snapshot));
  return absolute(start);
}
