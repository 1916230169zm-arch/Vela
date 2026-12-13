// Conversion-time recovery for assets inside packages with no runnable app.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const loaderTypes={
  gltf:'GLTFLoader',glb:'GLTFLoader',obj:'OBJLoader',fbx:'FBXLoader',dae:'ColladaLoader',
  ply:'PLYLoader',stl:'STLLoader','3mf':'ThreeMFLoader','3ds':'TDSLoader'
};
async function readModel(path){
  const ext=path.split('.').pop().toLowerCase(), type=loaderTypes[ext];
  const uri='/'+path.split('/').map(encodeURIComponent).join('/');
  if(ext==='json')return new THREE.ObjectLoader().loadAsync(uri);
  const moduleName=type==='ThreeMFLoader'?'3MFLoader':type;
  const lib=await import('three/addons/loaders/'+moduleName+'.js');
  const loader=new lib[type]();
  if(type==='GLTFLoader'){
    const {DRACOLoader}=await import('three/addons/loaders/DRACOLoader.js');
    const {MeshoptDecoder}=await import('three/addons/libs/meshopt_decoder.module.js');
    const {KTX2Loader}=await import('three/addons/loaders/KTX2Loader.js');
    loader.setDRACOLoader(new DRACOLoader().setDecoderPath('/__three_unity__/three/examples/jsm/libs/draco/gltf/'));
    loader.setMeshoptDecoder(MeshoptDecoder);
    loader.setKTX2Loader(new KTX2Loader().setTranscoderPath('/__three_unity__/three/examples/jsm/libs/basis/').detectSupport(renderer));
  }
  if(type==='OBJLoader'){
    const response=await fetch(uri);
    if(!response.ok)throw Error('OBJ '+response.status);
    const source=await response.text();
    const mtl=/^\s*mtllib\s+(.+?)\s*$/m.exec(source);
    if(mtl){
      try{
        const {MTLLoader}=await import('three/addons/loaders/MTLLoader.js');
        const mats=await new MTLLoader().loadAsync(new URL(mtl[1],new URL(uri,location.href)).href);
        mats.preload();loader.setMaterials(mats);
      }catch{await window.__THREE_UNITY_NOTE__('模型提示：'+path+' 的 MTL 未能读取，使用默认材质。');}
    }
    return loader.parse(source);
  }
  const data=await loader.loadAsync(uri);
  if (data.isBufferGeometry){
    if(!data.attributes.normal)data.computeVertexNormals();
    const verts=!!data.attributes.color;
    return ext==='ply'&&!data.index?new THREE.Points(data,new THREE.PointsMaterial({size:.03,vertexColors:verts})):
      new THREE.Mesh(data,new THREE.MeshStandardMaterial({color:verts?0xffffff:0xcccccc,side:THREE.DoubleSide,vertexColors:verts}));
  }
  if (data.scene && data.animations?.length) {
    for (const clip of data.animations) {
      if (!data.scene.animations.includes(clip)) data.scene.animations.push(clip);
    }
  }
  return data.scene||data;
}
const renderer=new THREE.WebGLRenderer({antialias:true});
renderer.setSize(innerWidth,innerHeight);document.body.appendChild(renderer.domElement);
const scene=new THREE.Scene();scene.background=new THREE.Color(0x77818c);
const files=await (await fetch('/models-list.json')).json();
let assetsPending=false,notifyIdle;
THREE.DefaultLoadingManager.onStart=()=>{assetsPending=true;};
THREE.DefaultLoadingManager.onLoad=()=>{assetsPending=false;if(notifyIdle)notifyIdle();};
const loaded=[];
for(const file of files){
  try{
    const object=await readModel(file);object.updateMatrixWorld(true);
    const bounds=new THREE.Box3().setFromObject(object,true);
    if(bounds.isEmpty())throw Error('模型没有可见顶点');
    const group=new THREE.Group();group.name=file;group.add(object);
    loaded.push({group,bounds});
  }catch(e){await window.__THREE_UNITY_NOTE__('模型提示：'+file+' 加载失败，'+e.message);}
}
if(!loaded.length)throw Error('包内的模型均未能解码。');
if(assetsPending)await new Promise(resolve=>{notifyIdle=resolve;setTimeout(resolve,10000);});
const size=new THREE.Vector3(), center=new THREE.Vector3();
const spacing=loaded.reduce((span,m)=>Math.max(span,m.bounds.getSize(size).length()),.1)*1.15;
const cols=Math.ceil(Math.sqrt(loaded.length));
loaded.forEach(({group,bounds},i)=>{
  if(loaded.length>1){
    bounds.getCenter(center);
    group.position.set((i%cols)*spacing-center.x,-bounds.min.y,Math.floor(i/cols)*spacing-center.z);
  }
  scene.add(group);
});
const box=new THREE.Box3().setFromObject(scene);box.getCenter(center);
const radius=Math.max(.01,box.getSize(size).length()*.5);
const camera=new THREE.PerspectiveCamera(45,innerWidth/innerHeight,radius*.001,radius*30);
camera.position.copy(center).addScaledVector(new THREE.Vector3(1,.65,1).normalize(),radius*3);
const orbit=new OrbitControls(camera,renderer.domElement);orbit.target.copy(center);orbit.update();
window.__THREE_UNITY_ORBIT__(orbit);
scene.add(new THREE.HemisphereLight(0xffffff,0xa0a7b0,1.5));
const light=new THREE.DirectionalLight(0xffffff,2);light.position.copy(center).add(new THREE.Vector3(radius,radius*2,radius));light.target.position.copy(center);scene.add(light,light.target);
renderer.render(scene,camera);
await window.__THREE_UNITY_CAPTURE__({THREE,scene,camera,renderer});
