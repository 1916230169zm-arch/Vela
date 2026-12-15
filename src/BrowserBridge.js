// Injected before the application's own modules. The host serves dependencies locally.
(() => {
    // ResourceTiming entries are published after completion. Keep in-flight
    // requests separate from finished entries, also in stepped scene probes.
    const assetJobs=new Map(), brokenAssets=new Set();
    const realNow=performance.now.bind(performance);
    let assetQuiet=realNow();
    function trackAsset(raw,force=false){
        let u;
        try{u=new URL(raw?.url||raw,document.baseURI);}catch{return;}
        if(u.origin!==location.origin||u.pathname.startsWith('/__three_unity__/')||
            !force&&!/\.(?:gltf|glb|bin|ktx2?|hdr|exr|fbx|obj|mtl|drc|wasm|woff2?|ttf|otf|avif|png|jpe?g|webp|dds|basis|tga|dae|stl|ply|bvh|mesh|mp3|wav|ogg|json|m?js)$/i.test(u.pathname))return;
        const job={};assetJobs.set(job,u.pathname);
        return ok=>{
            if(!assetJobs.delete(job))return;
            assetQuiet=realNow();
            if(!ok&&brokenAssets.size<40)brokenAssets.add(u.pathname);
            if(ok)brokenAssets.delete(u.pathname);
        };
    }
    const nativeFetch=window.fetch,unread=new WeakMap();
    // fetch resolves at the headers. Keep consumed response bodies in the
    // ledger until decoding has finished, without teeing large binary streams.
    for(const method of ['arrayBuffer','blob','json','text']){
        const consume=Response.prototype[method];
        if(!consume)continue;
        Response.prototype[method]=function(...args){
            const data=consume.apply(this,args),name=unread.get(this);
            if(name){
                unread.delete(this);
                const end=trackAsset(name,true);
                data.then(()=>end?.(true),()=>end?.(false));
            }
            return data;
        };
    }
    window.fetch=function(resource,init){
        const done=trackAsset(resource);
        let request;
        try{request=nativeFetch.call(this,resource,init);}catch(e){done?.(false);throw e;}
        if(done)request.then(r=>{if(r.ok)unread.set(r,r.url);done(r.ok);},()=>done(false));
        return request;
    };
    const requests=new WeakMap(),open=XMLHttpRequest.prototype.open,send=XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open=function(method,url,...args){requests.set(this,url);return open.call(this,method,url,...args);};
    XMLHttpRequest.prototype.send=function(...args){
        const done=trackAsset(requests.get(this));
        if(done)this.addEventListener('loadend',()=>done(this.status>=200&&this.status<400),{once:true});
        try{return send.apply(this,args);}catch(e){done?.(false);throw e;}
    };
    const img=HTMLImageElement.prototype,desc=Object.getOwnPropertyDescriptor(img,'src');
    if(desc?.configurable&&desc.set)Object.defineProperty(img,'src',{...desc,set(url){
        const done=trackAsset(url,true);
        if(done){
            const finish=e=>{
                this.removeEventListener('load',finish);this.removeEventListener('error',finish);
                done(e.type==='load');
            };
            this.addEventListener('load',finish);this.addEventListener('error',finish);
        }
        desc.set.call(this,url);
    }});
    window.__threeUnityLoading=()=>assetJobs.size>0||document.fonts?.status==='loading'||realNow()-assetQuiet<300;
    window.__threeUnityAssetReport=()=>({pending:[...new Set(assetJobs.values())].slice(0,24),failed:[...brokenAssets]});
    // Media constructed outside the DOM can still be controlled by visible UI.
    const audioElements=window.__threeUnityAudioElements=[];
    const registerAudio=audio=>{audioElements.push(audio);return audio;};
    window.Audio=new Proxy(window.Audio,{
        construct(target,args,newTarget){return registerAudio(Reflect.construct(target,args,newTarget));},
        apply(target,receiver,args){return registerAudio(Reflect.apply(target,receiver,args));}
    });
    if(window.parent!==window){
        const motionProbe=window.name==='three-native-motion-probe';
        if(motionProbe){
            // Candidate discovery in the disposable probe only. Observe
            // registrations, never record actual keyboard input.
            const keySources=window.__tuKeyboardSources=new Set();
            const add=EventTarget.prototype.addEventListener;
            EventTarget.prototype.addEventListener=function(type,listener,...args){
                if((type==='keydown'||type==='keyup')&&keySources.size<96&&typeof listener==='function'){
                    const text=Function.prototype.toString.call(listener);
                    if(text.length<65536)keySources.add(text);
                }
                return add.call(this,type,listener,...args);
            };
            const pending=new Map();
            let next=0,now=0;
            // Only this disposable, fixed-clock frame advances application timers.
            // Keep initial short loading tasks on real time until the first draw.
            const timers=new Map(),later=window.setTimeout.bind(window);
            const interval=window.setInterval.bind(window),cancel=window.clearTimeout.bind(window);
            let timerId=0x40000000,stepping=false,hadTimer=false;
            function schedule(repeat,fn,ms,...args){
                const delay=Number(ms)||0;
                if(typeof fn!=='function'||!Number.isFinite(delay)||(!stepping&&!repeat&&delay<100))
                    return (repeat?interval:later)(fn,delay,...args);
                if(timers.size>=4096)throw Error('Too many pending timers in animation probe');
                const id=++timerId;
                timers.set(id,{fn,args,due:now+Math.max(0,delay),period:repeat?Math.max(4,delay):0});
                return id;
            }
            window.setTimeout=schedule.bind(null,false);
            window.setInterval=schedule.bind(null,true);
            window.clearInterval=window.clearTimeout=id=>{if(!timers.delete(Number(id)))cancel(id);};
            // Keydown can simply fill a set. The actual bindings may only
            // be referenced inside a frame callback in a bundled module.
            const inspectedFrames=new WeakSet();
            let inspectedCount=0;
            window.requestAnimationFrame=fn=>{
                if(inspectedCount<48&&typeof fn==='function'&&!inspectedFrames.has(fn)){
                    inspectedFrames.add(fn);inspectedCount++;
                    const source=Function.prototype.toString.call(fn);
                    if(source.length<65536)keySources.add(source);
                }
                pending.set(++next,fn);return next;
            };
            window.cancelAnimationFrame=id=>pending.delete(id);
            Object.defineProperty(performance,'now',{value:()=>now,configurable:true});
            // Wall-clock animations must advance at the same rate as RAF in this
            // accelerated copy. Leave the main document and explicit dates intact.
            const ClockDate=window.Date,epoch=ClockDate.now(),wallTime=()=>epoch+Math.floor(now);
            window.Date=new Proxy(ClockDate,{
                get(target,key,receiver){return key==='now'?wallTime:Reflect.get(target,key,receiver);},
                construct(target,args,ctor){return Reflect.construct(target,args.length?args:[wallTime()],ctor);},
                apply(){return new ClockDate(wallTime()).toString();}
            });
            window.__threeUnityStep=time=>{
                if(!pending.size&&!timers.size&&!hadTimer)return false;
                if(time>0)stepping=true;
                // Dispatch in deadline order. Bound nested zero-delay callbacks and
                // preserve cancellation even when two timers have the same deadline.
                for(let count=0;timers.size&&stepping;count++){
                    let key,task;
                    for(const [id,t] of timers)if(t.due<=time&&(!task||t.due<task.due)){key=id;task=t;}
                    if(!task)break;
                    if(count>=256)throw Error('Animation timer limit exceeded');
                    now=task.due;hadTimer=true;
                    if(task.period)task.due+=task.period;else timers.delete(key);
                    task.fn.apply(window,task.args);
                }
                // A burst of concurrent texture decodes can enqueue a redraw per
                // resource alongside the simulation. Dropping this entire batch
                // starves the simulation permanently, including after restart.
                if(pending.size>1024)throw Error('动画帧回调积压超过 1024 项，停止固定步长探测');
                now=time;
                const ids=[...pending.keys()];
                for(const id of ids){
                    const fn=pending.get(id);
                    if(!fn)continue;
                    pending.delete(id);
                    fn.call(window,now);
                }
                return true;
            };
        }
        if(motionProbe||window.name==='three-native-scene-probe'||window.name==='three-native-control-probe'){
            const scenes=window.__threeUnityScenes=[];
            const orbits=window.__threeUnityProbeOrbits=new WeakMap();
            window.__THREE_UNITY_ORBIT__=control=>{if(control?.object)orbits.set(control.object,control);return control;};
            const dev=window.__THREE_DEVTOOLS__||(window.__THREE_DEVTOOLS__=new EventTarget());
            dev.addEventListener('observe',({detail:o})=>{
                if(o?.isScene && !scenes.some(c=>c.scene===o))scenes.push({scene:o});
                if(!o?.isWebGLRenderer && !o?.isWebGPURenderer)return;
                const draw=o.render;let depth=0;
                o.render=function(scene,camera,...args){
                    if(depth===0 && scene?.isScene && !o.getRenderTarget?.()?.isWebGLCubeRenderTarget){
                        let c=scenes.find(c=>c.scene===scene);if(!c)scenes.push(c={scene});
                        c.camera=camera;c.renderer=o;c.lastDraw=performance.now();
                        if(!o.getRenderTarget?.())c.lastScreen=c.lastDraw;
                        if(window.name==='three-native-control-probe'){
                            const now=document.timeline?.currentTime??performance.now();
                            if(c.drawFrame!==now){c.drawFrame=now;c.drawWidth=0;}
                            c.drawWidth=Math.max(c.drawWidth,o.getRenderTarget?.()?.width||o.domElement.width);
                        }
                    }
                    depth++;
                    try{return draw.call(this,scene,camera,...args);}
                    finally{depth--;}
                };
            });
        }
        if(window.name==='three-native-control-probe'&&typeof window.Worker==='function'){
            // The parent supplies only verified drawing-input count paths. Keep scalar counts,
            // never copy or retain the worker's generated geometry in per-control probes.
            const counts=window.__threeUnityExportCounts=new Map();
            const specs=window.parent.__threeUnityExportCounterSpecs||[];
            if(specs.length)window.Worker=new Proxy(window.Worker,{construct(target,args,ctor){
                const worker=Reflect.construct(target,args,ctor),url=new URL(String(args[0]),document.baseURI).pathname;
                const spec=specs.find(s=>s.url===url);if(!spec)return worker;
                const post=worker.postMessage;worker.postMessage=function(message,...rest){
                    const items=spec.path.reduce((v,k)=>v?.[k],message);
                    if(Array.isArray(items))counts.set(url,items.length);
                    return post.call(this,message,...rest);
                };return worker;
            }});
        }
        if(window.name==='three-native-presentation-probe'&&typeof window.Worker==='function'){
            const urls=window.__threeUnityProbeWorkerUrls=new WeakMap();
            window.Worker=new Proxy(window.Worker,{construct(target,args,ctor){
                const worker=Reflect.construct(target,args,ctor);
                try{const u=new URL(String(args[0]),document.baseURI);if(u.origin===location.origin)urls.set(worker,u.pathname);}catch{}
                return worker;
            }});
        }
        return;
    }
    // The top page is an isolated conversion host. Defer switching its RAF
    // queue to fixed time until the final input probe, after asset serialization.
    const callbacks=new Map(),raf=window.requestAnimationFrame.bind(window),caf=window.cancelAnimationFrame.bind(window);
    const sources=window.__tuKeyboardSources=new Set(),seenFrames=new WeakSet();
    let serial=0,manual=false,stamp=0,lastFrame=0;
    function inspectInput(fn){
        if(typeof fn!=='function'||sources.size>=92||seenFrames.has(fn))return;
        seenFrames.add(fn);
        const body=Function.prototype.toString.call(fn);
        if(body.length<65536)sources.add(body);
    }
    window.requestAnimationFrame=function(fn){
        if(typeof fn!=='function')return raf(fn);
        inspectInput(fn);
        const id=++serial,record={fn,request:0};
        callbacks.set(id,record);
        if(!manual)record.request=raf(time=>{
            if(manual||!callbacks.delete(id))return;
            lastFrame=time;
            fn.call(window,time);
        });
        return id;
    };
    window.cancelAnimationFrame=id=>{
        const rec=callbacks.get(id);
        if(rec?.request)caf(rec.request);
        callbacks.delete(id);
    };
    // Set aside the application's current frame callbacks before encoding
    // textures. New converter RAFs still run, so slow I/O cannot advance a
    // live game into a different interaction state before input measurement.
    let heldFrame=0,heldUTC=0;
    window.__threeUnityHoldInput=()=>{
        if(manual||!lastFrame||!callbacks.size||callbacks.size>128)return false;
        heldFrame=lastFrame;heldUTC=Date.now();
        for(const rec of callbacks.values())if(rec.request){caf(rec.request);rec.request=0;}
        return true;
    };
    window.__threeUnityBeginInput=()=>{
        if(manual||!lastFrame||callbacks.size===0||callbacks.size>128)return false;
        manual=true;
        for(const rec of callbacks.values())if(rec.request)caf(rec.request);
        const start=heldFrame||lastFrame,utc=heldUTC||Date.now();stamp=start;
        Object.defineProperty(performance,'now',{value:()=>stamp,configurable:true});
        Date.now=()=>utc+Math.floor(stamp-start);
        window.__threeUnityStep=ms=>{
            if(!callbacks.size||callbacks.size>256||ms<0)return false;
            stamp=start+ms;
            for(const [id,rec] of Array.from(callbacks)){
                if(callbacks.delete(id))rec.fn.call(window,stamp);
            }
            return true;
        };
        return true;
    };
    const addListener=EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener=function(type,...args){
        if(type==='keydown'&&(this===window||this===document||this===document.body||this instanceof HTMLCanvasElement))
            window.__threeUnityKeyboard=true;
        if(type==='keydown'||type==='keyup')inspectInput(args[0]);
        return addListener.call(this,type,...args);
    };
    if(document.documentElement)new MutationObserver(records=>{
        if(records.some(r=>r.attributeName==='lang'))window.__threeUnitySetsPageLanguage=true;
    }).observe(document.documentElement,{attributes:true,attributeFilter:['lang']});
    const endpoint = '/__three_unity__/__TOKEN__/';
    let state = 'waiting';
    let didFinish = false;
    const post = async (path, data) => {
        let response;
        for (let attempt=0; attempt<4; attempt++) {
            try { response = await fetch(endpoint + path, { method: 'POST', body: data }); break; }
            catch (err) {
                if (attempt===3) throw Error(path + ': ' + err.message);
                await new Promise(resolve=>setTimeout(resolve,150*(attempt+1)));
            }
        }
        if (!response.ok) throw new Error('Capture host: ' + response.status + ' ' + await response.text());
    };
    const note = msg => post('progress', typeof msg === 'string' ? msg : JSON.stringify(msg));
    // A diagnostic surface is read by the host, outside the Unity package.
    // Native RAF remains available during manually stepped interaction probes.
    const diagnostics='__VELA_REFERENCE__'==='yes';
    const sourceFrame=async (kind,canvas)=>{
        let style;
        const marker='data-vela-surface-__TOKEN__';
        try{
            if(kind!=='page'){
                if(!canvas?.isConnected||canvas.getRootNode()!==document)return;
                const rect=canvas.getBoundingClientRect();
                if(rect.width<1||rect.height<1||getComputedStyle(canvas).visibility!=='visible')return;
                // A cropped panel cannot be compared with the whole Unity camera.
                const full=Math.abs(rect.left)<3&&Math.abs(rect.top)<3&&
                    Math.abs(rect.width-innerWidth)<3&&Math.abs(rect.height-innerHeight)<3;
                if(kind==='tone'&&!full)return;
                if(kind==='scene'&&!full)kind='cropped';
                style=document.createElement('style');
                canvas.setAttribute(marker,'');
                style.textContent='body, body * { visibility:hidden !important } body canvas['+marker+'] { visibility:visible !important }';
                document.head.append(style);
            }
            await new Promise(resolve=>raf(()=>raf(resolve)));
            await post('reference',kind);
        }catch(e){await note('Source frame skipped '+e.message).catch(()=>{});}
        finally{style?.remove();canvas?.removeAttribute?.(marker);}
    };
    window.__THREE_UNITY_NOTE__ = note;
    // This handshake distinguishes a browser startup failure from a source app
    // that connected successfully and then needed time to build its world.
    post('ready', '').catch(() => {});
    const heartbeat = setInterval(() => {
        if (didFinish) clearInterval(heartbeat);
        else post('alive', '').catch(() => {});
    }, 4000);
    const localModuleTransferError = err => {
        const first = String(err && (err.message || err) || '').split('\n', 1)[0].trim();
        const match = /^(?:TypeError:\s*)?(?:Failed to fetch dynamically imported module|error loading dynamically imported module):\s*(https?:\/\/\S+)$/i.exec(first);
        if (!match) return false;
        try { return new URL(match[1]).origin === location.origin; } catch (_) { return false; }
    };
    const fail = async (err, retryModule = localModuleTransferError(err)) => {
        if (didFinish) return;
        didFinish = true;
        await post(retryModule ? 'module-transfer-error' : 'error', String(err && (err.stack || err.message) || err));
    };
    const writeChunk = async (name, data, start = 0) => {
        const blob = data instanceof Blob ? data : new Blob([data]);
        for (let offset = 0; offset < blob.size || offset === 0; offset += 8 * 1024 * 1024) {
            const finalManifest = name === 'scene.json' && offset + 8 * 1024 * 1024 >= blob.size;
            await post('file?name=' + encodeURIComponent(name) + '&offset=' + (start + offset) + (finalManifest ? '&finish=' + blob.size : ''), blob.slice(offset, offset + 8 * 1024 * 1024));
        }
    };
    const write = (name,data) => writeChunk(name,data,0);
    const authoredValues = new WeakMap();
    const orbitCameras = new WeakMap();
    const gpuCanvases = new Set();
    const foregroundViews=new WeakMap();
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(type, ...args) {
        const context = getContext.call(this, type, ...args);
        if (context && /^(?:webgl2?|experimental-webgl|webgpu)$/i.test(type)) gpuCanvases.add(this);
        return context;
    };
    window.addEventListener('error', e => {
        if (e.target && e.target.tagName === 'SCRIPT') {
            fail('源码入口或依赖模块加载失败：' + (e.target.src || '内联模块')).catch(() => {});
        } else if (e.message && state === 'waiting' && /webgl|gpu process/i.test(e.message)) {
            fail(e.message).catch(() => {});
        } else if (e.message) {
            note(e.message).catch(() => {});
        }
    }, true);
    window.addEventListener('unhandledrejection', e => fail(e.reason).catch(() => {}));
    window.__THREE_UNITY_CAPTURE__ = async ctx => {
        if (state !== 'waiting') return;
        state = 'exporting';
        try {
            ctx.cameraLayers = composedLayers(ctx.scene,ctx.camera);
            // An sRGB framebuffer encodes even raw fragment outputs. Only
            // assume this transfer when every observed world pass agrees.
            const targets=cameraPasses.get(ctx.scene)?.get(ctx.camera)?.targets;
            ctx.srgbTarget=!!targets?.size && [...targets.keys()].every(t=>{
                const tex=t?.texture;
                return tex?.colorSpace==='srgb' && tex.type===ctx.THREE.UnsignedByteType &&
                    (!tex.internalFormat||tex.internalFormat==='SRGB8_ALPHA8');
            });
            // Raw ShaderMaterial draws into a linear HDR attachment retain
            // their radiance even if a later display pass cannot be rebuilt.
            ctx.linearTarget=!!targets?.size && [...targets.keys()].every(t=>{
                const tex=t?.texture;
                return !!tex && tex.type!=null && (tex.type===ctx.THREE.HalfFloatType||tex.type===ctx.THREE.FloatType) &&
                    (!tex.colorSpace||tex.colorSpace==='srgb-linear');
            });
            ctx.colorComposite = colorComposite(ctx.scene,ctx.camera,ctx.renderer);
            const draws=fullscreenPasses.get(ctx.renderer)?.passes||[];
            ctx.displayProbe={targets:targets?.size,screen:targets?.has(null),draws:draws.length,linear:ctx.linearTarget,
                presentations:draws.filter(p=>!p.output).length,direct:!!ctx.colorComposite,linked:!!ctx.colorComposite?.display};
            ctx.passOwners=passOwners;
            const foreground=foregroundViews.get(ctx.scene);
            if(foreground?.primary===ctx.camera&&foreground.renderer===ctx.renderer)
                ctx.foreground=foreground;
            ctx.offscreenViews = offscreenViews;
            if (!ctx.renderer?.domElement?.isConnected && !ctx.canvas) {
                const attached = [...gpuCanvases].filter(el => el.isConnected);
                if (attached.length === 1) ctx.canvas = attached[0];
            }
            await note('正在提取实际网格、实例和贴图…');
            const {captureScene} = await import('/__three_unity__/capture/capture.mjs');
            const pageControls = Array.from(document.querySelectorAll(
                'button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="link"], [onclick]'
            ), el => (el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent ||
                el.getAttribute('placeholder') || el.id || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 32) || el.tagName);
            const {discoverLinks,worldKey,isWorld}=await import('/__three_unity__/capture/native-scene-navigation.mjs');
            candidates.initial||=candidates.slice();
            ctx.hasSceneChoices=candidates.filter(item=>isWorld(item)).length>1;
            ctx.worldKey=worldKey(ctx.scene,candidates);
            ctx.drawCandidates=candidates;
            const options={context:ctx,write,writeChunk,progress:note,pageControls,authoredValues,orbitCameras,discoverLinks};
            options.measureTone=canvas=>sourceFrame('tone',canvas);
            // Read the bytes previously served to this document. Keep this
            // diagnostic out of the application's network/asset ledger.
            options.servedScript=async url=>{
                const u=new URL(url);
                if(u.origin!==location.origin||!/[.][cm]?js$/i.test(u.pathname)||u.pathname.startsWith('/__three_unity__/'))return '';
                const response=await nativeFetch.call(window,endpoint+'served-script',{
                    method:'POST',body:decodeURIComponent(u.pathname),mode:'same-origin',redirect:'error',
                    signal:AbortSignal.timeout(4500)
                });
                if(!response.ok||Number(response.headers.get('content-length'))>8000000)return '';
                return response.text();
            };
            if(diagnostics)options.sourceFrame=async(kind,canvas)=>{
                const c=ctx.camera;
                if(c?.position&&c?.quaternion&&kind!=='page'){
                    const {x,y,z}=c.position,q=c.quaternion;
                    await note('Source camera '+JSON.stringify({kind,position:[x,y,z],quaternion:[q.x,q.y,q.z,q.w],fov:c.fov}));
                }
                await sourceFrame(kind,canvas);
            };
            const opusPaths=/*__VELA_OPUS__*/ [];
            if(opusPaths.length){
                const {convertOpus}=await import('/__three_unity__/capture/native-media-controls.mjs');
                options.opusHashes=await convertOpus(opusPaths,write);
            }
            await captureScene(ctx.THREE, ctx.scene, ctx.camera, options);
            didFinish = true;
        } catch (e) { await fail(e); }
    };

    // Module workers frequently generate the mesh after the page and its placeholder
    // have finished loading. Preserve Workers' native events and constructor semantics.
    const workerJobs = new Map();
    // Keep the last completed request at each live worker. Worker payloads use the
    // structured clone algorithm; copying inputs before a transfer preserves typed buffers.
    const workerRecords = window.__THREE_UNITY_WORKERS__ = new Map();
    let workerSequence = 0;
    // Associate synchronous sound effects with a completed source Worker callback.
    let currentWorkerUrl='';
    const nativePlay=HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play=function(...args){
        if(currentWorkerUrl)(this.__threeUnityWorkerCues||(this.__threeUnityWorkerCues=new Set())).add(currentWorkerUrl);
        return nativePlay.apply(this,args);
    };
    window.__THREE_UNITY_WORK_PENDING__ = () => Array.from(workerJobs.values()).some(t => performance.now()-t < 40000);
    if (typeof window.Worker === 'function') {
        window.Worker = new Proxy(window.Worker, {
            construct(target, args, ctor) {
                const worker = Reflect.construct(target,args,ctor);
                let url;
                try {url=new URL(String(args[0]),document.baseURI);} catch {}
                const record=url && url.origin===location.origin && /^https?:$/.test(url.protocol)?
                    {url:url.href,request:null,response:null,sequence:0}:null;
                let pending=[],lastRequest=null;
                if(record)workerRecords.set(worker,record);
                const finish=()=>workerJobs.delete(worker);
                worker.addEventListener('message',ev=>{
                    finish();
                    if(!record)return;
                    let request;
                    if(pending.length===1){request=pending.shift();}
                    else if(pending.length>1){
                        const incoming=ev.data;
                        const matches=incoming && typeof incoming==='object'?pending.filter(input=>input &&
                            Object.keys(input).some(k=>Object.hasOwn(incoming,k) && ['number','string'].includes(typeof input[k]) &&
                                incoming[k]===input[k] && pending.filter(x=>x?.[k]===input[k]).length===1)):[];
                        if(matches.length===1){request=matches[0];pending.splice(pending.indexOf(request),1);}
                        else {record.response=null;lastRequest=null;return;}
                    }else request=lastRequest;
                    if(request==null)return;
                    lastRequest=record.request=request;record.response=ev.data;record.sequence=++workerSequence;
                });
                worker.addEventListener('error',()=>{finish();pending=[];lastRequest=null;});
                if(record){
                    const wrap=handler=>function(...event){const old=currentWorkerUrl;currentWorkerUrl=url.pathname;
                        try{return typeof handler==='function'?handler.apply(this,event):handler.handleEvent(...event);}finally{currentWorkerUrl=old;}};
                    let propertyHandler=null;
                    const descriptor=Object.getOwnPropertyDescriptor(Worker.prototype,'onmessage');
                    if(descriptor?.set)Object.defineProperty(worker,'onmessage',{configurable:true,get:()=>propertyHandler,set(handler){
                        propertyHandler=handler;descriptor.set.call(worker,typeof handler==='function'?wrap(handler):handler);
                    }});
                    const add=worker.addEventListener,remove=worker.removeEventListener,wrapped=new WeakMap();
                    worker.addEventListener=function(type,fn,...opts){if(type!=='message'||!fn)return add.call(this,type,fn,...opts);
                        if(!wrapped.has(fn))wrapped.set(fn,wrap(fn));return add.call(this,type,wrapped.get(fn),...opts);};
                    worker.removeEventListener=function(type,fn,...opts){return remove.call(this,type,type==='message'&&fn?(wrapped.get(fn)||fn):fn,...opts);};
                }
                const send = worker.postMessage, stop = worker.terminate;
                worker.postMessage = function(...params) {
                    let input=null;
                    if(record)try{input=structuredClone(params[0]);}catch{}
                    const result = send.apply(this,params);
                    if(record){pending.push(input);if(pending.length>32)pending.shift();}
                    if (!workerJobs.has(this)) workerJobs.set(this,performance.now());
                    return result;
                };
                worker.terminate = function(...params) { finish();workerRecords.delete(this); return stop.apply(this,params); };
                return worker;
            }
        });
    }
    window.__THREE_UNITY_ORBIT__ = control => {
        if (control?.object?.isCamera && control.target?.isVector3 && typeof control.update === 'function' &&
            typeof control.getPolarAngle === 'function' && typeof control.getAzimuthalAngle === 'function' &&
            typeof control.enableRotate === 'boolean' && typeof control.enablePan === 'boolean' && typeof control.minDistance === 'number')
            orbitCameras.set(control.object,control);
        return control;
    };
    // The application may animate for seconds while its models load. Remember the
    // value immediately before each translated source operation first took effect.
    window.__THREE_UNITY_BEFORE__ = (object, property, axis) => {
        if (!object?.isObject3D) return;
        let channels = authoredValues.get(object);
        if (!channels) authoredValues.set(object, channels = new Map());
        const key = axis ? property+'.'+axis : property;
        if (!channels.has(key)) channels.set(key,axis ? object[property][axis] : object[property]);
    };
    // Three.js emits these object references from its own constructors, including in
    // minified, closed-over application bundles that do not import a module named "three".
    const devtools = window.__THREE_DEVTOOLS__ || (window.__THREE_DEVTOOLS__ = new EventTarget());
    const candidates = window.__threeUnityScenes = [];
    const wrapped = new WeakSet(), compiledUniforms = new WeakMap(), customMaterials = new WeakSet();
    const rootsAtStart = new Set(Object.getOwnPropertyNames(window));
    const knownContexts = new Set();
    const cameraPasses = new WeakMap(), fullscreenPasses=new WeakMap();
    const passOwners=new WeakMap();
    // A target can be drawn from a Group (e.g. a separate occluder set),
    // which must not be promoted to a second playable scene.
    const offscreenViews = new WeakMap();
    function observeTargetView(root,camera,target) {
        if(!target || !root?.isObject3D || !camera?.isCamera || root.isMesh)return;
        const view={root,camera,projection:camera.projectionMatrix.clone(),world:camera.matrixWorld.clone()};
        if(target.texture?.isTexture)offscreenViews.set(target.texture,view);
        if(target.depthTexture?.isTexture)offscreenViews.set(target.depthTexture,view);
    }
    // Keep the actual draw graph: an effects composer commonly reuses one quad
    // and changes its material for each draw. Ignore detached or unused passes.
    function colorComposite(scene,camera,renderer){
        const targets=cameraPasses.get(scene)?.get(camera)?.targets;
        const passes=fullscreenPasses.get(renderer)?.passes;
        if(!targets || targets.has(null) || !passes)return null;
        const colors=new Set([...targets.keys()].map(rt=>rt?.texture));
        const outputs=new Set([null]);
        for(let i=passes.length-1;i>=0;i--){
            const p=passes[i];if(!outputs.delete(p.output))continue;
            const sources=p.inputs.filter(input=>colors.has(input.texture));
            if(sources.length===1){
                // A spatial pass can copy the scene into a different target
                // before a later additive blur. Keep that linked output too.
                let display=null;
                const final=passes.findLastIndex(q=>q.output===null);
                if(final>i&&p.output){
                    const q=passes[final],reads=q.inputs.filter(x=>x.texture===p.output);
                    if(reads.length===1)display={...q,colorKey:reads[0].key,passes:passes.slice(i+1,final)};
                }
                return {...p,colorKey:sources[0].key,passes:passes.slice(0,i),display};
            }
            for(const input of p.inputs)outputs.add(input.texture);
        }
        return null;
    }
    function observeColorPass(scene,camera,target,cleared,clearVersion,renderer) {
        if (!(scene?.isScene||scene?.isMesh) || !camera?.isCamera || scene.overrideMaterial || target?.isWebGLCubeRenderTarget) return;
        let cameras=cameraPasses.get(scene);
        if(!cameras)cameraPasses.set(scene,cameras=new WeakMap());
        // requestAnimationFrame callbacks for one presentation share a document timeline time.
        const frame=document.timeline?.currentTime ?? Math.floor(performance.now()/16);
        let view=cameras.get(camera);
        if(!view || view.frame!==frame)cameras.set(camera,view={frame,targets:new Map()});
        let history=fullscreenPasses.get(renderer);
        if(!history || history.frame!==frame)fullscreenPasses.set(renderer,history={frame,passes:[]});
        if(scene.isMesh||scene.children.length===1){
            const quad=scene.isMesh?scene:scene.children[0],mat=quad.material;
            const fullTriangle=scene.isMesh&&camera.isOrthographicCamera&&quad.geometry?.attributes?.position?.count===3;
            // A dedicated 2x2 screen quad can keep Three's default depth state
            // when it is the only draw in a cleared orthographic view.
            const plane=quad.geometry?.parameters;
            const fullQuad=cleared&&camera.isOrthographicCamera&&plane?.width===2&&plane.height===2&&
                /\bgl_Position\s*=\s*vec4\s*\(\s*position\.xy\s*,/.test(mat?.vertexShader||'');
            if(quad.isMesh && mat?.isShaderMaterial && (fullTriangle||fullQuad||mat.depthTest===false && mat.depthWrite===false) && history.passes.length<128){
                const inputs=Object.entries(mat.uniforms||{}).filter(([,u])=>u.value?.isRenderTargetTexture).map(([key,u])=>({key,texture:u.value}));
                if(target?.texture)passOwners.set(target.texture,mat);
                if(inputs.length){
                    // A composer often mutates one quad's texel step and weights between draws.
                    // Keep only this frame's parameter values. Do not duplicate GPU textures.
                    const uniforms=Object.create(null);
                    for(const [key,{value}] of Object.entries(mat.uniforms)){
                        uniforms[key]=value?.isVector2||value?.isVector3||value?.isVector4||
                            value?.isColor||value?.isMatrix3||value?.isMatrix4?value.clone():value;
                    }
                    history.passes.push({material:mat,output:target?.texture||null,inputs,uniforms,
                        drawEye:camera.matrixWorld.elements.slice(12,15)});
                }
            }
        }
        if(!scene.isScene)return;
        const mask=camera.layers.mask|0;
        let pass=view.targets.get(target);
        if(!pass || cleared || pass.clearVersion!==clearVersion){
            const canvas=renderer.domElement;
            pass={layers:mask,area:target?target.width*target.height:(canvas?.width||0)*(canvas?.height||0)};
            view.targets.set(target,pass);
        }else pass.layers|=mask;
        pass.clearVersion=clearVersion;
    }
    function composedLayers(scene,camera) {
        const view=cameraPasses.get(scene)?.get(camera);
        if(!view?.targets.size)return null;
        if(view.targets.has(null))return view.targets.get(null).layers;
        // Effect composers present an offscreen colour target. Prefer the target that
        // contains the restored main camera mask, then the highest resolution.
        const base=camera.layers.mask|0;
        const ranked=[...view.targets.values()].sort((a,b)=>
            Number((b.layers&base)===base)-Number((a.layers&base)===base) || b.area-a.area);
        return ranked[0].layers;
    }
    let revision;
    function remember(scene, camera, renderer) {
        if (!scene?.isScene) return;
        let item = candidates.find(x => x.scene === scene);
        if (!item) candidates.push(item = {scene});
        if (camera?.isCamera) item.camera = camera;
        if (renderer) item.renderer = renderer;
        return item;
    }
    // Keep the original program cache key. Three derives the default cache key from
    // onBeforeCompile.toString(), and projects can customize it per material.
    function watchMaterial(mat) {
        if (!mat || wrapped.has(mat) || typeof mat.onBeforeCompile !== 'function') return;
        wrapped.add(mat);
        const original = mat.onBeforeCompile;
        if (Object.hasOwn(mat,'onBeforeCompile') && original!==Object.getPrototypeOf(mat)?.onBeforeCompile)
            customMaterials.add(mat);
        const hook = function(shader, ...args) {
            const result = original.call(this, shader, ...args);
            if (shader.uniforms) compiledUniforms.set(this, shader.uniforms);
            return result;
        };
        hook.toString = () => original.toString();
        mat.onBeforeCompile = hook;
    }
    function watchRenderer(renderer) {
        if (!renderer || wrapped.has(renderer) || typeof renderer.render !== 'function') return;
        wrapped.add(renderer);
        const probed = new WeakMap();
        const colorClears = new WeakMap();
        const lastDraws=new WeakMap();
        const screen = {};
        // A surface can draw this very scene again from a virtual camera in
        // onBeforeRender. Only the outer call owns the presentation camera.
        // Keep observing all nested targets for reflection and depth bindings.
        let renderDepth = 0;
        const clear = renderer.clear;
        if (typeof clear==='function') renderer.clear=function(color,...args) {
            if (state==='waiting' && color!==false) {
                const target=this.getRenderTarget?.()||screen;
                colorClears.set(target,(colorClears.get(target)||0)+1);
            }
            return clear.call(this,color,...args);
        };
        for (const method of ['render', 'compile', 'renderAsync', 'compileAsync']) {
            const original = renderer[method];
            if (typeof original !== 'function') continue;
            renderer[method] = function(scene, camera, ...args) {
                const drawing = method==='render'||method==='renderAsync';
                const item = renderDepth===0 ? remember(scene, camera, this) : null;
                // Three also accepts a fullscreen Mesh as the first argument. Keep it in the
                // pass graph without registering it as a new world or camera.
                const sample=state==='waiting' && drawing && (scene?.isScene||scene?.isMesh&&scene.material?.isShaderMaterial);
                const target=sample?(this.getRenderTarget?.()||null):null;
                const clearsBeforeDraw=sample && this.autoClear && this.autoClearColor!==false;
                if(sample&&item&&renderDepth===0&&!scene.overrideMaterial&&scene.isScene&&camera===item.camera&&!target?.isWebGLCubeRenderTarget){
                    // Match scene sampling, not the final fullscreen pass.
                    // Unknown or mixed layouts retain Unity quality settings.
                    let samples=target?.samples;
                    if(!target)try{samples=this.getContext?.().getContextAttributes?.()?.antialias===false?0:undefined;}catch{}
                    const single=samples===0||samples===1;
                    item.singleSample=(item.singleSample??true)&&single;
                }
                if(sample&&renderDepth===0){
                    const surface=target||screen,version=colorClears.get(surface)||0;
                    const prev=lastDraws.get(surface);
                    if(!clearsBeforeDraw&&prev?.version===version&&prev.scene?.isScene&&
                       prev.scene!==scene&&scene?.isScene&&prev.camera?.isPerspectiveCamera&&
                       camera?.isPerspectiveCamera&&camera!==prev.camera&&camera.far<prev.camera.far*.25){
                        const old=foregroundViews.get(prev.scene);
                        const same=old?.scene===scene&&old.camera===camera&&old.primary===prev.camera&&old.renderer===this;
                        foregroundViews.set(prev.scene,{renderer:this,scene,camera,primary:prev.camera,repeats:same?old.repeats+1:1});
                    }
                    lastDraws.set(surface,{scene,camera,version});
                }
                if(item && drawing){
                    item.lastDraw=performance.now();
                    if(!this.getRenderTarget?.())item.lastScreen=item.lastDraw;
                }
                if (item && !didFinish) {
                    const now = performance.now();
                    if (!probed.has(scene) || now - probed.get(scene) > 100) {
                        probed.set(scene, now);
                        scene.traverse(o => {
                            if (Array.isArray(o.material)) o.material.forEach(watchMaterial);
                            else watchMaterial(o.material);
                        });
                    }
                }
                let result;
                if(drawing)renderDepth++;
                try { result=original.call(this, scene, camera, ...args); }
                finally { if(drawing)renderDepth--; }
                if(state==='waiting' && drawing)
                    observeTargetView(scene,camera,sample?target:this.getRenderTarget?.());
                if(sample)observeColorPass(scene,camera,target,clearsBeforeDraw,colorClears.get(target||screen)||0,this);
                return result;
            };
        }
    }
    devtools.addEventListener('observe', e => {
        const obj = e.detail;
        if (obj?.isScene) remember(obj);
        else if (obj?.isWebGLRenderer || obj?.isWebGPURenderer) watchRenderer(obj);
    });
    devtools.addEventListener('register', e => { if (e.detail?.revision) revision = String(e.detail.revision); });
    function discoverContexts() {
        for (const key of Object.getOwnPropertyNames(window)) {
            if (rootsAtStart.has(key) || key.startsWith('__threeUnity') || key.startsWith('__THREE_UNITY_')) continue;
            try {
                const v = Object.getOwnPropertyDescriptor(window, key)?.value;
                if (!v || typeof v !== 'object' || v === window || v.nodeType) continue;
                if (v.isWebGLRenderer || v.isWebGPURenderer) watchRenderer(v);
                else if (v.isScene) remember(v);
                else if (v.scene?.isScene && v.camera?.isCamera) knownContexts.add(v);
            } catch (_) { /* A page may expose a cross-origin WindowProxy or a throwing getter. */ }
        }
        for (const ctx of knownContexts) {
            const item = remember(ctx.scene, ctx.camera, ctx.renderer);
            if (item) item.raw = ctx;
            watchRenderer(ctx.renderer);
        }
    }
    // Prefer the actual application world over offscreen postprocessing quads and
    // wait for async geometry and images before serializing.
    const started = performance.now();
    let previousShape = '', changed = started, previousVersion = '', verticesChanged=started;
    const signatures=new WeakMap();
    const activated = new Set();
    const activationSteps=[];
    let exploring=false,entryTime=0,entryCheck=0,waitingForEntry=0;
    let lastActivation = 0, activatedLabel = '', activatedControl = null;
    let initialUI=null,initialSceneVisibility=null,initialProbeControl=null,snapshotPending=false,snapshotAttempted=false;
    async function rememberInitial(control,best){
        if(snapshotAttempted)return;
        snapshotAttempted=true;snapshotPending=true;initialProbeControl=control;
        try{
            initialSceneVisibility=new Map();
            for(const item of candidates){
                const visible=new WeakSet();item.scene.traverseVisible(obj=>visible.add(obj));initialSceneVisibility.set(item.scene,visible);
            }
            const attached=[...gpuCanvases].filter(c=>c.isConnected);
            const canvas=best?.renderer?.domElement?.isConnected?best.renderer.domElement:attached.length===1?attached[0]:null;
            const {snapshotInitialUI}=await import('/__three_unity__/capture/native-initial-ui.mjs');
            initialUI=await snapshotInitialUI(canvas);
        }catch(error){note('首屏界面快照未完成：'+error.message).catch(()=>{});}
        finally{snapshotPending=false;}
    }
    function nextSceneControl() {
        const choices = Array.from(document.querySelectorAll('button,[role="button"],input[type="button"]'));
        const available = choices.filter(el => {
            if (activated.has(el) || el.disabled || el.matches('[aria-disabled="true"],[aria-pressed="true"]') ||
                el.closest('a,form,[hidden],[inert]') || !el.getClientRects().length) return false;
            const style = getComputedStyle(el);
            return style.display !== 'none' && style.visibility !== 'hidden' && style.pointerEvents !== 'none';
        });
        const preset = available.find(el => el.matches('[data-example],[data-preset],[data-demo],.example,.preset') ||
            el.closest('[role="group"].examples,[role="group"].presets,.examples,.presets'));
        if (preset) return preset;
        return available.find(el => {
            const label = (el.getAttribute('aria-label') || el.innerText || el.value || '').trim();
            return /^(?:(?:start|enter|begin|play|explore|generate|preview|show|load)(?:\s+(?:the\s+|a\s+)?(?:demo|scene|world|experience|game|landscape|sample|preview|tour))?|(?:开始|进入|生成|载入|加载|查看|预览)(?:场景|游戏|漫游|体验|示例|演示|世界|地形)?)[\s›»→!！]*$/i.test(label);
        });
    }
    function nextDrawingCanvas() {
        return Array.from(document.querySelectorAll('canvas')).find(el => {
            if (activated.has(el) || !el.getClientRects().length) return false;
            const label = [el.id,el.className,el.getAttribute('aria-label'),el.dataset.role].join(' ');
            const rect=el.getBoundingClientRect();
            return rect.width>20 && rect.height>20 && /sketch|draw(?:ing|pad|board|canvas)?|paint(?:ing|pad|board|canvas)?|笔画|画板|手绘|绘图|涂鸦/i.test(label)
                && !candidates.some(c=>c.renderer?.domElement===el);
        });
    }
    function drawExample(canvas) {
        const rect=canvas.getBoundingClientRect();
        activated.add(canvas);
        // Pointer and mouse listeners both occur in authored drawing programs. Deliver
        // the same non-straight example to this local work copy at normalized positions.
        const points=Array.from({length:24},(_,i)=>({x:.21+.58*i/23,y:.58-.20*Math.sin(i/23*Math.PI*1.7)}));
        for(let i=0;i<points.length;i++){
            const name=i===0?'down':i===points.length-1?'up':'move';
            const options={bubbles:true,cancelable:true,clientX:rect.left+points[i].x*rect.width,clientY:rect.top+points[i].y*rect.height,
                button:0,buttons:name==='up'?0:1,pointerId:1,pointerType:'mouse',isPrimary:true,pressure:name==='up'?0:.5};
            canvas.dispatchEvent(new PointerEvent('pointer'+name,options));
            canvas.dispatchEvent(new MouseEvent('mouse'+name,options));
        }
        return true;
    }
    const scan = setInterval(async () => {
        if (state !== 'waiting') { clearInterval(scan); return; }
        if(snapshotPending)return;
        try {
            discoverContexts();
            const plan=window.__threeUnityScenePlan;
            if(plan.steps?.length && !plan.replayed){
                if(plan.replaying || !candidates.some(c=>c.lastDraw!=null))return;
                plan.replaying=true;
                const {replay}=await import('/__three_unity__/capture/native-scene-navigation.mjs');
                await replay(window,plan.steps,plan.target);plan.replayed=true;
            }
            let best, largest = -Infinity, shape, version, hasContent = false, awaitingMaps=0;
            for (const c of candidates) {
                if(plan.target && plan.replayed && c.scene!==plan.activeScene)continue;
                if (!c.camera) c.scene.traverse(o => { if (!c.camera && o.isCamera) c.camera = o; });
                if (!c.camera) continue;
                let n = 0, vertices = 0, images = 0, attributeVersion=0, visibleGeometry = false, shaderOnly = true;
                let identity=0,waiting=0;
                c.scene.traverse(o => {
                    if (!o.geometry?.attributes?.position?.count) return;
                    n++; vertices += o.geometry.attributes.position.count;
                    attributeVersion+=(o.geometry.attributes.position.version||0)+(o.geometry.attributes.color?.version||0);
                    if (o.material?.map?.image?.width) images++;
                    const materials = Array.isArray(o.material) ? o.material : [o.material];
                    identity=(Math.imul(identity,31)+(o.geometry.id||0))|0;
                    for(const m of materials)identity=(Math.imul(identity,31)+(m?.id||0)+(m?.map?.id||0)+(m?.normalMap?.id||0))|0;
                    for(const m of materials)if(m)for(const t of [m.map,m.normalMap,m.roughnessMap,m.emissiveMap,m.alphaMap]){
                        if(!t?.isTexture||t.isRenderTargetTexture||t.isVideoTexture||t.isCubeTexture)continue;
                        if(!t.image||t.image.complete===false)waiting++;
                        else identity=(Math.imul(identity,31)+(t.image.width||0))|0;
                    }
                    if (materials.some(m=>!m?.isShaderMaterial)) shaderOnly=false;
                    if (!visibleGeometry && materials.some(m=>m && m.visible!==false && !m.isShadowMaterial && m.colorWrite!==false)) {
                        let p=o; while(p && p.visible!==false)p=p.parent;
                        if(!p)visibleGeometry=true;
                    }
                });
                const cam=c.camera;
                const screenPass=shaderOnly && n<=2 && vertices<=8 && cam.isOrthographicCamera &&
                    cam.left===-1 && cam.right===1 && cam.top===1 && cam.bottom===-1 && cam.position.lengthSq()<.001;
                const score = n * 10 + Math.log2(1+vertices) + (c.raw ? 2 : 0) +
                    (!screenPass && (cam.isPerspectiveCamera||cam.isOrthographicCamera) && visibleGeometry && c.lastScreen!=null && performance.now()-c.lastScreen<1200?100000:0) +
                    (visibleGeometry&&!screenPass?1000000:0) - (screenPass?1000000:0);
                if (n && score > largest) {
                    largest = score; best = c; hasContent=visibleGeometry && !screenPass;
                    shape = c.scene.uuid + '/' + n + '/' + vertices + '/' + images + '/' + Number(hasContent);
                    version=attributeVersion;
                    awaitingMaps=waiting;
                    if(signatures.get(c)!==identity){signatures.set(c,identity);verticesChanged=performance.now();}
                }
            }
            if (shape !== previousShape) { previousShape = shape; changed = performance.now(); }
            if(version!==previousVersion) {previousVersion=version;verticesChanged=performance.now();}
            const now = performance.now();
            if(!best && !gpuCanvases.size && plan.pages?.length>1 && document.readyState==='complete' && now-started>4000 &&
                document.querySelector('a[href],button,[role=button],[onclick]')){
                const {localNavigation}=await import('/__three_unity__/capture/native-scene-navigation.mjs');
                if(localNavigation(plan.pages)){
                    clearInterval(scan);
                    const lib=await import('/__three_unity__/three/build/three.module.js'),scene=new lib.Scene();
                    scene.name=document.title||'Navigation';
                    // The page's HTML/CSS paints on the browser's default white background.
                    // All CSS panels and images are captured separately by the native UI.
                    scene.background=new lib.Color(0xffffff);
                    await window.__THREE_UNITY_CAPTURE__({THREE:lib,scene,camera:new lib.PerspectiveCamera(),navigationPage:true});
                    return;
                }
            }
            const assets = performance.getEntriesByType('resource').filter(x=>!x.name.includes(endpoint));
            const lastResource = assets.reduce((t,r)=>Math.max(t,r.responseEnd),0);
            if(now-started<42000&&window.__threeUnityLoading())return;
            if(awaitingMaps&&now-started<15000)return;
            // Some full-screen applications already render complex geometry
            // under their start overlay. Only follow declared entry gestures.
            if((best?.camera||gpuCanvases.size)&&!plan.steps?.length&&
               !activatedControl&&document.readyState==='complete'&&now-started>3200&&now-lastResource>400){
                if(exploring||now-entryTime<2100)return;
                if(now-entryCheck>850||now-changed>2800){
                    entryCheck=now;exploring=true;
                    try{
                        const {nextGesture,triggerGesture,pendingEntry}=await import('/__three_unity__/capture/native-entry-flow.mjs');
                        const choice=window.__threeUnityKeyboard?nextGesture(activationSteps):null;
                        if(!choice&&!activationSteps.length&&pendingEntry()){
                            if(!waitingForEntry){
                                waitingForEntry=now;
                                note('正在等待可见的启动提示和程序初始化完成').catch(()=>{});
                            }
                            if(now-waitingForEntry<72000&&now-started<112000)return;
                        }else waitingForEntry=0;
                        if(choice){
                            activationSteps.push(choice.record);entryTime=changed=now;
                            note('正在验证入口操作 '+activationSteps.length+' / '+choice.record.code).catch(()=>{});
                            triggerGesture(choice);
                            return;
                        }
                    }finally{exploring=false;}
                }
            }
            if(waitingForEntry&&now-waitingForEntry<72000&&now-started<112000)return;
            if(activationSteps.length&&(now-entryTime<4900||now-started<7000))return;
            // A self-contained HTML interface can be an entry point in its own
            // right. Keep the same editable UI pipeline as multipage menus.
            // Do not turn a missing or still-loading 3D app into a false success.
            if(!best&&!gpuCanvases.size&&!window.THREE&&!document.querySelector('canvas,model-viewer')
                &&document.readyState==='complete'&&now-started>4500&&now-lastResource>1000
                &&!workerJobs.size&&!window.__threeUnityLoading()
                &&(document.body.innerText.trim()||document.querySelector('img[src],svg,button,input'))
                &&!Array.from(document.scripts).some(s=>s.type!=='importmap'&&/\b(?:THREE|WebGLRenderer|WebGPURenderer|GLTFLoader)\b|\bthree(?:[./'"]|$)/i.test(s.src||s.textContent))
                &&!assets.some(r=>/\bthree[.\/-]|\.(?:glb|gltf|fbx|obj|hdr|ktx2?)(?:$|\?)/i.test(r.name))){
                clearInterval(scan);
                const lib=await import('/__three_unity__/three/build/three.module.js'),scene=new lib.Scene();
                scene.name=document.title||'HTML';
                scene.background=new lib.Color(0xffffff);
                await window.__THREE_UNITY_CAPTURE__({THREE:lib,scene,camera:new lib.PerspectiveCamera(),navigationPage:true,htmlInterface:true});
                return;
            }
            const pendingWorker = Array.from(workerJobs.values()).some(t=>now-t<40000);
            if (pendingWorker && now-started<(hasContent?40000:85000)) return;
            if (!hasContent && activated.size < 3 && document.readyState === 'complete' &&
                now - started > 3500 && (!lastActivation || now - lastActivation > 10000) && now - lastResource > 800) {
                const control = nextSceneControl();
                if (control) {
                    await rememberInitial(control,best);
                    activated.add(control); activatedControl=control; lastActivation = changed = now;
                    activatedLabel = (control.getAttribute('aria-label') || control.innerText || control.value || '示例').trim().slice(0,80);
                    note('首屏尚无模型，正在生成原作示例 '+activatedLabel).catch(()=>{});
                    control.click();
                    return;
                }
                const drawingCanvas=nextDrawingCanvas();
                if (drawingCanvas) {
                    await rememberInitial(drawingCanvas,best);
                    drawExample(drawingCanvas);activatedControl=drawingCanvas;
                    activatedLabel = '绘图示例'; lastActivation = changed = now;
                    note('首屏等待绘制，正在从绘图区生成示例几何').catch(()=>{});
                    return;
                }
            }
            if (lastActivation && !hasContent && now-lastActivation < 10000) return;
            if (best && !hasContent && now - changed > 16000 && now - lastResource > 8000) {
                clearInterval(scan);
                await fail('场景目前只有背景或接影板，未发现生成后的可见模型。'+(activatedLabel?'已尝试打开示例 '+activatedLabel+'。':''));
                return;
            }
            if (best && hasContent && document.readyState === 'complete' && now - changed > 3000 &&
                (now-verticesChanged>550 || now-changed>8500) && now - lastResource > 1000 && now - started > 4500) {
                clearInterval(scan);
                const sourceRevision = best.raw?.THREE?.REVISION || revision || window.THREE?.REVISION;
                let lib = best.raw?.THREE || window.THREE;
                if(!lib){
                    // Reuse the already loaded module. WebGL internals and texture
                    // layouts can change even when the public scene API is stable.
                    const seen=performance.getEntriesByType('resource').map(e=>e.name);
                    const candidates=new Set();
                    for(const script of document.querySelectorAll('script[type="importmap"]'))try{
                        const path=JSON.parse(script.textContent).imports?.three;
                        if(path)candidates.add(new URL(path,document.baseURI).href);
                    }catch{}
                    for(const url of seen)if(/\/three(?:\.module)?(?:\.min)?\.m?js(?:\?|$)/.test(url))candidates.add(url);
                    for(const url of candidates)try{
                        if(!seen.includes(url)||new URL(url).origin!==location.origin)continue;
                        const actual=await import(url);
                        if(actual.WebGLRenderer&&actual.Scene&&best.scene instanceof actual.Scene){lib=actual;break;}
                    }catch{}
                    if(!lib)lib=await import('/__three_unity__/three/build/three.module.js');
                }
                await window.__THREE_UNITY_CAPTURE__({THREE:lib, scene:best.scene, camera:best.raw?.camera || best.camera,
                    raw:best.raw, renderer:best.renderer, singleSample:best.singleSample===true, compiledUniforms, customMaterials, activatedLabel, activatedControl, activationSteps,
                    initialUI,initialSceneVisibility,initialProbeControl,revision:sourceRevision});
            } else if (now - started > 125000) {
                clearInterval(scan); await fail('等待源码完成构建时未获取稳定的 Three.js 场景和相机。');
            }
        } catch (e) { clearInterval(scan); await fail(e); }
    }, 500);
    // No synthetic clock on the real page. Keep only handles for delayed
    // application work, never invoke callbacks out of order on this page.
    const delayed=new Set();
    const scheduleOnce=window.setTimeout.bind(window),scheduleAgain=window.setInterval.bind(window);
    const clear=window.clearTimeout.bind(window);
    window.setTimeout=function(fn,ms,...args){
        if(typeof fn!=='function'||!(ms>=500&&ms<=228000)||delayed.size>=4096)return scheduleOnce(fn,ms,...args);
        const id=scheduleOnce(function(...values){delayed.delete(id);return fn.apply(this,values);},ms,...args);
        delayed.add(id);return id;
    };
    window.setInterval=function(fn,ms,...args){
        const id=scheduleAgain(fn,ms,...args);
        if(typeof fn==='function'&&ms>=500&&ms<=228000&&delayed.size<4096)delayed.add(id);
        return id;
    };
    window.clearTimeout=window.clearInterval=function(id){delayed.delete(Number(id));clear(id);};
    window.__threeUnityPendingAnimationTimer=()=>delayed.size>0;
})();
