import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {measureCharacter,stepCharacter} from '../src/capture/native-character-motion.mjs';
import {probeKeyCodes} from '../src/capture/native-probe-keys.mjs';

test('external module with unavailable source cache still exposes held keys through its frame callback',async()=>{
  const code=readFileSync(new URL('../src/BrowserBridge.js',import.meta.url),'utf8');
  const start=code.indexOf('if(motionProbe){'),end=code.indexOf('if(motionProbe||',start);
  assert.ok(start>0&&end>start);
  class Realm extends EventTarget {}
  const win=Object.assign(new Realm(),{Date,setTimeout,setInterval,clearTimeout,
    document:{scripts:[{src:'https://local.invalid/application.js'}]},
    location:{origin:'https://local.invalid'},fetch:async()=>({ok:false})});
  runInNewContext(code.slice(start,end),{window:win,EventTarget:Realm,motionProbe:true,performance:{}});
  const down=new Set();
  win.addEventListener('keydown',e=>{down.add(e.code);if(e.code==='Enter')down.clear();});
  function tick(){
    const x=down.has('KeyN')-down.has('KeyM');
    const z=down.has('Digit4')-down.has('Digit5');
    if(!x&&!z)win.requestAnimationFrame(tick);
  }
  win.requestAnimationFrame(tick);
  for(let i=1;i<=120;i++)win.__threeUnityStep(i*16);
  assert.deepEqual((await probeKeyCodes(win)).sort(),['Digit4','Digit5','Enter','KeyM','KeyN']);
  assert.equal(win.__tuKeyboardSources.size,2);
});

// Independent closure. The probe receives only key events and visible poses.
function makeDriver({smooth=false,radial=false,look=false,stationary=false,
  independent=false,broken='',jump=true,heading=1.13,mirror=false}={}){
  const codes=mirror?['Digit3','KeyR','ArrowRight','Digit6','Enter']:['KeyY','KeyP','KeyV','KeyA','Digit2'];
  const [l,r,d,u,j]=codes,held=new Set(),dt=.02;
  const pos={x:1.1,y:.75,z:.43,yaw:.27,cx:3.6,cy:6.1,cz:-4.57,azimuth:0,pitch:.38};
  let velocityX=0,velocityZ=0,jumpRate=0;
  const limit=(x,m)=>Math.max(-m,Math.min(m,x));
  function point(){
    pos.azimuth=Math.atan2(pos.x-pos.cx,pos.z-pos.cz);
    pos.pitch=Math.atan2(pos.cy-pos.y-1.2,Math.hypot(pos.x-pos.cx,pos.z-pos.cz));
  }
  if(look)point();
  function key(code,down){
    if(down){
      held.add(code);
      if(code===j&&jump&&(pos.y===.75||broken==='repeatedJump'))jumpRate=6.25;
    }else held.delete(code);
  }
  function frame(n){
    while(n--){
      const x=Number(held.has(r))-Number(held.has(l)),z=Number(held.has(u))-Number(held.has(d));
      const moving=!!(x||z);
      if(moving)pos.yaw=Math.atan2(x,z)+heading;
      const speed=4.4/(independent?1:Math.max(1,Math.hypot(x,z)));
      let ax=speed*x-velocityX,az=speed*z-velocityZ;
      const cap=(moving?17:13)*dt;
      if(smooth){
        const approach=moving?.26:.19;
        ax*=approach;az*=approach;
      }else if(radial){
        const amount=cap/Math.max(Math.hypot(ax,az),cap);
        ax*=amount;az*=amount;
      }else{
        ax=limit(ax,cap);az=limit(az,cap);
      }
      velocityX+=ax;velocityZ+=az;
      pos.x+=velocityX*dt;pos.z+=velocityZ*dt;
      if(broken==='diagonal'&&x&&z)pos.z+=.012;
      if(broken!=='unbounded'){
        if(pos.x< -5||pos.x>6){pos.x=Math.max(-5,Math.min(6,pos.x));velocityX=0;}
        if(pos.z< -4||pos.z>3.75){pos.z=Math.max(-4,Math.min(3.75,pos.z));velocityZ=0;}
      }
      jumpRate-=18.7*dt;pos.y+=jumpRate*dt;
      if(pos.y<=.75){pos.y=.75;jumpRate=0;}
      if(!stationary){
        pos.cx+=(pos.x+2.5-pos.cx)*.35;
        pos.cy+=(pos.y+5.35-pos.cy)*.35;
        pos.cz+=(pos.z-5-pos.cz)*(broken==='camera'?.04:.35);
      }
      if(look)point();
    }
  }
  return {codes,key,frame,step:dt,read:()=>({...pos})};
}

const near=(a,b,e=.0002)=>assert.ok(Math.abs(a-b)<e, String(a)+' != '+b);
test('asymmetric limits, offset heading, independent acceleration and braking',()=>{
  const p=measureCharacter(makeDriver());
  assert.deepEqual([p.minX,p.maxX,p.minZ,p.maxZ],[-5,6,-4,3.75]);
  near(p.acceleration,17);near(p.braking,13);near(p.speed,4.4);near(p.heading,1.13);
  near(p.follow,.35);near(p.gravity,18.7);near(p.lift,6.25);
  assert(p.perAxis&&p.normalize&&p.clearEdge&&p.turn&&p.followY);
});
test('alternate physical controls, radial acceleration, and look-at follow with height',()=>{
  const p=measureCharacter(makeDriver({radial:true,mirror:true,look:true,heading:-.21}));
  near(p.focusHeight,1.2);near(p.heading,-.21);
  assert(p.focusY&&p.lookAt&&!p.perAxis);
  assert.equal(p.keys.find(k=>k.jump).code,'Enter');
  assert.equal(p.keys.find(k=>k.z>0).code,'Digit6');
});
test('instant stationary camera and independent, uncapped diagonal axes',()=>{
  const p=measureCharacter(makeDriver({stationary:true,independent:true,jump:false}));
  assert.equal(p.follow,0);assert.equal(p.normalize,false);
  assert.equal(p.keys.length,4);assert.equal(p.lift,0);
});
test('exponential drive and braking produce a match on an unseen release and reverse',()=>{
  const opts={smooth:true},p=measureCharacter(makeDriver(opts));
  near(p.driveBlend,.26);near(p.stopBlend,.19);
  const source=makeDriver(opts),model={...source.read(),vx:0,vz:0,vy:0};
  for(const [x,z,n] of [[1,-1,22],[0,0,4],[-1,0,13],[0,1,42]]){
    const next=[x<0,x>0,z<0,z>0];
    next.forEach((on,i)=>source.key(source.codes[i],on));
    for(let i=0;i<n;i++){
      source.frame(1);stepCharacter(p,model,x,z,false);
      for(const axis of ['x','z','cx','cz'])near(model[axis],source.read()[axis]);
    }
  }
});
for(const broken of ['unbounded','diagonal','camera','repeatedJump']){
  test('decline an unsupported model with '+broken,()=>{
    assert.equal(measureCharacter(makeDriver({broken})),undefined);
  });
}
