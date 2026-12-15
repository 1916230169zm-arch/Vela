// Terminal input probe for actors without authored reset keys. A nearby
// mesh alone does not imply a collider. Require two approaches, a retreat,
// and agreement with the normal and vertical extent of a stationary face.
import {collectWalkGeometry,fitWalkSurface} from './native-walk-surface.mjs';

const distance=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);
const dot=(a,b,n)=>(b.x-a.x)*n.x+(b.z-a.z)*n.z;
const round=x=>Math.round(x*1e6)/1e6;
function basis(move,yaw){
  return {x:move.x*Math.cos(yaw)+move.z*Math.sin(yaw),z:move.z*Math.cos(yaw)-move.x*Math.sin(yaw)};
}

export function confirmWall(walls,trial,unit,dt,clearance=0){
  const {outward,again,axis}=trial;
  if(outward.length<10||again.length<10)return;
  const stride=unit*dt,epsilon=stride*.42;
  let best,bestScore=Infinity;
  for(const w of walls){
    const dx=w.x1-w.x0,dz=w.z1-w.z0,length=Math.hypot(dx,dz);
    if(!(length>stride*2&&w.top>w.bottom))continue;
    const start={x:w.x0,z:w.z0},tangent={x:dx/length,z:dz/length};
    const normal={x:-tangent.z,z:tangent.x};
    if(dot(start,outward[0],normal)<0){normal.x*=-1;normal.z*=-1;}
    const approach=-(axis.x*normal.x+axis.z*normal.z);
    if(approach<.55)continue;
    const radii=[];
    let valid=true;
    for(const trip of [outward,again]){
      const at=trip.at(-1),tail=trip.at(-7),u=dot(start,at,tangent);
      const gap=dot(start,at,normal);
      if(gap< -epsilon||gap>unit*.38||u<0||u>length||
         at.y-clearance>w.top+epsilon||at.y<w.bottom-epsilon||
         Math.abs(dot(tail,at,normal))>epsilon||
         dot(at,trip[0],normal)<stride*2){valid=false;break;}
      radii.push(gap);
    }
    if(!valid||Math.abs(radii[0]-radii[1])>stride*1.25)continue;
    const radius=Math.max(0,(radii[0]+radii[1])*.5);
    // Prefer a continuous wall over trim protruding from the wall. A
    // short nearby face can otherwise hide the support beyond its ends.
    const score=(radius+stride)/Math.min(length,unit,Math.max(unit*.1,w.top-w.bottom));
    if(score<bestScore){
      bestScore=score;
      best={...w,nx:round(normal.x),nz:round(normal.z),radius:round(radius)};
    }
  }
  return best;
}

export function probeCharacterWalk({scene,actor,profile,dt,run,step,pose,view,origin,verified=[],initial=[],survey={}}){
  if(!actor||!scene?.traverseVisible||!scene?.updateMatrixWorld||!view||!(dt>0&&dt<=.1))return;
  const unit=profile.speed;
  if(!(unit>0&&Number.isFinite(unit)))return;
  const moves=profile.keys.filter(k=>Math.abs(k.x)+Math.abs(k.z)===1);
  const back=k=>moves.find(v=>v.x===-k.x&&v.z===-k.z);
  if(moves.length<4||!moves.every(back))return;
  // The activated page advances performance.now and Date.now with simulated
  // input time. Keep the work budget on wall time, separately from tick count.
  const started=new Date().getTime(),staticFrames=new Map();
  scene.updateMatrixWorld(true);
  scene.traverseVisible(o=>{
    if(o.isMesh&&o.matrixWorld?.elements&&staticFrames.size<24000)staticFrames.set(o,o.matrixWorld.elements.slice());
  });
  if(!staticFrames.size)return;
  const trials=[],samples=verified.slice();
  let budget=880,leg=0;
  const stride=unit*dt,settle=Math.min(18,Math.max(4,Math.ceil((profile.response||0)*3/dt)));
  const timeout=()=>new Date().getTime()-started>3600;
  function march(key,n,pass){
    const rows=[pose(actor)];leg++;
    if((budget-=n)<0||timeout())throw Error('walk budget');
    run([key.code],n,()=>{
      const p=pose(actor),prev=rows.at(-1);
      if(!Number.isFinite(p.x+p.y+p.z)||distance(p,prev)>stride*2.2||Math.abs(p.y-prev.y)>unit*.4)
        throw Error('discontinuous travel');
      rows.push(p);samples.push({x:p.x,y:p.y,z:p.z,pass,run:leg});
    });
    return rows;
  }
  function rest(){
    if((budget-=settle)<0||timeout())throw Error('walk budget');
    step(settle);
  }
  const home=pose(actor),yaw=pose(view).yaw;
  const keys=[...new Map(moves.map(k=>[[k.x,k.z].join(),k])).values()];
  // Revisit the spawn side first when previous probes ended far from it.
  if(origin)keys.sort((a,b)=>dot(home,origin,basis(b,yaw))-dot(home,origin,basis(a,yaw)));
  try{for(const key of keys.slice(0,4)){
    if(budget<2*settle+48||timeout())break;
    const heading=pose(view).yaw,axis=basis(key,heading);
    const n=Math.min(88,Math.max(18,Math.round(1.35/dt)),Math.floor((budget-settle*2-4)/2));
    const outward=march(key,n,-1),p=outward.at(-1);
    const straight=Math.abs(Math.sin(pose(view).yaw-heading))<=.05;
    const moving=dot(outward.at(-7),p,axis)/(6*stride);
    const distanceOut=dot(outward[0],p,axis);
    rest();
    if(straight&&moving<.62&&distanceOut>stride*2&&budget>=n+64+settle*3){
      const retreat=Math.max(11,settle+5);
      march(back(key),retreat,1);rest();
      const again=march(key,retreat+12,-1);rest();
      trials.push({axis,outward,again});
    }
    const homeward=Math.max(7,Math.min(n,Math.round(dot(outward[0],pose(actor),axis)/stride)));
    if(budget<homeward+settle||timeout())break;
    march(back(key),homeward,1);rest();
  }}catch(error){survey.stopped=error.message;}
  Object.assign(survey,{frames:samples.length,legs:leg,trials:trials.length,elapsed:new Date().getTime()-started});
  if(samples.length<24)return;
  const bounds={l:Infinity,r:-Infinity,min:Infinity,max:-Infinity};
  for(const p of [...samples,...initial]){
    bounds.l=Math.min(bounds.l,p.x-unit*.4);bounds.r=Math.max(bounds.r,p.x+unit*.4);
    bounds.min=Math.min(bounds.min,p.z-unit*.4);bounds.max=Math.max(bounds.max,p.z+unit*.4);
  }
  const geometry=collectWalkGeometry(scene,bounds,unit,{actor,staticFrames});
  Object.assign(survey,{triangles:geometry.faces.length,planes:geometry.walls.length});
  const area={sections:[],obstacles:[],walls:[]};
  const fit=(rows,bob=false,paired=false)=>fitWalkSurface(scene,area,rows,unit,dt,[origin||home],
    {actor,geometry,bob,paired});
  let surface=fit(samples);
  if(!surface&&profile.firstPerson)surface=fit(samples,true);
  // Crossing a shoreline, entering a different mode, or leaving the
  // measured region need not discard the validated pair at the spawn.
  if(!surface&&verified.length>=24){
    surface=fit(verified);
    if(!surface&&profile.firstPerson)surface=fit(verified,true);
  }
  if(!surface&&profile.firstPerson&&initial.length>=24&&verified.length>=24){
    // A different stride phase can expose the same seams on a planked
    // floor. Repeat the fit with the first independent input pair and
    // keep only surfaces also supported by the later pass.
    surface=fit([...initial,...verified],true,true);
  }
  if(surface)area.surface=surface;
  for(const trial of trials){
    const wall=confirmWall(geometry.walls,trial,unit,dt,surface?.eyeHeight);
    if(wall&&!area.walls.some(w=>w.x0===wall.x0&&w.z0===wall.z0&&w.x1===wall.x1&&w.z1===wall.z1))
      area.walls.push(wall);
  }
  if(area.walls.length||surface)return area;
}
