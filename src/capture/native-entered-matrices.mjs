// A page entered through menus cannot be reconstructed by opening its initial
// URL in another frame. Observe existing control tests without advancing them.
// Matrices in a compact draw belong to slots, not persistent simulation IDs.
const stride=12, fps=60, frames=12*fps, maxSamples=48*1024*1024;
const maxDraw=8*1024*1024;
function countOf(o){
  if(!o.visible)return 0;
  return Number.isInteger(o.count)&&o.count>=0&&o.count<=o.instanceMatrix.count?o.count:-1;
}

// Only charge for the visible prefix. Several draw lists can reserve a
// substantial amount of unused space for future births and level changes.
function snapshot(o,n){
  const a=o.instanceMatrix.array;
  if(a.length<n*16)return;
  const out=new Float32Array(n*stride);
  for(let i=0,j=0;i<n*16;i+=4){
    out[j++]=a[i];out[j++]=a[i+1];out[j++]=a[i+2];
  }
  return out.every(Number.isFinite)?out:null;
}
function captureColors(d,n){
  const attr=d.o.instanceColor;
  if(!attr||attr.itemSize!==3||n<=d.colors.length/3)return;
  const colors=new Float32Array(n*3);
  colors.set(d.colors);
  for(let i=d.colors.length/3;i<n;i++){
    colors[i*3]=attr.getX(i);colors[i*3+1]=attr.getY(i);colors[i*3+2]=attr.getZ(i);
  }
  if(colors.every(Number.isFinite))d.colors=colors;
}
function same(a,b){
  if(a.length!==b.length)return false;
  for(let k=0;k<a.length;k++)if(Math.abs(a[k]-b[k])>1e-6)return false;
  return true;
}
function publish(writer,d,rate){
  const {entry,history,max,colors}=d;
  const width=max*stride,packed=new Float32Array(width*history.length);
  const base=new Float32Array(max*16);
  for(let i=0;i<history.length;i++)packed.set(history[i],width*i);
  for(let i=0;i<max;i++){
    for(let c=0;c<4;c++)for(let r=0;r<3;r++)base[16*i+c*4+r]=packed[i*stride+c*3+r];
    base[16*i+15]=1;
  }
  const delta=max-entry.instances.count;
  writer.instances+=delta;
  entry.instances=writer.bin.array(base);
  entry.instances.count=max;
  if(colors.length===max*3)entry.instanceColors=writer.bin.array(colors);
  entry.instanceMotion=writer.bin.array(packed);
  entry.instanceSampleRate=rate;
  entry.instanceLoop=false;
  // Slots can exchange occupants with no count change. Step all members
  // together, including zero-scale hidden slots, on the same source tick.
  entry.instanceStep=true;
  entry.visible=true;
}

export function observeEnteredMatrices(writer,win,renderer){
  const context=writer.options?.context;
  if(!context?.singleWorldProbe||!context.activationSteps?.length||
     !win?.__threeUnityStep||!renderer?.render||win.document?.hidden||!renderer.domElement?.isConnected)return;
  const nodes=new Map(writer.nodes.map(n=>[n.id,n]));
  const draws=[];
  let seed=0;
  for(const [o,id] of writer.objects){
    if(!o.isInstancedMesh||!o.instanceMatrix?.array||!o.instanceMatrix.count||o.morphTexture)continue;
    const entry=nodes.get(id);
    if(!entry?.instances||entry.program||entry.materialHidden||entry.instanceMotion||entry.instancePivots)continue;
    // An input-triggered translucent effect or first-person overlay cannot
    // safely be replayed as an autonomous world-space object.
    if(o.material?.transparent&&o.material.depthWrite===false)continue;
    if(o.layers&&context.camera?.layers&&!o.layers.test(context.camera.layers))continue;
    let p=o.parent;
    while(p&&p!==context.camera&&p.visible!==false)p=p.parent;
    if(p)continue;
    const n=countOf(o);
    if(n<0||n>12000||seed+n>80000)continue;
    const first=snapshot(o,n);
    if(!first)continue;
    seed+=n;
    const d={o,entry,parent:o.parent,attribute:o.instanceMatrix,version:o.instanceMatrix.version,history:[first],
      max:n,colors:new Float32Array(),active:false};
    captureColors(d,n);
    draws.push(d);
  }
  if(!draws.length)return;
  const step=win.__threeUnityStep,camera=context.camera;
  const orientation=camera?.quaternion?.clone();
  let tick=0,skip=2,stopped='',peak=0,lastSourceTick=0;
  const sparseCost=(1+frames/4)*stride*4,markers={};
  const sourceFrame=writer.options.sourceFrame;
  if(sourceFrame)writer.options.sourceFrame=function(name,...args){
    if(name==='walk'||name==='jump')markers[name]=lastSourceTick/fps;
    return sourceFrame.call(this,name,...args);
  };
  function observe(ms){
    if(tick>=frames||stopped)return;
    if(Math.abs(ms-(tick+1)*1000/fps)>.05){stopped='时钟不连续';return;}
    tick++;
    if(tick%skip)return;
    if(win.document?.hidden||!renderer.domElement.isConnected){stopped='视图中断';return;}
    if(orientation&&camera.quaternion.angleTo(orientation)>.35){stopped='相机朝向已改变';return;}
    let total=0,largest=0;
    for(const d of draws){
      if(d.invalid)continue;
      const {o,history}=d,n=countOf(o),last=history.at(-1);
      if(o.parent!==d.parent||n<0||n>12000){d.invalid=true;continue;}
      let current=last;
      if(n*stride!==last.length||o.instanceMatrix!==d.attribute||o.instanceMatrix.version!==d.version){
        d.attribute=o.instanceMatrix;
        d.version=o.instanceMatrix.version;
        const next=snapshot(o,n);
        if(!next){d.invalid=true;continue;}
        if(!same(next,last)){
          const high=Math.max(d.max,n),extra=high-(d.active?d.max:0);
          if(high*sparseCost>maxDraw||(peak+extra)*sparseCost>maxSamples){
            d.invalid=true;d.active=true;d.history.length=0;continue;
          }
          peak+=extra;current=next;d.active=true;
          if(n>d.max){d.max=n;captureColors(d,n);}
        }
      }
      history.push(current);
      if(d.active){total+=d.max;largest=Math.max(largest,d.max);}
    }
    const factor=stride*4*(1+frames/skip);
    if((total*factor>maxSamples||largest*factor>maxDraw)&&skip<4){
      skip*=2;
      for(const d of draws)d.history=d.history.filter((_,i)=>i%2===0);
    }
  }
  win.__threeUnityStep=function(ms){
    const result=step.call(this,ms);
    lastSourceTick=Math.round(ms*fps/1000);
    if(result===false)stopped='回调结束';
    else try{observe(ms);}catch{stopped='矩阵读取中止';}
    return result;
  };
  return function finish(){
    win.__threeUnityStep=step;
    if(sourceFrame)writer.options.sourceFrame=sourceFrame;
    let batches=0,slots=0,bytes=0,duration=0,skipped=0;
    for(const d of draws){
      if(!d.active)continue;
      const size=d.max*stride*4*d.history.length;
      if(d.invalid||d.history.length<8||d.history.every(f=>same(f,d.history[0]))||
         size>maxDraw||bytes+size>maxSamples||d.o.instanceColor&&d.colors.length!==d.max*3){skipped++;continue;}
      publish(writer,d,fps/skip);
      bytes+=size;batches++;slots+=d.max;duration=(d.history.length-1)*skip/fps;
    }
    if(batches)writer.warn('记录了角色输入复测期间的 '+batches+' 批实例运动，共 '+slots+' 个实例槽。按实测 '+duration.toFixed(2)+' 秒演示后保持末帧，包含当时的输入反应与视野变化，未还原独立决策或实时响应。');
    if(skipped)writer.warn('有 '+skipped+' 批实例因轨迹不完整或超过采样预算保留原姿态。');
    return {batches,slots,bytes,duration,rate:fps/skip,skipped,stopped,markers};
  };
}
