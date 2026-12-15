import {openControlProbe,closeControlProbe,preserveProbeStorage,matchNodes} from './native-control-effects.mjs';

const length=a=>Math.hypot(...a);
const same=(a,b)=>a.every((v,i)=>Math.abs(v-b[i])<=.000003+Math.max(Math.abs(v),Math.abs(b[i]))*.0002);
const round=v=>Math.round(v*1e7)/1e7;
function direction(a,b){
  const q=a.clone().invert().multiply(b).normalize(),m=Math.hypot(q.x,q.y,q.z);
  const angle=2*Math.atan2(m,Math.abs(q.w))*(q.w<0?-1:1);
  return [q.x,q.y,q.z].map(v=>m>1e-9?v*angle/m:0);
}
function rate(a,b,span){
  return b.p.clone().sub(a.p).toArray().concat(direction(a.q,b.q)).map(x=>x/span);
}
const snapshot=o=>({p:o.position.clone(),q:o.quaternion.clone()});
const stationary=(a,b)=>length(rate(a,b,1))<1e-7;
const codes=[...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map(v=>'Key'+v).concat(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Space']);

// A source handler can contain both statically understood view assignments
// and a continuous camera controller. Supersede a static assignment only when
// the stepped controller reproduces that same unconditional key-down pose.
export function uncoveredActions(actions,node,views){
  const keep=[];
  for(const a of actions){
    if(a.node!==node){keep.push(a);continue;}
    const view=views.find(v=>v.code===a.input);
    if(!view||a.trigger!=='keydown'||a.operation!=='set'||a.expression?.length||
       a.condition?.length||!Number.isFinite(a.value)||!['x','y','z'].includes(a.axis))return;
    if(a.property==='position'){
      const expected=a.axis==='z'?-view.z:view[a.axis];
      if(!(Math.abs(a.value-expected)<.005))return;
    }else if(a.property==='rotation'&&a.order==='YXZ'){
      const difference=a.value+(a.axis==='x'?view.pitch:a.axis==='y'?view.yaw:0);
      if(!(Math.abs(Math.atan2(Math.sin(difference),Math.cos(difference)))<.002))return;
    }else return;
  }
  return keep;
}

// Some applications read an ordinary closure over a key set. There is no
// controller object to introspect. Verify motion with the real event listeners
// in a disposable, stepped document, independently of the implementation.
export async function keyboardMotion(writer,scene,camera,observed){
  if(!window.__threeUnityKeyboard&&!window.onkeydown&&!document.onkeydown)return;
  if(writer.hasOrbit)return;
  const cameraNode=writer.objects.get(camera);
  const canLook=cameraNode&&camera?.isPerspectiveCamera&&(!camera.parent||camera.parent.isScene)&&
    !writer.authoredClipProperties?.has(camera);
  if(!canLook&&(writer.objects.size>2500||writer.actions.length))return;
  const restore=preserveProbeStorage();
  let probe;
  try{
    probe=await openControlProbe(scene,'canvas',null,[],180,true,true,true);
    const {app,win}=probe,view=app.renderer.domElement;
    if(!view?.isConnected)return;
    if(canLook&&app.camera?.isPerspectiveCamera){
      const {probeFreeCamera}=await import('./native-free-camera.mjs');
      const free=await probeFreeCamera(probe,cameraNode,camera,writer.options.liveControls);
      const remaining=free&&uncoveredActions(writer.actions,cameraNode,free.views);
      if(remaining){
        const inputs=[...free.keys,...free.views,...free.modifiers,...free.overlays,
          ...(free.scales||[]),...(free.fullscreen||[])].map(k=>k.code);
        if(free.route?.code)inputs.push(free.route.code);
        await writer.options.write('native-motion.json',JSON.stringify({version:1,step:free.step,
          duration:0,wrap:'hold',tracks:[],controls:[],freeCamera:free}));
        if(remaining.length!==writer.actions.length&&writer.cameraStartMatrix){
          const row=writer.nodes.find(n=>n.id===cameraNode);
          if(row)row.matrix=writer.cameraStartMatrix;
        }
        writer.actions=remaining;
        writer.warn('自由相机通过隔离页面实测生成。按键、视点、拖动和移动响应可编辑。'+(free.walkArea?
          '已实测 '+free.walkArea.sections.length+' 个行走截面和 '+free.walkArea.obstacles.length+' 个内部障碍。仅约束已核实的静态边界。':
          '未核实行走边界，保留自由移动。')+(free.walkArea?.surface?
          '已用双向行走采样验证 '+free.walkArea.surface.faces.length+' 个地面三角形，按实测视高、坡度和台阶移动。':'')+
          '动态避障、步态及未验证的手势需另行核对。');
        return {cameraNode,tracks:1,seconds:free.route?.frames?.length*free.step||0,controls:[...new Set(inputs)],
          freeCamera:true,views:free.views.length,lookButtons:free.buttons};
      }
    }
    if(writer.objects.size>2500||writer.actions.length)return;
    const excluded=new Set([...observed,...(observed.extended||[])].map(t=>t.node));
    const objects=new Map([...writer.objects].map(([o,id])=>[id,o]));
    const matches=matchNodes(writer,scene,camera,app).filter(([o,id])=>{
      const src=objects.get(id);
      return o?.visible&&!o.isBone&&!o.isLight&&!excluded.has(id)&&!writer.authoredClipProperties?.has(src)
        &&src?.position.distanceTo(o.position)<.0001&&src.quaternion.angleTo(o.quaternion)<.0001;
    });
    if(!matches.length)return;
    let now=win.performance.now();
    function step(count,ms){
      for(let i=0;i<count;i++)if(!win.__threeUnityStep(now+=ms))throw Error('源渲染循环已停止');
    }
    function key(code,down){
      const letter=code.startsWith('Key')?code.slice(3):'';
      const key=letter?letter.toLowerCase():code==='Space'?' ':code;
      view.dispatchEvent(new win.KeyboardEvent(down?'keydown':'keyup',{bubbles:true,cancelable:true,
        code,key,keyCode:letter?letter.charCodeAt(0):({ArrowLeft:37,ArrowRight:39,ArrowUp:38,ArrowDown:40,Space:32})[code]}));
    }
    app.renderer.render=()=>{};
    step(3,20);
    const records=matches.map(([o,node])=>({o,node,base:snapshot(o),effects:new Map()}));
    step(5,20);
    const active=records.filter(r=>stationary(r.base,snapshot(r.o)));
    if(!active.length)return;
    for(const pass of [0,1]){
      for(const code of pass?codes.slice().reverse():codes){
        if(pass&&!active.some(r=>r.effects.has(code)))continue;
        for(const r of active)r.before=snapshot(r.o);
        key(code,true);
        const ms=pass?25:16;
        try{
          step(3,ms);
          for(const r of active)r.mid=snapshot(r.o);
          step(5,ms);
          for(const r of active)r.after=snapshot(r.o);
        }finally{key(code,false);}
        step(3,ms);
        for(const r of active){
          if(r.invalid)continue;
          const a=rate(r.before,r.mid,ms*.003),b=rate(r.mid,r.after,ms*.005);
          if(!same(a,b)||!stationary(r.after,snapshot(r.o))||!a.every(Number.isFinite)){r.invalid=true;continue;}
          if(pass){
            const value=r.effects.get(code);
            if(value?!same(value,b):length(b)>.00001)r.invalid=true;
          }else if(length(b)>.00001)r.effects.set(code,b.map(round));
        }
      }
    }
    const controls=new Map(),targets=[],testable=[];
    for(const r of active){
      if(r.invalid||r.effects.size<2||!stationary(r.base,snapshot(r.o)))continue;
      const effects=[...r.effects.values()];
      if(!effects.every(a=>effects.some(b=>same(a,b.map(x=>-x)))))continue;
      const turns=effects.map(e=>e.slice(3)).filter(v=>length(v)>0);
      if(turns.length&&!turns.every(v=>same(v,turns[0])||same(v,turns[0].map(x=>-x))))continue;
      r.options=[0,1,2,3];testable.push(r);
    }
    // Unmodified addition, alias merging and speed normalization are
    // distinct behaviors. Test every pair in one pass for all bound nodes.
    const inputs=[...new Set(testable.flatMap(r=>[...r.effects.keys()]))];
    if(!inputs.length||inputs.length>12)return;
    function chord(keys){
      for(const r of testable)r.before=snapshot(r.o);
      for(const code of keys)key(code,true);
      try{step(4,20);}finally{for(const code of keys)key(code,false);}
      for(const r of testable){
        const parts=keys.map(code=>r.effects.get(code)).filter(Boolean);
        const actual=rate(r.before,snapshot(r.o),.08);
        r.options=r.options.filter(flags=>{
          const sum=[0,0,0,0,0,0];
          let cap=0;
          for(const [i,part] of parts.entries()){
            if((flags&1)&&parts.findIndex(v=>same(v,part))!==i)continue;
            for(let j=0;j<6;j++)sum[j]+=part[j];
            cap=Math.max(cap,length(part.slice(0,3)));
          }
          const speed=length(sum.slice(0,3));
          if((flags&2)&&speed>cap)for(let j=0;j<3;j++)sum[j]*=cap/speed;
          return same(actual,sum);
        });
      }
    }
    for(const [i,a] of inputs.entries())for(const b of inputs.slice(i+1))chord([a,b]);
    // Two equal directions alone cannot distinguish OR from a speed cap.
    // Add an opposing or transverse key and check the resulting direction.
    const triples=new Set();
    for(const r of testable){
      if(r.options.length<2)continue;
      for(const [a,x] of r.effects){
        const alias=inputs.find(b=>b!==a&&r.effects.has(b)&&same(x,r.effects.get(b)));
        if(!alias)continue;
        const other=inputs.find(b=>r.effects.has(b)&&same(x.map(v=>-v),r.effects.get(b)));
        if(other)triples.add([a,alias,other].sort().join(' '));
      }
    }
    for(const keys of triples)chord(keys.split(' '));
    for(const r of testable){
      if(!r.options.length)continue;
      const flags=r.options[0];
      targets.push({node:r.node,direct:true,mergeAliases:!!(flags&1),normalizeSpeed:!!(flags&2)});
      for(const [input,v] of r.effects){
        if(!controls.has(input))controls.set(input,{input,mode:'velocity',tracks:[]});
        controls.get(input).tracks.push({node:r.node,p:v.slice(0,3),r:v.slice(3)});
      }
    }
    if(!targets.length)return;
    const bindings=[...controls.values()];
    await writer.options.write('native-motion.json',JSON.stringify({version:1,step:.02,duration:0,wrap:'hold',tracks:targets,controls:bindings}));
    writer.warn('通过两种帧率验证了 '+bindings.length+' 个键的连续位移或旋转，已生成可编辑控制。未测到的速度变化、碰撞边界及组合键需核对。');
    return {tracks:targets.length,seconds:0,controls:bindings.map(c=>c.input),direct:true};
  }finally{if(probe)closeControlProbe(probe.frame);restore();}
}
