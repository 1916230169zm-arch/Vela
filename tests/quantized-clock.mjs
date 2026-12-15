import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fitHarmonics} from '../src/capture/native-harmonics.mjs';
const times=Array.from({length:3001},(_,i)=>i/30);
const sine=t=>3.7+20*Math.sin(Math.floor(t*1000)*.000278+.43);
test('millisecond quantization preserves a slow oscillator and phase',()=>{
  const fit=fitHarmonics(times,times.map(sine),{bounded:false});
  assert.equal(fit?.terms.length,1);
  const {w,a,b}=fit.terms[0];
  assert.ok(Math.abs(w-.278)<1e-5);
  const future=211.7;
  assert.ok(Math.abs(fit.base+a*Math.cos(w*future)+b*Math.sin(w*future)-sine(future))<.02);
});
test('a late stop vetoes the wider recurrence',()=>{
  assert.equal(fitHarmonics(times,times.map(t=>sine(Math.min(76,t))),{bounded:false}),undefined);
});