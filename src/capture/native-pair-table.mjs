// Recover a finite two-input categorical distribution from a data-only
// module already used by the isolated preview. No source code is serialized.
const fields=o=>Object.keys(o||{});
const list=o=>Object.values(o||{});
const scalar=v=>typeof v==='string'&&v.length>0&&v.length<80;
const dict=v=>v&&typeof v==='object'&&!Array.isArray(v);
const tryCall=(fn,...args)=>{try{return fn(...args);}catch{return null;}};

// Resolve identifiers through joins with the DOM, not source field names.
function matchMember(listing,labels){
  const rows=list(listing);
  if(!rows.length)return;
  const label=fields(rows[0]).find(k=>labels.every(n=>rows.filter(o=>o?.[k]===n).length===1));
  if(!label)return;
  const objects=labels.map(n=>rows.find(o=>o?.[label]===n));
  const id=fields(objects[0]).find(k=>objects.every(o=>listing[o[k]]===o));
  if(id)return {map:listing,label,id,items:objects};
}
function totals(out,cells,field,weight){
  const names=[...new Set(cells.map(c=>c[field]))];
  return list(out).some(m=>dict(m)&&names.every(name=>Number.isFinite(m[name])&&
    Math.abs(m[name]-cells.reduce((s,c)=>s+(c[field]===name?c[weight]:0),0))<1e-6));
}
export function extract(entries,flow,rows){
  const members=flow.cards.map(c=>c.edit?.name);
  if(members.length<2||!members.every(scalar)||new Set(members).size!==members.length)return;
  const inventory=flow.placement.inventory.filter(p=>rows.some(([,r])=>p.control===r.id&&p.widget===r.key));
  const products=inventory.map(p=>list(rows.find(([,r])=>r.id===p.control)[0].dataset));
  if(products.length<2)return;
  const factories=entries.filter(f=>f.length===0);
  for(const factory of factories){
    const state=tryCall(factory);
    if(!dict(state))continue;
    const arrays=list(state).filter(v=>Array.isArray(v)&&v.length>=products.length&&v.length<1024);
    const membership=list(state).filter(dict).map(v=>matchMember(v,members)).find(Boolean);
    if(!membership)continue;
    const {map,items,id}=membership;
    const lots=arrays.flatMap(stock=>fields(stock[0]).map(k=>
      products.map(ids=>stock.find(i=>ids.includes(String(i?.[k]))))))
      .find(v=>v.every(Boolean)&&new Set(v).size===v.length);
    if(!lots)continue;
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
        const cellKey=fields(sample).find(x=>Array.isArray(sample[x])&&dict(sample[x][0])&&
          sample[x].every(c=>domain.includes(c[attr])));
        if(!cellKey)continue;
        const cell=sample[cellKey][0],initial=sample[cellKey];
        const weight=fields(cell).find(s=>initial.every(c=>Number.isFinite(c[s])&&c[s]>=0)&&
          Math.abs(initial.reduce((sum,c)=>sum+c[s],0)-1)<1e-6&&totals(sample,initial,attr,s));
        if(!weight)continue;
        const observable=fields(cell).find(s=>s!==attr&&scalar(cell[s])&&totals(sample,initial,s,weight)&&
          arrays.some(a=>items.every(i=>a.some(r=>r?.[id]===i[id]&&r[attr]===i[attr]&&scalar(r[s])))));
        if(!observable)continue;
        const records=arrays.find(a=>items.every(i=>a.some(r=>r?.[id]===i[id]&&r[attr]===i[attr]&&scalar(r[observable]))));
        pairs.length=0;
        for(const a of domain)for(const b of domain){
          const out=tryCall(fn,a,b),cells=out?.[cellKey];
          if(!Array.isArray(cells)||!cells.length||cells.length>128)continue;
          if(!cells.every(c=>domain.includes(c[attr])&&scalar(c[observable])&&Number.isFinite(c[weight])&&c[weight]>=0))continue;
          if(Math.abs(cells.reduce((sum,c)=>sum+c[weight],0)-1)>1e-6)continue;
          if(!totals(out,cells,attr,weight)||!totals(out,cells,observable,weight))continue;
          const captions=list(out).filter(s=>scalar(s)&&!domain.includes(s));
          const ratio=captions.find(s=>/\d\s*[:∶/]\s*\d/.test(s))||(captions.length===1?captions[0]:'');
          const pair={a,b,ratio,cells:cells.map(c=>({code:c[attr],category:c[observable],weight:c[weight]}))};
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
        const actors=items.map((i,n)=>({root:flow.cards[n].root,code:i[attr],category:records.find(r=>r?.[id]===i[id])[observable]}));
        if(!pairs.every(p=>p.cells.every(c=>actors.some(r=>r.code===c.code&&r.category===c.category))))continue;
        const supplies=lots.map((p,i)=>({widget:inventory[i].widget,codes:p[k]}));
        const table={actors,supplies,pairs};
        try{lineage(entries,flow,table,state,map,items,attr,membership);}catch{}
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
function lineage(entries,flow,table,state,map,items,attr,membership){
  const {id,label}=membership;
  if(!items.every(x=>list(x).some(a=>Array.isArray(a)&&dict(a[0]))))return;
  if(flow.targets.length===0||flow.targets.length>32)return;
  const mapKey=fields(state).find(k=>state[k]===map);
  const children=fields(items[0]).find(k=>items.every(a=>Array.isArray(a[k])&&dict(a[k][0])));
  if(!children)return;
  const actor=items[0],child=actor[children][0];
  const reduce=entries.find(f=>/switch\s*\(/.test(String(f))&&/\bcase\s+['"]/.test(String(f)));
  if(!reduce)return;
  const src=String(reduce),commands=[...src.matchAll(/\bcase\s+['"]([\w-]+)['"]/g)].map(m=>m[1]);
  const payload=src.match(/^[^(]*\(\s*\w+\s*,\s*\w+\s*,\s*([\w$]+)/)?.[1];
  const keys=[...new Set([...src.matchAll(/([\w$]+)(?:\?\.|\.)([\w$]+)/g)]
    .filter(m=>!payload||m[1]===payload).map(m=>m[2]))];
  if(commands.length>24||keys.length>16)return;
  const delta=entries.find(f=>f!==reduce&&f.length===2&&tryCall(f,state,1)?.[mapKey]?.[actor[id]]);
  if(!delta)return;
  const advance=s=>tryCall(delta,s,Math.max(1,Math.ceil(flow.branch.reduce((n,v)=>n+(v.duration||0),0)/(flow.clock?.duration||1))));
  let op,attempts=0;
  const identities=fields(child).filter(k=>scalar(child[k])||Number.isInteger(child[k]));
  search:for(const k of keys)for(const v of keys)for(const index of keys){
    if(new Set([k,v,index]).size!==3)continue;
    for(const childKey of identities)for(const command of commands){
      if(++attempts>12000)return;
      const run=i=>tryCall(reduce,state,command,{[k]:actor[id],[v]:child[childKey],[index]:i})?.[mapKey]?.[actor[id]]?.[children]?.[0];
      const target=run(0);
      if(!target)continue;
      if(fields(target).some(f=>Array.isArray(target[f])&&target[f].length===1&&target[f][0]===0&&
        (flow.targets.length===1||run(1)?.[f]?.[0]===1))){
        op={k,v,index,childKey,command};break search;
      }
    }
  }
  if(!op)return;
  const apply=(s,o,cmd,i)=>tryCall(reduce,s,cmd,{[op.k]:o[id],[op.v]:o[children][0][op.childKey],[op.index]:i});
  const available=(s,o)=>commands.map(cmd=>({cmd,state:apply(s,o,cmd)})).filter(result=>result.state?.[mapKey]?.[o[id]]);
  function created(s){
    if(!s)return;
    for(const k of fields(state)){
      if(!dict(state[k])||!dict(s[k]))continue;
      for(const key of fields(s[k]))if(!state[k][key]&&dict(s[k][key]))return s[k][key];
    }
  }
  const self=available(state,actor).find(a=>created(a.state));
  const donor=available(state,items[1]).find(a=>fields(state).some(k=>state[k]===null&&dict(a.state[k])&&list(a.state[k]).includes(items[1][id])));
  if(!self||!donor)return;
  const example=created(self.state);
  const shared=fields(actor).filter(k=>![attr,label,id].includes(k)&&items.every(a=>scalar(a[k])));
  const cohort=shared.filter(k=>scalar(example[k])&&example[k]!==actor[k])
    .sort((a,b)=>new Set(items.map(x=>x[a])).size-new Set(items.map(x=>x[b])).size)[0];
  if(!cohort)return;
  const cohortName=fields(example).filter(k=>k!==cohort&&k!==id&&k!==attr&&k!==label&&
    scalar(example[k])&&!shared.includes(k));
  const family=shared.find(k=>k!==cohort&&new Set(items.map(x=>x[k])).size>1&&
    new Set(items.map(x=>x[k])).size<items.length);
  const outcome=record=>({generation:record[cohort],label:cohortName.length===1?record[cohortName[0]]:''});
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
    transitions.push({a:pair.a,b:pair.b,...outcome(result)});
    if(pair.a===pair.b){
      const single=created(apply(state,a,self.cmd));if(!single)return;
      transitions.push({a:pair.a,b:pair.b,...outcome(single),self:true});
    }
  }
  // For a later generation, two otherwise equal actors may have
  // different outcomes depending on their cohort and identity.
  for(const g of new Set(transitions.map(t=>t.generation))){
    for(const a of items.filter((x,i)=>items.findIndex(y=>x[attr]===y[attr])===i)){
      const copy=JSON.parse(JSON.stringify(state));
      copy[mapKey][a[id]][cohort]=g;
      const single=created(apply(copy,a,self.cmd));
      if(single)transitions.push({a:a[attr],b:a[attr],from:g,self:true,...outcome(single)});
      const sibling=items.find(x=>x!==a&&x[attr]===a[attr]);
      if(!sibling)continue;
      copy[mapKey][sibling[id]][cohort]=g;
      for(const same of [true,false]){
        if(family)copy[mapKey][sibling[id]][family]=same?a[family]:a[family]+'#';
        const ready=advance(apply(prepare(copy,a),a,process.wait));if(!ready)continue;
        const result=created(apply(apply(ready,sibling,donor.cmd),a,process.finish));
        if(result)transitions.push({a:a[attr],b:a[attr],from:g,same,...outcome(result)});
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
      if(js.length>350000||!/\bexport\s+(?:function|const|let|\{)/.test(js)||/\b(?:window|document|fetch|XMLHttpRequest|localStorage|postMessage|navigator|setInterval)\b/.test(js))continue;
      if(!/\.reduce\s*\(|\.flatMap\s*\(|\bfor\s*\(/.test(js))continue;
      const mod=await import(url);
      modules.push(list(mod).filter(f=>typeof f==='function'&&f.constructor?.name==='Function'));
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
