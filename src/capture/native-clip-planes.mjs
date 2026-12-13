// Three renderer.clippingPlanes are world-space half-spaces. Mirror only Z
// to match the imported transform convention, preserving n·position + d >= 0.
export function readClipPlanes(renderer) {
  const result=[];
  for(const plane of renderer?.clippingPlanes||[]) {
    const n=plane?.normal;
    if(!n || ![n.x,n.y,n.z,plane.constant].every(Number.isFinite))continue;
    const length=Math.hypot(n.x,n.y,n.z);
    if(length<1e-8)continue;
    result.push({x:n.x/length,y:n.y/length,z:-n.z/length,w:plane.constant/length});
    if(result.length===8)break;
  }
  return result;
}

// Empty destinations matter when the user leaves a sectioned view. Rebind
// absolute camera presets even if the untouched startup view had no planes.
export function bindClipPlanes(state,before=[],after=[],absolute=false) {
  if(!absolute&&before.length===after.length&&before.every((a,i)=>{
    const b=after[i];
    return Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z,a.w-b.w)<.0001;
  }))return;
  state.setClip=true;
  state.clipPlanes=after;
}
