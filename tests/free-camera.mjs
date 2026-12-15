import {test} from 'node:test';
import assert from 'node:assert/strict';
import {measureFreeCamera,inferResponse,measureDisplay,telemetryTemplate} from '../src/capture/native-free-camera.mjs';

// Synthetic, remappable input driver. The controller under test never sees
// the implementation or any references to its state.
function driver({fixed=false,instant=false}={}){
  const codes=['Digit8','KeyJ','KeyG','KeyB','KeyM','KeyZ','KeyU','KeyV','KeyN','KeyT','ShiftRight','KeyO'];
  const step=.025,held=new Set();
  let p,vx=0,vz=0,time=0,tour=0;
  const restore=second=>{
    p=second?{x:6,y:2,z:-8,yaw:-2.8,pitch:.3}:{x:1,y:2,z:4,yaw:.2,pitch:.04};
    vx=vz=tour=0;
  };
  restore(false);
  const frame=n=>{
    for(let i=0;i<n;i++){
      time+=step;
      if(tour>0){tour-=step;p.z+=step*2;}
      const m=code=>Number(held.has(code));
      p.yaw+=(m('KeyU')-m('KeyV'))*step*1.7;
      p.pitch+=(m('KeyN')-m('KeyT'))*step*.53;
      const x=m('KeyG')-m('KeyB'),z=m('KeyM')-m('KeyZ');
      const speed=(held.has('ShiftRight')?3.6:1.8)/Math.max(1,Math.hypot(x,z));
      const a=fixed?0:p.yaw,c=Math.cos(a),s=Math.sin(a);
      const k=instant?1:1-Math.exp(-step/.11);
      vx+=(speed*(x*c+z*s)-vx)*k;
      vz+=(speed*(z*c-x*s)-vz)*k;
      p.x+=vx*step;p.z+=vz*step;
    }
    return {...p,y:p.y+.003*Math.sin(time),pitch:p.pitch+.001*Math.cos(time*1.6)};
  };
  const drag=(button,dx,dy)=>{
    if(button===2){
      p.yaw+=dx*.0035;p.pitch=Math.max(-1,Math.min(1.3,p.pitch+dy*.004));
    }
    return frame(1);
  };
  const key=(code,down)=>{
    if(!down){held.delete(code);return;}
    held.add(code);
    if(code==='Digit8'||code==='KeyJ')restore(code==='KeyJ');
    if(code==='KeyO')tour=tour>0?0:3;
  };
  return {codes,frame,drag,key,step};
}
const near=(a,b,tol=.015)=>assert.ok(Math.abs(a-b)<tol,`${a} != ${b}`);

test('camera probes infer arbitrary pose, move, turn, modifier and pointer bindings',()=>{
  const p=measureFreeCamera(driver());
  assert.deepEqual(p.buttons,[2]);
  near(p.lookX,.0035,1e-6);near(p.lookY,.004,.00002);
  near(p.minPitch,-1);near(p.maxPitch,1.3);
  assert.deepEqual(p.views.map(v=>v.code),['Digit8','KeyJ']);
  near(p.views[1].z,-8);near(p.views[1].yaw,-2.8);
  near(p.keys.find(k=>k.code==='KeyM').z,1.8);
  near(p.keys.find(k=>k.code==='KeyG').x,1.8);
  near(p.keys.find(k=>k.code==='KeyV').yaw,-1.7);
  near(p.keys.find(k=>k.code==='KeyN').pitch,.53);
  near(p.response,.11,.002);assert.equal(p.normalize,true);
  near(p.modifiers[0].gain,2);assert.equal(p.modifiers[0].code,'ShiftRight');
  assert.equal(p.route.code,'KeyO');near(p.route.frames.at(-1).z,10,.06);
});
test('camera-independent world coordinates are not mistaken for local motion',()=>{
  assert.equal(measureFreeCamera(driver({fixed:true})),undefined);
});
test('instant key release has no inferred damping',()=>{
  assert.equal(measureFreeCamera(driver({instant:true})).response,0);
});
test('response fitting is rate independent',()=>{
  for(const rate of [30,60,144]){
    const dt=1/rate,tau=.14,duration=.75;
    const lag=dt*(1-Math.exp(-duration/tau))/Math.expm1(dt/tau);
    near(inferResponse(lag,duration,dt),tau,1e-6);
  }
});

function displayDriver({change='uniform',staticRate=false,subElement=false}={}){
  const initial={w:1501,h:981},step=1/50;
  const canvas={width:initial.w,height:initial.h,getBoundingClientRect:()=>({width:920,height:500})};
  const panel=id=>({id,localName:'aside',children:[],getAnimations:()=>[],
    getBoundingClientRect(){return {left:3,top:5,width:this.on?150:0,height:21};}});
  const help=panel('one'),meter=panel('two');
  help.textContent='Instructions';
  const controls=new Map([help,meter].map(el=>[el,{fixed:true,kind:'label',key:el.id}]));
  const win={innerWidth:920,innerHeight:500,document:{documentElement:{},body:{},getElementById:id=>id===help.id?help:meter},
    getComputedStyle:()=>({opacity:'1',visibility:'visible'})};
  let full=null,pass=0;
  const frame=(_count,dt=step)=>{
    meter.textContent='View '+canvas.width+' x '+canvas.height+' | FPS: '+(staticRate?50:Math.round(1/dt));
  };
  const key=(code,down)=>{
    if(!down)return;
    if(code==='KeyZ')full=full?null:subElement?help:canvas;
    if(code==='KeyJ')help.on=!help.on;
    if(code==='Digit7')meter.on=!meter.on;
    if(code==='KeyB'){
      pass++;
      const factor=pass%(change==='cycle'?3:2)===0?1:.73;
      canvas.width=Math.round(initial.w*factor);
      canvas.height=Math.round(initial.h*(change==='crop'?1:factor));
      if(change==='layout')canvas.getBoundingClientRect=()=>({width:920*factor,height:500*factor});
    }
  };
  return {win,controls,codes:['KeyZ','KeyJ','Digit7','KeyB'],key,frame,canvas,step,initial,fullscreenElement:()=>full};
}
test('display probe restores source state and infers remapped scale, page fullscreen and measured telemetry',()=>{
  const d=displayDriver(),result=measureDisplay(d);
  assert.equal(result.scales[0].code,'KeyB');near(result.scales[0].factor,.73,.001);
  assert.deepEqual(result.fullscreen,[{code:'KeyZ'}]);
  assert.equal(result.overlays[0].text,'Instructions');
  assert.equal(result.overlays[1].template,'View {width} x {height} | FPS: {fps}');
  assert.equal(d.fullscreenElement(),null);
  assert.equal(d.canvas.width,d.initial.w);assert.equal(d.canvas.height,d.initial.h);
  for(const el of d.controls.keys())assert.equal(el.on,false);
});
test('display probe rejects crop, CSS layout, cycles, nested fullscreen and unresponsive telemetry',()=>{
  for(const change of ['crop','layout','cycle']){
    const r=measureDisplay(displayDriver({change,staticRate:true,subElement:true}));
    assert.deepEqual(r.scales,[]);assert.deepEqual(r.fullscreen,[]);
    assert.equal(r.overlays[1].template,undefined);
  }
});
test('only one reversible rate token can vary across two known clocks',()=>{
  const samples=[30,75,30].map(rate=>({step:1/rate,width:131,height:90,text:'131 × 90  '+rate.toFixed(1)+' fps'}));
  assert.deepEqual(telemetryTemplate(samples),{template:'{width} × {height}  {fps} fps',decimals:1});
  assert.equal(telemetryTemplate(samples.map(s=>({...s,step:s.step*1.25}))),undefined);
  assert.equal(telemetryTemplate(samples.map((s,i)=>({...s,text:s.text+' '+i}))),undefined);
  assert.equal(telemetryTemplate(samples.map(s=>({...s,text:s.text.replace('fps','points')}))),undefined);
});
