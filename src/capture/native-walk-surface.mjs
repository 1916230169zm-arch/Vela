// Correlate observed eye heights with triangles, not mesh names. An overhead
// deck can overlap the same XZ coordinates as a traversable lower floor.
const scalar=x=>Math.round(x*1e6)/1e6;
const median=a=>a.sort((x,y)=>x-y)[Math.floor(a.length/2)];

export function surfaceHeight(f,x,z){
  const {a,b,c}=f;
  const u=b.x-a.x,v=b.z-a.z,p=c.x-a.x,q=c.z-a.z;
  const d=u*q-v*p;
  if(Math.abs(d)<1e-12)return;
  const m=((x-a.x)*q-(z-a.z)*p)/d,n=((z-a.z)*u-(x-a.x)*v)/d;
  if(m<-.00001||n<-.00001||m+n>1.00001)return;
  return a.y+m*(b.y-a.y)+n*(c.y-a.y);
}

export function collectWalkGeometry(scene,bounds,unit,{actor,staticFrames}={}){
  const faces=[],volumes=[],walls=[];
  let budget=420000,scans=3200000,instances=160000;
  scene.updateMatrixWorld(true);
  const parent=actor?.parent?.matrixWorld;
  if(parent&&Math.abs(parent.determinant())<1e-10)throw Error('singular actor frame');
  const inverse=parent?.clone().invert();
  scene.traverseVisible(o=>{
    if(!o.isMesh||o.isSkinnedMesh||o.morphTargetInfluences?.some(Boolean)||o.material?.visible===false)return;
    if(actor){
      for(let owner=o;owner;owner=owner.parent)if(owner===actor)return;
      if(staticFrames){
        const before=staticFrames.get(o);
        if(!before||before.some((v,i)=>Math.abs(v-o.matrixWorld.elements[i])>1e-5))return;
      }
    }
    const g=o.geometry,p=g?.attributes?.position;
    if(!p||p.itemSize!==3)return;
    const idx=g.index,from=g.drawRange?.start||0;
    const end=Math.min(idx?.count??p.count,from+(g.drawRange?.count??Infinity));
    const total=o.isInstancedMesh?o.count:1;
    if(total>80000){
      if(actor)return;
      throw Error('instance budget');
    }
    // Actor probes need only a small neighbourhood of a potentially
    // world-sized terrain. Reject triangles outside that neighbourhood
    // before budgeting or allocating them. Dense scenery must never
    // invalidate already measured support on a different mesh.
    if(actor&&o.isInstancedMesh&&g.boundingSphere==null)g.computeBoundingSphere?.();
    for(let k=0;k<total;k++){
      if(actor&&(budget<=0||scans<=0||--instances<0))return;
      let world=o.matrixWorld;
      if(o.isInstancedMesh){
        const local=world.clone();o.getMatrixAt(k,local);world=world.clone().multiply(local);
      }
      if(inverse)world=inverse.clone().multiply(world);
      if(actor&&g.boundingSphere?.center?.clone){
        const center=g.boundingSphere.center.clone().applyMatrix4(world);
        const r=g.boundingSphere.radius*world.getMaxScaleOnAxis();
        if(center.x+r<bounds.l||center.x-r>bounds.r||-center.z+r<bounds.min||-center.z-r>bounds.max)continue;
      }
      if(!actor&&(budget-=(end-from)/3)<0)throw Error('surface budget');
      const m=world.elements,sign=world.determinant()<0?-1:1;
      const outcode=i=>{
        const n=idx?idx.getX(i):i,x=p.getX(n),y=p.getY(n),z=p.getZ(n);
        const u=m[0]*x+m[4]*y+m[8]*z+m[12],v=-m[2]*x-m[6]*y-m[10]*z-m[14];
        return (u<bounds.l?1:u>bounds.r?2:0)|(v<bounds.min?4:v>bounds.max?8:0);
      };
      const read=i=>{
        const n=idx?idx.getX(i):i,x=p.getX(n),y=p.getY(n),z=p.getZ(n);
        return {x:scalar(m[0]*x+m[4]*y+m[8]*z+m[12]),y:scalar(m[1]*x+m[5]*y+m[9]*z+m[13]),
          z:scalar(-m[2]*x-m[6]*y-m[10]*z-m[14])};
      };
      const volume={l:Infinity,r:-Infinity,bottom:Infinity,top:-Infinity,min:Infinity,max:-Infinity};
      let vertical=false;
      for(let i=from;i+2<end;i+=3){
        if(actor){
          if(--scans<0)return;
          if(outcode(i)&outcode(i+1)&outcode(i+2))continue;
          if(--budget<0)return;
        }
        const a=read(i),b=read(i+1),c=read(i+2);
        const l=Math.min(a.x,b.x,c.x),r=Math.max(a.x,b.x,c.x);
        const lo=Math.min(a.z,b.z,c.z),hi=Math.max(a.z,b.z,c.z);
        volume.l=Math.min(volume.l,l);volume.r=Math.max(volume.r,r);
        volume.min=Math.min(volume.min,lo);volume.max=Math.max(volume.max,hi);
        volume.bottom=Math.min(volume.bottom,a.y,b.y,c.y);volume.top=Math.max(volume.top,a.y,b.y,c.y);
        if(r<bounds.l||l>bounds.r||hi<bounds.min||lo>bounds.max)continue;
        const u=b.x-a.x,v=b.z-a.z,p=c.x-a.x,q=c.z-a.z;
        const d=u*q-v*p;
        if(actor&&walls.length<30000&&Math.abs(d)<1e-5*Math.max((r-l)**2,(hi-lo)**2)){
          const bottom=Math.min(a.y,b.y,c.y),top=Math.max(a.y,b.y,c.y);
          if(top-bottom>unit*.025){
            const length=(a,b)=>(a.x-b.x)**2+(a.z-b.z)**2;
            const [one,two]=[[a,b],[a,c],[b,c]].sort((x,y)=>length(...y)-length(...x))[0];
            if(length(one,two)>(unit*.04)**2)
              walls.push({x0:one.x,z0:one.z,x1:two.x,z1:two.z,bottom,top});
          }
        }
        if(Math.abs(d)<1e-10){vertical=true;continue;}
        if(sign*d<0)continue;
        const grade=Math.hypot((b.y-a.y)*q-(c.y-a.y)*v,(c.y-a.y)*u-(b.y-a.y)*p)/Math.abs(d);
        if(grade>2)continue;
        if(actor&&faces.length>=80000)return;
        faces.push({a,b,c,l,r,lo,hi,grade,source:o});
        if(faces.length>80000)throw Error('surface complexity');
      }
      if(vertical&&volume.top-volume.bottom>unit*.03)volumes.push(volume);
    }
  });
  return {faces,volumes,walls};
}

// Fill narrow gaps between adjacent tracks on the same continuous mesh.
// An edge must match in all three dimensions. Do not cross a seam, curb,
// coincident bridge, steepening slope or unrelated prop.
function joinSupport(faces,seen){
  const roots=new Set([...seen].map(f=>f.source));
  const keys=f=>[f.a,f.b,f.c].map(p=>[p.x,p.y,p.z].join(','));
  const edge=(a,b)=>a<b?a+'|'+b:b+'|'+a;
  const known=new Set();
  let grade=0;
  const mark=f=>{
    const [a,b,c]=keys(f);
    for(const k of [edge(a,b),edge(b,c),edge(c,a)])known.add(k);
    grade=Math.max(grade,f.grade);
  };
  for(const f of seen)mark(f);
  const limit=grade*1.3+.00001;
  const nearby=faces.filter(f=>!seen.has(f)&&roots.has(f.source)&&f.grade<=limit);
  if(nearby.length>30000)return;
  for(let i=0;i<5&&seen.size<6000;i++){
    const layer=[];
    for(const f of nearby){
      if(seen.has(f))continue;
      const [a,b,c]=keys(f);
      if(known.has(edge(a,b))||known.has(edge(b,c))||known.has(edge(c,a)))layer.push(f);
    }
    if(!layer.length||layer.length+seen.size>6000)break;
    for(const f of layer){seen.add(f);mark(f);}
  }
}

// Independent passes from opposite edges provide training and holdout
// positions. Refuse a flat proxy, moving platform or changing camera offset.
export function fitWalkSurface(scene,area,samples,unit,step,views,options={}){
  if(!scene?.traverseVisible||samples.length<20||!(unit>0))return;
  const cell=unit*step*2,tolerance=unit*step*(options.bob?1.05:.28);
  const bins=new Map(),bounds={l:Infinity,r:-Infinity,min:Infinity,max:-Infinity};
  let bottom=Infinity,top=-Infinity;
  const binSize=options.bob?cell*.5:cell;
  for(const p of samples){
    const id=[options.paired?p.run:p.pass,Math.round(p.x/binSize),Math.round(p.z/binSize)].join(',');
    if(bins.has(id))continue;
    bins.set(id,p);bottom=Math.min(bottom,p.y);top=Math.max(top,p.y);
    bounds.l=Math.min(bounds.l,p.x);bounds.r=Math.max(bounds.r,p.x);
    bounds.min=Math.min(bounds.min,p.z);bounds.max=Math.max(bounds.max,p.z);
  }
  if((!options.actor&&top-bottom<unit*.09)||bins.size<16)return;
  const {faces,volumes}=options.geometry??collectWalkGeometry(scene,bounds,unit);
  const grid=new Map(),size=Math.max(cell*4,(bounds.r-bounds.l)/64,(bounds.max-bounds.min)/64);
  const ix=x=>Math.floor((x-bounds.l)/size),iz=z=>Math.floor((z-bounds.min)/size);
  let budget=600000;
  for(const f of faces){
    for(let i=Math.max(-1,ix(f.l-cell*.001));i<=Math.min(65,ix(f.r+cell*.001));i++)
      for(let j=Math.max(-1,iz(f.lo-cell*.001));j<=Math.min(65,iz(f.hi+cell*.001));j++){
        if(--budget<0)return;
        const id=i*128+j;
        if(!grid.has(id))grid.set(id,[]);
        grid.get(id).push(f);
      }
  }
  let tests=2500000;
  const matches=p=>{
    const values=[];
    for(const face of grid.get(ix(p.x)*128+iz(p.z))||[]){
      if(--tests<0)throw Error('surface query budget');
      const y=surfaceHeight(face,p.x,p.z);
      const height=p.y-y;
      if(height>(options.actor?-tolerance:unit*.05)&&height<unit*6)values.push({height,face});
    }
    return values;
  };
  const points=[],votes=new Map();
  for(const p of bins.values()){
    const options=matches(p);points.push({p,options});
    if(p.pass>0)continue;
    const ids=new Set();
    for(const {height} of options){
      const id=Math.round(height/tolerance);
      if(ids.has(id))continue;
      ids.add(id);
      if(!votes.has(id))votes.set(id,[]);
      votes.get(id).push(height);
    }
  }
  let winner=[...votes.values()].sort((a,b)=>b.length-a.length||a[0]-b[0])[0];
  if(!winner||winner.length<(options.bob?4:8))return;
  if(options.bob){
    // A deck's small gaps can give the underlying floor more exact votes
    // than the deck itself. Cluster the training residuals across adjacent
    // bins, then prefer a higher surface with comparable sustained support.
    const train=points.filter(v=>v.p.pass<0);
    const peaks=[...votes.values()].filter(v=>v.length>=4).sort((a,b)=>b.length-a.length).slice(0,24)
      .map(v=>median(v)).map(h=>{
        const near=[];
        for(const row of train){
          const best=row.options.filter(v=>Math.abs(v.height-h)<tolerance*1.55)
            .sort((a,b)=>Math.abs(a.height-h)-Math.abs(b.height-h))[0];
          if(best)near.push(best.height);
        }
        return near;
      });
    const count=Math.max(...peaks.map(v=>v.length));
    winner=peaks.filter(v=>v.length>=count*.74).sort((a,b)=>median(a)-median(b))[0];
  }
  let eyeHeight=Math.max(0,median(winner));
  const seen=new Set();
  if(options.bob){
    // Refining with one vote per coordinate prevents overlapping faces
    // on the same plank and extrema of a periodic bob biasing eye height.
    const estimates=[];
    for(const row of points)if(row.p.pass<0){
      const best=row.options.filter(v=>Math.abs(v.height-eyeHeight)<tolerance*1.55)
        .sort((a,b)=>Math.abs(a.height-eyeHeight)-Math.abs(b.height-eyeHeight))[0];
      if(best)estimates.push(best.height);
    }
    if(estimates.length){
      estimates.sort((a,b)=>a-b);
      eyeHeight=Math.max(0,median(estimates));
      const start=views[0]&&matches(views[0]).filter(v=>Math.abs(v.height-eyeHeight)<tolerance)
        .sort((a,b)=>Math.abs(a.height-eyeHeight)-Math.abs(b.height-eyeHeight))[0];
      if(start)eyeHeight=Math.max(0,start.height);
    }
  }
  const errors=[];
  let min=Infinity,max=-Infinity,low=Infinity,high=-Infinity;
  for(const pass of [-1,1]){
    const group=points.filter(o=>o.p.pass===pass);
    let hits=0;const residual=[],runs=new Map();
    for(const {p,options} of group){
      let run=runs.get(p.run);
      if(!run){run={hits:0,count:0};runs.set(p.run,run);}
      run.count++;
      const score=o=>Math.abs(o.height-eyeHeight);
      const matched=options.filter(o=>score(o)<tolerance).sort((a,b)=>score(a)-score(b));
      if(!matched.length)continue;
      hits++;run.hits++;
      const floor=p.y-matched[0].height;
      low=Math.min(low,floor);high=Math.max(high,floor);
      residual.push(matched[0].height-eyeHeight);
      min=Math.min(min,p.y);max=Math.max(max,p.y);
      for(const v of matched)if(score(v)<=score(matched[0])+tolerance*.08)seen.add(v.face);
    }
    if(group.length<8||hits/group.length<(options.bob ? .7 : .92))return;
    if(options.paired&&(runs.size<2||[...runs.values()].some(r=>r.hits<6||r.hits/r.count<.6)))return;
    errors.push(median(residual));
  }
  if(options.bob&&Math.abs(errors[0]-errors[1])>tolerance*(points.length<48?1.24:.86))return;
  if(max-min<(top-bottom)*.9||seen.size>10000)return;
  // A freely flying camera at constant altitude may skim a shallow
  // incline. A nearly constant gap alone cannot prove such a slope.
  if(options.actor&&high-low>cell*.03&&(max-min)<(high-low)*.4)return;
  for(const p of views){
    if(p.x<bounds.l||p.x>bounds.r||p.z<bounds.min||p.z>bounds.max)continue;
    if(!matches(p).some(v=>Math.abs(v.height-eyeHeight)<tolerance*2))return;
  }
  // Traverse each measured contact in 3D. Only associate a vertical slab
  // when its footprint agrees with four independently observed stops.
  for(const block of area.obstacles){
    const score=v=>Math.max(Math.abs(block.low-(area.acrossZ?v.min:v.l)),
      Math.abs(block.high-(area.acrossZ?v.max:v.r)),Math.abs(block.min-(area.acrossZ?v.l:v.min)),
      Math.abs(block.max-(area.acrossZ?v.r:v.max)));
    const candidates=volumes.filter(v=>score(v)<cell).sort((a,b)=>score(a)-score(b));
    for(const v of candidates){
      const contact=points.some(({p})=>p.x>v.l-cell&&p.x<v.r+cell&&p.z>v.min-cell&&p.z<v.max+cell&&
        p.y>v.bottom&&p.y-eyeHeight<v.top);
      if(contact){block.bounded=true;block.bottom=v.bottom;block.top=v.top;break;}
    }
  }
  let largest=0;
  for(let i=1;i<samples.length;i++){
    const a=samples[i-1],b=samples[i];
    if(a.pass!==b.pass||a.run!==b.run)continue;
    const d=Math.hypot(a.x-b.x,a.z-b.z);
    if(d<=unit*.17)largest=Math.max(largest,Math.abs(a.y-b.y));
  }
  if(options.actor)joinSupport(faces,seen);
  const selected=[...seen];
  return {eyeHeight:scalar(eyeHeight),rise:scalar(Math.max(largest+tolerance*2,cell*.5)),
    grade:scalar(Math.max(...selected.map(f=>f.grade))),interval:scalar(cell),
    samples:points.length,faces:selected.map(({a,b,c})=>({a,b,c}))};
}
