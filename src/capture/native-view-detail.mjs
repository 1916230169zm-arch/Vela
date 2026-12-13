// Screen-dependent shaders can lose most of their near-field detail in a world UV
// atlas. Render the material on its own geometry at the original camera resolution.
// Other scene draws never enter this texture; the mesh keeps its all-angle UV bake.
import {instrumentPlanar,measurePlanar} from './native-planar.mjs';
export function bakeViewDetail(writer, original, mesh, sourceGeometry, world, camera, sourceToSRGB, prepareShader,mirror) {
  if (!original.isShaderMaterial || mesh.isInstancedMesh || !/\bgl_FragCoord\b/.test(original.fragmentShader) ||
      !Object.values(original.uniforms || {}).some(u=>u.value?.isRenderTargetTexture || u.value?.isDepthTexture)) return;
  const T=writer.T, renderer=writer.options.context.renderer;
  const size=renderer.getDrawingBufferSize(new T.Vector2());
  if (size.x<1 || size.y<1 || size.x*size.y>4194304 || (writer.viewDetailPixels || 0)+size.x*size.y>16777216) return;
  const target=new T.WebGLRenderTarget(size.x,size.y,{depthBuffer:true,stencilBuffer:false});
  const previous=renderer.getRenderTarget(),face=renderer.getActiveCubeFace?.()||0,mip=renderer.getActiveMipmapLevel?.()||0;
  const geometry=mesh.geometry, material=mesh.material, previousError=renderer.debug?.onShaderError;
  const copy=original.clone();
  copy.uniforms={...original.uniforms};
  copy.onBeforeCompile=(shader,...args)=>{original.onBeforeCompile.call(original,shader,...args);prepareShader?.(shader);instrumentPlanar(shader,mirror);};
  copy.customProgramCacheKey=()=>original.uuid+'-capture-view';
  copy.blending=T.NoBlending;
  let shaderError=false;
  try {
    if(renderer.debug)renderer.debug.onShaderError=()=>{shaderError=true;};
    mesh.material=copy;mesh.geometry=sourceGeometry;
    renderer.setRenderTarget(target);renderer.clear();renderer.render(world,camera);
    if(shaderError)return;
    const pixels=new Uint8Array(size.x*size.y*4);
    renderer.readRenderTargetPixels(target,0,0,size.x,size.y,pixels);
    const canvas=document.createElement('canvas');canvas.width=size.x;canvas.height=size.y;
    const context=canvas.getContext('2d'), img=context.createImageData(size.x,size.y);
    let coverage=0;
    for(let y=0;y<size.y;y++){
      for(let x=0;x<size.x;x++){
        const i=(y*size.x+x)*4,j=((size.y-1-y)*size.x+x)*4;
        if(pixels[i+3]===0)continue;
        coverage++;
        for(let channel=0;channel<3;channel++)img.data[j+channel]=sourceToSRGB[pixels[i+channel]];
        img.data[j+3]=pixels[i+3];
      }
    }
    if(coverage<64)return;
    context.putImageData(img,0,0);
    const localToClip=camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse).multiply(mesh.matrixWorld);
    const eye=mesh.worldToLocal(camera.getWorldPosition(new T.Vector3()));
    writer.viewDetailPixels=(writer.viewDetailPixels||0)+size.x*size.y;
    const view={map:writer.texture({image:canvas}),localToClip:localToClip.toArray(),eye:[eye.x,eye.y,-eye.z]};
    if(mirror){
      const measured=measurePlanar(writer,mirror,size.x,size.y,copy,()=>{
        renderer.clear();renderer.render(world,camera);
        const values=new Uint8Array(size.x*size.y*4);
        renderer.readRenderTargetPixels(target,0,0,size.x,size.y,values);return values;
      },sourceToSRGB);
      if(measured){view.baseMap=measured.baseMap;view.optics=measured.optics;view.scatter=measured.scatter;view.transmission=measured.transmission;view.refractOffset=measured.refractOffset;}
    }
    return view;
  } finally {
    mesh.geometry=geometry;mesh.material=material;
    if(renderer.debug)renderer.debug.onShaderError=previousError;
    renderer.setRenderTarget(previous,face,mip);copy.dispose();target.dispose();
  }
}
