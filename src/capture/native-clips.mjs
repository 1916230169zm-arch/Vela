// Resolve Three's own track syntax against the original mixer root before names
// and handedness change. Only observed active actions start automatically.
export async function writeNativeClips(three, scene, writer) {
  const roots = new Map();
  function remember(root, clip, action) {
    if (!writer.objects.has(root) || !clip?.tracks?.length) return;
    if (!roots.has(root)) roots.set(root, new Map());
    const list = roots.get(root);
    if (action || !list.has(clip)) list.set(clip, action);
  }
  scene.traverse(o => { for (const clip of o.animations || []) remember(o, clip, null); });
  for (const action of window.__threeUnityClipActions || [])
    remember(action.getRoot(), action.getClip(), action);
  const clips = [];
  for (const [root, entries] of roots) for (const [clip, action] of entries) {
    const record = {root:writer.objects.get(root), name:clip.name || 'Animation', tracks:[],
      play:!!action?.isRunning(), speed:action ? action.getEffectiveTimeScale() * action.getMixer().timeScale : 1,
      weight:action ? action.getEffectiveWeight() : 1,
      loop:action?.loop === three.LoopOnce ? 'once' : action?.loop === three.LoopPingPong ? 'pingpong' : 'loop'};
    for (const track of clip.tracks) {
      try {
        const binding = three.PropertyBinding.parseTrackName(track.name);
        let target = three.PropertyBinding.findNode(root, binding.nodeName);
        if (binding.objectName === 'bones') {
          const bones = target?.skeleton?.bones || [];
          target = bones.find(b=>b.name===binding.objectIndex) || bones[Number(binding.objectIndex)];
        } else if (binding.objectName) throw Error('非 Transform 目标');
        const property=binding.propertyName;
        const component=binding.propertyIndex==null?'':String(binding.propertyIndex);
        if(component && (!['position','scale'].includes(property) || !/^[xyz]$/.test(component)))throw Error('无法绑定的分量 '+component);
        const stride=component?1:property==='quaternion'?4:3;
        if (!writer.objects.has(target) || !['position','quaternion','scale'].includes(property) ||
            !track.times.length) throw Error('无法绑定的位置、旋转或缩放轨道');
        for(let p=target;p && p!==root;p=p.parent) {
          if(p.name?.includes('/') || (p.name && p.parent?.children.filter(s=>s.name===p.name).length>1))
            throw Error('Unity 动画路径含同名节点或斜杠');
        }
        const interpolation = track.getInterpolation();
        const step = interpolation === three.InterpolateDiscrete;
        const bake = !step && (property === 'quaternion' || interpolation !== three.InterpolateLinear);
        const times = [], values = [], value = new Float32Array(stride);
        const sampler = track.createInterpolant(value);
        for (let i=0;i<track.times.length;i++) {
          const t=track.times[i], end=track.times[i+1];
          const samples = bake && end>t ? Math.max(1,Math.ceil((end-t)*30)) : 1;
          if (times.length + samples > 120000) throw Error('轨道超过采样限制');
          for (let j=0;j<samples;j++) {
            const key = j===0 ? t : t+(end-t)*j/samples;
            const v=sampler.evaluate(key);
            if (v.length !== stride || Array.from(v).some(x=>!Number.isFinite(x))) throw Error('关键帧维度或数值不支持');
            times.push(key);
            for(let c=0;c<stride;c++)
              values.push((property==='position' && (component ? component==='z' : c===2) || property==='quaternion' && c<2) ? -v[c] : v[c]);
          }
        }
        if(record.play){
          writer.authoredClipProperties??=new WeakMap();
          if(!writer.authoredClipProperties.has(target))writer.authoredClipProperties.set(target,new Set());
          writer.authoredClipProperties.get(target).add(property);
        }
        record.tracks.push({node:writer.objects.get(target),property,component,step,times,values});
      } catch(e) { writer.warn('动画 '+record.name+' 的轨道 '+track.name+' 未转换：'+e.message); }
    }
    if (record.tracks.length) clips.push(record);
    if (action && (action.blendMode === three.AdditiveAnimationBlendMode || Number.isFinite(action.repetitions) && action.loop!==three.LoopOnce))
      writer.warn('动画 '+record.name+' 的叠加模式或循环次数需要核对。');
  }
  if (clips.length) await writer.options.write('native-clips.json', JSON.stringify({version:1,clips}));
  return clips.length;
}
