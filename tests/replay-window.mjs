import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sampleWindow} from '../src/capture/native-autonomous-motion.mjs';

test('a bounded replay can continue after slowdown without lifting the original target caps',()=>{
  const small=sampleWindow(250,false);
  assert.ok(small.primary>6500);
  assert.ok(small.continuation>small.primary&&small.continuation<=30000);
  assert.deepEqual(sampleWindow(5000,false),{primary:6500,continuation:0});
  assert.equal(sampleWindow(600,true).continuation,0);
  assert.ok(sampleWindow(50,true).primary<30000);
});