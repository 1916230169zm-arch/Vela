import {loadProbe} from './native-ui-states.mjs';

const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function address(el){
  if(el.id)return '#'+CSS.escape(el.id);
  const parts=[];
  for(;el&&el!==el.ownerDocument.body;el=el.parentElement)
    parts.unshift(':nth-child('+([...el.parentElement.children].indexOf(el)+1)+')');
  return 'body>'+parts.join('>');
}
function sourcePath(el){
  const src=el.currentSrc||el.src||el.querySelector('source')?.src;
  return src?decodeURIComponent(new URL(src,el.baseURI).pathname).replace(/^\/+/, ''):'';
}
// Keep Web Audio analysis confined to a disposable frame. Only accept a
// complete, non-branching buffer -> static filters -> gain -> output route,
// with two observed target values for the same gain parameter.
export async function captureBufferControls(base,options,warnings){
  const controls=[...base.nodeEntries].filter(([el,row])=>row.kind==='button'&&!el.disabled&&!el.form&&
    typeof el.onclick==='function'&&/\b(?:AudioContext|createBufferSource)\b/.test(String(el.onclick)));
  if(!controls.length)return;
  const saved=Object.entries(localStorage),frame=await loadProbe(),contexts=new Set();
  try{
    const win=frame.contentWindow,doc=win.document;
    const connect=win.AudioNode.prototype.connect,edges=new Map(),events=[];
    win.AudioNode.prototype.connect=function(to,...args){
      contexts.add(this.context);
      edges.set(this,edges.has(this)?null:to);
      if(to===this.context.destination)return to; // silent probe
      return connect.call(this,to,...args);
    };
    const change=win.AudioParam.prototype.setTargetAtTime;
    win.AudioParam.prototype.setTargetAtTime=function(value,time,tau){
      events.push({param:this,value,tau,initial:this.value});
      return change.apply(this,arguments);
    };
    const started=new Set(),start=win.AudioBufferSourceNode.prototype.start;
    win.AudioBufferSourceNode.prototype.start=function(...args){
      if(!args.some(x=>x!==0))started.add(this);
      return start.apply(this,args);
    };
    for(const [origin,row] of controls.slice(0,8)){
      const button=doc.querySelector(address(origin));if(!button)continue;
      for(let i=0;i<30&&!button.onclick;i++)await wait(80);
      if(!button.onclick)continue;
      const labels=[origin,...origin.querySelectorAll('*')].filter(el=>!el.childElementCount&&base.nodeEntries.has(el));
      const tap=async()=>{
        events.length=0;button.click();await wait(45);
        return {changes:events.slice(),texts:labels.map(el=>doc.querySelector(address(el))?.textContent?.trim())};
      };
      started.clear();
      const a=await tap(),b=await tap();
      let bound=0;
      for(const src of started){
        const filters=[];let gain=edges.get(src);
        while(gain instanceof win.BiquadFilterNode&&filters.length<8){filters.push(gain);gain=edges.get(gain);}
        const buf=src.buffer;
        if(!buf||!src.loop||src.loopStart||(src.loopEnd&&src.loopEnd<buf.duration)||src.detune.value||
          src.playbackRate.value!==1||buf.numberOfChannels>2||buf.duration>30||buf.length*buf.numberOfChannels>4000000||
          !(gain instanceof win.GainNode)||edges.get(gain)!==src.context.destination)continue;
        const pair=[a,b].map(x=>x.changes.find(v=>v.param===gain.gain));
        if(!pair.every(x=>x&&x.value>=0&&x.value<=1&&x.tau>=0&&x.tau<60)||pair[0].value===pair[1].value)continue;
        const {bytes,sha256}=await renderLoop(buf,filters);
        const path='generated-'+sha256+'.wav';
        await options.write('AudioAssets/'+path,bytes);
        const key='buffer-'+base.media.length;
        base.media.push({key,page:row.page,name:origin.getAttribute('aria-label')||row.id,path,sha256,volume:pair[0].initial,rate:1,loop:true});
        pair.forEach(({value,tau},i)=>row.rules.push({kind:'audioFade',target:key,press:i+1,event:'click',
          offset:value,slope:tau,source:'Observed Web Audio'}));
        bound++;
      }
      if(!bound){warnings.add(row.id+' · 未能验证按钮触发的 Web Audio 循环音轨及增益变化。');continue;}
      labels.forEach((el,j)=>{
        if(!a.texts[j]||!b.texts[j]||a.texts[j]===b.texts[j])return;
        for(const [i,state] of [a,b].entries())row.rules.push({kind:'text',target:base.nodeEntries.get(el).key,
          prefix:state.texts[j],press:i+1,event:'click',source:'Observed Web Audio'});
      });
    }
  }finally{
    for(const context of contexts)if(context.state!=='closed')context.close().catch(()=>{});
    frame.remove();
    const keep=new Map(saved);
    for(const key of Object.keys(localStorage))if(!keep.has(key))localStorage.removeItem(key);
    for(const [key,value] of saved)if(localStorage.getItem(key)!==value)localStorage.setItem(key,value);
  }
}
async function renderLoop(input,filters){
  const {numberOfChannels:channels,length,sampleRate:rate}=input;
  // One warm-up period keeps the filter state continuous across the loop.
  const offline=new OfflineAudioContext(channels,length*2,rate);
  const src=offline.createBufferSource();src.buffer=input;src.loop=true;
  let node=src;
  for(const filter of filters){
    const copy=offline.createBiquadFilter();copy.type=filter.type;
    for(const key of ['Q','frequency','detune','gain'])copy[key].value=filter[key].value;
    node=node.connect(copy);
  }
  node.connect(offline.destination);src.start();
  const rendered=await offline.startRendering();
  return pcmWave(rendered,length);
}
async function pcmWave(rendered,start=0){
  const {numberOfChannels:channels,sampleRate:rate}=rendered,length=rendered.length-start;
  const size=length*channels*2,bytes=new ArrayBuffer(44+size),v=new DataView(bytes);
  const str=(at,text)=>[...text].forEach((c,j)=>v.setUint8(at+j,c.charCodeAt(0)));
  const word=(at,x)=>v.setUint16(at,x,true),dword=(at,x)=>v.setUint32(at,x,true);
  str(0,'RIFF');dword(4,size+36);str(8,'WAVEfmt ');dword(16,16);word(20,1);word(22,channels);
  dword(24,rate);dword(28,rate*channels*2);word(32,channels*2);word(34,16);str(36,'data');dword(40,size);
  for(let c=0;c<channels;c++){
    const pcm=rendered.getChannelData(c);
    for(let i=0;i<length;i++)v.setInt16(44+2*(i*channels+c),Math.round(Math.min(1,Math.max(-1,pcm[start+i]))*32767),true);
  }
  const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  return {bytes,sha256:[...hash].map(x=>x.toString(16).padStart(2,'0')).join('')};
}
// Bound decoded memory using Ogg page granule positions before decoding.
export function opusSize(input){
  const b=new Uint8Array(input),v=new DataView(input),channels=b[27+b[26]+9];
  if(channels!==1&&channels!==2)return Infinity;
  let end=0;
  for(let i=0;i<b.length;){
    if(i+27>b.length||v.getUint32(i)!==0x4f676753||(i&&(b[i+5]&2)))return Infinity;
    const n=b[i+26];let next=i+27+n;
    for(let k=0;k<n;k++)next+=b[i+27+k];
    if(!(next<=b.length))return Infinity;
    if(b[i+5]&4){
      if(next!==b.length||v.getUint32(i+10,true)!==0)return Infinity;
      end=v.getUint32(i+6,true);
    }
    i=next;
  }
  return end?end*channels*2:Infinity;
}
export async function convertOpus(paths,write){
  const hashes=new Map();
  let offline,budget=192*1024*1024;
  for(const path of paths){
    try{
      const response=await fetch(path,{cache:'force-cache'});
      if(!response.ok||Number(response.headers.get('content-length'))>12*1024*1024)continue;
      const input=await response.arrayBuffer(),limit=Math.min(budget,48*1024*1024);
      if(input.byteLength>12*1024*1024||opusSize(input)>limit)continue;
      const sourceHash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',input)),v=>v.toString(16).padStart(2,'0')).join('');
      if(hashes.has(sourceHash))continue;
      offline??=new OfflineAudioContext(1,1,48000);
      const audio=await offline.decodeAudioData(input);
      if(audio.numberOfChannels>2||!audio.length||audio.length*audio.numberOfChannels*2>limit)continue;
      const {bytes,sha256}=await pcmWave(audio);
      await write('AudioAssets/opus-'+sourceHash+'.wav',bytes);
      hashes.set(sourceHash,sha256);
      budget-=bytes.byteLength;
    }catch{/* Exporter retains the original data and reports unconverted tracks. */}
  }
  return hashes;
}
export async function captureMediaControls(base){
  const frame=await loadProbe();
  const saved=Object.entries(localStorage);
  try{
    const win=frame.contentWindow,doc=win.document;
    for(let i=0;i<25&&!(win.__threeUnityAudioElements?.length||doc.querySelector('audio'));i++)await wait(60);
    const remaining=[...base.media],channels=new Map(),gates=[];
    for(const el of new Set([...doc.querySelectorAll('audio'),...(win.__threeUnityAudioElements||[])])){
      const index=remaining.findIndex(a=>a.path===sourcePath(el));
      if(index<0)continue;
      const [row]=remaining.splice(index,1);channels.set(el,row);
    }
    if(!channels.size)return;
    // Simulate the playback promise only in this throwaway probe. Chromium's
    // autoplay policy otherwise makes programmatic clicks fail intermittently.
    let calls=[];
    for(const [el,channel] of channels){
      let paused=el.paused;
      Object.defineProperty(el,'paused',{get:()=>paused});
      el.play=()=>{calls.push({kind:'audioPlay',target:channel.key});paused=false;return Promise.resolve();};
      el.pause=()=>{calls.push({kind:'audioPause',target:channel.key});paused=true;};
    }
    for(const [origin,row] of base.nodeEntries){
      const click=row.kind==='button'&&origin.matches('button[aria-pressed]')&&!origin.form;
      if((!click&&row.kind!=='slider')||origin.disabled)continue;
      const el=doc.querySelector(address(origin));if(!el||el.disabled)continue;
      const add=r=>row.rules.push({...r,source:'Observed HTML audio'});
      if(click){
        const tap=async()=>{calls=[];el.click();const observed=[...calls];await wait(35);return {calls:observed,text:el.textContent.trim()};};
        const idle=el.getAttribute('aria-pressed');
        const first=await tap(),second=await tap();
        if(!first.calls.length&&!second.calls.length)continue;
        row.rules=row.rules.filter(r=>r.event!=='click'||!['audioPlay','audioPause'].includes(r.kind));
        const silent=first.calls.length&&first.calls.every(c=>c.kind==='audioPause')&&!second.calls.length;
        if(silent&&idle==='true')gates.push({el,row});
        for(const [i,state] of [first,second].entries()){
          for(const action of state.calls)add({...action,event:'click',press:i+1});
          if(!el.childElementCount&&first.text!==second.text)add({kind:'text',target:row.key,event:'click',prefix:state.text,press:i+1});
        }
      }else{
        const sample=value=>{el.value=String(value);el.dispatchEvent(new win.Event('input',{bubbles:true}));return [...channels.keys()].map(a=>a.volume);};
        const original=el.value,min=Number(el.min||0),max=Number(el.max||100);if(!(max>min))continue;
        const lo=sample(min),hi=sample(max),mid=sample((min+max)/2),actual=Number(el.value);sample(original);
        [...channels.values()].forEach((channel,i)=>{
          const slope=(hi[i]-lo[i])/(max-min),offset=lo[i]-min*slope;
          if(Math.abs(slope)>1e-6&&Math.abs(mid[i]-actual*slope-offset)<.0001)
            add({kind:'audioVolume',target:channel.key,event:'input',slope,offset});
        });
      }
    }
    for(const media of base.media){
      if(!media.workerCues?.length)continue;
      const owner=[...base.nodeEntries.values()].find(r=>r.kind==='canvas2d')||[...base.nodeEntries.values()][0];
      if(!owner)continue;
      // Gate a cue only when switching that control off explicitly pauses this same channel.
      const gate=gates.find(g=>g.row.rules.some(r=>r.press===1&&r.kind==='audioPause'&&r.target===media.key));
      for(const url of media.workerCues)owner.rules.push({event:'worker:'+url,kind:'audioRestart',target:media.key,gate:gate?.row.key,source:'Observed worker audio'});
    }
    for(const [origin,row] of base.nodeEntries){
      if(row.kind!=='canvas2d')continue;
      const el=doc.querySelector(address(origin));if(!el)continue;
      const sample=end=>{
        const box=el.getBoundingClientRect(),events={};
        for(const type of ['pointerdown',end]){
          calls=[];
          el.dispatchEvent(new win.PointerEvent(type,{pointerId:7,isPrimary:true,pointerType:'mouse',button:0,buttons:type==='pointerdown'?1:0,
            clientX:box.left+box.width*.4,clientY:box.top+box.height*.4,bubbles:true,cancelable:true}));
          events[type]=[...calls];
        }
        return events;
      };
      const cancel=sample('pointercancel');if(!cancel.pointerdown.some(a=>a.kind==='audioPlay'))continue;
      const released=sample('pointerup');
      const baseline={pointerdown:cancel.pointerdown,pointercancel:cancel.pointercancel,pointerup:released.pointerup};
      for(const [event,actions] of Object.entries(baseline))for(const action of actions){
        const rule={...action,event,source:'Observed canvas audio'};
        for(const gate of gates){
          gate.el.click();const muted=sample(event==='pointerup'?'pointerup':'pointercancel');gate.el.click();
          if(!muted[event].some(a=>a.kind===action.kind&&a.target===action.target))rule.gate=gate.row.key;
        }
        row.rules.push(rule);
      }
    }
  }finally{
    frame.remove();const keep=new Map(saved);
    for(const key of Object.keys(localStorage))if(!keep.has(key))localStorage.removeItem(key);
    for(const [key,value] of saved)if(localStorage.getItem(key)!==value)localStorage.setItem(key,value);
  }
}
