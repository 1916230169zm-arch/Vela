export * from "__THREE_MODULE__";
import * as T from "__THREE_MODULE__";
const clipAction = T.AnimationMixer.prototype.clipAction;
T.AnimationMixer.prototype.clipAction = function(...args) {
    const action = clipAction.apply(this,args);
    return window.__THREE_UNITY_ANIMATION__ ? window.__THREE_UNITY_ANIMATION__(action) : action;
};
const scenes = window.__threeUnityScenes || (window.__threeUnityScenes = []);
function remember(scene, camera) {
    if (!scene || !scene.isScene) return;
    let candidate = scenes.find(c => c.scene === scene);
    if (!candidate) scenes.push(candidate = {scene, camera});
    if (camera) candidate.camera = camera;
}
export class Scene extends T.Scene {
    constructor(...args) { super(...args); remember(this, null); }
}
export class WebGLRenderer extends T.WebGLRenderer {
    constructor(...args) {
        super(...args);
        const draw = this.render.bind(this);
        // Fallback builds may have no devtools hook. An onBeforeRender pass
        // must not replace the outer camera with the reflected view.
        let depth = 0;
        this.render = (scene,camera,...args) => {
            if (!depth) remember(scene,camera);
            depth++;
            try { return draw(scene,camera,...args); }
            finally { depth--; }
        };
    }
}
