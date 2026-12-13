// Recover a finite two-input categorical distribution from a data-only
// module already used by the isolated preview. No source code is serialized.
const fields=o=>Object.keys(o||{});
const list=o=>Object.values(o||{});
const scalar=v=>typeof v==='string'&&v.length>0&&v.length<80;
const dict=v=>v&&typeof v==='object'&&!Array.isArray(v);
const tryCall=(fn,...args)=>{try{return fn(...args);}catch{return null;}};

function extract(entries,flow,rows){
  const members=flow.cards.map(c=>c.edit?.name);
  if(members.length<2||!members.every(scalar)||new Set(members).size!==members.length)return;
  const inventory=flow.placement.inventory.filter(p=>rows.some(([,r])=>p.control===r.id&&p.widget===r.key));
  const products=inventory.map(p=>list(rows.find(([,r])=>r.id===p.control)[0].dataset));
  if(products.length<2)return;
  const factories=entries.filter(f=>f.length===0&&/return\s+[\w$\{]/.test(String(f)));
  for(const factory of factories){
    const state=tryCall(factory);
    if(!dict(state))continue;
    const arrays=list(state).filter(v=>Array.isArray(v)&&v.length>=products.length&&v.length<1024);
    const stock=arrays.find(items=>products.every(ids=>items.some(i=>ids.includes(i.id))));
    const map=list(state).find(v=>dict(v)&&members.every(n=>list(v).some(i=>i?.name===n&&i.id)));
    if(!map||!stock)continue;
    const items=members.map(n=>list(map).find(i=>i.name===n));
    const lots=products.map(ids=>stock.find(i=>ids.includes(i.id)));
    for(const k of fields(lots[0])){
      if(!lots.every((p,i)=>Array.isArray(p[k])&&p[k].length===inventory[i].count&&p[k].every(scalar)))continue;
      const domain=[...new Set(lots.flatMap(p=>p[k]))];
      if(domain.length<2||domain.length>16)continue;
      const attr=fields(items[0]).find(key=>items.every(o=>domain.includes(o[key])));
      if(!attr)continue;
      const pairs=[];
      for(const fn of entries.filter(f=>f.length===2)){
        const sample=tryCall(fn,domain[0],domain[0]);
        if(!dict(sample))continue;
        const cellKey=fields(sample).find(x=>Array.isArray(sample[x])&&sample[x][0]?.[attr]===domain[0]);
        if(!cellKey)continue;
        const cell=sample[cellKey][0];
        const weight=fields(cell).find(s=>Number.isFinite(cell[s])&&cell[s]>0&&cell[s]<=1);
        const observable=fields(cell).find(s=>s!==attr&&scalar(cell[s])&&dict(sample[s+'s'])&&cell[s] in sample[s+'s']);
        if(!weight||!observable)continue;
        const records=arrays.find(a=>items.every(i=>a.some(r=>r.id===i.id&&r[attr]===i[attr]&&r[observable])));
        if(!records)continue;
        pairs.length=0;
        for(const a of domain)for(const b of domain){
          const out=tryCall(fn,a,b),cells=out?.[cellKey];
          if(!Array.isArray(cells)||!cells.length||cells.length>128)continue;
          if(!cells.every(c=>domain.includes(c[attr])&&scalar(c[observable])&&Number.isFinite(c[weight])&&c[weight]>=0))continue;
          if(Math.abs(cells.reduce((sum,c)=>sum+c[weight],0)-1)>1e-6)continue;
          if(!domain.every(t=>Math.abs(out[k]?.[t]-cells.reduce((n,c)=>n+(c[attr]===t?c[weight]:0),0))<1e-6))continue;
          const pair={a,b,ratio:scalar(out.ratio)?out.ratio:'',cells:cells.map(c=>({code:c[attr],category:c[observable],weight:c[weight]}))};
          // Only emit axis captions for a Cartesian product whose source
          // row and column values match every cell in row-major order.
          const axes=list(out).filter(v=>Array.isArray(v)&&v.length>1&&v.length<=12&&v.every(scalar));
          const keys=fields(cells[0]).filter(k=>k!==attr&&k!==observable&&k!==weight);
          const candidates=[];
          for(const x of axes)for(const y of axes){
            if(x===y||x.length*y.length!==cells.length)continue;
            if(keys.some(u=>keys.some(v=>u!==v&&cells.every((c,i)=>c[u]===x[Math.floor(i/y.length)]&&c[v]===y[i%y.length]))))
              candidates.push({x,y});
          }
          if(candidates.length){
            const grid=candidates.find(c=>c.x.join('')===a&&c.y.join('')===b)||candidates[0];
            pair.rowLabels=grid.x;pair.columnLabels=grid.y;
          }
          pairs.push(pair);
        }
        if(pairs.length!==domain.length**2)continue;
        const actors=items.map((i,n)=>({root:flow.cards[n].root,code:i[attr],category:records.find(r=>r.id===i.id)[observable]}));
        if(!pairs.every(p=>p.cells.every(c=>actors.some(r=>r.code===c.code&&r.category===c.category))))continue;
        const supplies=lots.map((p,i)=>({widget:inventory[i].widget,codes:p[k]}));
        const table={actors,supplies,pairs};
        try{lineage(entries,flow,table,state,map,items,attr);}catch{}
        return {table,state};
      }
    }
  }
}

// A repeated heading on two controls is only a candidate. Require the
// source's pure HTML formatter to reproduce the full primary button.
function summary(w,entries,state,rows){
  const buttons=rows.filter(([o,r])=>o.localName==='button'&&r.id&&r.visible);
  const normalize=s=>s.replace(/\s+/g,'');
  for(const fn of entries.filter(f=>f.length===1&&/<(?:span|small|b)\b/.test(String(f)))){
    const markup=tryCall(fn,state);
    if(typeof markup!=='string'||markup.length>4096)continue;
    const tree=w.document.createElement('template');tree.innerHTML=markup;
    const text=normalize(tree.content.textContent);
    const match=buttons.find(([o])=>o.children.length>=2&&normalize(o.textContent)===text);
    if(!match)continue;
    const title=match[0].firstElementChild.firstChild.textContent.trim();
    if(!title||title.length>80)continue;
    const aliases=buttons.filter(([o])=>o===match[0]||o.firstChild?.textContent?.trim()===title);
    const labels=rows.filter(([o,r])=>r.kind==='label'&&aliases.some(([b])=>b.contains(o)));
    const totals=labels.filter(([,r])=>r.label==='0').map(([,r])=>r.key);
    const count=labels.find(([,r])=>/^0\D+$/.test(r.label));
    const status=labels.find(([o])=>o===match[0].lastElementChild);
    return {title,open:aliases.map(([,r])=>r.id),totals,count:count?.[1].key,countText:count?.[1].label,status:status?.[1].key};
  }
}


// Learn lineage metadata by exploring a pure reducer on private JSON snapshots.
// Infer operation names and payload fields from valid transitions. Require
// both a full indexed gesture and a successful multi-actor transfer.
function lineage(entries,flow,table,state,map,items,attr){
  if(!items.every(x=>scalar(x.generation)&&Array.isArray(Object.values(x).find(a=>Array.isArray(a)&&a[0]?.id))))return;
  if(flow.targets.length===0||flow.targets.length>32)return;
  const mapKey=fields(state).find(k=>state[k]===map);
  const children=fields(items[0]).find(k=>Array.isArray(items[0][k])&&items[0][k][0]?.id);
  const actor=items[0],child=actor[children][0];
  const reduce=entries.find(f=>/switch\s*\(/.test(String(f))&&/\bcase\s+['"]/.test(String(f)));
  if(!reduce)return;
  const src=String(reduce),commands=[...src.matchAll(/\bcase\s+['"]([\w-]+)['"]/g)].map(m=>m[1]);
  const keys=[...new Set([...src.matchAll(/\.([a-zA-Z]\w*Id)\b/g)].map(m=>m[1]))];
  if(commands.length>24||keys.length>16)return;
  const delta=entries.find(f=>f!==reduce&&f.length===2&&tryCall(f,state,1)?.[mapKey]?.[actor.id]);
  if(!delta)return;
  const advance=s=>tryCall(delta,s,Math.max(1,Math.ceil(flow.branch.reduce((n,v)=>n+(v.duration||0),0)/(flow.clock?.duration||1))));
  let op;
  search:for(const k of keys)for(const v of keys){
    if(k===v)continue;
    for(const command of commands){
      const ret=tryCall(reduce,state,command,{[k]:actor.id,[v]:child.id,index:0});
      const target=ret?.[mapKey]?.[actor.id]?.[children]?.[0];
      if(target&&list(target).some(a=>Array.isArray(a)&&a.length===1&&a[0]===0)){
        op={k,v,command};break search;
      }
    }
  }
  if(!op)return;
  const apply=(s,o,cmd,i)=>tryCall(reduce,s,cmd,{[op.k]:o.id,[op.v]:o[children][0].id,index:i});
  const available=(s,o)=>commands.map(cmd=>({cmd,state:apply(s,o,cmd)})).filter(result=>result.state?.[mapKey]?.[o.id]);
  function created(s){
    if(!s)return;
    for(const k of fields(state)){
      if(!dict(state[k])||!dict(s[k]))continue;
      for(const key of fields(s[k]))if(!state[k][key]&&scalar(s[k][key]?.generation))return s[k][key];
    }
  }
  const self=available(state,actor).find(a=>created(a.state));
  const donor=available(state,items[1]).find(a=>fields(state).some(k=>state[k]===null&&dict(a.state[k])&&list(a.state[k]).includes(items[1].id)));
  if(!self||!donor)return;
  const prepare=(s,o)=>{
    for(let i=0;i<flow.targets.length;i++)if(!(s=apply(s,o,op.command,i)))return;
    return s;
  };
  const prepared=prepare(state,actor);if(!prepared)return;
  let process;
  for(const a of available(prepared,actor)){
    const ready=advance(a.state);if(!ready)continue;
    const loaded=apply(ready,items[1],donor.cmd);
    if(!loaded)continue;
    const transfer=available(loaded,actor).find(a=>created(a.state));
    if(transfer){process={wait:a.cmd,finish:transfer.cmd};break;}
  }
  if(!process)return;
  const transitions=[];
  for(const pair of table.pairs){
    const a=items.find(x=>x[attr]===pair.a),b=items.find(x=>x!==a&&x[attr]===pair.b);
    if(!a||!b)return;
    const ready=advance(apply(prepare(state,a),a,process.wait));if(!ready)return;
    const result=created(apply(apply(ready,b,donor.cmd),a,process.finish));
    if(!result)return;
    transitions.push({a:pair.a,b:pair.b,generation:result.generation,label:result.crossLabel});
    if(pair.a===pair.b){
      const single=created(apply(state,a,self.cmd));if(!single)return;
      transitions.push({a:pair.a,b:pair.b,generation:single.generation,label:single.crossLabel,self:true});
    }
  }
  // For a later generation, two otherwise equal actors may have
  // different outcomes depending on their cohort and identity.
  for(const g of new Set(transitions.map(t=>t.generation))){
    for(const a of items.filter((x,i)=>items.findIndex(y=>x[attr]===y[attr])===i)){
      const copy=JSON.parse(JSON.stringify(state));
      copy[mapKey][a.id].generation=g;
      const single=created(apply(copy,a,self.cmd));
      if(single)transitions.push({a:a[attr],b:a[attr],from:g,self:true,generation:single.generation,label:single.crossLabel});
      const sibling=items.find(x=>x!==a&&x[attr]===a[attr]);
      if(!sibling)continue;
      copy[mapKey][sibling.id].generation=g;
      for(const same of [true,false]){
        if(scalar(a.familyId))copy[mapKey][sibling.id].familyId=same?a.familyId:a.familyId+'#';
        const ready=advance(apply(prepare(copy,a),a,process.wait));if(!ready)continue;
        const result=created(apply(apply(ready,sibling,donor.cmd),a,process.finish));
        if(result)transitions.push({a:a[attr],b:a[attr],from:g,same,generation:result.generation,label:result.crossLabel});
      }
    }
  }
  table.transitions=transitions;
}

function localize(table,flow,elements){
  // Find the source-language field aligned across all detail cards.
  const labels=flow.cards.map(c=>elements.filter(e=>e.key.startsWith(c.root.slice(0,-1))&&e.kind==='label'&&e.label).map(e=>e.label));
  const actors=table.actors;
  if(!labels.every((l,i)=>l.includes(actors[i].code)))return;
  const names=labels.map((l,i)=>l[l.indexOf(actors[i].code)+1]);
  if(!names.every(scalar)||!actors.every((x,i)=>actors.every((y,j)=>(x.category===y.category)===(names[i]===names[j]))))return;
  for(const p of table.pairs)for(const cell of p.cells)cell.category=names[actors.findIndex(a=>a.code===cell.code)];
  actors.forEach((a,i)=>a.category=names[i]);
}
export async function probePairTable(w,flow,rows,elements=[]){
  const files=[...new Set(w.performance.getEntriesByType('resource').map(e=>e.name)
    .filter(u=>new URL(u).origin===location.origin&&/\.m?js(?:\?|$)/i.test(u)))].slice(0,48);
  const modules=[];
  for(const url of files){
    try{
      const response=await w.fetch(url,{cache:'force-cache'});
      if(!response.ok||+response.headers.get('content-length')>350000)continue;
      const js=await response.text();
      if(js.length>350000||!/\bexport\s+function\b/.test(js)||/\b(?:window|document|fetch|XMLHttpRequest|localStorage|postMessage|navigator|setInterval)\b/.test(js))continue;
      if(!/\.reduce\s*\(|\.flatMap\s*\(/.test(js))continue;
      const mod=await import(url);
      modules.push(list(mod).filter(f=>typeof f==='function'&&/^function\s/.test(String(f))));
    }catch{}
  }
  for(const entries of modules){
    const result=extract(entries,flow,rows);
    if(!result)continue;
    localize(result.table,flow,elements);
    const ui=summary(w,modules.flat(),result.state,rows);
    return Object.assign(result.table,ui);
  }
}
