import {uncoveredActions} from '../src/capture/native-keyboard-motion.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
const view={code:'KeyP',x:6,y:2,z:-17,yaw:1.2,pitch:-.4};
const action={node:'eye',trigger:'keydown',input:view.code,property:'position',operation:'set',axis:'z',value:17};
test('a verified camera pose replaces only equivalent actions on that camera',()=>{
  const other={...action,node:'independent'};
  assert.deepEqual(uncoveredActions([action,other],'eye',[view]),[other]);
  assert.deepEqual(uncoveredActions([{...action,property:'rotation',axis:'y',value:-1.2+Math.PI*2,order:'YXZ'}],'eye',[view]),[]);
});
test('conditional, conflicting, relative and unverified inputs retain action ownership',()=>{
  for(const change of [{value:-17},{expression:['x']},{condition:[1]},{operation:'add'},{trigger:'keyup'},{input:'KeyB'},{axis:'w'},{property:'visible'}])
    assert.equal(uncoveredActions([{...action,...change}],'eye',[view]),undefined);
  assert.equal(uncoveredActions([action],'eye',[]),undefined);
});