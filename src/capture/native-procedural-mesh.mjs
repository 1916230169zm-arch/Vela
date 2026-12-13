// Associate actual source worker output with the BufferAttributes on visible Three
// objects. Field names, worker filenames and asset names carry no binding semantics.
function numericStreams(response) {
  const list=[],seen=new Set();
  function visit(value,path) {
    if(!value || typeof value!=='object' || path.length>12 || seen.has(value) || list.length>=128)return;
    if(ArrayBuffer.isView(value) && !(value instanceof DataView) && typeof value[0]==='number'){
      list.push({path,data:value});return;
    }
    if(Array.isArray(value) && value.length && typeof value[0]==='number'){
      if(value.every(n=>typeof n==='number'))list.push({path,data:value});
      return;
    }
    seen.add(value);
    if(Array.isArray(value) && value.length>32)return;
    for(const key of Object.keys(value).slice(0,128))visit(value[key],path.concat(key));
  }
  visit(response,[]);
  return list;
}

function equivalent(source,length,read) {
  if(source.length!==length || length<3)return false;
  const first=source[0];let varying=false;
  function equal(i) {
    const a=source[i],b=read(i);
    if(!Number.isFinite(a)||!Number.isFinite(b) || Math.abs(a-b)>1e-5*Math.max(1,Math.abs(a),Math.abs(b)))return false;
    if(Math.abs(a-first)>1e-5)varying=true;
    return true;
  }
  for(let k=0;k<17;k++)if(!equal(Math.round(k*(length-1)/16)))return false;
  for(let k=0;k<length;k++)if(!equal(k))return false;
  return varying;
}

const access=['getX','getY','getZ','getW'];
function match(streams,attr,axis) {
  const width=attr.itemSize,n=attr.count*(axis<0?width:1);
  const candidates=streams.filter(s=>s.data.length===n);
  if(axis<0 && !attr.isInterleavedBufferAttribute && !attr.normalized){
    const exact=candidates.filter(s=>s.data===attr.array);
    if(exact.length===1)return exact[0];
  }
  const read=axis<0?i=>attr[access[i%width]](Math.floor(i/width)):i=>attr[access[axis]](i);
  const equal=candidates.filter(s=>equivalent(s.data,n,read));
  return equal.length===1?equal[0]:null;
}

export class WorkerMeshCapture {
  constructor(records) {
    this.records=records;this.streamCache=new WeakMap();this.channels=[];this.features=new Map();this.fitted=new Set();
  }
  streams() {
    const streams=[];
    for(const record of this.records?.values() || []){
      if(!record.response || typeof record.response!=='object')continue;
      let list=this.streamCache.get(record.response);
      if(!list){
        const url=new URL(record.url).pathname;
        list=numericStreams(record.response).map(s=>({...s,url}));
        this.streamCache.set(record.response,list);
      }
      streams.push(...list);
    }
    return streams;
  }
  observe(mesh,geometry) {
    const streams=this.streams();if(!streams.length || mesh.isSkinnedMesh || mesh.isInstancedMesh)return;
    const attrs=mesh.geometry.attributes, n=attrs.position.count;
    const features=[];
    for(const [name,attr] of Object.entries(attrs)){
      if(attr.count!==n||attr.itemSize<1||attr.itemSize>4)continue;
      if(attr.itemSize===1){
        const scalar=match(streams,attr,-1);if(scalar)features.push(scalar);continue;
      }
      if(!['position','color','normal','uv'].includes(name))continue;
      const append=(s,axis)=>this.channels.push({geometry,workerUrl:s.url,path:s.path,attribute:name,axis,
        components:attr.itemSize,vertexCount:n});
      const whole=match(streams,attr,-1);
      if(whole){append(whole,-1);continue;}
      for(let i=0;i<attr.itemSize;i++){
        const part=match(streams,attr,i);if(part){append(part,i);features.push(part);}
      }
    }
    if(features.length)this.features.set(geometry,features);
  }
  fitCoverage(mesh,geometry,material,writer) {
    if(!material?.bakedSurface || !material.transparent || this.fitted.has(geometry) || !this.features.has(geometry))return;
    this.fitted.add(geometry);
    const uv=mesh.geometry.attributes.uv, img=writer.textures.find(t=>t.filename===material.map)?.img;
    if(!uv || !img?.getContext || uv.count<32)return;
    const rgba=img.getContext('2d').getImageData(0,0,img.width,img.height).data;
    const labels=[], count=Math.min(8192,uv.count);
    for(let k=0;k<count;k++){
      const i=Math.round(k*(uv.count-1)/(count-1));
      const x=Math.max(0,Math.min(img.width-1,Math.round(uv.getX(i)*(img.width-1))));
      const y=Math.max(0,Math.min(img.height-1,Math.round((1-uv.getY(i))*(img.height-1))));
      const alpha=rgba[(x+y*img.width)*4+3]/255;
      if(alpha>.8 || alpha<.04)labels.push([i,alpha>.8?1:0]);
    }
    const positive=labels.reduce((s,p)=>s+p[1],0),negative=labels.length-positive;
    if(Math.min(positive,negative)<16)return;
    let best=null;
    for(const stream of this.features.get(geometry)){
      const pairs=labels.map(([i,a])=>[stream.data[i],a]).sort((a,b)=>a[0]-b[0]);
      let leftPos=0,leftNeg=0;
      for(let i=0;i<pairs.length-1;i++){
        if(pairs[i][1])leftPos++;else leftNeg++;
        if(pairs[i][0]===pairs[i+1][0])continue;
        const highScore=Math.min(1-leftPos/positive,leftNeg/negative);
        const lowScore=Math.min(leftPos/positive,1-leftNeg/negative);
        const score=Math.max(highScore,lowScore);
        if(score>.94 && (!best || score>best.score)){
          best={stream,score,threshold:(pairs[i][0]+pairs[i+1][0])*.5,reverse:lowScore>highScore};
        }
      }
    }
    if(best)this.channels.push({geometry,workerUrl:best.stream.url,path:best.stream.path,attribute:'opacity',
      axis:-1,components:1,vertexCount:uv.count,threshold:best.threshold,reverse:best.reverse});
  }
  urls(){return [...new Set(this.channels.map(c=>c.workerUrl))];}
}
