import test from 'node:test';
import assert from 'node:assert/strict';
import {prioritizeInterface,gradientStops,radialLayout,extractPage} from '../src/capture/native-interactions.mjs';
import {bindEntryOverlay,dismissalKeys,tutorialKeys,boundedTutorial} from '../src/capture/native-entry-flow.mjs';

test('a modal sequence requires two matched handlers, explicit key routes and bounded progress',()=>{
  const script=`
    this.host.querySelector(".leave").addEventListener("click",(e)=>{this.close();});
    this.more=this.host.querySelector(".forward");
    this.more.addEventListener("click",(e)=>{e.stopPropagation();this.next();});
    if(k.code==="Escape")this.close();
    else if(k.code==="ArrowRight"||k.key==="Enter")this.next();
    next(){if(this.page<pages.length-1)this.render(this.page+1);else this.close();}
  `;
  const approve=s=>boundedTutorial(s,{classList:['leave']},{classList:['forward']});
  assert.deepEqual(tutorialKeys([script]),{close:['Escape'],next:['RightArrow','Return']});
  assert.ok(approve(script));
  assert.ok(!approve(script.replace('this.next();','this.submit();')));
  assert.ok(!approve(script.replace('pages.length-1','100')));
  assert.ok(!approve(script.replace('.leave','.other')));
});

test('instrumented modal buttons keep the passive receiver and reject active event wrappers',()=>{
  const wrap=x=>'globalThis.__threeUnityEventLedger.receiver(('+x+'),"addEventListener",null,[],()=>this)';
  const code='this.go=this.el.querySelector(".go");'+
    wrap('this.go')+'.addEventListener("click",e=>{e.stopPropagation(),this.next()});'+
    wrap('this.el.querySelector(".skip")')+'.addEventListener("click",e=>{this.close()});'+
    'next(){this.i<items.length-1?this.show(this.i+1):this.close()}';
  const check=s=>boundedTutorial(s,{classList:['skip']},{classList:['go']});
  assert.ok(check(code));
  assert.ok(!check(code.replace('null,[]','null,[{}]')));
  assert.ok(!check(code.replace('()=>this','()=>save()')));
  const meta=code.replace('[],()=>this','[{"event":"click","kind":"unsupported"}]')
    .replace('[],()=>this','[{"event":"click","kind":"disclosure","property":"hide","targetType":"self"}]');
  assert.ok(check(meta));
  assert.ok(!check(meta.replace('"self"','"parent"')));
});

test('a late visible control keeps its complete parent chain without changing paint order',()=>{
  const root={},canvas={},group={parentElement:root},item={parentElement:group};
  const all=[[canvas,'viewport'],...Array.from({length:600},()=>[{},'label']),
    [root,'panel'],[group,'panel'],[item,'button']];
  const result=prioritizeInterface(all,(el,kind)=>kind==='viewport'||el===item,12);
  assert.equal(result.length,12);
  assert.equal(result[0][0],canvas);
  assert.deepEqual(result.slice(-3).map(([n])=>n),[root,group,item]);
  assert.ok(result.every((row,i)=>i===0||all.indexOf(row)>all.indexOf(result[i-1])));
  assert.equal(prioritizeInterface(all,()=>true,800),all);
});

test('double-position and partially transparent CSS stops preserve abrupt meter transitions',()=>{
  const stops=gradientStops(['rgb(60, 80, 10) 0px 23%','rgba(0, 10, 5, 0.7) 23%',
    'rgb(7, 8, 90)','rgb(0, 0, 0) 83%']);
  assert.deepEqual(stops.map(s=>s.p),[0,.23,.23,.53,.83]);
  assert.equal(stops[2].color.a,.7);
  assert.equal(gradientStops(['red 6em','rgb(2, 5, 8)']),undefined);
  assert.equal(gradientStops(['rgb(20, 30, 40)']),undefined);
});

test('off-centre CSS radial paint keeps independent radius units and aspect ratio',()=>{
  assert.deepEqual(radialLayout('ellipse 75% 40% at 33% 70%',1200,900),{x:.33,y:.7,rx:.75,ry:.4});
  assert.deepEqual(radialLayout('circle 80px',400,100),{x:.5,y:.5,rx:.2,ry:.8});
  assert.equal(radialLayout('circle 90vw',400,100),undefined);
  assert.ok(Math.abs(radialLayout('',640,400).rx-Math.SQRT1_2)<1e-6);
});

test('a classless, textless fill becomes an editable image layer that ignores the pointer',async()=>{
  const style={display:'block',position:'absolute',pointerEvents:'none',opacity:'1',
    backgroundColor:'rgba(0, 0, 0, 0)',backgroundImage:'none',visibility:'visible',writingMode:'horizontal-tb'};
  const draw=[];
  const make=(localName,parentElement,css=style)=>({
    localName,parentElement,style:css,namespaceURI:'http://www.w3.org/1999/xhtml',
    matches:()=>false,closest:()=>null,hasAttribute:()=>false,getAttribute:()=>null,
    querySelectorAll:()=>[],children:[],childNodes:[],childElementCount:0,classList:[],
    getBoundingClientRect:()=>({left:20,top:20,width:250,height:20,right:270,bottom:40})
  });
  const root=make('html'),body=make('body',root),panel=make('section',body);
  const fill=make('i',panel,{...style,backgroundImage:'linear-gradient(rgb(210, 150, 32) 0px 16%, rgb(45, 36, 22))'});
  panel.children=panel.childNodes=[fill];panel.childElementCount=1;panel.querySelectorAll=()=>[fill];
  const win={innerWidth:800,innerHeight:600,getComputedStyle:el=>el.style};
  const doc={body,defaultView:win,documentElement:root,querySelectorAll:()=>[],
    createElement:()=>({toBlob:cb=>cb(new Blob(['pixels'])),getContext:()=>({
      createImageData:(w,h)=>({data:new Uint8ClampedArray(w*h*4)}),putImageData:image=>draw.push(image.data)})})};
  const previous=globalThis.window;globalThis.window=win;
  try{
    const warnings=new Set(),files=[];
    const result=await extractPage(doc,'https://example.invalid/view',true,warnings,
      {fragment:panel,write:async path=>files.push(path)},1);
    const row=result.nodeEntries.get(fill);
    assert.equal(row.parent,result.nodeEntries.get(panel).key);
    assert.equal(row.passThrough,true);
    assert.equal(row.kind,'panel');assert.equal(row.image,files[0]);
    assert.equal(draw.length,1);assert.ok(draw[0][0]>draw[0].at(-4));
    assert.deepEqual([...warnings],[]);
  }finally{
    if(previous===undefined)delete globalThis.window;else globalThis.window=previous;
  }
});

const listener=`function resume(ev){
  if(ev.type==='keydown'){if(ev.code!=='KeyT'&&ev.key!=='Escape')return;}
  screen.removeEventListener('click',resume);
  document.removeEventListener('keydown',resume,true);
  screen.classList.remove('revealed');
}`;
const classes={contains:v=>v==='revealed'};
test('a keyboard route requires an explicit guard, a matching overlay and one shared handler',()=>{
  assert.deepEqual(dismissalKeys([listener],classes),['T','Escape']);
  assert.deepEqual(dismissalKeys([listener.replace('keydown\',resume','keydown\',other')],classes),[]);
  assert.deepEqual(dismissalKeys([listener],{contains:()=>false}),[]);
  assert.deepEqual(dismissalKeys([listener,listener],classes),[]);
});

test('a sole entry button dismisses just its covering sheet, ignoring ambiguous and inert controls',()=>{
  const win={innerWidth:1024,innerHeight:768,__tuKeyboardSources:[listener],
    getComputedStyle(){return {position:'absolute',display:'block',opacity:'1',visibility:'visible'};}};
  const el=(parent,txt='')=>({parentElement:parent,textContent:txt,closest:()=>null,
    classList:classes,contains:()=>false,querySelector:()=>null,
    getBoundingClientRect:()=>({left:0,top:0,right:1024,bottom:768,width:1024,height:768})});
  const body=el(null),doc={body,defaultView:win},sheet=el(body),button=el(sheet,'Tap to enter');
  const canvas=el(body),row={kind:'button',rules:[]},layer={kind:'panel',key:'dismiss',rules:[]};
  const entries=new Map([[canvas,{kind:'viewport'}],[sheet,layer],[button,row]]);
  sheet.querySelectorAll=()=>[button];
  const original=Object.fromEntries(Object.keys(win).map(k=>[k,globalThis[k]]));
  try{
    Object.assign(globalThis,win);
    assert.equal(bindEntryOverlay(doc,entries,canvas),'dismiss');
    assert.deepEqual(row.rules.map(r=>r.event),['click','keydown:T','keydown:Escape']);
    assert.ok(row.rules.every(r=>r.kind==='hidden'&&r.target===layer.key&&r.value==='true'));
    assert.deepEqual(layer.rules,[]);
    row.rules.length=0;
    sheet.querySelectorAll=()=>[button,el(sheet,'undo')];
    assert.equal(bindEntryOverlay(doc,entries,canvas),undefined);
    sheet.querySelectorAll=()=>[button];row.passThrough=true;
    assert.equal(bindEntryOverlay(doc,entries,canvas),undefined);
    assert.equal(row.rules.length,0);
  }finally{
    for(const [k,v] of Object.entries(original))if(v===undefined)delete globalThis[k];else globalThis[k]=v;
  }
});
