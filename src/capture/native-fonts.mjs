// Import only fonts used by the captured DOM. Keep the local font face and
// its CSS alias. Browser-originated font programs never run in the player.
const family=s=>s.trim().replace(/^["']|["']$/g,'');
function* styles(sheets,seen=new Set()){
  for(const sheet of sheets){
    if(seen.has(sheet))continue;seen.add(sheet);
    let list;try{list=sheet.cssRules;}catch{continue;}
    for(const rule of list||[]){
      if(rule.type===CSSRule.FONT_FACE_RULE)yield [rule.style,sheet.href||rule.parentStyleSheet?.href||document.baseURI];
      else if(rule.styleSheet)yield*styles([rule.styleSheet],seen);
      else if(rule.cssRules)yield*styles([rule],seen);
    }
  }
}
async function sfnt(bytes){
  if(bytes.length<12||bytes.length>32*1024*1024)throw Error('字体大小超限');
  const magic=String.fromCharCode(...bytes.slice(0,4));
  if(magic==='wOF2'){
    const size=new DataView(bytes.buffer,bytes.byteOffset).getUint32(16);
    if(size>32*1024*1024)throw Error('WOFF2 输出过大');
    const path='/__three_unity__/capture/woff-decoder.mjs';
    const result=await (await import(path)).default(bytes);
    if(!result||result.length<12)throw Error('无法展开 WOFF2');
    bytes=Uint8Array.from(result);
  }
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
  if(![0x10000,0x4f54544f,0x74727565].includes(view.getUint32(0)))throw Error('需要 TTF、OTF 或 WOFF2');
  const count=view.getUint16(4);
  if(count<3||count>256)throw Error('字体目录无效');
  for(let i=12;i<count*16+12;i+=16){
    const off=view.getUint32(i+8),size=view.getUint32(i+12);
    if(off+size>bytes.length)throw Error('字体表越界');
    if(view.getUint32(i)===0x4f532f32&&size>=10&&(view.getUint16(off+8)&2))throw Error('字体嵌入权限受限');
  }
  return bytes;
}
export async function writeLocalFaces(options,doc,warnings){
  const stack=new Set(doc.elements.flatMap(e=>e.fontFamily?.split(',').map(n=>family(n).toLowerCase())||[]));
  const files=new Set(),faces=[],loaded=new Map();let budget=64*1024*1024;
  for(const [style,base] of styles([...document.styleSheets,...document.adoptedStyleSheets||[]])){
    const name=family(style.fontFamily);
    if(!stack.has(name.toLowerCase()))continue;
    if(faces.length>=32||budget<=0){warnings.add('界面字体超过导入上限。');break;}
    let issue='';
    for(const m of style.getPropertyValue('src').matchAll(/url\(\s*(?:"([^"]+)"|'([^']+)'|([^)]*))\s*\)/ig)){
      try{
        const url=new URL(m[1]||m[2]||m[3],base);
        if(url.origin!==location.origin&&!url.href.startsWith('data:'))continue;
        if(!loaded.has(url.href)){
          const rsp=await fetch(url,{signal:AbortSignal.timeout(8000)});
          if(!rsp.ok)throw Error(String(rsp.status));
          const bytes=await sfnt(new Uint8Array(await rsp.arrayBuffer()));
          const id=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(n=>n.toString(16).padStart(2,'0')).join('');
          const path='FontAssets/face-'+id+(bytes[0]===79?'.otf':'.ttf');
          if(!files.has(path)){
            if(bytes.length>budget)throw Error('字体总量超过限制');
            await options.write(path,new Blob([bytes]));budget-=bytes.length;files.add(path);
          }
          loaded.set(url.href,path);
        }
        const weight=style.fontWeight==='bold'?700:parseInt(style.fontWeight)||400;
        faces.push({family:name,weight,italic:/italic|oblique/i.test(style.fontStyle),file:loaded.get(url.href)});
        issue='';break;
      }catch(e){issue=e.message;}
    }
    if(issue)warnings.add('字体 '+name+' 将回退到可用字族，'+issue);
  }
  doc.faces=faces;
}
