import {test} from 'node:test';
import assert from 'node:assert/strict';
import {canMorph,MotionBuffer,morphRecord} from '../src/capture/native-skins.mjs';
import {observeClipCommands} from '../src/capture/native-clip-controls.mjs';

const attribute=values=>({count:values.length/3,itemSize:3,getX:i=>values[3*i],getY:i=>values[3*i+1],getZ:i=>values[3*i+2]});
for(const relative of [true,false])test('morph targets reflect depth and preserve weights, relative='+relative,()=>{
  const geometry={attributes:{position:attribute([1,2,3])},morphTargetsRelative:relative,
    morphAttributes:{position:[attribute(relative?[3,2,-1]:[4,4,2])]}};
  const obj={isMesh:true,geometry,morphTargetInfluences:[.75],morphTargetDictionary:{'A/B':0}};
  const buf=new MotionBuffer();
  assert.ok(canMorph(obj));
  const record=morphRecord(obj,'n9',buf);
  assert.deepEqual([...buf.parts[0]],[3,2,1]);
  assert.equal(record.shapes[0].weight,75);
  assert.equal(record.shapes[0].name,'A_B');
  obj.geometry.morphAttributes.position=[attribute([0,0,0,0,1,1])];
  assert.ok(!canMorph(obj));
});
for(const restoreSelection of [false,true])test('probe determines fixed versus selected return without label matching '+restoreSelection,()=>{
  const node={},name=['first','other','single'];
  const clipIndex=name.map((name,i)=>({root:'a',name,loop:i===2?'once':'loop'}));
  const mixer={timeScale:1,update:()=>actions[restoreSelection?Number(select.value):0].fadeIn(.3).play()};
  const actions=name.map(name=>({getClip:()=>({name,duration:.5}),getRoot:()=>node,getMixer:()=>mixer,
    weight:1,timeScale:1,isRunning:()=>true,play(){return this},fadeIn(){return this}}));
  const select={value:'0',options:[{value:'0'},{value:'1'}],localName:'select',closest:()=>null,
    dispatchEvent:e=>{if(e.type==='change')actions[Number(select.value)].play()}};
  const button={localName:'button',getClientRects:()=>[1],closest:()=>null,hasAttribute:()=>false,
    click:()=>actions[2].fadeIn(.15).play()};
  const inert={...button,click:()=>{}};
  const r=observeClipCommands({clipIndex,morphs:new Map()},{Event,__threeUnityClipActions:actions},[[node,'a']],
    [[select,{id:'x'}],[button,{id:'y'}],[inert,{id:'first'}]]);
  assert.equal(r.commands.length,3);
  const command=r.commands.find(c=>c.control==='y');
  assert.equal(command.restoreControl,restoreSelection?'x':undefined);
  assert.equal(command.restore,'first');
  assert.equal(command.fade,.15);
  assert.equal(command.restoreFade,.3);
});