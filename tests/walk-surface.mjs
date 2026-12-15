import {test} from 'node:test';
import assert from 'node:assert/strict';
import {measureWalkArea} from '../src/capture/native-walk-area.mjs';
import {fitWalkSurface,surfaceHeight} from '../src/capture/native-walk-surface.mjs';

// Indexed and non-indexed meshes share one non-uniform world transform.
// No Three.js dependency is required to exercise the extraction path.
function mesh(triangles,indexed=false){
  const points=triangles.flat();
  const cloud={count:points.length,itemSize:3,getX:n=>(points[n].x-2)/2,
    getY:n=>(points[n].y+1)/.7,getZ:n=>(-points[n].z-4)/1.5};
  return {isMesh:true,matrixWorld:{elements:[2,0,0,0,0,.7,0,0,0,0,1.5,0,2,-1,4,1],determinant:()=>2.1},
    geometry:{attributes:{position:cloud},index:indexed?{count:points.length,getX:i=>i}:null}};
}
function patch(lo,hi,h,grade=0,wide=3.2){
  const vertex=(x,z)=>({x,y:h+(z-lo)*grade+x*.06,z});
  const a=vertex(-wide,lo),b=vertex(wide,lo),c=vertex(wide,hi),d=vertex(-wide,hi);
  return [[a,b,c],[a,c,d]];
}
function scene(objects){return {updateMatrixWorld(){},traverseVisible:visitor=>objects.forEach(visitor)};}
const bands=[[-3,1,0],[1,4,0,.33],[4,5,.99],[5,5.6,1.15],[5.6,6.2,1.31],[6.2,9,1.47]];
const ground=bands.map((v,i)=>mesh(patch(...v),i%2));
const bridge=mesh(patch(1,4,4.8));
const fixture=scene([bridge,...ground]);
function y(x,z){
  const [lo,,base,grade=0]=bands.find((v,i)=>z>=v[0]&&(z<v[1]||i===bands.length-1));
  return base+grade*(z-lo)+x*.06+1.37;
}
function samples(){
  const data=[];
  for(const pass of [-1,1])for(let j=0;j<100;j++)for(let i=0;i<10;i++){
    const z=-2.9+j*.118,x=(i-4.5)*.58*pass;
    data.push({x,y:y(x,z),z,pass,run:j});
  }
  return data;
}
function probe(world=fixture){
  let x=0,z=0,yaw=0;
  const keys=new Set(),home={x:0,z:0,y:y(0,0),code:'KeyG',duration:0};
  const key=(code,down)=>{
    if(down)keys.add(code);else keys.delete(code);
    if(code===home.code&&down)x=z=yaw=0;
  };
  const frame=(n,dt)=>{
    const input=k=>Number(keys.has(k));
    x=Math.max(-3,Math.min(3,x+(input('KeyP')-input('KeyR'))*n*dt*2.1));
    z=Math.max(-2.6,Math.min(8.8,z+(input('KeyM')-input('KeyC'))*n*dt*2.1));
    return {x,y:y(x,z),z,yaw,pitch:0};
  };
  const profile={views:[home],lookX:.002,buttons:[2],response:0,modifiers:[],
    keys:[{code:'KeyP',x:2.1,z:0},{code:'KeyR',x:-2.1,z:0},{code:'KeyM',x:0,z:2.1},{code:'KeyC',x:0,z:-2.1}]};
  return measureWalkArea({frame,key,step:.025,scene:world,drag:(_,dx)=>yaw+=dx*.002},profile,home);
}
test('measured motion selects the lower support under a crossing, uphill grade, bank and stairs',()=>{
  const area=probe(),s=area.surface;
  assert.equal(s.faces.length,12);assert.equal(s.eyeHeight,1.37);
  assert.ok(s.grade>.33&&s.grade<.34);
  assert.ok(s.rise>.15&&s.rise<.22);
  for(const [x,z] of [[0,2.2],[2.32,3.45],[-1.5,4.7],[0,5.22],[1.25,6.18],[-.31,6.21]]){
    const heights=s.faces.map(f=>surfaceHeight(f,x,z)).filter(Number.isFinite);
    assert.ok(heights.length>0);
    assert.ok(heights.every(h=>Math.abs(h+s.eyeHeight-y(x,z))<.00001));
  }
});
test('height following needs real support and consistent eye clearance in both directions',()=>{
  const area={obstacles:[]};
  const fit=(world,data)=>fitWalkSurface(world,area,data,2.1,.025,[]);
  assert.equal(fit(scene([bridge]),samples()),undefined);
  assert.equal(fit(fixture,samples().filter(v=>v.pass===1)),undefined);
  assert.equal(fit(fixture,samples().map(v=>({...v,y:v.y+v.pass*.17}))),undefined);
  assert.equal(fit(fixture,samples().map(v=>({...v,y:1.4}))),undefined);
  assert.equal(fit(scene(ground.map(v=>({...v,isSkinnedMesh:true}))),samples()),undefined);
});

test('opposed walks with periodic head movement select a split deck over a lower continuous floor',()=>{
  const u=3.6,step=1/60;
  const parts=[];
  for(let i=0;i<28;i++)parts.push(mesh(patch((i-.48)*.24,(i+.48)*.24,.4+.24*(i-.48)*.09,.09)));
  const world=scene([mesh(patch(-.5,7,-.045,.09)),...parts]);
  const origin={x:0,y:1.83,z:0},data=[];
  for(const pass of [-1,1])for(let i=0;i<100;i++){
    const z=(pass<0?i:99-i)*u*step;
    data.push({x:0,y:origin.y+z*.09+Math.sin(data.length*.31)*.039,z,pass,run:pass});
  }
  const fit=rows=>fitWalkSurface(world,{obstacles:[]},rows,u,step,[origin],{actor:{},bob:true});
  const surface=fit(data);
  assert.equal(surface.eyeHeight,1.43);
  assert.ok(surface.faces.length>=48);
  assert.equal(fit(data.map(p=>({...p,y:p.y+p.pass*.28}))),undefined);
});

test('cross-checking repeated passes refuses a hovering camera and a changed floor',()=>{
  const world=scene([mesh(patch(-1,4,-.006,.006))]);
  const data=[];
  for(const trial of [0,1])for(const pass of [-1,1])for(let i=0;i<35;i++){
    const z=(pass<0?i:34-i)*.06;
    data.push({x:0,y:1.2+z*.006,z,pass,run:(trial*2)+(pass>0?1:0)});
  }
  const fit=rows=>fitWalkSurface(world,{obstacles:[]},rows,3.6,1/60,[{x:0,y:1.2,z:0}],
    {actor:{},bob:true,paired:true});
  assert.ok(fit(data));
  assert.equal(fit(data.map(v=>({...v,y:1.2}))),undefined);
  assert.equal(fit(data.map(v=>({...v,y:v.run===3?v.y+.4:v.y}))),undefined);
  assert.equal(fit(data.filter(v=>v.run!==1)),undefined);
});
test('vertical obstacle attribution requires a matching footprint and body overlap',()=>{
  function wall(low,high,min,max,bottom,top){
    return mesh([[{x:low,y:bottom,z:min},{x:high,y:bottom,z:min},{x:low,y:top,z:min}],
      [{x:low,y:bottom,z:max},{x:high,y:bottom,z:max},{x:high,y:top,z:max}]]);
  }
  const check=gate=>{
    const block={low:-.87,high:.87,min:1,max:1.95};
    const s=fitWalkSurface(scene([...ground,gate]),{obstacles:[block]},samples(),2.1,.025,[]);
    assert.ok(s);return block;
  };
  assert.equal(check(wall(-.87,.87,1,1.95,4,6)).bounded,undefined);
  assert.equal(check(wall(-2.87,-2.01,1,1.95,-.2,2.4)).bounded,undefined);
  const wallHit=check(wall(-.87,.87,1,1.95,-.2,2.4));
  assert.equal(wallHit.bounded,true);assert.equal(wallHit.top,2.4);
});
