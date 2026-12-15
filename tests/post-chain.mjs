import test from 'node:test';
import assert from 'node:assert/strict';
import {tracePostPasses,compilePostPasses} from '../src/capture/native-post-chain.mjs';

function graph(suffix){
  const rt=(width=300,height=150)=>({isRenderTargetTexture:true,image:{width,height}});
  const a=rt(),b=rt(150,75),c=rt(150,75),other=rt(150,75),z={...rt(),isDepthTexture:true};
  const root={},offscreenViews=new Map([[a,root],[z,root]]);
  function pass(output,bindings){
    const uniforms={unused:other};
    const labels=bindings.map((value,i)=>{const k='field'+i+suffix;uniforms[k]=value;return k});
    const material={isShaderMaterial:true,vertexShader:'void main(){gl_Position=vec4(position.xy,0.,1.);}',
      fragmentShader:'uniform highp sampler2D '+[...labels,'unused'].join(',')+';void main(){gl_FragColor='+
      labels.map(k=>'texture2D('+k+',vec2(0.))').join('+')+';} // texture2D(unused,uv)'};
    return {output,uniforms,material,colorKey:labels[0]};
  }
  const start=pass(b,[a,z]),next=pass(c,[b,other]),end=pass(null,[a,c,b]);
  end.passes=[start,next];
  return {colorComposite:end,passOwners:new Map([[other,next.material]]),offscreenViews};
}
for(const s of ['_read','_48','x'])test('post graph follows texture identity across aliases '+s,()=>{
  const {chain}=tracePostPasses(graph(s));
  assert.deepEqual(chain.map(p=>[...p.bindings.values()]),[['color','depth'],['0','previous'],['color','1','0']]);
});
test('no feedback from an unobserved producer or wrong size',()=>{
  const g=graph('Q');
  for(const tex of g.passOwners.keys())tex.image.width++;
  assert.equal(tracePostPasses(g),undefined);
  const h=graph('R');
  h.passOwners.clear();
  assert.equal(tracePostPasses(h),undefined);
});
test('unsupported transparent or displaced pass leaves existing fallback alone',()=>{
  const g=graph('_2'),m=g.colorComposite.passes[0].material;
  m.transparent=true;
  assert.equal(tracePostPasses(g),undefined);
  m.transparent=false;m.vertexShader='void main(){gl_Position=projectionMatrix*vec4(position,1.);}';
  assert.equal(tracePostPasses(g),undefined);
});

test('depth is requested only by a pass consuming the scene depth attachment',()=>{
  for(const hasDepth of [true,false]){
    const context=graph('Generic'),writer={options:{context}};
    const stage=context.colorComposite.passes[0];
    if(!hasDepth)stage.uniforms.field1Generic=stage.uniforms.field0Generic;
    const camera={projectionMatrix:{elements:[1,0,0,0,0,1]},matrixWorld:{clone:()=>({multiply(){return this;}})}};
    const compiled=compilePostPasses(null,writer,camera,null,(_c,_writer,draw)=>({
      uniforms:[...draw.postGraph.values()].map((buffer,i)=>({buffer,property:'_Tex'+i,size:0,depth:buffer==='depth'}))
    }));
    assert.equal(compiled.length,3);
    assert.equal(writer.postPasses.some(p=>p.uniforms.some(u=>u.buffer==='depth')),hasDepth);
    assert.deepEqual(writer.postPasses.map(p=>p.history),[false,true,false]);
    assert.deepEqual(writer.postPasses.at(-1).uniforms.map(u=>u.buffer),['color','1','0']);
  }
});
