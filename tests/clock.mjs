import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {test} from 'node:test';
import assert from 'node:assert/strict';

function probe(){
  const code=readFileSync(new URL('../src/BrowserBridge.js',import.meta.url),'utf8');
  const a=code.indexOf('if(motionProbe){');
  const b=code.indexOf('if(motionProbe||',a);
  assert.ok(a>0&&b>a);
  const unexpected=()=>{throw Error('unexpected wall-clock timer')};
  const window={Date,setTimeout:unexpected,setInterval:unexpected,clearTimeout:unexpected};
  // Isolate prototype hooks from node's shared EventTarget across test cases.
  class ProbeTarget extends EventTarget {}
  runInNewContext(code.slice(a,b),{window,EventTarget:ProbeTarget,performance:{},motionProbe:true});
  return window;
}
test('delayed frame starts on virtual time, cancellation works across APIs',()=>{
  const w=probe(),out=[];
  const id=w.setInterval(()=>out.push('cancelled'),400);
  w.clearTimeout(id);
  w.setTimeout(value=>w.requestAnimationFrame(now=>out.push([value,now])),9000,'start');
  w.__threeUnityStep(0);
  w.__threeUnityStep(8999);
  assert.deepEqual(out,[]);
  w.__threeUnityStep(9000);
  assert.deepEqual(out,[['start',9000]]);
  assert.equal(w.__threeUnityStep(9500),true);
});
test('interval catch-up respects nested timers, cancellation and ordering',()=>{
  const w=probe(),out=[];
  const id=w.setInterval(()=>out.push('tick'),1000);
  w.setTimeout(()=>{out.push('stop');w.clearInterval(id);w.setTimeout(()=>out.push('end'),150);},2300);
  w.__threeUnityStep(3000);
  assert.deepEqual(out,['tick','tick','stop','end']);
});
test('bails out on unbounded timer recursion',()=>{
  const w=probe();
  const repeat=()=>w.setTimeout(repeat,0);
  w.setTimeout(repeat,1000);
  assert.throws(()=>w.__threeUnityStep(2000),/limit/);
});
test('wall-clock animation and RAF share elapsed time, explicit dates keep their value',()=>{
  const w=probe(),epoch=w.Date.now();
  let stamp;
  w.requestAnimationFrame(()=>{stamp=+new w.Date()});
  w.__threeUnityStep(4032.75);
  assert.equal(stamp-epoch,4032);
  assert.equal(w.Date.now()-epoch,4032);
  assert.equal(+new w.Date(500),500);
  assert.equal(w.Date.UTC(1970,0,1),0);
});
