// Record PNGs made by appending a Canvas2D illustration/caption below the live WebGL canvas.
// Store the authored pixels and a glyph atlas. The Unity output can then composite a fresh
// camera render and substitute current native field values without loading a web view.
export function watchCanvasExports(win, sceneCanvas, widgets, counters) {
  const context = win.CanvasRenderingContext2D.prototype;
  const drawImage = context.drawImage, fillText = context.fillText;
  const records = new WeakMap(), outputs = new WeakMap(), urls = new Map();
  const nativeBlob = win.HTMLCanvasElement.prototype.toBlob;
  const nativeUrl = win.URL.createObjectURL, click = win.HTMLAnchorElement.prototype.click;
  let downloaded = null;
  context.drawImage = function(source,...args) {
    if (source === sceneCanvas && this.canvas !== source && args.length === 2 && args[0] === 0 && args[1] === 0 &&
        this.canvas.width === source.width && this.canvas.height > source.height && this.getTransform().isIdentity) {
      records.set(this.canvas,{height:source.height,rows:[]});
    }
    return drawImage.call(this,source,...args);
  };
  context.fillText = function(value,x,y,...extra) {
    const rec = records.get(this.canvas);
    if (!rec || y < rec.height || extra.length || !this.getTransform().isIdentity || typeof this.fillStyle !== 'string' || this.textBaseline!=='middle')
      return fillText.call(this,value,x,y,...extra);
    rec.rows.push({value:String(value),x,y:y-rec.height,font:this.font,fill:this.fillStyle,alpha:this.globalAlpha,align:this.textAlign});
  };
  const canvas = (w,h) => {const el=win.document.createElement('canvas');el.width=w;el.height=h;return el;};
  function capture(el,rec){
    const footer=canvas(el.width,el.height-rec.height);footer.getContext('2d').drawImage(el,0,-rec.height);
    const inputs=widgets.filter(([input])=>input.matches('input[type=number],input[type=range]')).map(([input,row])=>({value:input.value,field:row.id}));
    for(const counter of counters||[]){
      const record=Array.from(win.__THREE_UNITY_WORKERS__?.values()||[]).filter(r=>new URL(r.url).pathname===counter.url&&r.request).sort((a,b)=>b.sequence-a.sequence)[0];
      const items=counter.path.reduce((v,k)=>v?.[k],record?.request);
      const count=win.__threeUnityExportCounts?.get(counter.url)??(Array.isArray(items)?items.length:null);
      if(count!==null)inputs.push({value:String(count),worker:counter.url});
    }
    const tokens=text=>String(text).split(/(\d+(?:\.\d+)?)/).filter(Boolean).map(t=>{
      const matches=inputs.filter(input=>input.value===t);
      return matches.length===1?{text:t,field:matches[0].field,worker:matches[0].worker}:{text:t};
    });
    const rows=[],sprites=[];let top=0,atlasWidth=1;
    for(const row of rec.rows){
      const ctx=footer.getContext('2d');ctx.font=row.font;ctx.textAlign='left';ctx.textBaseline='middle';
      const pieces=tokens(row.value),symbols=new Set(pieces.map(p=>p.text));
      if(pieces.some(p=>p.field||p.worker))for(const s of '0123456789.-')symbols.add(s);
      const glyphs=[];
      for(const symbol of symbols){
        const m=ctx.measureText(symbol);const left=Math.floor(-m.actualBoundingBoxLeft)-1,up=Math.floor(-m.actualBoundingBoxAscent)-1;
        const width=Math.max(1,Math.ceil(m.actualBoundingBoxRight)-left+1),height=Math.max(1,Math.ceil(m.actualBoundingBoxDescent)-up+1);
        const glyph={symbol,left,up,width,height,top,advance:m.width};glyphs.push(glyph);
        sprites.push({glyph,font:row.font,fill:row.fill,alpha:row.alpha});top+=height;atlasWidth=Math.max(atlasWidth,width);
      }
      rows.push({x:row.x,y:row.y,align:row.align,pieces,glyphs});
    }
    if(!top||top>8192||atlasWidth>8192)return null;
    const atlas=canvas(atlasWidth,top),g=atlas.getContext('2d');g.textAlign='left';g.textBaseline='middle';
    for(const {glyph,font,fill,alpha} of sprites){g.font=font;g.fillStyle=fill;g.globalAlpha=alpha;g.fillText(glyph.symbol,-glyph.left,glyph.top-glyph.up);}
    return {rows,footer:footer.toDataURL('image/png').split(',')[1],atlas:atlas.toDataURL('image/png').split(',')[1],tokens};
  }
  win.HTMLCanvasElement.prototype.toBlob=function(callback,...args){
    const rec=records.get(this);let layout=null;
    if(rec)try{layout=capture(this,rec);}finally{
      const ctx=this.getContext('2d');ctx.save();
      for(const r of rec.rows){ctx.font=r.font;ctx.fillStyle=r.fill;ctx.globalAlpha=r.alpha;ctx.textAlign=r.align;ctx.textBaseline='middle';fillText.call(ctx,r.value,r.x,r.y+rec.height);}
      ctx.restore();records.delete(this);
    }
    return nativeBlob.call(this,blob=>{if(blob&&layout)outputs.set(blob,layout);callback(blob);},...args);
  };
  win.URL.createObjectURL=function(blob){const url=nativeUrl.call(this,blob);if(outputs.has(blob))urls.set(url,outputs.get(blob));return url;};
  win.HTMLAnchorElement.prototype.click=function(){
    if(this.download&&(this.href.startsWith('blob:')||this.href.startsWith('data:image/png'))){
      if(/\.png$/i.test(this.download)){
        const name=this.download.replace(/[^\w.\-\u0080-\uffff]/g,'_'),layout=urls.get(this.href);
        if(layout){const {tokens,...data}=layout;downloaded={name,layout:{...data,file:tokens(name)}};}else downloaded={name};
      }
      return;
    }
    return click.call(this);
  };
  return ()=>{const result=downloaded;downloaded=null;return result;};
}
