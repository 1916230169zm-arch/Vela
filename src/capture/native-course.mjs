import {panelData} from './native-collection.mjs';

const digits=s=>(s.match(/\d+/g)||[]).map(Number);
const check=(ok,text)=>{if(!ok)throw Error(text);};
const unique=a=>[...new Set(a)];
const most=a=>{const n=new Map();for(const s of a)n.set(s,(n.get(s)||0)+1);return [...n.keys()].sort((a,b)=>n.get(b)-n.get(a))[0];};
const rate=40;
const emission=o=>o.material.emissive.clone().multiplyScalar(o.material.emissiveIntensity).toArray();
const light=o=>({color:o.color.toArray(),intensity:o.intensity,range:o.distance,decay:o.decay});
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const keyFor=s=>s.match(/(?:^|[^A-Za-z0-9])([A-Za-z])(?=[^A-Za-z0-9]|$)/)?.[1]?.toUpperCase();
export function progressData(el,parent){
  const b=el.getBoundingClientRect(),h=el.parentElement.getBoundingClientRect(),win=el.ownerDocument.defaultView;
  const css=color=>color?.match(/[\d.]+/g)?.map((x,i)=>+x/(i<3?255:1));
  let color=win.getComputedStyle(el).accentColor;
  for(const sheet of el.ownerDocument.styleSheets)try{
    for(const rule of sheet.cssRules){
      const selector=rule.selectorText?.split('::-webkit-progress-value');
      if(selector?.length===2&&el.matches(selector[0])&&rule.style.backgroundColor)color=rule.style.backgroundColor;
    }
  }catch{}
  return {parent:parent.r.key,x:(b.x-h.x)/h.width,y:(b.y-h.y)/h.height,w:b.width/h.width,h:b.height/h.height,
    color:css(color),bg:css(win.getComputedStyle(el).backgroundColor)};
}
function phases(s){
  if(s.count<4||s.count>512||s.times.length<6)return;
  const row=i=>s.values.slice(i*s.count,(i+1)*s.count),a=row(0),b=row(1),c=row(2);
  if(unique(a).length!==2||unique(b).length!==2||unique(c).length!==1)return;
  const safe=unique(a.filter((x,i)=>x===b[i])),danger=unique(b.filter((x,i)=>x!==a[i]));
  if(safe.length!==1||danger.length!==1||unique([...a,...b,...c]).length!==4)return;
  return {safe:safe[0],danger:danger[0],clear:c[0],warning:a.find(x=>x!==safe[0])};
}
function centersOf(obj,count){
  check(obj?.count===count&&obj.position.length()<1e-6&&obj.quaternion.w===1&&obj.scale.toArray().every(x=>x===1),'实例坐标非局部平面');
  const m=obj.instanceMatrix.array;
  const points=Array.from({length:count},(_,j)=>[m[j*16+12],m[j*16+14]].map(x=>Math.round(x*1e5)/1e5));
  const axes=[0,1].map(k=>unique(points.map(p=>p[k])).sort((a,b)=>a-b));
  for(const a of axes)check(a.length>=2&&a.every((x,j)=>Math.abs(x-a[0]-j*(a[1]-a[0]))<.0001),'非等距平面');
  check(axes[0].length*axes[1].length===count&&unique(points.map(String)).length===count,'实例坐标不唯一');
  return {points,pitch:Math.min(...axes.map(a=>a[1]-a[0]))};
}
function substitute(base,others,fields){
  const d=digits(base.text);
  let i=-1;
  return base.text.replace(/\d+/g,x=>{
    ++i;
    const hits=fields.filter(k=>base[k]===+x&&others.some(o=>o[k]!==+x)&&
      others.every(o=>digits(o.text)[i]===o[k]&&digits(o.text).length===d.length));
    return hits.length===1?'{'+hits[0]+'}':x;
  });
}
// Infer interaction on a regular grid by changing the sampled transform
// in an isolated stepped copy. Only a stream identical on distinct paths
// may define time windows. No source functions are exported or replayed.
export function probeCourse({actor,shownNow,read,live,input,step,fresh,controls,shown}){
  const streams=actor.streams.filter(phases);
  if(streams.length!==1||actor.timers.length!==1||!actor.min)return;
  const s=streams[0],timer=actor.timers[0],state=phases(s),n=s.count;
  const fields=digits(timer.format);
  if(fields.length!==2||timer.amount*40>24000)return;
  const lifeIndex=1-timer.index,initialLife=fields[lifeIndex];
  if(initialLife<2||initialLife>12)return;
  const labels=shownNow.filter(x=>x.r.kind==='label'&&x.r.key!==timer.key&&read(live(x)));
  const title=labels.find(x=>digits(read(live(x))).length>=2),hint=labels.find(x=>x!==title&&!digits(read(live(x))).length);
  const clock=live(shownNow.find(x=>x.r.key===timer.key));
  if(!title||!hint||!clock)return;
  const text=live(title),msg=live(hint);
  const progress=[...clock.ownerDocument.querySelectorAll('progress')].find(e=>shown(e));
  const parent=progress&&controls.find(x=>live(x)===progress.parentElement);
  const parentOf=x=>x&&controls.find(v=>v.r.key===x.r.parent);
  const buttons=controls.filter(x=>x.r.kind==='button'&&!shown(live(x)));
  const course={stream:actor.streams.indexOf(s),initialLife,lifeIndex,rate,danger:state.danger,titleKey:title.r.key,
    hintKey:hint.r.key,goals:[],lights:[],stages:[],progress:parent?progressData(progress,parent):undefined};
  const tap=k=>{input(k,true);input(k,false);};
  let replay,cover,grid;
  const limit=Math.ceil((timer.amount+1)*rate);
  function run(mode,hits=[],quota=0,base){
    const pairs=fresh().filter(([o])=>o),map=new Map(pairs.map(([o,id])=>[id,o]));
    const hero=map.get(actor.node),surface=map.get(s.node),attr=surface?.geometry.attributes[s.name];
    check(hero&&hero.parent===surface?.parent&&attr&&(!cover||!shown(live(cover))),'重新开始时层级变化');
    const board=hero.parent,layout=centersOf(surface,n);
    grid??=layout;
    check(equal(grid,layout),'多次重开网格不一致');
    const {points,pitch}=grid;
    const hidden=pairs.filter(([o])=>o.parent===board&&o.isGroup&&!o.visible);
    const lights=pairs.filter(([o])=>o.isLight&&o.parent===board).map(([o,id])=>({o,node:id,start:light(o)}));
    const times=[],values=[],samples=[],damage=[],goals=[],active=new Set();
    let lastLife=initialLife,unlock=0,restored=0,cycle=0,firing=false,cleared=0;
    let lo=0,hi=pitch,attempt=-1,skill=course.code;
    const place=(x,z)=>{hero.position.x=x;hero.position.z=z;};
    const nearest=()=>points.reduce((best,[x,z],j)=>{
      const d=(hero.position.x-x)**2+(hero.position.z-z)**2;
      return d<best.d?{d,j}:best;
    },{d:Infinity}).j;
    const at=v=>Array.from({length:n},(_,i)=>i).filter(i=>attr.getX(i)===v);
    for(let i=0;i<=limit;i++){
      let measure=false,near=false;
      if(i){
        const wantHit=hits.includes(cycle);
        let options=wantHit?[...at(state.warning),...at(state.danger)]:at(state.safe);
        if(!wantHit&&goals.length)options=options.filter(j=>goals.every(g=>Math.hypot(points[j][0]-g.o.position.x,points[j][1]-g.o.position.z)>pitch*.85));
        if(mode!=='idle'&&options.length)place(...points[quota?options.at(-1):options[0]]);
        if(mode==='dash'&&i===Math.round(s.times[1]*rate))tap(actor.burst.code);
        if(mode==='probe'&&goals.length&&active.size===0){
          const target=goals[active.size],p=target.o.position;
          if(attempt<0&&base.samples[i].hint!==base.samples[unlock].hint&&
            base.samples.slice(i,i+18).every(v=>!v.firing&&v.title===base.samples[i].title))attempt=0;
          if(attempt>=0){
            const offset=attempt===0?0:attempt===1?pitch:(lo+hi)/2;
            place(p.x+offset,p.z);
            measure=true;
            if(attempt===1&&skill){
              tap('Key'+skill);
              check(!target.surfaces.some(v=>!equal(emission(v.child),v.start)),'远处可触发按键');
            }
          }
        }else if(goals.length&&active.size<quota&&!base.samples[i].firing){
          const target=goals[active.size],p=target.o.position;
          place(p.x,p.z);near=true;
        }
        if(near||(measure&&attempt===13)){
          const target=goals[active.size],p=target.o.position;
          place(p.x,p.z);
          const old=new Set(board.children);
          tap('Key'+skill);
          const changed=target.surfaces.filter(v=>!equal(emission(v.child),v.start));
          check(changed.length===1,'近距离按键未改变独立发光材质');
          const {child,node,start}=changed[0],newLights=board.children.filter(o=>!old.has(o)&&o.isPointLight);
          const lamp=newLights[0];
          const item={rootNode:target.id,surfaceNode:node,initialEmission:start,activeEmission:emission(child),
            light:lamp&&light(lamp),offset:lamp&&[lamp.position.x-p.x,lamp.position.y-p.y,p.z-lamp.position.z]};
          const count=board.children.length;
          tap('Key'+skill);
          check(board.children.length===count&&equal(item.activeEmission,emission(child)),'按键存在多次叠加效果');
          if(mode==='probe')course.goals.push(item);
          else check(equal(item,course.goals[active.size]),'重复点亮效果不一致');
          active.add(target);
          attempt=-1;measure=false;
        }
        step(1);
      }
      let changed=!times.length;
      for(let j=0;j<n&&!changed;j++)changed=values[values.length-n+j]!==attr.getX(j);
      if(changed){
        times.push(i/rate);
        for(let j=0;j<n;j++)values.push(attr.getX(j));
        check(values.length<=262144,'超出实例采集预算');
        const now=at(state.danger).length>0;
        if(firing&&!now){cycle++;cleared++;}
        firing=now;
      }
      const numbers=digits(read(clock)),life=numbers[lifeIndex];
      if(life<lastLife){
        check(life===lastLife-1&&attr.getX(nearest())===state.danger&&damage.at(-1)?.cycle!==cycle,'伤害与格子状态不匹配');
        damage.push({i,cycle});
      }
      if(life>lastLife)restored+=life-lastLife;
      lastLife=life;
      if(!unlock&&hidden.some(([o])=>o.visible)){
        unlock=i;
        for(const [o,id] of hidden.filter(([o])=>o.visible)){
          const surfaces=pairs.filter(([child])=>child.parent===o&&child.material?.emissive)
            .map(([child,node])=>({child,node,start:emission(child)}));
          if(surfaces.length)goals.push({id,o,surfaces,poses:[]});
        }
      }
      if(life>samples.at(-1)?.life)check(i===unlock,'额外恢复时机');
      const row={i,life,collected:active.size,title:read(text),hint:read(msg),remaining:numbers[timer.index],
        progress:progress?.position,firing,visible:hero.visible};
      samples.push(row);
      if(measure){
        const close=row.hint!==base.samples[i].hint;
        if(!attempt){
          skill=keyFor(row.hint);
          check(close&&skill,'无法识别接近操作');
          course.code=skill;
        }else if(attempt===1)check(!close,'操作范围超出网格');
        else if(close)lo=(lo+hi)/2;else hi=(lo+hi)/2;
        if(attempt===12)course.radius=(lo+hi)/2;
        attempt++;
      }
      if(unlock&&i-unlock<200)for(const g of goals)g.poses.push(g.surfaces.map(v=>[v.child.position.y,v.child.rotation.y]));
      if(mode==='dash'&&damage.length)return {samples,damage};
      if(!life||i>=(timer.amount-1)*rate){
        if(!replay){
          const actual=buttons.filter(x=>shown(live(x)));
          check(actual.length===1,'结果按钮不唯一');
          replay=actual[0];const panel=parentOf(replay);cover=parentOf(panel);
          check(cover&&panel,'找不到结果层');
          Object.assign(course,{again:replay.r.id,againKey:replay.r.key,panel:panel.r.key,overlay:cover.r.key});
        }
        if(!shown(live(replay)))continue;
        const outcome=panelData(live(replay),read,[],NaN);
        check(outcome,'无法获取结果文案');
        const changes=lights.filter(l=>!equal(l.start,light(l.o))).map(l=>({node:l.node,start:l.start,end:light(l.o)}));
        return {samples,damage,life,restored,unlock,goals,changes,values,times,outcome,collected:active.size,dodged:cleared-damage.length};
      }
    }
    throw Error('未出现限时结果');
  }
  const idle=run('idle');
  check(!idle.life&&idle.damage.length===initialLife,'初始生命未耗尽');
  const base=run('safe'),count=base.goals.length;
  check(base.life===initialLife&&!base.damage.length&&base.samples.length>idle.samples.length,'安全区域仍受击');
  const after=base.samples.filter((x,i)=>x.firing&&!base.samples[i-1]?.firing).findIndex(x=>x.i>base.unlock);
  const runs=[base];
  if(count){
    check(count<=16&&after>0,'目标数量或激活时间无法验证');
    const probe=run('probe',[0],count,base);
    check(probe.restored>0&&probe.life===initialLife&&probe.collected===count,'未验证阶段恢复或全收集');
    course.restore=probe.restored;course.unlock=base.unlock/rate;course.lights=base.changes;
    runs.push(probe,run('activation',[0,after+1],count,base));
    if(count>1)runs.push(run('partial',[after+1],count-1,base));
    // Match local rotation rate and a full period of a periodic offset.
    for(const [j,g] of base.goals.entries()){
      const item=course.goals[j],k=g.surfaces.findIndex(v=>v.node===item.surfaceNode);
      const y=g.poses.map(p=>p[k][0]),rot=g.poses.map(p=>p[k][1]),omega=rot[1]-rot[0];
      if(rot.every((x,i)=>Math.abs(x-rot[0]-i*omega)<.0001)){
        item.yaw=-rot[0];item.speed=-omega*rate;
      }
      let lag=0,error=.004;
      for(let l=4;l<y.length/2;l++){
        const e=Math.max(...y.slice(l).map((v,i)=>Math.abs(v-y[i])));
        if(e<error){lag=l;error=e;}
      }
      if(lag)item.height=y.slice(0,lag);
    }
  }
  runs.push(run('loss',[0,...(count?[after+1]:[])],0,base));
  for(const r of runs){
    check(equal(r.times,base.times)&&equal(r.values,base.values)&&r.unlock===base.unlock&&
      r.samples.length===base.samples.length&&r.samples.every((v,i)=>v.title===base.samples[i].title&&
      v.progress===base.samples[i].progress&&v.remaining===base.samples[i].remaining)&&equal(r.changes,base.changes),
      '用户操作会改变时间表');
    check(r.damage.length===initialLife+r.restored-r.life&&r.life>0,'伤害累计不一致');
  }
  check(idle.values.every((v,i)=>v===base.values[i])&&idle.times.every((v,i)=>v===base.times[i]),'失败前时间表不一致');
  const resultShape=r=>r.outcome.labels.map(x=>x.text.replace(/\d+/g,'#'));
  if(count){
    check(!equal(resultShape(base),resultShape(runs[1]))&&runs.every(r=>equal(resultShape(r),resultShape(r.collected===count?runs[1]:base))),
      '收集数量与结果不一致');
  }
  const {samples}=base;
  course.duration=samples.at(-1).i/rate;
  course.cells=grid.points.flatMap(([x,z])=>[x,-z]);
  course.clockTimes=samples.filter((r,i)=>i&&r.remaining!==samples[i-1].remaining).map(v=>v.i/rate);
  check(course.clockTimes.every((t,i)=>samples[Math.round(t*rate)].remaining===timer.amount-i-1),'倒计时非等步下降');
  if(course.progress){
    const rows=samples.filter((r,i)=>!i||r.progress!==samples[i-1].progress);
    course.progress.times=rows.map(r=>r.i/rate);course.progress.values=rows.map(r=>r.progress);
  }
  const flash=seq=>{
    const end=seq.lastIndexOf(false);
    return end<0?[]:seq.slice(0,end+1);
  };
  const first=idle.damage[0].i;
  course.blink=flash(idle.samples.slice(first,idle.damage[1].i).map(v=>v.visible));
  if(actor.burst){
    const dash=run('dash',[0]),start=Math.round(s.times[1]*rate);
    const stop=dash.damage[0]?.i;
    if(stop>start&&stop<start+rate){
      course.protection=(stop-start)/rate;
      course.burstBlink=flash(dash.samples.slice(start,stop).map(v=>v.visible));
    }
  }
  const describe=r=>substitute({text:r.hint,collected:0},runs.slice(1).map(v=>({text:v.samples[r.i].hint,collected:v.samples[r.i].collected})),['collected']);
  const forms=samples.map(describe);
  const starts=samples.filter((r,i)=>!i||r.title!==samples[i-1].title);
  const delayed=actor.burst?fresh():null;
  for(const [index,r] of starts.entries()){
    const end=starts[index+1]?.i||samples.length;
    const range=samples.slice(r.i,end),standard=most(range.filter(v=>!v.firing).map(v=>forms[v.i])),
      active=most(range.filter(v=>v.firing).map(v=>forms[v.i]));
    const stage={time:r.i/rate,title:r.title,standard,active};
    let firstRegular=range.find(v=>forms[v.i]===(v.firing?active:standard));
    if(firstRegular&&firstRegular!==r){
      stage.notice=forms[r.i];stage.noticeUntil=firstRegular.i/rate;
    }
    course.stages.push(stage);
  }
  // Probe the text shown while a key is recharging and while another
  // target is in range. The latter can change with the stage title.
  if(delayed){
    const map=new Map(delayed.map(([o,id])=>[id,o])),hero=map.get(actor.node),attr=map.get(s.node).geometry.attributes[s.name];
    let trial=-1,expected=0;
    for(const r of samples){
      const stage=course.stages.find(v=>v.time===r.i/rate);
      if(stage){
        if(r.i===0)trial=0;
        if(!stage.notice)expected=r.i;
        else expected=Math.round(stage.noticeUntil*rate);
      }
      const current=course.stages.filter(v=>v.time<=r.i/rate).at(-1);
      const safe=grid.points.findIndex(([x,z],j)=>attr.getX(j)===state.safe&&course.goals.every(g=>{
        const p=map.get(g.rootNode).position;return Math.hypot(p.x-x,p.z-z)>course.radius+grid.pitch*.3;
      }));
      if(safe>=0||r.i===expected+2){
        const point=grid.points[safe>=0?safe:0];
        hero.position.x=point[0];hero.position.z=point[1];
      }
      if(r.i===expected+1&&count&&r.i>=base.unlock&&!r.firing){
        const p=map.get(course.goals[0].rootNode).position;
        hero.position.x=p.x;hero.position.z=p.z;
      }
      if(r.i===expected+2){trial=r.i;tap(actor.burst.code);}
      if(r.i)step(1);
      const form=read(msg);
      if(r.i===expected+1&&keyFor(form)===course.code&&count&&r.i>=base.unlock)current.near=form;
      if(r.i===trial&&form!==r.hint&&!r.firing&&form!==current.near)current.cooldown=form;
      if(current.cooldown&&form===current.cooldown)course.cooldownHint=Math.max(course.cooldownHint||0,(r.i-trial+1)/rate);
    }
  }
  const keyIndex=course.stages.find(v=>v.standard?.includes('{collected}'))?.standard?.split('{collected}')[0];
  if(keyIndex)for(const st of course.stages)for(const k of ['near','cooldown','active','notice','standard']){
    if(st[k]?.startsWith(keyIndex+'0'))st[k]=keyIndex+'{collected}'+st[k].slice(keyIndex.length+1);
  }
  course.fail=idle.outcome;
  const outcome=r=>{
    const copy=JSON.parse(JSON.stringify(r.outcome));
    for(const [i,l] of copy.labels.entries()){
      const same=runs.filter(x=>x.outcome.labels[i]?.text.replace(/\d+/g,'#')===l.text.replace(/\d+/g,'#'));
      l.text=substitute({...r,text:l.text},same.map(x=>({...x,text:x.outcome.labels[i].text})),['life','collected','dodged']);
    }
    return copy;
  };
  course.win=outcome(count?runs[1]:base);
  if(count)course.timeout=outcome(base);
  live(replay).click();step(1);
  check(!shown(live(replay))&&read(clock)===timer.format,'未确认结果页重开');
  Object.assign(s,{times:base.times,values:base.values});
  actor.course=course;
}
