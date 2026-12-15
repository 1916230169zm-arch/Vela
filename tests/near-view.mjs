import test from 'node:test';
import assert from 'node:assert/strict';
import {nearView} from '../src/capture/native-near-view.mjs';

const camera=(f,near,far)=>({isPerspectiveCamera:true,aspect:1.75,near,far,projectionMatrix:{elements:[f/1.75,0,0,0,0,f,0,0,0,0]}});
const layer=()=>({camera:camera(2,.02,6),repeats:4,
  scene:{isScene:true,traverse(fn){for(let i=0;i<3;i++)fn({visible:true,isMesh:true,geometry:{attributes:{position:{count:9}}}});}}});
const main=camera(1.25,.1,150);
test('a repeated foreground draw inherits the viewport with a corrected projection',()=>{
  const {x,y}=nearView(layer(),main);
  assert.ok(Math.abs(x-1.6)<1e-7&&Math.abs(y-1.6)<1e-7);
});
test('reject transient auxiliary passes, background worlds and incompatible projections',()=>{
  for(const edit of [d=>d.repeats=1,d=>d.camera.far=100,d=>d.camera.near=1,d=>d.scene.fog={},
    d=>d.camera.aspect=1.33,d=>d.camera.view={enabled:true},d=>d.scene.traverse=f=>f({isLight:true})]){
    const d=layer();edit(d);assert.equal(nearView(d,main),undefined);
  }
});