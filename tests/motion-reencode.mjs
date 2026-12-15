// node tests/motion-reencode.mjs path/to/Capture/scene.json
// Read-only numerical audit. Only uniformly sampled absolute source keys
// are replayable here. No derived keys or source assets are saved.
import {readFileSync} from 'node:fs';
import {encodeAutonomousMotion} from '../src/capture/native-autonomous-motion.mjs';

function rotationError(track,t,original){
  const angle=track.wave.terms.reduce((sum,p)=>
    sum+p.a*Math.cos(t*p.w)+p.b*Math.sin(t*p.w),track.wave.base);
  const c=Math.cos(angle/2),s=Math.sin(angle/2);
  const [x,y,z,w]=track.values,[a,b,d]=track.spinAxis;
  const q=[c*x+s*(w*a+y*d-z*b),c*y+s*(w*b+z*a-x*d),
           c*z+s*(w*d+x*b-y*a),c*w-s*(x*a+y*b+z*d)];
  const dot=q.reduce((sum,v,i)=>sum+v*original[i],0);
  const cosine=Math.abs(dot)/(Math.hypot(...q)*Math.hypot(...original));
  return 2*Math.acos(Math.min(1,cosine))*180/Math.PI;
}

function visibleAt(track,time){
  const end=track.times.at(-1),start=track.loopStart||0;
  if(track.mode==='loop'&&time>=end)time=start+(time-start)%(end-start);
  return track.values[track.times.findLastIndex(t=>t<=time)];
}

function audit(manifest,property){
  const summary={property,tracks:0,sourceKeys:0,outputKeys:0,checked:0};
  if(property==='visibility')summary.mismatches=0;
  else Object.assign(summary,{harmonics:0,maxErrorDegrees:0});
  for(const t of manifest.observedMotion||[]){
    if(t.property!==property||!t.absolute||!t.times||t.times.length<300||
       !t.times.every((time,i)=>Math.abs(time-i/30)<1e-6))continue;
    const frames=t.times.map((_,i)=>{
      const f=[0,0,0,0,0,0,1,1,1,1,0,0,0,0,0,0,0,0,0,1,1,1,1,1];
      if(property==='visibility')f[19]=t.values[i];
      else f.splice(3,4,...t.values.slice(4*i,4*i+4));
      return f;
    });
    const samples=[];
    samples.extended=[{object:{},times:t.times,frames,node:'n1'}];
    const result=encodeAutonomousMotion(samples,{options:{}}).find(x=>x.property===property);
    if(!result)continue;
    summary.tracks++;
    summary.sourceKeys+=t.times.length;
    summary.outputKeys+=result.times?.length||0;
    if(property==='visibility'){
      for(let i=0;i<t.times.length;i++){
        if(visibleAt(result,t.times[i])!==t.values[i])summary.mismatches++;
        summary.checked++;
      }
    }else if(result.mode==='harmonic'&&result.spinAxis){
      summary.harmonics++;
      for(let i=0;i<t.times.length;i++){
        const error=rotationError(result,t.times[i],t.values.slice(4*i,4*i+4));
        summary.maxErrorDegrees=Math.max(summary.maxErrorDegrees,error);
        summary.checked++;
      }
    }
  }
  return summary;
}
if(process.argv[2]){
  const manifest=JSON.parse(readFileSync(process.argv[2],'utf8').replace(/^\uFEFF/,''));
  console.log(JSON.stringify(['visibility','quaternion'].map(p=>audit(manifest,p)),null,2));
}
