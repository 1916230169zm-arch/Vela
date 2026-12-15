import {test} from 'node:test';
import assert from 'node:assert/strict';
import {confirmWall,probeCharacterWalk} from '../src/capture/native-character-walk.mjs';

function geometry(points){
  const position={itemSize:3,count:points.length,getX:i=>points[i][0],getY:i=>points[i][1],getZ:i=>-points[i][2]};
  return {isMesh:true,geometry:{attributes:{position}},matrixWorld:{
    elements:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],determinant:()=>1}};
}
function driver({unbound=false,animated=false,foot=false}={}){
  const unit=2.4,dt=1/60;
  const floor=[[-4,0,-4],[4,.8,-4],[4,.8,4],[-4,0,4]];
  const deck=geometry([floor[0],floor[1],floor[2],floor[0],floor[2],floor[3]]);
  const wall=geometry([[1.5,-1,-2],[1.5,3,-2],[1.5,3,2],[1.5,3,2],[1.5,-1,2],[1.5,-1,-2]]);
  const trim=geometry([[1.44,.3,-.13],[1.44,2,-.13],[1.44,2,.13]]);
  const actor={},view={},scene={updateMatrixWorld(){},traverseVisible(fn){[deck,wall,trim].forEach(fn);}};
  let x=0,z=0,frames=0;
  const profile={speed:unit,keys:[{code:'KeyH',x:1,z:0},{code:'KeyF',x:-1,z:0},
    {code:'Digit8',x:0,z:1},{code:'KeyX',x:0,z:-1}]};
  const pose=o=>o===view?{yaw:0}:{x,y:(foot?0:1.2)+.4+.1*x,z};
  const step=n=>{frames+=n;};
  const run=([code],n,after)=>{
    const m=profile.keys.find(v=>v.code===code);
    for(let i=0;i<n;i++){
      step(1);x+=m.x*unit*dt;z+=m.z*unit*dt;
      if(!unbound)x=Math.min(1.34,x);
      if(animated){wall.matrixWorld.elements[12]+=dt;trim.matrixWorld.elements[12]+=dt;}
      after(i);
    }
  };
  const area=probeCharacterWalk({scene,actor,profile,dt,run,step,pose,view,origin:pose(actor)});
  assert.ok(frames<=880);
  return area;
}
test('an activated motor accepts foot-origin geometry and rejects decorative trim',()=>{
  for(const foot of [true,false]){
    const area=driver({foot});assert.equal(area.surface.eyeHeight,foot?0:1.2);
    assert.equal(area.walls.length,1);const wall=area.walls[0];
    assert.equal(wall.x0,1.5);assert.equal(wall.radius,.16);
    assert.equal(wall.nx,-1);assert.equal(wall.top,3);
  }
});
test('visible pass-through meshes and moving geometry do not turn into static walls',()=>{
  assert.deepEqual(driver({unbound:true}).walls,[]);
  assert.deepEqual(driver({animated:true}).walls,[]);
});
test('an angled collision must be reached twice and match the face, height and direction',()=>{
  const walls=[{x0:1,z0:-1,x1:3,z1:1,bottom:0,top:3}];
  const run=Array.from({length:26},(_,i)=>({x:Math.min(1.8,i*.12),z:0,y:1.2}));
  const trial={outward:run,again:run,axis:{x:1,z:0}};
  const wall=confirmWall(walls,trial,2,.02);
  assert.ok(Math.abs(wall.nx+Math.SQRT1_2)<1e-5&&Math.abs(wall.nz-Math.SQRT1_2)<1e-5);
  assert.equal(confirmWall(walls,{...trial,again:run.map(r=>({...r,x:r.x-.25}))},2,.02),undefined);
  assert.equal(confirmWall(walls,{...trial,again:run.map(r=>({...r,y:4}))},2,.02),undefined);
  assert.equal(confirmWall(walls,{...trial,axis:{x:-1,z:0}},2,.02),undefined);
});

test('a flat support survives a delayed probe, oversized scenery and an incomplete terminal pass',()=>{
  const floor=geometry([[-8,0,-8],[8,0,-8],[8,0,8],[-8,0,-8],[8,0,8],[-8,0,8]]);
  const dense={...floor,isInstancedMesh:true,count:120000};
  const scene={updateMatrixWorld(){},traverseVisible(fn){[dense,floor].forEach(fn);}};
  const profile={speed:4,keys:[{code:'Right',x:1,z:0},{code:'Left',x:-1,z:0},
    {code:'Ahead',x:0,z:1},{code:'Back',x:0,z:-1}]};
  const verified=[];
  for(const pass of [-1,1])for(let i=0;i<23;i++)
    verified.push({x:0,y:0,z:(pass>0?22-i:i)/15,pass,run:pass});
  const pose=()=>({x:0,y:0,z:0,yaw:0}),survey={};
  const area=probeCharacterWalk({scene,actor:{},view:{},profile,dt:1/60,pose,verified,survey,
    step(){},run(){throw Error('clock finished');}});
  assert.equal(survey.stopped,'clock finished');
  assert.equal(area.surface.eyeHeight,0);
  assert.equal(area.surface.grade,0);
  assert.equal(area.surface.faces.length,2);
  assert.equal(area.walls.length,0);
});
