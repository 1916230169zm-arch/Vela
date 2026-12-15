import test from 'node:test';
import assert from 'node:assert/strict';
import {cruiseSpeed,inferStride,inferTravel,inferJump,inferAction,jumpCamera,probeActivatedCharacter,inferRamp,followResponse} from '../src/capture/native-responsive-character.mjs';
import {characterKeys,sourceKeys} from '../src/capture/native-probe-keys.mjs';

const close=(x,y,d=.02)=>assert.ok(Math.abs(x-y)<d,String(x)+' != '+String(y));
const turn=(o,a)=>{o.quaternion.y=-Math.sin(a/2);o.quaternion.w=Math.cos(a/2);};
function object(parent=null){
  function vector(x,y,z,w){
    return {x,y,z,w,clone(){return vector(this.x,this.y,this.z,this.w);},
      copy(v){this.x=v.x;this.y=v.y;this.z=v.z;this.w=v.w;}};
  }
  const o={parent,children:[],visible:true,position:vector(0,0,0),scale:vector(1,1,1),quaternion:vector(0,0,0,1),
    updateMatrixWorld(){},updateProjectionMatrix(){},traverse(fn){fn(this);for(const c of this.children)c.traverse(fn);}};
  if(parent)parent.children.push(o);
  return o;
}
function harness({firstPerson=false,remap=false,broken=false,locked=false,attached=false,actions=false,reference=false,ramp=false,pair=false,jumpGate=false}={}){
  const scene=object(),camera=object(),body=firstPerson?camera:object(object(scene));
  const limbs=[object(body),object(body),object(body)];
  const crowd=object(scene);
  const follower=attached?object(scene):null;
  camera.isPerspectiveCamera=true;camera.fov=48;camera.position.y=3;
  if(!firstPerson)camera.position.z=5;
  const keys=remap?['KeyC','KeyV','KeyU','KeyM']:['KeyW','KeyS','KeyA','KeyD'];
  const held=new Set();
  let gesture=0,amplitude=0,notified=false,buffered=false,pendingJump=false;
  const images=[];
  let x=0,z=0,yaw=0,pitch=0,jump=-1,phase=0,last=0,clock=0;
  class Event {constructor(type,data){Object.assign(this,data,{type});}}
  const canvas={isConnected:true,dispatchEvent(e){
    if(actions&&(e.type==='pointerdown'||e.type==='keydown'&&e.code==='KeyZ')){
      if(pair&&gesture>0){
        if(pair==='buffer'||(pair==='mixed'||pair==='drifting')&&e.type==='pointerdown')buffered=true;
        if(pair==='drifting'&&e.type==='pointerdown')body.position.x+=gesture*.2;
        return;
      }
      gesture=1;amplitude=e.type==='pointerdown'?e.button===0?.9:-1.3:.6;
    }
    if(e.type==='mousemove'){
      const accepts=locked==='change'?notified:locked==='direct'?win.document.pointerLockElement===canvas:locked;
      if(accepts){yaw+=e.movementX*.002;pitch+=e.movementY*.003;}
      return;
    }
    if(e.type==='keydown'){
      held.add(e.code);
      if(e.code==='Space'&&jump<0){
        if(gesture&&jumpGate)pendingJump=jumpGate==='queue';
        else jump=0;
      }
    }else held.delete(e.code);
  }};
  const win={Event,KeyboardEvent:Event,MouseEvent:Event,PointerEvent:Event,document:{
    dispatchEvent(e){if(e.type==='pointerlockchange')notified=this.pointerLockElement===canvas;}
  },__threeUnityProbeKeyCodes:actions?[...keys,'KeyZ','KeyP']:keys,
    __threeUnityStep(now){
      const dt=(now-last)/1000;clock+=dt;last=now;
      const sx=held.has(keys[3])-held.has(keys[2]),sz=held.has(keys[0])-held.has(keys[1]);
      const speed=(held.has('ShiftLeft')?6:4)/Math.max(1,Math.hypot(sx,sz));
      const a=firstPerson?1-Math.exp(-12*dt):1;
      if(ramp){
        const next=(v,d)=>Math.sign(d||v)*(d?Math.min(Math.abs(d),Math.abs(v)+dt*72):Math.max(0,Math.abs(v)-dt*32));
        x=next(x,speed*sx);z=next(z,speed*sz);
      }else{x+=(speed*sx-x)*a;z+=(speed*sz-z)*a;}
      if(broken)x=0;
      body.position.x+=x*dt;body.position.z-=z*dt;
      if(pendingJump&&gesture===18){jump=0;pendingJump=false;gesture=0;limbs[1].position.x=0;}
      if(jump>=0){
        jump+=dt;
        const t=Math.min(1,jump/.7);
        body.position.y=(firstPerson?3:0)+4*1.15*t*(1-t);
        if(t===1)jump=-1;
      }
      crowd.position.x=Math.sin(clock*4);
      if(!firstPerson){
        if(x||z)turn(body,Math.atan2(x,z)+.4);
        if(sx||sz)phase+=dt*Math.PI*5;
        limbs.forEach((part,i)=>turn(part,.65*Math.sin(phase+i)));
        if(actions){
          if(pair)turn(limbs[0],0);
          if(gesture>0){
            const d=amplitude*Math.sin(Math.PI*gesture/24);
            turn(limbs[0],d);limbs[1].position.x=d;
            if(++gesture===24){gesture=buffered?1:0;buffered=false;amplitude*=-1;limbs[1].position.x=0;}
          }
          limbs[2].position.y=body.position.y*.2;
          camera.position.y=3+body.position.y*.45;
        }
        camera.position.x+=(body.position.x-camera.position.x)*.19;
        camera.position.z+=(body.position.z+5-camera.position.z)*.19;
      }
      const sa=Math.sin(-yaw/2),ca=Math.cos(-yaw/2),sb=Math.sin(-pitch/2),cb=Math.cos(-pitch/2);
      Object.assign(camera.quaternion,{x:ca*sb,y:sa*cb,z:-sa*sb,w:ca*cb});
      if(follower)follower.position.copy(camera.position);
      return true;
    }
  };
  const objects=new Map();scene.traverse(o=>objects.set(o,'n'+objects.size));objects.set(camera,'eye');
  const initial=Array.from(objects.keys(),o=>JSON.stringify([o.position,o.quaternion]));
  const render=()=>{},renderer={domElement:canvas,render};
  async function run(){
    const options=reference?{sourceFrame:async(name,target)=>{
      assert.equal(renderer.render,render);assert.equal(target,canvas);
      images.push([name,body.position.y,held.has('KeyW')]);
    }}:{};
    const profile=await probeActivatedCharacter({objects,options},scene,camera,{app:{scene,camera,renderer},win});
    assert.equal(renderer.render,render);
    assert.equal(held.size,0);
    assert.deepEqual(initial,Array.from(objects.keys(),o=>JSON.stringify([o.position,o.quaternion])));
    assert.equal(Object.hasOwn(win.document,'pointerLockElement'),false);
    assert.equal(notified,false);
    return profile;
  }
  return {run,keys,images};
}

test('relative motion needs a reversible locked response and a quiet unlocked control',async()=>{
  for(const locked of ['direct','change',true,false]){
    const p=await harness({locked,firstPerson:true}).run();
    assert.equal(!!p.pointerLock,typeof locked==='string');
    if(locked){close(p.lookX,.002,.0001);close(p.lookY,.003,.0001);}
    else assert.equal(p.lookX,undefined);
  }
});

test('independent acceleration and release are recovered after a second opposite press',async()=>{
  const {run}=harness({ramp:true,remap:true});
  const p=await run();
  assert.ok(p.ramp);
  assert.equal(p.ramp.hz,60);
  close(p.ramp.acceleration,72,.001);close(p.ramp.braking,32,.001);
  close(p.speed,4,.001);
  let expected=0;
  for(let i=1;i<=60;i++)expected+=Math.min(4,i*1.2)/60+Math.max(0,4-i*32/60)/60;
  close(p.ramp.oneSecondDistance,expected,.00001);
  assert.ok(p.ramp.oneSecondDistance>p.speed);
  assert.equal((await harness().run()).ramp,undefined);
  assert.equal((await harness({firstPerson:true}).run()).ramp,undefined);
});

test('ramp validation rejects mismatched brakes, wall stops and diagonal drift',()=>{
  const pulse=(direction,rate=24)=>{
    let speed=0,x=0;
    const rows=[{x,z:0}];
    for(let i=0;i<32;i++){
      speed=i<16?Math.min(3,speed+1):Math.max(0,speed-rate/60);
      x+=direction*speed/60;
      rows.push({x,z:0});
    }
    return rows;
  };
  const fit=(a,b)=>inferRamp(a,b,16,1/60,3);
  const a=pulse(1),b=pulse(-1);
  assert.ok(fit(a,b));assert.equal(fit(a,a),undefined);
  assert.equal(fit(a,pulse(-1,17)),undefined);
  assert.equal(fit(a,b.map(p=>({...p,x:Math.max(-.5,p.x)}))),undefined);
  a[4].z=.1;assert.equal(fit(a,b),undefined);
});

test('short camera onset corrects biased long-run damping only on a coherent fit',()=>{
  const path=[];let camera=2;
  for(let i=0;i<=17;i++){
    const z=2+i*.095;
    camera+=.16*(z-camera);
    path.push({x:0,z,eye:{x:0,z:camera-3}});
  }
  close(followResponse(path,1/60,3),-60*Math.log(.84),.00001);
  path[4].eye.z+=4;
  assert.equal(followResponse(path,1/60,3),3);
});

test('an unrelated key and both pointer buttons capture distinct recovered poses',async()=>{
  const {run,images}=harness({actions:true,reference:true});
  const p=await run();
  assert.deepEqual(p.actions.map(a=>a.code).sort(),['KeyZ','Mouse0','Mouse1']);
  for(const clip of p.actions){
    assert(clip.period>.33&&clip.period<.55);assert.equal(clip.root.length,clip.frames*7);
    assert.equal(clip.joints.length,2);
    assert.equal(clip.joints[1].data.length,clip.frames*7);
  }
  assert.equal(p.jump.clip.joints.length,1);
  close(p.jump.heights[21],1.15,.001);
  close(p.jump.cameraTrack.data[21*4+1],1.15*.45,.001);
  assert.deepEqual(images.map(v=>v[0]),['walk','jump']);
  assert(images[0][2]);close(images[1][1],1.15,.01);
});
test('two distinct tap timings verify one buffered branch and preserve its root track',async()=>{
  const p=await harness({actions:true,pair:'buffer'}).run();
  assert.equal(p.repeats?.length,1);
  const {start,end,clip}=p.repeats[0];
  const first=p.actions[0];
  assert.equal(first.code,clip.code);
  assert.ok(start>0&&end>start&&end<first.period);
  assert.ok(clip.period>first.period);
  assert.equal(clip.root.length,clip.frames*7);
  const joint=clip.joints.find(j=>j.data.some((v,i)=>i%7===0&&v>.3));
  assert.ok(joint.data.some((v,i)=>i%7===0&&v<-.3));
});
test('ignoring the next press and a simple restart do not imply a buffered branch',async()=>{
  for(const pair of ['ignored',false]){
    const p=await harness({actions:true,pair}).run();
    assert.ok(!p.repeats);
  }
});
test('a distinct second input can continue a verified first action with no same-key branch',async()=>{
  const p=await harness({actions:true,pair:'mixed'}).run();
  assert.ok(!p.repeats);
  assert.equal(p.chains?.length,1);
  const [chain]=p.chains;
  assert.equal(chain.clip.code,p.actions[0].code);
  assert.equal(chain.code,p.actions[1].code);
  assert.notEqual(chain.code,chain.clip.code);
  assert.ok(chain.start>0&&chain.end>chain.start&&chain.end<p.actions[0].period);
  assert.ok(chain.clip.period>p.actions[0].period&&chain.matchedJoints>=2);
  assert.equal(chain.clip.root.length,chain.clip.frames*7);
  assert.deepEqual(p.actionSurvey.attempts.filter(a=>a.second===chain.code).map(a=>a.at),
    [chain.start,chain.end].map(t=>Math.round(60*t)));
});
test('mixed action probes reject ignored input, direct interruption and conflicting root travel',async()=>{
  for(const pair of ['ignored',false,'drifting']){
    const p=await harness({actions:true,pair}).run();
    assert.ok(!p.chains);
    assert.ok(p.actionSurvey.attempts.some(a=>a.second===p.actions[1].code));
  }
});
test('a queued jump requires a verified prefix and two independent presses with matching launches',async()=>{
  const p=await harness({actions:true,pair:'buffer',jumpGate:'queue',reference:true}).run();
  assert.equal(p.jumpTransitions?.length,1);
  const [t]=p.jumpTransitions;
  assert.ok(t.start>0&&t.start<t.end&&t.end<t.launch&&t.launch<p.actions[0].period);
  close(t.launch,17/60,.0001);
  assert.equal(t.code,p.actions[0].code);
  assert.equal(p.actionSurvey.attempts.length,4);
  assert.equal(p.repeats?.length,1);
});
test('blocked and immediately interrupting jumps are not exported as delayed launches',async()=>{
  for(const jumpGate of [false,'ignore']){
    const p=await harness({actions:true,pair:'ignored',jumpGate}).run();
    assert.ok(!p.jumpTransitions);
  }
});
test('one-shot fitting rejects toggles, isolated noise and independently fluttering attachments',()=>{
  const row=x=>[x,0,0,0,0,0,1];
  const fit=(fn,peer=false)=>inferAction([{node:'q',peer,idle:Array(9).fill(row(0)),
    frames:Array.from({length:50},(_,i)=>row(fn(i)))}],1/60);
  assert.equal(fit(i=>i>3?1:0),undefined);
  assert.equal(fit(i=>i===4?1:0),undefined);
  assert.equal(fit(i=>i<25?Math.sin(i*Math.PI/25):0,true),undefined);
  const clip=fit(i=>i<25?Math.sin(i*Math.PI/25):0);
  assert(clip.frames>8);assert.equal(clip.joints[0].data.at(-7),0);
});
test('camera lift and pitch stay in the original yaw basis with no accumulating endpoint',()=>{
  const eyes=Array.from({length:64},(_,i)=>({x:3-i*.001,y:4+Math.sin(i*Math.PI/63),z:8,yaw:Math.PI/2,pitch:.3-i*.0006}));
  const p=jumpCamera(eyes,2,1/60,{x:4,y:3,z:8,pitch:.31});
  assert(p);assert(p.data.slice(0,4).every(x=>x===0)&&p.data.slice(-4).every(x=>x===0));
  close(p.data[20*4],0,.0001);close(p.data[20*4+2],-1.02,.0001);
  close(p.data[20*4+3],-.022,.0001);
  eyes[20].y=900;
  assert.equal(jumpCamera(eyes,2,1/60),undefined);
});
test('lexical object key maps are considered only from already-loaded local modules',async()=>{
  const source='const input={KeyT: "lift",ShiftRight: "fall",Digit7: "spin"}';
  assert.deepEqual(sourceKeys(source),['KeyT','ShiftRight','Digit7']);
  const calls=[];
  const win={location:{origin:'http://127.0.0.1:8888',hostname:'127.0.0.1'},
    performance:{getEntriesByType:()=>['http://127.0.0.1:8888/view.mjs','https://example.org/app.js','http://127.0.0.1:8888/preview'].map(name=>({name,initiatorType:'script'}))},
    async fetch(url){calls.push(url);return {ok:true,headers:{get(){return 20;}},text:()=>source};}};
  assert.deepEqual(await characterKeys(win,['Space']),['KeyT','ShiftRight','Digit7','Space']);
  assert.deepEqual(calls,['http://127.0.0.1:8888/view.mjs']);
});

test('nested animated actor, idle distractor and smoothing camera are separated by reversible input',async()=>{
  const p=await harness({locked:true}).run();
  assert.equal(p.firstPerson,false);assert(p.follow&&p.turn&&p.normalize);
  close(p.speed,4);close(p.heading,.4);close(p.followRate,-60*Math.log(.81),.15);
  close(p.jump.height,1.15);close(p.jump.duration,.7);
  close(p.stride.period,.4);assert.equal(p.stride.joints.length,3);
  close(p.lookX,.002,.0001);close(p.lookY,.003,.0001);
});
test('custom movement codes work without scene names or action globals',async()=>{
  const {run,keys}=harness({remap:true});
  const p=await run();assert.deepEqual(p.keys.map(k=>k.code),keys);
});
test('first-person exponential movement and modifier are verified with no avatar root',async()=>{
  const p=await harness({firstPerson:true,locked:true}).run();
  assert(p.firstPerson);assert.equal(p.node,p.cameraNode);close(p.speed,4,.17);
  close(p.modifiers[0].gain,1.5,.07);close(p.response,1/12,.019);close(p.jump.height,1.15);
});
test('a camera-centred mesh is excluded, preserving independent third-person locomotion',async()=>{
  const view=await harness({firstPerson:true,attached:true}).run();
  assert(view.firstPerson&&view.node===view.cameraNode);
  close(view.modifiers[0].gain,1.5,.07);
  const actor=await harness({firstPerson:false,attached:true}).run();
  assert(!actor.firstPerson&&actor.node!==actor.cameraNode&&actor.follow&&actor.turn);
  assert.equal(actor.stride.joints.length,3);
});
test('cruise calibration separates asymmetric start and stop from sustained speed',()=>{
  const stable=Array.from({length:71},(_,i)=>({x:i*.075,z:i*.1}));
  close(cruiseSpeed(stable,.025,5.85),5,.001);
  const variable=stable.map((v,i)=>({...v,z:Math.sin(i*.68)}));
  assert.equal(cruiseSpeed(variable,.025,5.85),5.85);
});
test('incomplete motion basis is rejected and all transforms are restored',async()=>{
  assert.equal(await harness({broken:true}).run(),undefined);
  assert.equal(inferTravel([],1/60),undefined);
});
test('one noisy pose and a vertical step do not generate an animated gait or a jump',()=>{
  assert.equal(inferStride([{node:'x',frames:Array.from({length:80},(_,i)=>[i,0,0,0,0,0,1]),idle:[]}],1/60),undefined);
  assert.equal(inferJump(Array.from({length:48},(_,i)=>i>6?1:0),1/60),undefined);
});

test('co-moving parts require independent samples in the actor frame',async()=>{
  const {attachedMotion}=await import('../src/capture/native-responsive-character.mjs');
  const parts=Array.from({length:5},(_,i)=>({x:.1*i,y:1.5,z:-.2}));
  assert.equal(attachedMotion(parts,10),true);
  assert.equal(attachedMotion(parts.slice(1),10),false);
  assert.equal(attachedMotion(parts.map(t=>({...t,x:t.x+5})),10),false);
  parts[2].z=2.3;
  assert.equal(attachedMotion(parts,10),false);
  parts[2].z=NaN;
  assert.equal(attachedMotion(parts,10),false);
});

test('manually updated nodes use translation from the matrix with Unity handedness',async()=>{
  const {peerPosition}=await import('../src/capture/native-responsive-character.mjs');
  const m={matrixAutoUpdate:false,position:{x:0,y:0,z:0},quaternion:{x:0,y:0,z:0,w:1},matrix:{elements:[1,0,0,0,0,1,0,0,0,0,1,0,-9,4,-7,1]}};
  assert.deepEqual(peerPosition(m),{x:-9,y:4,z:7});
  m.matrixAutoUpdate=true;
  assert.equal(peerPosition(m).x,0);
});
test('bounded flat input latency is separated from the flight interval',()=>{
  const flight=Array.from({length:61},(_,i)=>i>48?0:8*i/48*(1-i/48));
  const immediate=inferJump(flight,1/60);
  assert.equal(immediate.height,2);
  const delayed=inferJump([...Array(20).fill(0),...flight],1/60);
  assert.deepEqual(delayed,{...immediate,lead:20});
  assert.equal(inferJump([...Array(41).fill(0),...flight],1/60),undefined);
  assert.equal(inferJump([...Array(19).fill(0),-.3,...flight],1/60),undefined);
});
