import {test} from 'node:test';
import assert from 'node:assert/strict';
import {observeAutonomousMotion,encodeAutonomousMotion} from '../src/capture/native-autonomous-motion.mjs';

test('extend dense live sampling under a bounded channel budget and retain property ownership',async()=>{
  let time=0;
  const vector=read=>({toArray:(buffer,offset)=>buffer.set(read(),offset)});
  const objects=new Map();
  const all=Array.from({length:640},(_,i)=>{
    const delay=i===575?3:0;
    const object={
      position:vector(()=>[i*2+(i===638?Math.min(2,time):time)*.5,0,0]),
      quaternion:vector(()=>{
        const theta=i<512?0:Math.max(0,time-delay)*-.7;
        const sign=Math.round(time*24)%3?1:-1;
        return [0,Math.sin(theta)*sign,0,Math.cos(theta)*sign];
      }),
      scale:vector(()=>[1,1,1]),visible:true
    };
    objects.set(object,'n'+i);return object;
  });
  const warnings=[];
  const writer={objects,options:{},warn:msg=>warnings.push(msg)};
  const samples=await observeAutonomousMotion(writer,()=>time,async()=>{time+=1/24;});
  assert.equal(samples.length,512);
  // Ownership may be discovered after taking the live measurements.
  all[580].__threeUnityNativeActions=[{property:'translation'}];
  writer.authoredClipProperties=new Map([[all[581],new Set(['quaternion'])]]);
  const tracks=encodeAutonomousMotion(samples,writer);
  const track=(i,p)=>tracks.find(t=>t.node==='n'+i&&t.property===p);
  assert.equal(tracks.filter(t=>t.property==='position').length,638);
  assert.equal(tracks.filter(t=>t.property==='quaternion').length,127);
  assert.equal(track(580,'position'),undefined);
  assert.equal(track(581,'quaternion'),undefined);
  assert.equal(track(638,'position'),undefined);
  assert.ok(warnings.length===1);
  assert.deepEqual(track(639,'position').rate,[.5,0,0]);
  assert.ok(Math.abs(track(575,'quaternion').delay-3)<.001);
  assert.ok(Math.abs(track(575,'quaternion').rate[1]+1.4)<1e-5);
});
