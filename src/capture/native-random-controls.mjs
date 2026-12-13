// Re-run an authored click with controlled Math.random inputs in the disposable probe.
// Only emit independent numeric outputs whose domain, rounding and draw index are verified.
function numericSnapshot(widgets){
  const values=new Map(), labels=new Map();
  for(const [el,row] of widgets){
    if(el.localName==='input'&&['range','number'].includes(el.type)&&el.value!==''&&Number.isFinite(+el.value))
      values.set(row.key,{value:+el.value,step:Number(el.step)||0});
    else if(row.kind==='label'&&!el.childElementCount&&el.textContent.length<180)labels.set(row.key,el.textContent.trim());
  }
  return {values,labels};
}
export function traceRandomClick(win,el){
  const original=win.Math.random;let count=0;
  try{win.Math.random=()=>{count++;return original.call(win.Math);};el.click();}finally{win.Math.random=original;}
  return count;
}
export function randomEffects(win,el,widgets,count){
  if(!count||count>32)return null;
  function sample(draw){
    let i=0;const original=win.Math.random;
    try{win.Math.random=()=>draw(i++);el.click();}finally{win.Math.random=original;}
    return i===count?numericSnapshot(widgets):null;
  }
  const end=1-1e-10,lo=sample(()=>0),hi=sample(()=>end);
  if(!lo||!hi)return null;
  const candidates=[...lo.values.keys()].filter(k=>hi.values.get(k)?.value!==lo.values.get(k).value);
  if(!candidates.length)return null;
  // Encode each random draw's index in separate binary probes, including mirrors of a field.
  const bits=[];for(let bit=1;bit<count;bit*=2)bits.push(sample(i=>(i&bit)?end:0));
  const draws=Array.from({length:7},(_,k)=>Array.from({length:count},(_,i)=>(((((k+1)*2654435761)^((i+1)*2246822519))>>>0)/4294967296+.14719*k)%1));
  const trials=draws.map(draw=>sample(i=>draw[i]));if([...bits,...trials].some(v=>!v))return null;
  const outputs=[];
  for(const target of candidates){
    const a=lo.values.get(target),b=hi.values.get(target),min=a.value,max=b.value;if(max<=min)continue;
    let draw=0,independent=true;
    bits.forEach((s,i)=>{const value=s.values.get(target)?.value;if(Math.abs(value-max)<1e-8)draw+=2**i;else if(Math.abs(value-min)>1e-8)independent=false;});
    if(!independent||draw>=count)continue;
    const step=a.step||0;
    for(const rule of ['round','floor','linear']){
      if(rule!=='linear'&&step<=0)continue;
      const fn=u=>rule==='linear'?min+(max-min)*u:min+(rule==='floor'?Math.floor(u*((max-min)/step+1)):Math.round(u*(max-min)/step))*step;
      if(!trials.every((s,i)=>Math.abs(fn(draws[i][draw])-s.values.get(target)?.value)<Math.max(1e-7,step*1e-4)))continue;
      outputs.push({target,draw,min,max,step,rule});break;
    }
  }
  if(!outputs.length)return null;
  const labels=[];
  for(const [target,text] of lo.labels){
    const match=/^(.*?)(-?\d+(?:\.\d+)?)([^\d]*)$/.exec(text);if(!match||hi.labels.get(target)===text)continue;
    for(const output of outputs){let found=false;
      for(const scale of [1,100,1000,10]){const decimals=(match[2].split('.')[1]||'').length;
        if([lo,hi,...trials].every(s=>match[1]+(s.values.get(output.target).value*scale).toFixed(decimals)+match[3]===s.labels.get(target))){
          labels.push({target,source:output.target,prefix:match[1],suffix:match[3],decimals,scale});found=true;break;
        }
      }if(found)break;
    }
  }
  return {outputs,labels};
}