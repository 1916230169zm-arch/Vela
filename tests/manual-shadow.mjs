import test from 'node:test';
import assert from 'node:assert/strict';
import {measureManualShadows} from '../src/capture/native-render.mjs';

function probe(global,local){
  const map={autoUpdate:!global,needsUpdate:false};
  const light={autoUpdate:!local,needsUpdate:false,mapSize:{x:512,y:256}};
  const target={manualUpdates:global||local,manualRenderer:global,width:512,height:256};
  const tick=measureManualShadows({
    traverse(cb){cb({isDirectionalLight:true,castShadow:true,shadow:light});}
  },{nodes:[{light:{type:'DirectionalLight',shadow:target}}]},{shadowMap:map});
  return {tick,map,light,target};
}
test('global and light-specific manual shadow schedules use independent flags',()=>{
  for(const global of [true,false]){
    const {tick,map,light,target}=probe(global,!global);
    const source=global?map:light;
    for(let i=0;i<30;i++){
      if(!(i%4))source.needsUpdate=true;
      tick(i*25);
      assert.equal(source.needsUpdate,false);
    }
    assert.equal(target.updateInterval,.1);
  }
});
test('conflicting or nonrecurring manual shadows stay on dirty-frame updates',()=>{
  assert.equal(probe(true,true).tick,undefined);
  assert.equal(probe(false,false).tick,undefined);
  const {map,tick,target}=probe(true,false);
  map.needsUpdate=true;
  for(let i=0;i<45;i++)tick(i*25);
  assert.equal(target.updateInterval,undefined);
});
