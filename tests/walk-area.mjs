import {test} from 'node:test';
import assert from 'node:assert/strict';
import {measureWalkArea} from '../src/capture/native-walk-area.mjs';

// This fixture exposes only the public input driver. The measurement code
// never receives its path, wall function, axis assignment or collision state.
function driver({swap=false,open=false,partial=false,burst=false,drifting=false,box=true}={}){
  const unit=1.85,held=new Set(),step=.02;
  const profile={buttons:[1],lookX:.006,response:.075,modifiers:[{code:'AltRight',gain:1.28}],
    keys:[{code:'KeyL',x:unit,z:0},{code:'KeyP',x:-unit,z:0},{code:'KeyB',x:0,z:unit},{code:'Digit3',x:0,z:-unit}]};
  let u,v,du,dv,yaw,time=0,elapsed=0;
  const restore=()=>{u=.24;v=-1.57;du=dv=0;yaw=-.25;};
  restore();
  const pose=()=>({x:swap?v:u,z:swap?u:v,y:1+.001*Math.sin(time),yaw,pitch:0});
  const home={code:'KeyN',duration:0,...pose()};
  profile.views=[home];
  const key=(code,down)=>{
    if(!down){held.delete(code);return;}
    if(code===home.code)restore();
    elapsed=0;held.add(code);
  };
  const frame=(n,dt=step)=>{
    for(let i=0;i<n;i++){
      time+=dt;elapsed+=dt;
      const speed=unit*(held.has('AltRight')?1.28:1)*(burst&&elapsed>.6?0:1);
      const input=code=>Number(held.has(code));
      const a=(input('KeyL')-input('KeyP'))*speed,b=(input('KeyB')-input('Digit3'))*speed;
      const x=Math.cos(yaw)*a+Math.sin(yaw)*b,z=Math.cos(yaw)*b-Math.sin(yaw)*a;
      const k=1-Math.exp(-dt/.075);
      du+=((swap?z:x)-du)*k;dv+=((swap?x:z)-dv)*k;
      const prevU=u,prevV=v;
      v+=dv*dt;u+=du*dt;
      if(!open){
        if(!partial)v=Math.max(-6.24,Math.min(7.59,v));
        const center=.13*Math.sin(v*.48)+(drifting?Math.sin(time)*.25:0);
        u=Math.max(center-1.35,Math.min(center+1.45,u));
        if(box&&u>-.42&&u<.65&&v>1.8&&v<4.7){
          if(prevV<=1.8||prevV>=4.7)v=prevV;else u=prevU;
        }
      }
    }
    return pose();
  };
  const drag=(button,dx)=>{if(button===1)yaw+=dx*.006;return frame(1);};
  return {ops:{key,frame,drag,step},profile,home,held};
}
function measure(options){
  const {ops,profile,home,held}=driver(options);
  const area=measureWalkArea(ops,profile,home);
  assert.equal(held.size,0);
  return area;
}
const close=(actual,expected,tol=.055)=>assert.ok(Math.abs(actual-expected)<tol,actual+' vs '+expected);
for(const swap of [true,false]){
  test('opposing sweeps and longitudinal checks recover a curved band and interior obstacle, swap '+swap,()=>{
    const area=measure({swap});
    assert.equal(area.acrossZ,swap);
    assert.ok(area.minStop&&area.maxStop);
    close(area.sections[0].at,-6.24);close(area.sections.at(-1).at,7.59);
    for(const row of area.sections){
      const center=.13*Math.sin(row.at*.48);
      close(row.low,center-1.35);close(row.high,center+1.45);
    }
    assert.equal(area.obstacles.length,1);
    const b=area.obstacles[0];
    close(b.low,-.42);close(b.high,.65);close(b.min,1.8);close(b.max,4.7);
  });
}
test('a free world, intermittent motion and changing walls do not invent a walk area',()=>{
  assert.equal(measure({open:true}),undefined);
  assert.equal(measure({open:true,burst:true}),undefined);
  assert.equal(measure({drifting:true}),undefined);
});
test('an unobstructed rectangular walk leaves all internal space open',()=>{
  const area=measure({box:false});
  assert.deepEqual(area.obstacles,[]);
});
test('contradicting bookmarks veto a boundary and incomplete bindings skip exploration',()=>{
  const {ops,profile,home}=driver();
  profile.views.push({x:12,z:1});
  assert.equal(measureWalkArea(ops,profile,home),undefined);
  profile.keys.pop();
  assert.equal(measureWalkArea({...ops,frame:()=>assert.fail('unverified control')},profile,home),undefined);
});
