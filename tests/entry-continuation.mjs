import test from 'node:test';
import assert from 'node:assert/strict';
import {bindEntryOverlay,captureTutorial,tutorialKeys} from '../src/capture/native-entry-flow.mjs';

const entry=`ev=>{
 if(ev.type==='keydown'){if(ev.key!=='Enter'&&ev.code!=='Space')return;}
 panel.removeEventListener('click',go);window.removeEventListener('keydown',go,true);
 panel.classList.remove('active');
}`;
const keyboard=`ev=>{
 if(ev.key==='Escape')this.close();
 else if(ev.key==='Enter'||ev.code==='ArrowRight')this.next();
 else if(ev.code==='ArrowLeft')this.render(Math.max(0,this.index-1));
}`;
const controller=`
 this.body.querySelector(".leave").addEventListener('click',e=>{this.close();});
 this.more=this.body.querySelector(".forward");
 this.more.addEventListener('click',e=>{e.stopPropagation();this.next();});
 next(){this.index<items.length-1?this.render(this.index+1):this.close()}`.replace(/'/g,'`');

// Simulate the existing live document. No module source or handler text
// from the mock script is evaluated.
async function measure({source=controller,handler=entry,alreadyVisible=false,otherPrompt=false,servedScript}={}){
  const style={display:'block',visibility:'visible',opacity:'1',position:'absolute'};
  function create(parentElement,localName='div',textContent=''){
    const node={parentElement,localName,textContent,isConnected:true,style,children:[],closest:()=>null,
      querySelectorAll:()=>[],querySelector:()=>null,classList:[],innerText:textContent,
      contains(v){return v===this||this.children.some(c=>c.contains(v));},
      getBoundingClientRect:()=>({width:960,height:540,top:0,left:0,right:960,bottom:540})};
    parentElement?.children.push(node);
    return node;
  }
  const body=create(null,'body'),canvas=create(body,'canvas'),layer=create(body),button=create(layer,'button','Tap to enter');
  const cover=create(body),dialog=create(cover),close=create(dialog,'button','Skip'),next=create(dialog,'button','Continue');
  let clicks=0,index=0;
  const dots=create(dialog);
  const render=()=>{dots.children.forEach((d,i)=>d.className=i===index?'active':'idle');};
  for(let i=0;i<3;i++)create(dots,'span');
  render();
  close.classList=['leave'];next.classList=['forward'];
  layer.classList={contains:v=>v==='active'};
  const hidden={...style,visibility:'hidden',opacity:'0'};
  if(alreadyVisible)layer.style=hidden;else cover.style=hidden;
  button.click=()=>{clicks++;layer.style=hidden;cover.style=style;};
  next.click=()=>{index++;render();};
  button.closest=s=>s==='button,[role=button]'?button:null;
  layer.querySelectorAll=()=>[button];
  cover.childElementCount=1;
  dialog.querySelectorAll=s=>s==='button'?[close,next]:[dots,close,next];
  const win={innerWidth:960,innerHeight:540,__threeUnityKeyboard:true,__tuKeyboardSources:[handler,keyboard],
    getComputedStyle:el=>el.style};
  const doc={body,defaultView:win,location:{href:'http://localhost/index.html'},scripts:[{textContent:source}],
    querySelector:()=>null,querySelectorAll:s=>s.includes('aria-modal')?[dialog]:[],
    createTreeWalker:()=>{let seen=false;return {nextNode:()=>seen?null:(seen=true,
      {nodeValue:'Tap to enter',parentElement:otherPrompt?layer:button})};}};
  win.location={origin:'http://localhost'};win.performance={getEntriesByType:()=>[]};
  if(servedScript)doc.scripts=[{src:'http://localhost/__three_unity__/bridge.js'},
    {src:'https://invalid.example/other.js'},{src:'http://localhost/local.mjs?rev=1'}];
  function snapshot(tag,items){
    const nodeEntries=new Map(items.map((el,i)=>[el,{kind:el===canvas?'viewport':el.localName==='button'?'button':'panel',
      key:tag+i,parent:el===dialog?tag+'0':'',rules:[],w:1,h:1}]));
    return {nodeEntries,entries:[...nodeEntries.values()]};
  }
  const result=snapshot('base',[cover,dialog,close,next,canvas,layer,button]);
  const extract=async(doc,href,live,warnings,opts,tag)=>snapshot(tag,
      opts.fragment===cover?[cover,dialog,close,next]:[dialog,close,next]);
  const globals={...win,NodeFilter:{SHOW_TEXT:4},document:doc};
  const old=new Map(Object.keys(globals).map(k=>[k,globalThis[k]]));
  try{
    Object.assign(globalThis,globals);
    bindEntryOverlay(doc,result.nodeEntries,canvas);
    const warnings=new Set();
    const count=await captureTutorial(doc,result,{servedScript},extract,warnings);
    return {count,index,clicks,entry:result.nodeEntries.get(button),rows:result.entries,warnings};
  } finally{
    for(const [k,v] of old)if(v===undefined)delete globalThis[k];else globalThis[k]=v;
  }
}

test('one-shot entry can reveal an initially hidden, reversible three-card modal',async()=>{
  const out=await measure();
  assert.equal(out.count,3);assert.equal(out.clicks,1);
  assert.equal(out.index,2,'never submit the final card');
  assert.equal(out.warnings.size,0);
  assert.ok(out.entry.rules.every(r=>r.kind==='tutorialOpen'&&r.target==='base5'&&r.value==='guide00'));
  const byKey=new Map(out.rows.map(r=>[r.key,r]));
  assert.equal(byKey.size,out.rows.length);
  assert.ok(byKey.get('guide00').hiddenAttr);
  const rules=out.rows.flatMap(e=>e.rules);
  assert.equal(rules.filter(r=>r.kind==='tutorialBack'&&r.event==='keydown:LeftArrow').length,2);
  for(const rule of rules.filter(r=>r.kind==='tutorialNext')){
    const back=rules.find(r=>r.kind==='tutorialBack'&&r.property===rule.value);
    assert.equal(back.value,rule.property);
    assert.equal(byKey.get(rule.value).parent,'guide00');
    assert.equal(back.target,rule.target);
  }
});
test('no extra click without authenticated entry, matching text target and bounded code',async()=>{
  for(const settings of [{source:controller.replace('items.length','99')},
    {handler:entry.replace('keydown\x27,go','keydown\x27,other')},{otherPrompt:true}]){
    const out=await measure(settings);
    assert.equal(out.clicks,0);assert.equal(out.index,0);
    assert.equal(out.entry.rules[0].kind,'hidden');
  }
});
test('existing modal uses the same finite graph and ignores unproven previous-page keys',async()=>{
  const out=await measure({alreadyVisible:true});
  assert.equal(out.clicks,0);assert.equal(out.count,3);
  assert.equal(tutorialKeys([keyboard.replace('Math.max','Math.min')]).back,undefined);
});
test('already served local scripts can verify a modal, missing or unbounded text cannot advance it',async()=>{
  for(const content of [controller,'',controller.replace('items.length','42')]){
    const calls=[];
    const out=await measure({alreadyVisible:true,servedScript:async url=>{calls.push(url);return content;}});
    assert.deepEqual(calls,['http://localhost/local.mjs?rev=1']);
    assert.equal(out.index,content===controller?2:0);
    assert.equal(out.clicks,0);
  }
});
