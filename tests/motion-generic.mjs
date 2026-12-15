import assert from 'node:assert/strict';
import test from 'node:test';
import {sourceKeys,probeKeyCodes,motionCodes,eventKey,nativeKey} from '../src/capture/native-probe-keys.mjs';
import {topology,pathsFor} from '../src/capture/connector-graph.mjs';
import {extract} from '../src/capture/native-pair-table.mjs';

test('shortcut candidates handle remapped physical keys, typed letters and ranges',()=>{
  const snippet="if (e.key.toLowerCase()==='j'||down.has('KeyI')||/Digit[2-5]/.test(e.code)) use('not-a-key');";
  assert.deepEqual(sourceKeys(snippet).sort(),['Digit2','Digit3','Digit4','Digit5','KeyI','KeyJ']);
  assert.equal(eventKey('KeyI'),'i');
  assert.equal(nativeKey('Digit2'),'Alpha2');
  assert.equal(nativeKey('Enter'),'Return');
  assert.equal(eventKey('Space'),' ');
});

test('combine listener, ARIA, cached module and inline evidence without fetching cross-origin modules',async()=>{
  const visits=[];
  const win={
    __tuKeyboardSources:["event=>event.key==='u'"],
    document:{querySelectorAll:()=>[{getAttribute:()=>'J'}],scripts:[
      {src:'https://remote.invalid/ignored.js'},{src:'https://local.invalid/read.js'},
      {textContent:"if(keys['KeyK'] || down.has('KeyL')) walk();"}]},
    location:{origin:'https://local.invalid'},
    async fetch(url,opts){
      visits.push([url,opts.cache]);
      return {ok:true,headers:{get:()=>null},text:async()=>"if (e.code==='KeyM') return;"};
    }
  };
  const keys=await probeKeyCodes(win);
  assert.deepEqual(keys.sort(),['KeyJ','KeyK','KeyL','KeyM','KeyU']);
  assert.deepEqual(visits,[['https://local.invalid/read.js','only-if-cached']]);
  assert(motionCodes(win,keys).includes('KeyK'));
  assert(motionCodes(win,keys).includes('KeyL'));
});

function lattice(origin,stride){
  const win={Map};
  const a={point:[origin,20,0]},b={point:[origin+stride,20,0]},c={point:[origin+stride*2,20,0],done:true};
  const slots=new Map([[b,{number:1}]]);
  const address=i=>(origin+i*stride)+',20';
  function invoke(){
    const graph=new win.Map(),positions=new win.Map();
    graph.set(a,[[1,0],[-1,0]]).set(b,[]).set(c,[[-1,0]]);
    for(const [i,o] of [a,b,c].entries())positions.set(address(i),o);
    graph.get(a);positions.get(address(1));positions.get(address(-1));graph.get(c);
  }
  const table=topology(win,invoke,slots);
  assert.equal(win.Map,Map);
  return table.nodes;
}
test('topology is invariant to world origin and uniform coordinate scaling',()=>{
  assert.deepEqual(lattice(7,2),lattice(-5,.25));
  assert.deepEqual(lattice(7,2).map(n=>n.x),[0,1,2]);
});

test('only measured directions are traversable, including diagonal ones',()=>{
  const before={dx:-1,dz:-1,height:0},after={dx:1,dz:1,height:0};
  const nodes=[{x:0,z:0,y:0,start:true,goal:0,ports:[after]},
    {x:1,z:1,y:0,number:1,goal:0,ports:[]},
    {x:2,z:2,y:0,goal:1,ports:[before]}];
  const pieces=[{variants:[{ports:[before,after]}]}];
  assert.equal(pathsFor(nodes,pieces,1,1e-5).length,1);
  nodes[2].y=2;
  assert.equal(pathsFor(nodes,pieces,1,1e-5).length,0);
});

function domain([token,title,kind,shade,weight],broken=false){
  const names=['one','two'];
  const items=names.map((name,i)=>({[token]:'a'+i,[title]:name,[kind]:i?'hi':'lo',[shade]:i?'Y':'X'}));
  const create=()=>({roster:Object.fromEntries(items.map(v=>[v[token],v])),ledger:items,
    stock:[{sku:'x',bucket:['lo']},{sku:'y',bucket:['hi']}]});
  function pair(a,b){
    const cells=[a,b].map(k=>({[kind]:k,[shade]:k==='lo'?'X':'Y',[weight]:.5}));
    const sums=field=>cells.reduce((m,c)=>{m[c[field]]=(m[c[field]]||0)+c[weight];return m;},{});
    const histogram=sums(kind);
    if(broken&&a==='hi'&&b==='lo')histogram.hi=1;
    return {cells,histogram,frequencies:sums(shade),fraction:'1:1'};
  }
  const flow={cards:names.map((name,i)=>({edit:{name},root:'r'+i})),targets:[],
    placement:{inventory:names.map((_,i)=>({control:'i'+i,widget:'w'+i,count:1}))}};
  const rows=['x','y'].map((item,i)=>[{dataset:{item}},{id:'i'+i,key:'w'+i}]);
  return extract([create,pair],flow,rows)?.table;
}
test('categorical table uses foreign keys and observed totals independently of field naming',()=>{
  const first=domain(['token','title','kind','shade','portion']);
  assert.equal(first.pairs.length,4);
  assert.deepEqual(first,domain(['z','p','q','s','w']));
  assert.deepEqual(first.supplies[1],{widget:'w1',codes:['hi']});
});
test('reject the whole table if even one input combination disagrees with the source totals',()=>{
  assert.equal(domain(['z','p','q','s','w'],true),undefined);
});
