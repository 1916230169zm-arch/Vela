// node --test tests/orbit.mjs
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {measureOrthographicProfile} from '../src/capture/native-custom-orbit.mjs';

const radians=Math.PI/180;
const near=(a,b,tolerance=1e-6)=>assert.ok(Math.abs(a-b)<tolerance,`${a} ≠ ${b}`);
const vec=([x,y,z])=>({x,y,z});
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const span=angle=>1+Math.sin((angle-73)*radians)*.24;

// A synthetic, event-driven camera with unequal angular rates, a non-unit
// initial zoom, an asymmetric pan region and configurable input semantics.
function fixture({constant=false,bounded=true,asynchronous=false,pivot=true,reverse=false,live=false}={}){
  const settings={mouse:[0,2,2],customAngles:{x:.0083,y:reverse?-.0041:.0041},panSpeed:1.35,
    enablePan:true,enableZoom:true,orthoHalf:8,wheelExponent:.0028};
  const radius=19,height=900;
  let theta,phi,center,zoom;
  function read(){
    const a=phi*radians,s=Math.sin(theta),c=Math.cos(theta);
    const outward=[Math.sin(a)*s,Math.cos(a),Math.sin(a)*c];
    return {p:vec(center.map((n,i)=>n+outward[i]*radius)),d:vec(outward.map(n=>-n)),
      right:vec([c,0,-s]),up:vec([-s*Math.cos(a),Math.sin(a),-c*Math.cos(a)]),
      half:settings.orthoHalf*(constant?1:span(phi))/zoom};
  }
  const reset=()=>{theta=.86;phi=73;center=[2,3,-4];zoom=1.6;return read();};
  const drag=(button,dx,dy,mask=0,type='mouse',moveMask=mask)=>{
    if(asynchronous)return read();
    if(live)mask=moveMask;
    if(type==='touch'||button!==0||mask&4){
      const {right,up,half}=read();
      for(const [i,key] of ['x','y','z'].entries()){
        const next=center[i]+(-dx*right[key]+dy*up[key])*settings.panSpeed*2*half/height;
        center[i]=bounded?clamp(next,[-9,-6,-16][i],[24,12,6][i]):next;
      }
    }else{
      theta+=dx*settings.customAngles.x;phi=clamp(phi+dy*settings.customAngles.y/radians,14,139);
    }
    return read();
  };
  const wheel=delta=>{
    zoom*=Math.exp(-delta*settings.wheelExponent);
    if(bounded)zoom=clamp(zoom,.4,6.4);
    return read();
  };
  const pinch=(factor,x,y)=>{zoom*=Math.pow(factor,1.7);return drag(2,x,y);};
  const press=()=>{
    const {d}=read();
    if(zoom>=2.8){
      if(pivot)center=center.map((n,i)=>n+Object.values(d)[i]*2);
      else center[0]+=3;
    }
    return read();
  };
  return measureOrthographicProfile(settings,{reset,drag,wheel,pinch,press,radius,height});
}

test('pitch sweep decodes both limits and a reversible projection curve',()=>{
  for(const reverse of [true,false]){
    const s=fixture({reverse});
    near(s.minPolarAngle,14);near(s.maxPolarAngle,139);
    assert.ok(s.orthoFraming.length>10);
    s.orthoFraming.forEach(({x,y})=>near(y,span(x)));
    near(s.minZoom,.4);near(s.maxZoom,6.4);
  }
});

test('box limits are converted into ordered left-handed coordinates',()=>{
  const s=fixture();
  assert.equal(s.limitTargetBox,true);
  for(const [key,value] of Object.entries({x:-9,y:-6,z:-6}))near(s.minTarget[key],value);
  for(const [key,value] of Object.entries({x:24,y:12,z:16}))near(s.maxTarget[key],value);
});

test('button chords, touch pan, pinch strength and the depth threshold are independent',()=>{
  const s=fixture();
  assert.equal(s.pointerActions.length,24);
  for(let mask=0;mask<8;mask++)assert.deepEqual(s.pointerActions.slice(mask*3,mask*3+3),[mask&4?2:0,2,2]);
  assert.deepEqual(s.touch,[1,2]);
  assert.equal(s.pinchMeasured,true);near(s.pinchPower,1.7);
  near(s.depthPivotZoom,2.8,.002);
});

test('free pan and free zoom do not produce arbitrary saturation limits',()=>{
  const s=fixture({constant:true,bounded:false});
  for(const key of ['limitTargetBox','orthoFraming','minZoom','maxZoom','depthPivotZoom'])assert.equal(s[key],undefined);
  near(s.minPolarAngle,14);near(s.maxPolarAngle,139);
});

test('sideways movement on press is not a depth pivot',()=>assert.equal(fixture({pivot:false}).depthPivotZoom,undefined));
test('latched and live modifier changes are distinguished',()=>{
  assert.equal(fixture().livePointerModifiers,false);
  assert.equal(fixture({live:true}).livePointerModifiers,true);
});
test('an asynchronous camera keeps its earlier measured defaults',()=>assert.deepEqual(fixture({asynchronous:true}),{}));
