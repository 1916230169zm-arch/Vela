// Candidates only. Callers must observe the corresponding state change
// before exporting any binding. Never capture a user's actual keyboard input.
const physical=/^(?:Key[A-Z]|Digit[0-9]|Arrow(?:Up|Left|Right|Down)|Space|Escape|Enter|Home|End|PageUp|PageDown|Tab|Backspace|Delete|Insert|Shift(?:Left|Right)|Control(?:Left|Right)|Alt(?:Left|Right)|Numpad\d|F(?:[1-9]|1[0-2]))$/;
function normalize(value){
  if(value===' ')return 'Space';
  if(/^[A-Za-z]$/.test(value))return 'Key'+value.toUpperCase();
  if(/^[0-9]$/.test(value))return 'Digit'+value;
  return physical.test(value)?value:null;
}
export const eventKey=code=>code==='Space'?' ':code.startsWith('Key')?code.slice(3).toLowerCase():
  code.startsWith('Digit')?code.slice(5):code.replace(/^(Shift|Control|Alt)(?:Left|Right)$/,'$1');
export const nativeKey=code=>code.startsWith('Key')?code.slice(3):code.startsWith('Digit')?'Alpha'+code.slice(5):
  code==='Enter'?'Return':code;
export function sourceKeys(source){
  const result=new Set(),add=s=>{const code=normalize(s);if(code)result.add(code);};
  for(const m of source.matchAll(/(?:^|[{,])\s*(Key[A-Z]|Digit[0-9]|Arrow(?:Up|Down|Left|Right)|Space|Shift(?:Left|Right))\s*:/gm))add(m[1]);
  for(const m of source.matchAll(/['"](Key[A-Z]|Digit[0-9]|Arrow\w+|Space|Escape|Enter|Home|End|PageUp|PageDown|Tab|Backspace|Delete|Insert|(?:Shift|Alt|Control)(?:Left|Right)|Numpad\d|F\d+)['"]/g))add(m[1]);
  for(const m of source.matchAll(/(?:\b(?:key|code)(?:\.to(?:Lower|Upper)Case\(\))?\s*[!=]==?\s*|\bcase\s+|\.(?:has|includes)\(\s*|\[\s*)['"]([a-zA-Z0-9 ])['"]/g))add(m[1]);
  for(const m of source.matchAll(/\b(Digit|Key)\[([0-9A-Z-]+)\]/g)){
    for(const r of m[2].matchAll(/([A-Z0-9])(?:-([A-Z0-9]))?/g)){
      for(let n=r[1].charCodeAt(0);n<=(r[2]||r[1]).charCodeAt(0);n++)add(m[1]+String.fromCharCode(n));
    }
  }
  return [...result];
}
export async function probeKeyCodes(win){
  const result=new Set();
  function add(s){const code=normalize(s);if(code)result.add(code);}
  for(const el of win.document?.querySelectorAll?.('[aria-keyshortcuts],kbd')||[]){
    const text=el.getAttribute('aria-keyshortcuts')||el.textContent||'';
    for(const k of text.trim().split(/\s+/))add(k);
  }
  for(const key of win.__threeUnityProbeKeyCodes||[])add(key);
  const scan=source=>{for(const key of sourceKeys(source))add(key);};
  for(const code of win.__tuKeyboardSources||[])scan(code);
  const urls=new Set();
  for(const tag of win.document?.scripts||[]){
    if(tag.src)urls.add(tag.src);
    else if(tag.textContent?.length<500000)scan(tag.textContent);
  }
  for(const entry of win.performance?.getEntriesByType?.('resource')||[])if(entry.initiatorType==='script')urls.add(entry.name);
  for(const url of [...urls].slice(0,24))try{
    const u=new URL(url);
    if(u.origin!==win.location.origin||!/^https?:$/.test(u.protocol)||u.pathname.startsWith('/__three_unity__/'))continue;
    const r=await win.fetch(url,{cache:'only-if-cached',mode:'same-origin',redirect:'error'});
    if(!r.ok||+r.headers.get('content-length')>500000)continue;
    const js=await r.text();if(js.length<=500000)scan(js);
  }catch{}
  return [...result].slice(0,64);
}

// The local converter serves modules with no-store. A key map may only
// exist in the lexical scope of an imported module, not in a listener.
// Re-read already loaded local script paths only, never remote URLs or
// application endpoints. This extended scan is reserved for active avatars.
export async function characterKeys(win,known){
  const found=new Set(),loc=win.location;
  if(!loc||!['127.0.0.1','localhost','[::1]'].includes(loc.hostname))return known;
  const urls=new Set();
  for(const entry of win.performance?.getEntriesByType?.('resource')||[]){
    if(entry.initiatorType!=='script'||entry.decodedBodySize>450000)continue;
    try{
      const u=new URL(entry.name);
      if(u.origin===loc.origin&&/\.m?js$/i.test(u.pathname)&&!u.pathname.startsWith('/__three_unity__/'))urls.add(u.href);
    }catch{}
    if(urls.size===160)break;
  }
  const paths=[...urls],sources=[];
  let bytes=0;
  async function scan(){
    while(paths.length&&bytes<4000000){
      const url=paths.shift();
      try{
        const r=await win.fetch(url,{mode:'same-origin',redirect:'error',credentials:'omit'});
        if(!r.ok||+r.headers.get('content-length')>450000)continue;
        const text=await r.text();bytes+=text.length;
        if(text.length<=450000&&/\b(?:Key[A-Z]|Digit\d|ShiftLeft|Space)\b/.test(text))
          sources.push({keys:sourceKeys(text),map:/\b(?:Key[A-Z]|Digit\d)\s*:/.test(text)});
      }catch{}
    }
  }
  await Promise.all(Array.from({length:4},scan));
  sources.sort((a,b)=>Number(b.map)-Number(a.map)||b.keys.length-a.keys.length);
  for(const s of sources)for(const code of s.keys)found.add(code);
  return [...new Set([...found,...known])].slice(0,64);
}
// Probe complete conventional movement sets together so opposite holds
// cancel. Discover other held keys from the update logic, not UI text.
export function motionCodes(win,candidates){
  const groups=[['KeyW','KeyS','KeyA','KeyD'],['ArrowUp','ArrowDown','ArrowLeft','ArrowRight']];
  const selected=groups.flat().filter(c=>candidates.includes(c));
  const more=new Set();
  for(const code of [...(win.__tuKeyboardSources||[]),...Array.from(win.document?.scripts||[],t=>t.textContent||'')]){
    if(code.length>500000)continue;
    for(const m of code.matchAll(/(?:\.has\(|\[)\s*['"](Key[A-Z]|[a-zA-Z])['"]/g))more.add(normalize(m[1]));
    for(const m of code.matchAll(/(?:\[\s*|,\s*)['"](Key[A-Z])['"]\s*,\s*['"](Key[A-Z])['"]/g)){
      more.add(m[1]);more.add(m[2]);
    }
  }
  return [...new Set([...(selected.length?selected:groups.flat()),...more])].slice(0,20);
}
