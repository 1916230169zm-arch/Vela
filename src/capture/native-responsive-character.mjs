// In an already activated scene, probe local travel around the current
// spawn only. A short run is not evidence of global bounds or collision.
import {characterKeys,eventKey,probeKeyCodes} from './native-probe-keys.mjs';

const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const median=a=>a.sort((x,y)=>x-y)[a.length>>1];
const wrap=a=>Math.atan2(Math.sin(a),Math.cos(a));
const length=v=>Math.hypot(v.x,v.z);
const delta=(a,b)=>({x:b.x-a.x,z:b.z-a.z});
const dot=(a,b)=>a.x*b.x+a.z*b.z;
const direction=v=>Math.atan2(v.x,v.z);
const round=x=>Math.round(x*1e6)*1e-6;
function rotate({x,z},angle){
  const c=Math.cos(angle),s=Math.sin(angle);
  return {x:x*c+z*s,z:z*c-x*s};
}

// Press plus coast estimates speed for a symmetric velocity response.
// When braking and starting differ, derive cruise speed from several
// disjoint windows entirely inside the sustained walk instead.
export function cruiseSpeed(samples,dt,estimate){
  const span=Math.max(3,Math.round(.1/dt)),speeds=[];
  for(let i=span;i<samples.length;i+=span){
    speeds.push(length(delta(samples[i-span],samples[i]))/(span*dt));
  }
  if(speeds.length<4)return estimate;
  const pace=median(speeds);
  if(!(pace>estimate*.6&&pace<estimate*1.5))return estimate;
  if(speeds.filter(v=>Math.abs(v/pace-1)<.05).length<speeds.length*.7)return estimate;
  return round(pace);
}

// Two opposite press/release probes distinguish a capped acceleration
// from exponential easing. Verify every speed, including the first input
// tick, the sustained plateau and the last braking tick.
export function inferRamp(forward,reverse,held,dt,cruise){
  if(!(dt>0&&dt<=.1&&cruise>0&&held>=8))return;
  const hz=Math.round(1/dt);
  if(Math.abs(hz*dt-1)>.00001)return;
  const passes=[];
  for(const rows of [forward,reverse]){
    if(rows.length<held+6)return;
    const span=delta(rows[0],rows[held]),distance=length(span);
    if(!(distance>cruise*held*dt*.55))return;
    const axis={x:span.x/distance,z:span.z/distance};
    const speeds=[];
    for(let i=1;i<rows.length;i++){
      const move=delta(rows[i-1],rows[i]);
      if(!(Math.abs(move.x*axis.z-move.z*axis.x)<cruise*dt*.035))return;
      speeds.push(dot(axis,move)/dt);
    }
    passes.push({axis,speeds});
  }
  if(dot(passes[0].axis,passes[1].axis)>-.985)return;
  const s=passes[0].speeds;
  const start=s[0],stop=cruise-s[held];
  if(!(start>0&&stop>0&&start<cruise*.58&&stop<cruise*.58))return;
  if(Math.abs(start-stop)<Math.max(start,stop)*.12)return;
  for(const {speeds} of passes){
    if(speeds.at(-2)>cruise*.01||speeds[held-3]<cruise*.99)return;
    for(let i=0;i<speeds.length;i++){
      const expected=i<held?Math.min(cruise,(i+1)*start):Math.max(0,cruise-(i-held+1)*stop);
      if(!(Math.abs(expected-speeds[i])<cruise*.025))return;
    }
  }
  let distance=0;
  for(let i=1;i<=hz;i++)distance+=Math.min(cruise,start*i)*dt;
  for(let i=1;i<=s.length-held;i++)distance+=Math.max(0,cruise-stop*i)*dt;
  return {hz,acceleration:round(start/dt),braking:round(stop/dt),oneSecondDistance:round(distance)};
}

// Fit camera damping against the onset of an actual walk. A long run can
// change the camera's resting distance, biasing a velocity-only estimate.
export function followResponse(rows,dt,fallback){
  if(rows.length<12||!rows.every(r=>r.eye)||!(dt>0))return fallback;
  const a=rows[0],d=delta(a,rows.at(-1)),span=length(d);
  if(!(span>.05))return fallback;
  const axis={x:d.x/span,z:d.z/span};
  function cost(rate){
    const k=1-Math.exp(-dt*rate);
    let predicted=0,error=0;
    for(let i=1;i<rows.length;i++){
      predicted+=k*(dot(delta(a,rows[i]),axis)-predicted);
      error+=(predicted-dot(delta(a.eye,rows[i].eye),axis))**2;
    }
    return Math.sqrt(error/(rows.length-1))/span;
  }
  let best=fallback,loss=cost(fallback);
  const initial=loss;
  for(let k=1;k<97;k++){
    const rate=-Math.log1p(-k*.01)/dt,value=cost(rate);
    if(value<loss){loss=value;best=rate;}
  }
  return loss<.04&&loss<initial*.72?round(best):fallback;
}

// Take the very first pulse as a separate check on damping. Unlike
// subsequent pulses it starts with no preceding camera glide.
export function onsetRate(body,eye,ramp,cruise,fallback){
  if(!body||body.code!==eye?.code||body.held!==eye.held||body.held<4||!(fallback>0))return fallback;
  const motion=delta(body.a,body.b),d=length(motion),travel=delta(eye.a,eye.b);
  if(!(d>0&&dot(motion,travel)>.99*d*length(travel)))return fallback;
  const path=[];
  let pos=0;
  for(let i=1;i<=body.held;i++){
    pos+=Math.min(cruise,ramp.acceleration*i/ramp.hz)/ramp.hz;
    path.push(pos);
  }
  if(Math.abs(pos-d)>.02*d||length(travel)<.12*d||length(travel)>.95*d)return fallback;
  const predict=k=>path.reduce((a,b)=>a+k*(b-a),0);
  let l=0,h=1;
  for(let i=0;i<20;i++){
    const k=(l+h)/2;
    if(predict(k)<length(travel))l=k;else h=k;
  }
  const rate=-Math.log1p(-(l+h)*.5)*ramp.hz;
  return rate>fallback*.55&&rate<fallback*1.8?round(rate):fallback;
}

// A camera-centred backdrop is often an ordinary moving mesh. Verify a
// constant three-dimensional offset on every pulse before treating it as
// a view attachment. Turning or independently translating actors stay eligible.
function attachedToEye(actor,eye){
  if(!eye||actor.profile.turn)return false;
  const origin=actor.records[0].a,camera=eye.records[0].a;
  return actor.records.every((r,i)=>['a','b','c'].every(point=>{
    const a=r[point],c=eye.records[i][point];
    return Math.hypot(a.x-c.x-origin.x+camera.x,a.y-c.y-origin.y+camera.y,
      a.z-c.z-origin.z+camera.z)<.001;
  }));
}

// Derive the input basis from opposed motion pulses and a transverse
// direction. Camera drift, bob and non-responsive decorative roots should
// not count as input. Recheck each active mapping in camera coordinates.
export function inferTravel(records,dt){
  const moves=[];
  for(const row of records){
    const {a,b,c,code,view,held}=row;
    const full=delta(a,c),press=delta(a,b),tail=delta(b,c);
    const distance=length(full);
    if(!(distance>.035&&length(press)>.025&&Number.isFinite(distance)&&
      dot(press,full)>.91*length(press)*distance&&length(tail)<distance*.64))continue;
    const local=rotate(full,-view),x=local.x/distance,z=local.z/distance;
    if(Math.min(Math.abs(x),Math.abs(z))>.24)continue;
    const axis=Math.abs(x)>Math.abs(z)?{x:Math.sign(x),z:0}:{x:0,z:Math.sign(z)};
    const heading=wrap(b.yaw-direction(press));
    const speed=distance/(dt*held);
    moves.push({code,...axis,heading,speed,lag:Math.max(0,dot(tail,full)/distance**2)*dt*held});
  }
  if(!moves.length)return;
  const speed=median(moves.map(k=>k.speed));
  const stable=moves.filter(m=>Math.abs(m.speed/speed-1)<.17);
  if(new Set(stable.map(k=>k.x+','+k.z)).size!==4)return;
  const unique=stable.filter((k,i)=>stable.findIndex(o=>o.x===k.x&&o.z===k.z)===i);
  const yaw=Math.atan2(unique.reduce((n,m)=>n+Math.sin(m.heading),0),unique.reduce((n,m)=>n+Math.cos(m.heading),0));
  const turn=unique.every(k=>Math.abs(wrap(k.heading-yaw))<.31);
  const lag=median(stable.map(m=>m.lag));
  return {keys:stable.map(({code,x,z})=>({code,x,z})),speed:round(median(stable.map(m=>m.speed))),
    response:lag<.002?0:round(dt/Math.log1p(dt/lag)),turn,heading:turn?round(yaw):0};
}

export function inferJump(samples,dt){
  if(samples.length<13||!samples.every(Number.isFinite))return;
  // A queued input can remain on the floor until another action ends.
  // Keep a bounded, level prefix separate from the actual launch. Never
  // trim a crouch, stair, elevation change or previous airborne movement.
  const moving=samples.findIndex(y=>Math.abs(y-samples[0])>.002);
  if(moving>2&&samples[moving]>samples[0]&&(moving-1)*dt<=.45){
    const lead=moving-1,fit=inferJump(samples.slice(lead),dt);
    if(fit&&!fit.lead)return {...fit,lead};
  }
  const h=samples.map(y=>y-samples[0]),height=Math.max(...h),top=h.indexOf(height);
  if(!(height>.12&&top>=4&&top<h.length-5))return;
  const end=h.findIndex((v,i)=>i>top&&v<height*.045);
  if(end<0||Math.abs(top/end-.5)>.15||h.slice(end).some(v=>Math.abs(v)>height*.21))return;
  const duration=end*dt;
  let error=0;
  for(let i=1;i<end;i++){
    const t=i/end;
    error+=Math.abs(h[i]/height-4*t*(1-t));
  }
  if(error/end>.085)return;
  return {height:round(height),duration:round(duration)};
}

const dotQ=(a,b)=>a[3]*b[3]+a[4]*b[4]+a[5]*b[5]+a[6]*b[6];
function difference(a,b){
  return (a[0]-b[0])**2+(a[1]-b[1])**2+(a[2]-b[2])**2+2*Math.max(0,1-Math.abs(dotQ(a,b)));
}

// Joint samples contain only local positions and quaternions. Find a
// common recurrence on at least two distinct joints, checking all overlapping
// cycles. Exclude idle-only motion, nonrepeating attachments and static parts.
export function inferStride(channels,dt){
  const moving=[];
  for(const {node,frames,idle} of channels){
    if(frames.length<40)continue;
    const spread=frames.reduce((v,r)=>v+difference(r,frames[0]),0)/frames.length;
    const still=idle.length?Math.max(...idle.map(r=>difference(idle[0],r))):0;
    if(spread>Math.max(.000025,still*1.5)&&Number.isFinite(spread))moving.push({node,frames,spread});
  }
  if(moving.length<2)return;
  moving.sort((a,b)=>b.spread-a.spread);moving.length=Math.min(64,moving.length);
  const count=Math.min(...moving.map(t=>t.frames.length));
  function score(channel,period){
    const {frames,spread}=channel;
    let error=0;
    for(let i=period;i<count;i++)error+=difference(frames[i],frames[i-period]);
    return error/((count-period)*spread);
  }
  let best=Infinity,period=0;
  for(let k=Math.max(5,Math.floor(.18/dt));k<=count/2;k++){
    const errors=moving.slice(0,14).map(t=>score(t,k)).sort((a,b)=>a-b);
    const cost=errors.slice(0,Math.max(2,Math.ceil(errors.length*.6))).reduce((a,b)=>a+b,0);
    if(cost<best*.82){best=cost;period=k;}
  }
  if(!period)return;
  const joints=moving.filter(t=>score(t,period)<.16).map(t=>{
    const data=[];
    for(const row of t.frames.slice(0,period))data.push(...row.map(round));
    return {node:t.node,data};
  });
  if(joints.length>=2)return {period:round(period*dt),frames:period,joints};
}

// Non-looping poses need a quiet baseline and a measurable recovery.
// Discard unrelated idle movement, one-frame glitches and permanent state
// changes. Sample at half rate, keeping both endpoints of the measured event.
export function inferAction(channels,dt,landing=0){
  const selected=[];
  for(const {node,idle,frames,peer} of channels){
    if(frames.length<12||idle.length<4||!frames.every(a=>a.every(Number.isFinite)))continue;
    const base=frames[0],noise=Math.max(...idle.map(a=>difference(a,base)));
    const energy=frames.map(a=>difference(a,base)),peak=Math.max(...energy);
    if(!(peak>Math.max(.0005,noise*4)))continue;
    const threshold=Math.max(.0002,noise*2,peak*.035);
    const onset=energy.findIndex(v=>v>threshold);
    if(onset<1||onset>Math.ceil(.32/dt)||energy.filter(v=>v>threshold).length<3)continue;
    const settled=Math.max(...energy.slice(-4))<Math.max(peak*.18,noise*3);
    if(!settled&&!landing)continue;
    selected.push({node,frames,peak,peer,last:energy.findLastIndex(e=>e>threshold)});
  }
  if(!selected.length||(!landing&&selected.every(t=>t.peer)))return;
  selected.sort((a,b)=>Number(!!a.peer)-Number(!!b.peer)||b.peak-a.peak);
  selected.length=Math.min(64,selected.length);
  const last=Math.min(...selected.map(t=>t.frames.length-1),
    Math.max(landing,...selected.map(t=>t.last))+5);
  const frames=Math.ceil(last/2)+1;
  const joints=selected.map(t=>{
    const data=[];
    for(let i=0;i<frames;i++)data.push(...t.frames[Math.round(i*last/(frames-1))].map(round));
    return {node:t.node,data};
  });
  return {period:round(last*dt),frames,joints};
}

// Sampling at the nearest key introduces up to two source ticks of
// disagreement for clips with different decimation phases. Interpolate
// antipodal quaternion samples in the same hemisphere before comparing.
function clipPose(clip,j,t){
  const u=clamp(t/clip.period,0,1)*(clip.frames-1),i=Math.min(clip.frames-2,Math.floor(u))*7;
  const w=u-i/7,a=j.data.slice(i,i+7),b=j.data.slice(i+7,i+14);
  const sign=dotQ(a,b)<0?-1:1;
  for(let k=0;k<7;k++)a[k]+=(b[k]*(k>=3?sign:1)-a[k])*w;
  const len=Math.hypot(a[3],a[4],a[5],a[6]);
  for(let k=3;k<7;k++)a[k]/=len;
  return a;
}

// Two different inter-press delays must lead to the same buffered motion.
// Compare against the single press before and after the second edge. A
// simple restart, a still pose, and unrelated idle motion are insufficient.
export function inferRepeat(single,a,b,dt,second=single){
  if(!single||!a?.clip||!b?.clip||!(dt>0&&a.at>=3&&b.at>a.at&&b.at*dt<single.period))return;
  if(a.clip.code!==single.code||b.clip.code!==single.code)return;
  const mixed=second!==single;
  if(mixed&&(!second?.code||second.code===single.code||a.second!==second.code||b.second!==second.code||
      b.at-a.at<3||Math.abs(a.clip.period-b.clip.period)>3*dt))return;
  const end=Math.min(a.clip.period,b.clip.period);
  if(end<(b.at+8)*dt||Math.abs(a.clip.period-b.clip.period)>end*.45)return;
  // A mixed edge is only safe if the two runs agree about translation
  // and facing. Avoid importing incidental knockback or a transient turn.
  if(mixed){
    const x={data:a.clip.root},y={data:b.clip.root};
    if(x.data?.length!==a.clip.frames*7||y.data?.length!==b.clip.frames*7)return;
    for(let i=0;i*dt<=end;i++){
      const p=clipPose(a.clip,x,i*dt),q=clipPose(b.clip,y,i*dt);
      if(!(difference(p,q)<.0025+.0025*(p[0]**2+p[1]**2+p[2]**2)))return;
    }
  }
  let hits=0;
  for(const j of single.joints){
    const x=a.clip.joints.find(r=>r.node===j.node),y=b.clip.joints.find(r=>r.node===j.node);
    const other=mixed?second.joints.find(r=>r.node===j.node):j;
    if(!x||!y||!other)continue;
    const start=clipPose(single,j,0);
    let peak=0,prefix=0,onset=0,separation=0,disagreement=0,restart=0;
    for(let i=0;i*dt<=end;i++){
      const p=clipPose(single,j,i*dt),q=clipPose(a.clip,x,i*dt),r=clipPose(b.clip,y,i*dt);
      peak=Math.max(peak,difference(p,start));
      // For a cross-action queue neither run should interrupt the original
      // pose before the later edge. Reject direct switches to the second
      // standalone clip even if its first few frames happen to match.
      if(i<=(mixed?b.at:a.at)){
        prefix+=difference(p,q)+difference(p,r);
        onset+=difference(p,start);
      }
      if(i<=b.at)continue;
      disagreement+=difference(q,r);
      separation+=Math.min(difference(p,q),difference(p,r));
      restart+=Math.min(difference(clipPose(second,other,(i-a.at)*dt),q),difference(clipPose(second,other,(i-b.at)*dt),r));
    }
    // The secondary pose can finish before the original recovery. Require
    // reproducible changes over multiple frames, distinct from replaying
    // the initial gesture at either measured press.
    if(peak>.0005&&onset>peak*.08&&prefix<onset*.48&&separation>peak*1.8&&
       restart>peak*.85&&disagreement<Math.min(separation,restart)*.38)hits++;
  }
  if(hits<2)return;
  const branch={start:round(a.at*dt),end:round(b.at*dt),matchedJoints:hits,clip:a.clip};
  if(mixed)branch.code=second.code;
  return branch;
}

// Only infer a delayed launch if two independent jump presses during a
// verified pose reproduce the same takeoff and the measured flight curve.
export function inferJumpTransition(action,jump,a,b,dt){
  if(!jump?.heights?.length||!action?.root||!(dt>0&&a.at>=3&&b.at-a.at>=3))return;
  const first=flight(a),second=flight(b);
  if(first==null||second==null||Math.abs(first-second)>1)return;
  const launch=Math.max(first,second);
  if(launch*dt>=action.period||launch<=b.at+1)return;
  return {code:action.code,start:round(a.at*dt),end:round(b.at*dt),launch:round(launch*dt)};
  function flight({at,y,channels}){
    const first=y.findIndex(v=>v-y[0]>.002)-1;
    if(first<at||first*dt>=action.period||y.slice(0,first+1).some(v=>Math.abs(v-y[0])>.002))return;
    const arc=inferJump(y.slice(first),dt);
    if(!arc||arc.lead||Math.abs(arc.duration-jump.duration)>dt*2||
       Math.abs(arc.height-jump.height)>jump.height*.1)return;
    for(let i=0;i<jump.heights.length;i++){
      if(!(Math.abs(y[first+i]-y[0]-jump.heights[i])<=jump.height*.15))return;
    }
    // A jump from an idle, interrupted or unrelated state is not a
    // transition. Require an animated prefix shared with the source action.
    let hits=0;
    for(const j of action.joints){
      const captured=channels.find(x=>x.node===j.node);
      if(!captured||captured.peer||captured.frames.length<=at)continue;
      let reference=0,error=0;
      const home=clipPose(action,j,0);
      for(let i=1;i<=at;i++){
        const v=clipPose(action,j,i*dt);
        reference+=difference(v,home);
        error+=difference(v,captured.frames[i]);
      }
      if(reference>.003&&error<reference*.35&&++hits===2)return first;
    }
  }
}

function withRoot(clip,code,roots,orientation,dt,speed){
  const end=Math.round(clip.period/dt),root=[];
  // Local root translation and orientation relative to the first pose.
  const [a,b,c,d]=orientation;
  for(let i=0;i<clip.frames;i++){
    const [x,y,z,u,v,w,s]=roots[Math.round(end*i/(clip.frames-1))];
    root.push(...[x,y,z,d*u-a*s-b*w+c*v,d*v+a*w-b*s-c*u,d*w-a*v+b*u-c*s,
      d*s+a*u+b*v+c*w].map(round));
  }
  if(!root.every(Number.isFinite)||Math.hypot(...root.slice(-7,-4))>speed*clip.period*3)return;
  return {...clip,code,root};
}

// Use camera deltas in the camera's original horizontal frame. The original
// smoothing is already present in these samples, so playback adds the curve
// once, after normal ground following. Remove slow residual drift at the seam.
export function jumpCamera(eyes,height,dt,rest){
  const start=eyes[0],last=eyes.length-1;
  if(last<12||!(height>0))return;
  const rows=eyes.map(e=>{
    const d=rotate(delta(start,e),-start.yaw);
    return [d.x,e.y-start.y,d.z,wrap(e.pitch-start.pitch)];
  });
  const extent=r=>Math.hypot(r[0],r[1],r[2],height*r[3]);
  if(rows.some(r=>!(extent(r)<height*1.8)||Math.abs(r[3])>.65)||extent(rows[last])>height*.3)return;
  // If the camera rig has changed distance since spawn (for example a
  // variable boom), keep the measured takeoff framing through the arc.
  // Ease both endpoints back to the ground rig so a second jump won't drift.
  const offset=rest&&rotate(delta(rest,start),-start.yaw);
  const shift=rest&&[offset.x,start.y-rest.y,offset.z,wrap(start.pitch-rest.pitch)];
  const useShift=shift&&extent(shift)<height*1.4&&Math.abs(shift[3])<.35;
  const data=rows.flatMap((r,i)=>{
    const t=clamp(Math.min(i,last-i)*dt/.18,0,1),fade=t*t*(3-2*t);
    return r.map((v,k)=>round(useShift?(v+shift[k])*fade:v-i/last*rows[last][k]));
  });
  if(data.some(x=>Math.abs(x)>.002))return {period:round(last*dt),data};
}

// Sibling meshes that were proven to follow the avatar become children on
// import. Express their measured pose in that same local coordinate frame.
function actionSampler(actor,channels,followers){
  const joints=channels.map(t=>({node:t.node,o:t.j,idle:[],frames:[]}));
  const peers=followers.map(t=>({node:t.node,o:t.o,peer:true,idle:[],frames:[]}));
  const inverse=peers.length&&actor.matrix?.clone?.(),matrix=inverse&&inverse.clone();
  const tmp=inverse&&{position:actor.position.clone(),quaternion:actor.quaternion.clone(),scale:actor.scale.clone()};
  return {all:[...joints,...peers],read(slot){
    for(const t of joints)t[slot].push(sample(t.o));
    if(!inverse)return;
    if(actor.matrixAutoUpdate!==false)actor.updateMatrix();
    inverse.copy(actor.matrix).invert();
    for(const t of peers){
      if(t.o.matrixAutoUpdate!==false)t.o.updateMatrix();
      matrix.multiplyMatrices(inverse,t.o.matrix).decompose(tmp.position,tmp.quaternion,tmp.scale);
      t[slot].push(sample(tmp));
    }
  }};
}

// Some engines keep cloth or equipment beside the skeleton in scene space.
// A shared parent, matching motion over independent directions AND a long
// walk are required. Distance to a character alone never establishes ownership.
export function attachedMotion(history,travel){
  if(history.length<5||!(travel>0))return false;
  const first=history[0],radius=travel*.28;
  if(history.some(s=>!Number.isFinite(s.x+s.y+s.z)||Math.hypot(s.x,s.z)>radius||Math.abs(s.y)>travel*.6))return false;
  const tolerance=Math.max(.001,travel*.1);
  return history.every(s=>Math.hypot(s.x-first.x,s.y-first.y,s.z-first.z)<tolerance);
}
export function bindFollowers(writer,profile){
  if(!profile?.attachments?.length||!writer.T?.Matrix4||!writer.nodes)return 0;
  const rows=new Map(writer.nodes.map(n=>[n.id,n])),body=rows.get(profile.node);
  if(!body?.matrix)return 0;
  const matrix=new writer.T.Matrix4().fromArray(body.matrix);
  if(Math.abs(matrix.determinant())<1e-9)return 0;
  const inverse=matrix.invert(),bound=new Set();
  for(const key of profile.attachments){
    const row=rows.get(key);
    if(!row?.matrix||row.parent!==body.parent||row===body||row.kind!=='mesh'||row.instanced||
       writer.actions.some(a=>a.node===key))continue;
    const local=new writer.T.Matrix4().fromArray(row.matrix).premultiply(inverse).toArray();
    if(!local.every(Number.isFinite))continue;
    row.matrix=local;row.parent=body.id;bound.add(key);
  }
  writer.attachmentNodes=bound;
  return bound.size;
}

function sample(o){
  const {x,y,z}=o.position,q=o.quaternion;
  return [x,y,-z,-q.x,-q.y,q.z,q.w];
}
// A manually managed Object3D may never update its position property.
export function peerPosition(o){
  const m=o.matrixAutoUpdate===false&&o.matrix?.elements;
  if(!m||m.length!==16)return pose(o);
  return {x:m[12],y:m[13],z:-m[14]};
}
function pose(o){
  const {x,y,z}=o.position,q=o.quaternion;
  return {x,y,z:-z,yaw:Math.atan2(-2*(q.w*q.y+q.x*q.z),1-2*(q.x*q.x+q.y*q.y)),
    pitch:-Math.asin(clamp(2*(q.w*q.x-q.y*q.z),-1,1))};
}

// Transform mutations are local to this terminal measurement pass. Restore
// them before the capture pipeline resumes, including on rejected fits.
export async function probeActivatedCharacter(writer,scene,camera,{win,app}){
  const cameraNode=writer.objects.get(camera),renderer=app?.renderer,canvas=renderer?.domElement;
  if(!cameraNode||!canvas?.isConnected||!camera.isPerspectiveCamera||!win?.__threeUnityStep||
    app.camera!==camera||app.scene!==scene||writer.authoredClipProperties?.has(camera))return;
  const candidates=await probeKeyCodes(win);
  const restore=[];
  const saved=renderer.render,dt=1/60;
  const pressed=new Set();
  const input=(code,on)=>{
    if(on)pressed.add(code);else pressed.delete(code);
    if(code==='Mouse0'||code==='Mouse1'){
      const button=code==='Mouse1'?2:0,rect=canvas.getBoundingClientRect?.();
      const opts={button,buttons:on?button?2:1:0,bubbles:true,cancelable:true,
        clientX:rect?rect.left+rect.width/2:0,clientY:rect?rect.top+rect.height/2:0};
      const suffix=on?'down':'up';
      if(win.PointerEvent)canvas.dispatchEvent(new win.PointerEvent('pointer'+suffix,
        {...opts,pointerType:'mouse',pointerId:1,isPrimary:true}));
      canvas.dispatchEvent(new win.MouseEvent('mouse'+suffix,opts));
      if(!on&&button===0)canvas.dispatchEvent(new win.MouseEvent('click',opts));
      return;
    }
    canvas.dispatchEvent(new win.KeyboardEvent(on?'keydown':'keyup',{code,key:eventKey(code),bubbles:true,cancelable:true,
      shiftKey:pressed.has('ShiftLeft')||pressed.has('ShiftRight')}));
  };
  let tick=0,budget=1100;
  const step=(n=1)=>{
    for(let i=0;i<n;i++){
      if(++tick>budget)throw Error('角色动作复测超出帧预算');
      if(win.__threeUnityStep(tick*1000*dt+.01)===false)throw Error('角色动作时钟已停止');
    }
  };
  function run(keys,n,callback){
    try{
      for(const code of keys)input(code,true);
      for(let i=0;i<n;i++){step();callback?.(i);}
    }finally{for(const code of keys)input(code,false);}
  }
  const objects=[],original=new Map();
  for(const [o,node] of writer.objects){
    if(!o?.position||!o.quaternion||!o.scale)continue;
    const p=o.position.clone(),q=o.quaternion.clone(),s=o.scale.clone(),visible=o.visible;
    const manual=o.matrixAutoUpdate===false&&o.matrix?.clone?.();
    restore.push(()=>{
      o.position.copy(p);o.quaternion.copy(q);o.scale.copy(s);o.visible=visible;
      if(manual){o.matrix.copy(manual);o.matrixWorldNeedsUpdate=true;}
    });
    if(o===camera||o===scene||!visible||o.isLight||o.isBone||o.isInstancedMesh||o.isSprite||
      writer.authoredClipProperties?.has(o))continue;
    let ancestor=o.parent,depth=0;
    while(ancestor&&ancestor!==scene&&ancestor.visible&&++depth<=5)ancestor=ancestor.parent;
    if(ancestor!==scene)continue;
    objects.push({o,node,depth});
  }
  objects.sort((a,b)=>a.depth-b.depth||b.o.children.length-a.o.children.length);
  objects.length=Math.min(objects.length,1800);
  objects.push({o:camera,node:cameraNode,depth:0});
  const startFov=camera.fov;
  try{
    const skip=()=>{};
    renderer.render=skip;
    async function reference(name){
      renderer.render=saved;
      try{step();await writer.options.sourceFrame(name,canvas);}
      finally{renderer.render=skip;}
    }
    step(5);
    for(const target of objects)original.set(target,pose(target.o));
    step(8);
    const stable=objects.filter(t=>length(delta(original.get(t),pose(t.o)))<.012||t.o===camera);
    for(const t of stable)t.records=[];
    const trials=[],eyePaths=new Map();
    const before=pose(camera);
    async function pulse(code){
      const a=stable.map(t=>pose(t.o)),view=pose(camera).yaw;
      const frames=[pose(camera)],read=()=>frames.push(pose(camera));
      if(code==='KeyW'&&writer.options?.sourceFrame){
        try{input(code,true);for(let i=0;i<15;i++){step();read();}await reference('walk');read();}
        finally{input(code,false);}
      }else run([code],16,read);
      const b=stable.map(t=>pose(t.o));
      for(let i=0;i<18;i++){step();read();}
      eyePaths.set(code,frames);
      for(let i=0;i<stable.length;i++)stable[i].records.push({code,view,a:a[i],b:b[i],c:pose(stable[i].o),held:16});
      trials.push(code);
    }
    function choose(){
      const matches=stable.map(t=>({...t,profile:inferTravel(t.records,dt)})).filter(t=>t.profile);
      const eye=matches.find(t=>t.o===camera);
      const actors=matches.filter(t=>t.o!==camera&&!attachedToEye(t,eye));
      // A following eye can travel too. Prefer a turning articulated node
      // over a view response. Ambiguous unrelated moving actors are rejected.
      if(actors.length){
        const ranked=actors.filter(t=>t.profile.turn&&t.o.children.length);
        if(ranked.length===1)return ranked[0];
        if(actors.length===1)return actors[0];
        return;
      }
      return eye;
    }
    const groups=[['KeyW','KeyS','KeyA','KeyD'],['ArrowUp','ArrowDown','ArrowLeft','ArrowRight']];
    const extra=candidates.filter(c=>/^(Key[A-Z]|Digit\d)$/.test(c)&&!groups.flat().includes(c));
    if(extra.length)groups.push(extra.slice(0,8));
    let hit;
    for(const group of groups){
      for(const code of group)if(!trials.includes(code))await pulse(code);
      hit=choose();if(hit)break;
    }
    if(!hit){
      writer.warn?.('未能在 '+stable.length+' 个候选节点上确认成对方向输入，共复测 '+trials.length+' 个键。');
      return;
    }
    const {o,node,profile}=hit,firstPerson=o===camera;
    const directionKey=(x,z)=>profile.keys.find(k=>k.x===x&&k.z===z).code;
    const forward=directionKey(0,1),reverse=directionKey(0,-1),side=directionKey(1,0);
    // Check again after exploring independent directions, retaining only
    // the repeatable part of the response measured at this spawn.
    const peers=firstPerson||!profile.turn?[]:objects.filter(t=>t.o!==o&&t.o.parent===o.parent&&
      t.o.isMesh&&!t.o.isSkinnedMesh&&!t.o.children.length).map(t=>({...t,relative:[]}));
    function readPeers(){
      const root=pose(o);
      for(const t of peers){
        const part=peerPosition(t.o);
        t.relative.push({...rotate(delta(root,part),-root.yaw),y:part.y-root.y});
      }
    }
    readPeers();
    const verified=[];
    function verify(keys,n=18,pass=0){
      const p=pose(o),azimuth=pose(camera).yaw;
      const record=()=>{if(pass)verified.push({...pose(o),eye:pose(camera),pass,run:pass<0?-2:-1});};
      record();run(keys,n,record);
      if(pass){for(let i=0;i<18;i++){step();record();}}else step(18);
      readPeers();
      const v=rotate(delta(p,pose(o)),-azimuth),speed=length(v)/(n*dt);
      return {speed,x:v.x/length(v),z:v.z/length(v)};
    }
    const again=verify([forward],18,-1),against=verify([reverse],18,1);
    if(!(again.z>.89&&against.z<-.89&&Math.abs(again.speed/profile.speed-1)<.22&&
         Math.abs(against.speed/profile.speed-1)<.22)){
      writer.warn?.('角色正反向移动的复测速度或方向不一致。');return;
    }
    const diagonal=verify([side,forward]);
    if(!(diagonal.x>.38&&diagonal.z>.38&&diagonal.speed/profile.speed>.7&&diagonal.speed/profile.speed<1.7)){
      writer.warn?.('角色组合方向输入的位移未通过复测。');return;
    }
    profile.normalize=diagonal.speed/profile.speed<1.21;
    Object.assign(profile,{node,cameraNode,firstPerson});
    const channels=[],followers=[];
    if(firstPerson){
      const sprint=verify(['ShiftLeft',forward]),check=verify(['ShiftLeft',reverse]);
      const gain=(sprint.speed+check.speed)/(2*profile.speed);
      if(sprint.z>.9&&check.z<-.9&&gain>1.08&&gain<4&&Math.abs(sprint.speed/check.speed-1)<.09)
        profile.modifiers=[{code:'ShiftLeft',gain:round(gain)}];
    }else{
      const home=original.get(objects.find(t=>t.o===o));
      const idle=pose(camera);
      // Walking loops are measured on the live skeleton after initial
      // acceleration. A shared period must also reproduce a second stride.
      o.traverse(j=>{
        const id=writer.objects.get(j);
        if(j!==o&&id&&j.visible&&channels.length<180&&!writer.authoredClipProperties?.has(j)&&
            (!j.geometry||j.children.length||j.isBone))
          channels.push({j,node:id,frames:[],idle:[]});
      });
      for(let i=0;i<12;i++){step();for(const t of channels)t.idle.push(sample(t.j));}
      const pre=pose(o),view=pose(camera),ratios=[],cruise=[];
      let prev=view;
      run([forward],88,i=>{
        const now=pose(camera),body=pose(o),target=delta(pre,body),cam=delta(view,prev);
        const gap={x:target.x-cam.x,z:target.z-cam.z};
        if(length(gap)>.02)ratios.push(dot(delta(prev,now),gap)/dot(gap,gap));
        prev=now;
        if(i>=10){
          cruise.push(body);
          for(const t of channels)t.frames.push(sample(t.j));
        }
      });
      profile.speed=cruiseSpeed(cruise,dt,profile.speed);
      const approach=verified.filter(s=>s.pass<0),recede=verified.filter(s=>s.pass>0);
      const ramp=inferRamp(approach,recede,18,dt,profile.speed);
      if(ramp)profile.ramp=ramp;
      const travel=delta(pre,pose(o));
      step(18);
      const shift=delta(idle,pose(camera)),ratio=dot(travel,shift)/dot(travel,travel);
      if(length(travel)<profile.speed*.6){
        writer.warn?.('角色持续移动时受阻或发生了状态切换。');return;
      }
      if(ratio>.38&&ratio<1.8){
        profile.follow=true;
        const k=median(ratios.filter(r=>r>0&&Number.isFinite(r)));
        profile.followRate=k>0&&k<.99?round(-Math.log(1-k)/dt):0;
        if(ramp){
          const estimate=followResponse(approach.slice(0,19),dt,profile.followRate);
          profile.followRate=onsetRate(hit.records[0],objects.find(t=>t.o===camera)?.records?.[0],
            ramp,profile.speed,estimate);
        }
        profile.offset=rotate(delta(home,before),-before.yaw);
        profile.offsetY=before.y-home.y;
      }else if(length(shift)>.2){
        writer.warn?.('镜头变化与角色位移不符合可复测的跟随关系。');return;
      }
      profile.stride=inferStride(channels,dt);
      readPeers();
      followers.push(...peers.filter(t=>attachedMotion(t.relative,length(travel))));
      if(followers.length)profile.attachments=followers.map(t=>t.node);
      // Return near the proven starting region before testing individual
      // inputs. Long forward travel can leave us in a different interaction
      // state, and residual camera lag contaminates the takeoff measurement.
      if(profile.follow&&tick+150<budget){
        run([reverse],88);step(18);run([forward],3);step(30);
      }
      // A leaf mesh can be the entire animated part of a simple rig.
      o.traverse(j=>{
        const id=writer.objects.get(j);
        if(j!==o&&id&&j.visible&&j.geometry&&!j.children.length&&!j.isBone&&j.matrixAutoUpdate!==false&&
           !writer.authoredClipProperties?.has(j)&&channels.length<180)channels.push({j,node:id});
      });
    }
    // Test relative mouse input against a virtual lock. No actual desktop
    // pointer lock, cursor movement or synthetic click is required.
    {
      const doc=win.document,previous=Object.getOwnPropertyDescriptor(doc,'pointerLockElement');
      let testingLock=true,notified=false;
      try{
        try{Object.defineProperty(doc,'pointerLockElement',{configurable:true,get:()=>testingLock?canvas:null});}catch{}
        const look=(dx,dy)=>{
          if(win.PointerEvent)canvas.dispatchEvent(new win.PointerEvent('pointermove',
            {bubbles:true,pointerType:'mouse',pointerId:1,isPrimary:true,movementX:dx,movementY:dy}));
          canvas.dispatchEvent(new win.MouseEvent('mousemove',{bubbles:true,movementX:dx,movementY:dy}));
          step(22);return pose(camera);
        };
        function testLook(){
          const a=pose(camera),b=look(91,0),c=look(0,52),back=look(-91,-52);
          if(Math.abs(wrap(back.yaw-a.yaw))<.05&&Math.abs(back.pitch-a.pitch)<.035&&
            Math.abs(wrap(b.yaw-a.yaw))>.03&&Math.abs(c.pitch-b.pitch)>.018){
            profile.lookX=round(wrap(b.yaw-a.yaw)/91);profile.lookY=round((c.pitch-b.pitch)/52);
            return true;
          }
          return false;
        }
        const possible=firstPerson?extra:await characterKeys(win,candidates);
        const triggers=possible.filter(c=>/^(Key[A-Z]|Digit\d|Shift(?:Left|Right))$/.test(c)&&
          !profile.keys.some(k=>k.code===c)&&!groups.slice(0,2).flat().includes(c));
        const codes=firstPerson?['Space',...triggers.slice(0,1)]:
          ['Space',...triggers.slice(0,1),'Mouse0',...triggers.slice(1,2),'Mouse1',...triggers.slice(2,7)];
        budget=tick+940;
        const actions=[];
        for(const code of codes){
          if(tick+94>budget||actions.length>=6)break;
          const capture=actionSampler(o,channels,followers.slice(0,64));
          if(!firstPerson)for(let i=0;i<10;i++){step();capture.read('idle');}
          const y=[],eyes=[],roots=[],base=pose(o),orientation=sample(o).slice(3);
          const observe=()=>{
            capture.read('frames');y.push(o.position.y);eyes.push(pose(camera));
            const root=pose(o),d=rotate(delta(base,root),-base.yaw);
            roots.push([d.x,root.y-base.y,d.z,...sample(o).slice(3)]);
          };
          observe();run([code],2,observe);
          let requested=false;
          for(let i=0;i<80;i++){
            const rise=code==='Space'&&!requested?y.findIndex(v=>v-y[0]>.002):-1;
            if(rise>0&&i===17+rise-1&&writer.options?.sourceFrame){
              requested=true;await reference('jump');
            }
            else step();
            observe();
            if(i===(code==='Space'?28:12)&&Math.max(...y)-y[0]<.05&&!capture.all.some(t=>
                t.frames.some(r=>difference(r,t.frames[0])>.0005)))break;
          }
          const jump=inferJump(y,dt);
          if(jump&&!profile.jump){
            if(jump.lead){
              const lead=jump.lead;
              const at=rotate({x:roots[lead][0],z:roots[lead][2]},base.yaw);
              base.x+=at.x;base.z+=at.z;base.y+=roots[lead][1];
              y.splice(0,lead);eyes.splice(0,lead);
              for(const t of capture.all)t.frames.splice(0,lead);
            }
            profile.jump={code,...jump};
            const heights=eyes.map(e=>e.y),peak=Math.max(...heights)-heights[0],t=heights.indexOf(Math.max(...heights));
            if(profile.follow&&peak>jump.height*.05&&peak<jump.height*1.4&&t>2&&t<eyes.length-2&&
              Math.abs(heights.at(-1)-heights[0])<peak*.35)profile.jump.viewHeight=round(peak);
            const landing=Math.round(jump.duration/dt);
            profile.jump.heights=y.slice(0,landing+1).map((v,i)=>i===landing?0:round(v-y[0]));
            if(profile.follow){
              const offset=rotate(profile.offset,eyes[0].yaw);
              profile.jump.cameraTrack=jumpCamera(eyes,jump.height,dt,{x:base.x+offset.x,z:base.z+offset.z,
                y:base.y+profile.offsetY,pitch:before.pitch});
            }
            profile.jump.clip=inferAction(capture.all,dt,landing);
            if(profile.jump.clip)profile.jump.clip.code=code;
            if(firstPerson)break;
          }else if(!firstPerson&&!jump){
            const clip=inferAction(capture.all,dt);
            if(!clip)continue;
            const action=withRoot(clip,code,roots,orientation,dt,profile.speed);
            if(action)actions.push(action);
          }
        }
        if(actions.length)profile.actions=actions;
        budget=tick+186;
        if(firstPerson||profile.follow){
          // Require a genuine difference between free movement and a
          // virtual lock. Unconditionally responsive pages stay drag-only.
          const locked=testLook();
          if(doc.pointerLockElement===canvas){
            testingLock=false;
            const a=pose(camera),b=look(91,52),back=look(-91,-52);
            const quiet=[b,back].every(p=>Math.abs(wrap(p.yaw-a.yaw))<.012&&Math.abs(p.pitch-a.pitch)<.009);
            testingLock=true;
            if(quiet&&locked)profile.pointerLock=true;
            // Some apps cache the state on pointerlockchange instead of
            // reading it for every movement. No OS cursor request is made.
            if(quiet&&!locked&&typeof doc.dispatchEvent==='function'&&typeof win.Event==='function'){
              notified=true;
              doc.dispatchEvent(new win.Event('pointerlockchange'));
              if(testLook())profile.pointerLock=true;
            }
          }
        }
        // The terrain survey can leave the character moving or outside the
        // original interaction region. Check buffered edges while the same
        // virtual pointer lock is still in effect and before that survey.
        const primary=actions.find(a=>a.period>=.28&&a.period<=1.4&&a.joints.length>=2);
        if(primary){
          budget=tick+700;
          const survey=profile.actionSurvey={code:primary.code,attempts:[]};
          const n=primary.period/dt;
          const early=Math.max(3,Math.round(n*.17)),late=Math.max(early+3,Math.round(n*.31));
          const pair=(at,second,horizon=138)=>{
            const capture=actionSampler(o,channels,followers.slice(0,64));
            step(16);
            for(let i=0;i<10;i++){step();capture.read('idle');}
            const base=pose(o),orientation=sample(o).slice(3),roots=[],y=[];
            const jump=second===profile.jump?.code;
            const read=()=>{
              if(!jump||y.length<=at)capture.read('frames');
              const root=pose(o);y.push(root.y);
              if(jump)return;
              const d=rotate(delta(base,root),-base.yaw);
              roots.push([d.x,root.y-base.y,d.z,...sample(o).slice(3)]);
            };
            read();
            run([primary.code],2,read);run([],at-2,read);
            run([second],2,read);run([],horizon-at-2,read);
            const row={second,at};
            survey.attempts.push(row);
            if(jump){
              row.rise=y.findIndex(v=>v-y[0]>.002);
              return {at,y,channels:capture.all};
            }
            const fit=inferAction(capture.all,dt);
            const clip=fit&&withRoot(fit,primary.code,roots,orientation,dt,profile.speed);
            row.seconds=clip?.period||0;row.joints=clip?.joints.length||0;
            return {at,clip,second};
          };
          try{
            const a=pair(early,primary.code);
            if(a.clip){
              const branch=inferRepeat(primary,a,pair(late,primary.code),dt);
              if(branch)profile.repeats=[branch];
            }
            const jump=profile.jump;
            if(jump?.code&&jump.code!==primary.code&&jump.duration+primary.period<132*dt&&
                primary.root.every((v,k)=>k%7!==1||Math.abs(v)<.002)){
              const first=pair(early,jump.code);
              if(first.y.findIndex(y=>y-first.y[0]>.002)>late+1&&first.y.some(y=>y-first.y[0]>.7*jump.height)){
                const change=inferJumpTransition(primary,jump,first,pair(late,jump.code),dt);
                if(change)profile.jumpTransitions=[change];
              }
            }
            // Use only remaining survey ticks. Prefer two measured actions
            // sharing articulated joints whose combined recovery can fit.
            for(const next of actions){
              if(next===primary||next.code===jump?.code||
                 next.joints.filter(j=>primary.joints.some(k=>k.node===j.node)).length<2)continue;
              const horizon=Math.ceil((primary.period+next.period)/dt)+6;
              if(tick+2*(26+horizon)>budget)continue;
              const start=pair(early,next.code,horizon);
              if(start.clip){
                const branch=inferRepeat(primary,start,pair(late,next.code,horizon),dt,next);
                if(branch)profile.chains=[branch];
              }
              break;
            }
          }catch{writer.warn?.('连续按键复测未完成，保留独立动作。');}
        }
      }finally{
        if(previous)Object.defineProperty(doc,'pointerLockElement',previous);else delete doc.pointerLockElement;
        // Restoring a virtual lock can pause a scene. Defer the release
        // notification until the independent ground survey has completed.
        if(notified)restore.unshift(()=>doc.dispatchEvent(new win.Event('pointerlockchange')));
      }
    }
    const survey={};
    try{
      budget=tick+960;
      const {probeCharacterWalk}=await import('./native-character-walk.mjs');
      const origin=original.get(objects.find(t=>t.o===o));
      const initial=firstPerson?[forward,reverse].flatMap((code,k)=>
        (eyePaths.get(code)||[]).map(p=>({...p,pass:k?1:-1,run:k-4}))):[];
      const area=probeCharacterWalk({scene,actor:o,profile,dt,run,step,pose,view:camera,origin,verified,initial,survey});
      if(area)profile.walkArea=area;
    }catch(error){survey.stopped=error.message;}
    profile.walkSurvey=survey;
    return profile;
  }finally{
    for(const code of pressed)input(code,false);
    renderer.render=saved;
    for(const f of restore)f();
    camera.fov=startFov;camera.updateProjectionMatrix();
    scene.updateMatrixWorld(true);camera.updateMatrixWorld(true);
  }
}
