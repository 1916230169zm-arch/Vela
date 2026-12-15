import {test} from 'node:test';
import assert from 'node:assert/strict';
import {observeClipCommands} from '../src/capture/native-clip-controls.mjs';

function fixture({reverse=false,exit=true,ambiguous=false}={}){
  const root={},id='a';
  const mixer={timeScale:2,update(seconds){
    assert.ok(Math.abs(seconds-(reverse?.255:.755))<1e-6);
    if(exit){
      action.fadeOut(.15);first.fadeIn(.28).play();
      if(ambiguous)action.play();
    }
  }};
  const make=name=>({
    getClip:()=>({name,duration:2}),getRoot:()=>root,getMixer:()=>mixer,
    time:.25,timeScale:.65,weight:.72,play(){return this;},fadeIn(){return this;},fadeOut(){return this;},isRunning:()=>true});
  const first=make('Go'),action=make('Rotate');
  action.time=.5;action.timeScale=reverse?-1:1;
  const button={localName:'button',closest:()=>null,getClientRects:()=>[{}],hasAttribute:()=>false,
    click(){first.fadeOut(.6);action.fadeIn(.2).play();}};
  const writer={clipIndex:[{root:id,name:'Go',loop:'loop'},{root:id,name:'Rotate',loop:'once'}]};
  return observeClipCommands(writer,{__threeUnityClipActions:[first,action]},[[root,id]],[[button,{id:'p'}]]).commands[0];
}
test('incoming and outgoing durations respect mixer speed, restoration phase and weight',()=>{
  for(const reverse of [false,true]){
    const c=fixture({reverse});
    assert.equal(c.fade,.1);assert.equal(c.fadeOut,.3);assert.equal(c.time,.5);
    assert.equal(c.speed,reverse?-2:2);assert.equal(c.restore,'Go');
    assert.equal(c.restoreFade,.14);assert.equal(c.restoreFadeOut,.075);
    assert.equal(c.restoreTime,.25);assert.equal(c.restoreSpeed,1.3);assert.equal(c.restoreWeight,.72);
  }
});
test('absent or ambiguous completion effects do not manufacture a return action',()=>{
  assert.equal(fixture({exit:false}).restore,undefined);
  assert.equal(fixture({ambiguous:true}).restore,undefined);
});
