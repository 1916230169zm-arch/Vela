import test from 'node:test';
import assert from 'node:assert/strict';
import {splitCloudRadiance,reconstructCloudLayer,projectedCloudLayer,packCloudProjection} from '../src/capture/native-gpu-environment.mjs';

function sample(strength=.8){
  const w=128,h=64,cw=128,ch=32;
  const cube=new Float32Array(w*h*4).fill(.25),rgba=new Float32Array(cw*ch*4);
  for(let i=0;i<cw*ch;i++){
    const a=(i%cw)%8<3?.7:0;
    rgba.set([a*strength,a*strength,a*strength,1-a],4*i);
  }
  for(let i=0;i<w*h/2;i++)if(i%8<3)
    cube.set([.635,.635,.635,1],4*i);
  return [cube,w,h,rgba,cw,ch,Math.PI/2,0];
}
test('separate high frequency premultiplied radiance without advecting the ground',()=>{
  const args=sample(),out=splitCloudRadiance(...args);
  assert.ok(out.ratio<.001);
  assert.ok(Math.abs(out.clear[0]-.25)<1e-6);
  assert.ok(args[0][0]>.63);
  assert.equal(out.coverage[3],255);
  assert.equal(out.clear.at(-1),args[0].at(-1));
});
test('do not apply a layer with inconsistent radiance, no coverage, or invalid data',()=>{
  assert.equal(splitCloudRadiance(...sample(4)),undefined);
  const args=sample();
  args[3].fill(1);
  assert.equal(splitCloudRadiance(...args),undefined);
  args[3][19]=NaN;
  assert.equal(splitCloudRadiance(...args),undefined);
});

test('angular reconstruction keeps HDR light coupled to opacity, wrapping longitude and clamping latitude',()=>{
  const w=17,h=8,src=new Float32Array(w*h*4);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const a=x===0||y===h-1?1:0;
    src.set([a*3,a*.5,a,1-a],4*(y*w+x));
  }
  const original=src.slice();
  const {data,width,height}=reconstructCloudLayer(src,w,h);
  assert.equal(width,3*w);
  assert.equal(height,3*h);
  assert.ok(data[(width-1)*4]>0);
  assert.equal(data[4*(width-7)],0);
  assert.equal(data[4*(height*width-7)],3);
  for(let i=0;i<data.length;i+=4){
    assert.ok(data[i]>=0&&data[i]<=3&&data[i+3]>=0&&data[i+3]<=1);
    assert.ok(Math.abs(data[i+3]+data[i]/3-1)<1e-6);
    assert.ok(Math.abs(data[i+2]-2*data[i+1])<1e-6);
  }
  assert.deepEqual(src,original);
});

test('cloud grid expansion is bounded and leaves dense or invalid inputs alone',()=>{
  const dense=new Float32Array(1024*512*4);
  assert.equal(reconstructCloudLayer(dense,1024,512).data,dense);
  assert.equal(reconstructCloudLayer(dense,1024,256),undefined);
  assert.equal(reconstructCloudLayer(dense,0,512),undefined);
  const layer=new Float32Array(480*224*4).fill(.25);
  const out=reconstructCloudLayer(layer,480,224);
  assert.equal(out.width,960);
  assert.equal(out.height,448);
  assert.ok(out.width*out.height*8<=6*1024*1024);
  assert.ok(out.data.every(x=>x===.25));
});

test('directional cloud detail requires a verified scattering lookup, live basis and separate storage',()=>{
  const panorama={gpu:{}},gpu={width:400,height:200,usage:12,format:'rgba16float',sampleCount:1,depthOrArrayLayers:1};
  const fields={valid:{value:1},axis:[1,0,0],top:{value:{x:0,y:1,z:0}},eye:[0,0,-1],tan:{value:{x:1,y:.5}}};
  const bindings={frame:{uniform:{fields}},dome:{texture:panorama},detail:{texture:()=>({gpu})}};
  const code=`
    let reference=textureSampleLevel(dome,s,uv,0.);
    let u=dot(ray,frame.axis); let v=dot(ray,frame.top); let depth=dot(ray,frame.eye);
    let q=vec2f(u/max(depth,1e-5)/frame.tan.x*.5+.5,.5-v/max(depth,1e-5)/frame.tan.y*.5);
    let active=frame.valid>.5&&depth>.003&&all(q>=vec2f(0.0));
    if(active){
      let air=max(textureSampleLevel(detail,s,q,0.0),vec4f(0.0));
      return vec4f(air.rgb*vis,1.0-min(air.a,1.0)*vis);
    }`;
  const read=(src=code)=>projectedCloudLayer({bindings,code:src},panorama);
  assert.deepEqual(read().transform.map(x=>x+0),[.5,0,0,0,1,0,0,0,1]);
  assert.equal(read().g,gpu);
  assert.equal(read(code.replace('1.0-min','min')),undefined);
  assert.equal(read(code.replace('detail,s,q','detail,s,screenUV')),undefined);
  assert.equal(read(code.replace('frame.tan.y','frame.alt.y')),undefined);
  fields.valid.value=0;assert.equal(read(),undefined);fields.valid.value=1;
  fields.eye=[1,0,0];assert.equal(read(),undefined);fields.eye=[0,0,-1];
  gpu.usage=4;assert.equal(read(),undefined);gpu.usage=12;
  gpu.width=800;assert.equal(read(),undefined);
});
test('a single cloud detail texture encodes HDR scatter and coverage without zero PNG alpha',()=>{
  const data=new Float32Array([0,0,0,0,.02,.008,.03,.015,3,1,2,1]);
  const {rgba,scale}=packCloudProjection(data);
  assert.equal(scale,3);assert.equal(rgba[8],255);
  for(let i=3;i<rgba.length;i+=4){
    assert.ok(rgba[i]>=128);
    assert.ok(Math.abs((255-rgba[i])/127-data[i])<=.5/127);
  }
  assert.equal(packCloudProjection(new Float32Array(20)),undefined);
  data[7]=NaN;assert.equal(packCloudProjection(data),undefined);
});
