// Only infer a dismissible still when the image really came from this
// renderer. No image bytes or site-specific selectors leave the probe.
export function watchFramePreview(win,canvas){
  const urls=new Set(),blobs=new WeakSet();
  let before=null,epoch=0;
  const encode=canvas.toDataURL,blob=canvas.toBlob,url=win.URL.createObjectURL;
  if(encode)canvas.toDataURL=function(...args){
    const data=encode.apply(this,args);
    if(before&&this===canvas&&data.startsWith('data:image/')&&urls.size<4)urls.add(data);
    return data;
  };
  if(blob)canvas.toBlob=function(callback,...opts){
    const id=epoch;
    if(!before||this!==canvas||typeof callback!=='function')return blob.call(this,callback,...opts);
    return blob.call(this,value=>{
      if(id===epoch&&value)blobs.add(value);
      callback(value);
    },...opts);
  };
  if(url)win.URL.createObjectURL=function(value){
    const result=url.call(this,value);
    if(before&&blobs.has(value))urls.add(result);
    return result;
  };
  return {
    begin(){
      epoch++;
      urls.clear();
      before=new Map(Array.from(win.document.images,el=>[el,el.src]));
    },
    finish(){
      try{
        if(!before||!urls.size)return;
        for(const el of win.document.images){
          if(before.get(el)===el.src||!urls.has(el.src)||el.closest('a,form')||!el.naturalWidth)continue;
          const r=el.getBoundingClientRect(),style=win.getComputedStyle(el);
          if(!['fixed','absolute'].includes(style.position)||Math.abs(r.left)>2||Math.abs(r.top)>2||
             Math.abs(r.width-win.innerWidth)>2||Math.abs(r.height-win.innerHeight)>2||
             win.document.elementFromPoint(r.width/2,r.height/2)!==el)continue;
          const values=style.backgroundColor.match(/[\d.]+/g)?.map(Number);
          const data={fit:style.objectFit,alt:el.alt||'',background:values?.length>=3?
            {r:values[0]/255,g:values[1]/255,b:values[2]/255,a:values[3]??1}:{r:0,g:0,b:0,a:0}};
          el.click();
          if(!el.isConnected||!el.getClientRects().length)return data;
        }
      }finally{urls.clear();before=null;}
    }
  };
}
