// Recover the clocks of independent, continuously visible affine transforms.
// The input is the fixed-rate three-row portion of each column-major Matrix4.
// No instance is reordered, so material data and edits keep their slot.
const stride=12;

// Approximate a level crossing below the sampling interval. Keep the
// interpolation inside the measured interval, even near a turning point.
function cubic(a,b,c,d,t){
  return b+.5*t*(c-a+t*(2*a-5*b+4*c-d+t*(3*(b-c)+d-a)));
}
function crossing(frames,k,i,level,up){
  const a=frames[i-1][k],b=frames[i][k],c=frames[i+1][k],d=frames[i+2][k];
  let lo=0,hi=1;
  for(let j=0;j<18;j++){
    const t=(lo+hi)*.5;
    if((cubic(a,b,c,d,t)<level)===up)lo=t;else hi=t;
  }
  return i+(lo+hi)*.5;
}

// Upward and downward crossings have separate phases. Several distinct
// crossings per traversal are allowed. Never infer a clock from a single lap.
function clock(stamps,lanes){
  if(stamps.length<3*lanes)return;
  let xy=0,xx=0;
  for(let j=0;j<lanes;j++){
    const middle=Math.floor((stamps.length-1-j)/lanes)*.5;
    for(let i=j;i<stamps.length;i+=lanes){
      const x=(i-j)/lanes-middle;
      xx+=x*x;xy+=x*stamps[i];
    }
  }
  const period=xy/xx;
  if(!(period>=12))return;
  for(let i=lanes;i<stamps.length;i++)
    if(Math.abs(stamps[i]-stamps[i-lanes]-period)>.04)return;
  return period;
}

function fitSlot(frames,start,output,steps){
  const n=frames.length,width=frames[0].length;
  const axes=[],tolerance=new Float64Array(stride);
  for(let k=start;k<start+stride;k++){
    let low=frames[0][k],high=low,jump=0,previous=low;
    for(let i=1;i<n;i++){
      const v=frames[i][k];
      low=Math.min(low,v);high=Math.max(high,v);
      jump=Math.max(jump,Math.abs(v-previous));previous=v;
    }
    const range=high-low,noise=2e-7*Math.max(1,Math.abs(low),Math.abs(high));
    if(!Number.isFinite(range)||jump>range*.32+noise*2)return;
    tolerance[k-start]=noise+range*.0015;
    if(range>noise)axes.push({k,low,range});
  }
  if(!axes.length){
    for(let i=0;i<=steps;i++)output.set(frames[0].subarray(start,start+stride),i*width+start);
    return 0;
  }
  // Use the same linear interpolation as CaptureInstances.Animate to test
  // all measured frames. This also rejects a slow drift, a changed pivot,
  // a secondary incommensurate frequency or a stopped axis in this slot.
  function valid(period){
    for(let i=0;i<=steps;i++){
      const offset=i*width+start;
      if(i===0||i===steps){output.set(frames[0].subarray(start,start+stride),offset);continue;}
      let t=i*period/steps;
      if(t<1)t+=period;
      const j=Math.floor(t);
      for(let k=start;k<start+stride;k++)
        output[offset+k-start]=cubic(frames[j-1][k],frames[j][k],frames[j+1][k],frames[j+2][k],t-j);
    }
    for(let i=1;i<n;i++){
      const t=(i/period%1)*steps,j=Math.floor(t),blend=t-j;
      for(let k=start;k<start+stride;k++){
        const a=output[j*width+k],b=output[(j+1)*width+k];
        if(Math.abs(a+(b-a)*blend-frames[i][k])>tolerance[k-start])return false;
      }
    }
    return true;
  }
  const seen=[];
  axes.sort((a,b)=>b.range-a.range);
  for(const {k,low,range} of axes){
    const level=low+.5*range,up=[],down=[];
    for(let i=1;i<n-2;i++){
      const a=frames[i][k],b=frames[i+1][k];
      if((a<level)===(b<level))continue;
      (b>a?up:down).push(crossing(frames,k,i,level,b>a));
    }
    for(let lanes=1;lanes<=4;lanes++)for(const stamps of [up,down]){
      const period=clock(stamps,lanes);
      if(!period||period*2>n-1||seen.some(other=>Math.abs(other-period)<1e-6))continue;
      seen.push(period);
      if(valid(period))return period;
      if(seen.length>=12)return;
    }
  }
}

export function fitMatrixCycles(frames,rate){
  const width=frames[0]?.length;
  if(!width||width%stride||!(rate>0)||frames.length<160||frames.some(f=>f.length!==width))return;
  const steps=frames.length>=768?256:frames.length>=384?128:64;
  const data=new Float32Array((steps+1)*width),cycles=[];
  let active=false;
  for(let start=0;start<width;start+=stride){
    const period=fitSlot(frames,start,data,steps);
    if(period==null)return;
    active||=period>0;
    cycles.push(period?period/rate:1,0,1);
  }
  if(active)return {data,cycles};
}

// A finite transition followed by a sustained, unchanging suffix should
// remain at the last pose. Ignore short pauses and recurring dwell times.
export function terminalMatrixFrame(frames,rate){
  const last=frames.length-1;
  if(last<rate*4)return;
  let end=last;
  while(end>0&&frames[end-1].every((x,k)=>x===frames[last][k]))end--;
  if(end<1||last-end<Math.max(rate*2,last*.2))return;
  let pause=0;
  for(let i=1;i<=end;i++){
    pause=frames[i].every((x,k)=>x===frames[i-1][k])?pause+1:0;
    if(2*pause>=last-end)return;
  }
  return end;
}
