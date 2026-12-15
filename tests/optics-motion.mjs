import test from 'node:test';
import assert from 'node:assert/strict';
import {shadowDiskSamples} from '../src/capture/capture.mjs';
import {idleHarmonic} from '../src/capture/native-free-camera.mjs';

const chunk=n=>'float getShadow( sampler2DShadow m ) { float angle=interleavedGradientNoise(gl_FragCoord.xy);\n'+
  Array.from({length:n},(_,k)=>'vogelDiskSample('+k+', '+n+', angle);\n').join('')+'}\n#else';
function read(source,type=1){
  return shadowDiskSamples({ShaderChunk:{shadowmap_pars_fragment:source},PCFShadowMap:1},{enabled:true,type});
}
test('comparison kernel checks sampler, active mode and contiguous taps',()=>{
  for(const n of [3,5,8,11])assert.equal(read(chunk(n)),n);
  assert.equal(read(chunk(5),2),0);
  assert.equal(read(chunk(5).replace('2, 5','0, 5')),0);
  assert.equal(read(chunk(3).replace('sampler2DShadow','sampler2D')),0);
  assert.equal(read(chunk(20)),0);
});
test('idle fit measures frequency, reference and phase independently at different frame rates',()=>{
  for(const fps of [30,40,60,72])for(const rate of [1.4,2.2,4,5.2]){
    const v=Array.from({length:10*fps},(_,i)=>26.2+.0009*Math.sin(i*rate/fps+.35));
    const fit=idleHarmonic(v,1/fps,.01);
    assert.ok(Math.abs(fit.base-26.2)<1e-8);
    assert.ok(Math.abs(fit.rate-rate)<1e-7);
    assert.ok(Math.abs(fit.a-.0009*Math.sin(.35))<1e-9);
  }
});
test('constant, unbounded, perturbed and nonperiodic motion stay untouched',()=>{
  for(const fn of [()=>1,x=>x*.00001,x=>.1*Math.sin(x*.06),
    x=>.004*Math.sin(x*.055)+(x>360?.001:0),x=>.003*Math.sin(x*.015)]){
    assert.equal(idleHarmonic(Array.from({length:400},(_,i)=>fn(i)),.025,.01),undefined);
  }
});
