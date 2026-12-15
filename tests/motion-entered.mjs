import {test} from 'node:test';
import assert from 'node:assert/strict';
import {observeEnteredMatrices} from '../src/capture/native-entered-matrices.mjs';

function fixture(){
  const stamp=[],written=[],warnings=[];
  const camera={position:{x:0,clone(){return {x:this.x};},distanceTo(p){return Math.abs(p.x-this.x);}},
    quaternion:{clone(){return {};},angleTo(){return 0;}}};
  const context={activationSteps:[{code:'KeyZ'}],singleWorldProbe:true,camera};
  const writer={objects:new Map(),nodes:[],instances:0,options:{context},warn:m=>warnings.push(m),
    bin:{array(data){written.push(data);return {offset:written.length-1,count:data.length};}}};
  const render=()=>{},renderer={render,domElement:{isConnected:true}};
  const win={document:{hidden:false},__threeUnityStep(ms){
    stamp.push(ms);return win.update?.(stamp.length)??true;
  }};
  function draw(capacity,count){
    const a=new Float32Array(capacity*16);
    const mesh={parent:{},isInstancedMesh:true,matrixAutoUpdate:false,
      instanceMatrix:{array:a,count:capacity,version:0},count,visible:!!count};
    const entry={id:'item'+writer.nodes.length,instances:{count},visible:!!count};
    writer.objects.set(mesh,entry.id);writer.nodes.push(entry);writer.instances+=count;
    const put=(i,x)=>{
      a.set([1,0,0,0,0,1,0,0,0,0,1,0,x,2,3,1],i*16);
      mesh.instanceMatrix.version++;
    };
    for(let i=0;i<count;i++)put(i,i);
    return {mesh,entry,put,frame(i){
      const width=entry.instances.count*12,values=written[entry.instanceMotion.offset];
      return values.slice(i*width,(i+1)*width);
    }};
  }
  function run(ticks=180){
    const original=win.__threeUnityStep;
    const finish=observeEnteredMatrices(writer,win,renderer);
    if(!finish)return;
    assert.equal(stamp.length,0);
    let report;
    try{
      for(let i=1;i<=ticks;i++){
        win.__threeUnityStep(i*1000/60+.01);
        if(i===29)writer.options.sourceFrame?.('walk');
        if(i===519)writer.options.sourceFrame?.('jump');
      }
    }finally{
      report=finish();
      assert.equal(win.__threeUnityStep,original);
    }
    assert.equal(stamp.length,ticks);
    return report;
  }
  return {win,renderer,render,draw,stamp,camera,written,warnings,writer,run};
}
test('observe control ticks without adding frames and keep repacked limbs in phase',()=>{
  const f=fixture();
  const arm=f.draw(8000,2),body=f.draw(9000,2),incoming=f.draw(10000,0),still=f.draw(2,2);
  incoming.mesh.instanceColor={itemSize:3,getX:()=>.5,getY:()=>1,getZ:()=>.25};
  f.win.update=i=>{
    for(const [d,offset] of [[arm,.5],[body,0]]){
      d.mesh.count=i<90?2:1;
      d.put(0,(i<90?i:400+i)+offset);d.put(1,-i+offset);
    }
    if(i===12){incoming.mesh.visible=true;incoming.mesh.count=1;incoming.put(0,18);}
    if(i===34)incoming.mesh.visible=false;
  };
  const result=f.run();
  assert.equal(result.batches,3);assert.equal(result.slots,5);
  assert.equal(result.rate,30);assert.equal(result.duration,3);
  assert.equal(f.renderer.render,f.render);
  assert.equal(arm.entry.instanceStep,true);
  assert.equal(arm.entry.instanceLoop,false);
  assert.equal(still.entry.instanceMotion,undefined);
  assert.equal(incoming.entry.visible,true);
  assert.equal(incoming.entry.instances.count,1);
  assert.equal(incoming.frame(1).every(x=>!x),true);
  assert.equal(incoming.frame(6)[9],18);
  assert.equal(incoming.frame(17).every(x=>!x),true);
  assert.deepEqual([...f.written[incoming.entry.instanceColors.offset]],[.5,1,.25]);
  for(const i of [2,70,88,90,120,180]){
    assert.equal(arm.frame(i/2)[9]-body.frame(i/2)[9],.5);
    assert.equal(body.frame(i/2)[9],i<90?i:400+i);
    assert.equal(body.frame(i/2)[21],i<90?-i:0);
  }
  f.win.__threeUnityStep(181000/60+.01);
  assert.ok(Math.abs(f.stamp.at(-1)-f.stamp.at(-2)-1000/60)<1e-6);
});
test('static draws, independent program rendering and disconnected views stay untouched',()=>{
  const f=fixture(),animated=f.draw(2,2),fixed=f.draw(2,2);
  animated.entry.program={};
  f.win.update=i=>{animated.put(0,i);fixed.put(1,1);};
  f.renderer.domElement.isConnected=false;assert.equal(f.run(),undefined);
  f.renderer.domElement.isConnected=true;f.win.document.hidden=true;assert.equal(f.run(),undefined);
  f.win.document.hidden=false;
  assert.equal(f.run().batches,0);
  assert.equal(f.stamp.length,180);
  assert.equal(f.written.length,0);
});
test('stop if tracking camera departs, and restore the original renderer when a frame throws',()=>{
  const f=fixture(),d=f.draw(10,1);
  f.win.update=i=>{d.put(0,i);if(i===22)f.camera.quaternion.angleTo=()=>1;};
  assert.equal(f.run().duration,20/60);
  assert.equal(f.stamp.length,180);
  const failed=fixture();failed.draw(1,1);
  failed.win.update=()=>{throw Error('source');};
  assert.throws(failed.run,/source/);
  assert.equal(failed.renderer.render,failed.render);
  assert.equal(failed.written.length,0);
});
test('downsample a large group in lockstep and cap per-draw bytes',()=>{
  const f=fixture(),large=f.draw(2200,800),small=f.draw(8,2);
  f.win.update=i=>{large.put(0,i);small.put(1,-i);};
  const report=f.run();
  assert.equal(report.rate,15);
  assert.equal(report.duration,3);
  assert.equal(report.batches,2);
  assert.ok(large.entry.instanceMotion.count*4<=8*1024*1024);
  assert.equal(large.frame(45)[9],180);
  assert.equal(small.frame(45)[21],-180);
});
test('reference markers remain on the original clock and translucent effects are excluded',()=>{
  const f=fixture(),d=f.draw(20,4),fx=f.draw(30,5);
  fx.mesh.material={transparent:true,depthWrite:false};
  const names=[],original=f.writer.options.sourceFrame=name=>names.push(name);
  f.win.update=i=>{d.put(0,i);fx.put(1,-i);};
  const result=f.run(810);
  assert.equal(result.batches,1);
  assert.equal(result.duration,12);
  assert.equal(d.frame(360)[9],720);
  assert.equal(fx.entry.instanceMotion,undefined);
  assert.deepEqual(result.markers,{walk:29/60,jump:519/60});
  assert.deepEqual(names,['walk','jump']);
  assert.equal(f.writer.options.sourceFrame,original);
});
