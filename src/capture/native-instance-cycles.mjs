// A re-packed batch can still contain independent periodic objects. Fixed X/Z
// coordinates identify each local track. Any collision, shearing, rotation or
// inconsistent clock falls back to the untouched sequence for the whole draw.
export function independentCycles(frames,fps){
 if(frames.length<600||frames[0].length>12*256)return;
 const anchors=new Map(),count=frames.length;
 for(let i=0;i<count;i++){
   const f=frames[i];
   for(let j=0;j<f.length;j+=12){
     if(f[j+1]||f[j+2]||f[j+3]||f[j+5]||f[j+6]||f[j+7])return;
     if(!f[j]&&!f[j+4]&&!f[j+8])continue;
     const key=f[j+9]+','+f[j+11];
     if(!anchors.has(key))anchors.set(key,Array(count));
     const slots=anchors.get(key);
     if(slots[i]||anchors.size>256)return;
     slots[i]=f.subarray(j,j+12);
   }
 }
 const cycles=[],resolution=256;
 for(const slots of anchors.values()){
   let best=Infinity,period;
   const active=slots.filter(Boolean);
   for(const k of [0,4,8,10]){
     let lo=Infinity,hi=-Infinity;
     for(const f of active){lo=Math.min(lo,f[k]);hi=Math.max(hi,f[k]);}
     if(hi-lo<1e-6)continue;
     for(const alpha of [.3,.5,.7]){
       const level=lo+(hi-lo)*alpha;
       const stamps=[];
       for(let i=1;i<count;i++)if(slots[i]&&slots[i-1]){
         const a=slots[i-1][k],b=slots[i][k];
         if((a<level)!==(b<level))stamps.push(i-1+(level-a)/(b-a));
       }
       if(stamps.length<8)continue;
       // Fit the interval between sub-frame threshold crossings by linear
       // regression. Keep the period in double precision for long playback.
       const mid=(stamps.length-1)/2,avg=stamps.reduce((a,b)=>a+b)/stamps.length;
       let s=0,t=0;
       for(let i=0;i<stamps.length;i++){s+=(i-mid)*(stamps[i]-avg);t+=(i-mid)**2;}
       const p=s/t;
       if(p<12||p>count/8)continue;
       const error=Math.max(...stamps.map((x,i)=>Math.abs(x-avg-(i-mid)*p)));
       if(error<best){best=error;period=p;}
     }
   }
   if(!period||best>.03)return;
   const phases=slots.map((f,i)=>f&&{f,t:i/period%1}).filter(Boolean).sort((a,b)=>a.t-b.t);
   let cut=0,gap=0;
   for(let i=0;i<phases.length;i++){
     const g=phases[i].t-(i?phases[i-1].t:phases.at(-1).t-1);
     if(g>gap){gap=g;cut=i;}
   }
   if(gap<.04||gap>.85)return;
   const origin=phases[cut].t;
   const sorted=phases.slice(cut).concat(phases.slice(0,cut));
   for(const item of sorted)item.t=item.t-origin+(item.t<origin?1:0);
   const last=sorted.at(-1).t;
   // Bracket both activity transitions between present and absent observations.
   // Reject any extra gaps or conflicting occupancy within the active phase.
   let before=1,after=1;
   for(let i=0;i<count;i++)if(!slots[i]){
     const t=(i/period-origin+1)%1;
     if(t<=last)return;
     before=Math.min(before,1-t);after=Math.min(after,t-last);
   }
   if(before>.02||after>.02)return;
   const start=origin-before*.5,end=last+(before+after)*.5;
   const sample=(phase,dim)=>{
     phase=Math.max(0,Math.min(last,phase-before*.5));
     let l=0,h=sorted.length-1;
     while(h-l>1){const i=(l+h)>>1;if(sorted[i].t<=phase)l=i;else h=i}
     const a=sorted[l],b=sorted[h],weight=(phase-a.t)/(b.t-a.t||1);
     return a.f[dim]*(1-weight)+b.f[dim]*weight;
   };
   // Reject non-periodic variation inside the visible interval.
   for(let i=1;i<sorted.length;i++){
     const a=sorted[i-1],b=sorted[i];
     if(b.t-a.t>.016)return;
     for(const k of [0,4,8,10])if(Math.abs(a.f[k]-b.f[k])>.3)return;
   }
   const data=new Float32Array(resolution*12);
   for(let i=0;i<resolution;i++)for(let k=0;k<12;k++)data[i*12+k]=sample(end*i/(resolution-1),k);
   for(const k of [0,4,8,10]){
     let lo=Infinity,hi=-Infinity;
     for(const f of active){lo=Math.min(lo,f[k]);hi=Math.max(hi,f[k]);}
     const tolerance=5e-5+(hi-lo)*.01;
     // Replay against every original sample with the exact same interpolation
     // used in Unity. A good clock alone does not prove the trajectory repeats.
     for(const item of sorted){
       const x=(item.t+before*.5)/end*(resolution-1);
       const p=Math.min(resolution-2,Math.floor(x)),w=x-p;
       const y=data[p*12+k]*(1-w)+data[(p+1)*12+k]*w;
       if(Math.abs(item.f[k]-y)>tolerance)return;
     }
   }
   cycles.push({period:period/fps,start,end,data});
 }
 return cycles;
}
