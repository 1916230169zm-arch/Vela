// Copy into Assets/Editor of a freshly converted test project only.
// Run with -batchmode -projectPath <project> -executeMethod PlaybackCheck.Run -logFile <log>
// Omit -quit. This probe exits after Play mode. No scene edits are saved.
using System;
using System.Linq;
using System.IO;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.SceneManagement;
using UnityEngine.UIElements;

[InitializeOnLoad]
public static class PlaybackCheck {
    const string session="VelaTests.Play";
    static int frames;
    static string Root => Path.GetDirectoryName(Application.dataPath);
    static void Write(string line) {
        File.AppendAllText(Path.Combine(Root,"play-test.txt"),line+"\n");
        Debug.Log("TEST "+line);
    }
    static PlaybackCheck(){
        EditorApplication.playModeStateChanged+=state=>{
            if(!SessionState.GetBool(session,false))return;
            if(state==PlayModeStateChange.EnteredPlayMode)EditorApplication.update+=Tick;
            if(state==PlayModeStateChange.EnteredEditMode){
                SessionState.EraseBool(session);
                EditorApplication.Exit(SessionState.GetInt(session+".code",1));
            }
        };
    }
    static string ScenePath()=>Directory.GetFiles("Assets/ThreeImports","*.unity",SearchOption.AllDirectories)
        .Select(p=>p.Replace('\\','/')).Single(p=>p.Contains("/Generated/"));
    public static void Run(){
        File.WriteAllText(Path.Combine(Root,"play-test.txt"),"");
        var scene=EditorSceneManager.OpenScene(ScenePath());
        Write("Open "+scene.path+" / default "+PlayerSettings.defaultScreenWidth+" x "+PlayerSettings.defaultScreenHeight);
        var all=scene.GetRootGameObjects().SelectMany(o=>o.GetComponentsInChildren<Transform>(true)).ToArray();
        int missing=all.Sum(t=>GameObjectUtility.GetMonoBehavioursWithMissingScriptCount(t.gameObject));
        var shaders=all.SelectMany(t=>t.GetComponents<Renderer>()).SelectMany(r=>r.sharedMaterials).Select(m=>m.shader).Distinct();
        int errors=shaders.Count(s=>!s||ShaderUtil.ShaderHasError(s));
        var mesh=all.First(t=>t.GetComponent<MeshFilter>());
        var q=mesh.localRotation;mesh.localRotation*=Quaternion.Euler(0,30,0);
        bool editable=Quaternion.Angle(mesh.localRotation,q)>29;mesh.localRotation=q;
        Write($"Objects {all.Length}, missing scripts {missing}, faulty shaders {errors}, transform editable {editable}");
        if(missing!=0||errors!=0||!editable)throw new Exception("Invalid scene");
        SessionState.SetBool(session,true);
        SessionState.SetInt(session+".code",1);
        EditorApplication.EnterPlaymode();
    }
    static void Tick(){
        if(!Application.isPlaying||++frames<48)return;
        EditorApplication.update-=Tick;
        try{
            Check();
            SessionState.SetInt(session+".code",0);
        }catch(Exception ex){Write("ERROR "+ex);}
        EditorApplication.ExitPlaymode();
    }
    static void Check(){
        Write("Play mode "+Application.isPlaying+" / "+SystemInfo.graphicsDeviceName);
        var roots=SceneManager.GetActiveScene().GetRootGameObjects();
        var scripts=roots.SelectMany(o=>o.GetComponentsInChildren<MonoBehaviour>(true)).ToArray();
        var sceneCamera=roots.SelectMany(o=>o.GetComponentsInChildren<Camera>()).First(c=>c.enabled);
        var motion=scripts.FirstOrDefault(m=>m.GetType().Name=="NativeObservedMotion");
        if(motion==null){
            if(!GameObject.Find("Sphere 0"))throw new Exception("Missing motion component");
            var surfaces=roots.SelectMany(o=>o.GetComponentsInChildren<Renderer>()).Select(o=>o.sharedMaterial).Distinct().ToArray();
            int probes=surfaces.Count(m=>m.HasProperty("_HasEnvironmentProbe")&&m.GetFloat("_HasEnvironmentProbe")>0&&m.GetTexture("_EnvironmentProbe"));
            Write($"Materials with native probes {probes}/{surfaces.Length}");
            Capture(sceneCamera);
            if(probes==0)throw new Exception("No environment probes");
            return;
        }
        var restart=(Action)Delegate.CreateDelegate(typeof(Action),motion,"RestartPlayback");
        var advance=(Action<float>)Delegate.CreateDelegate(typeof(Action<float>),motion,"Advance");
        var first=GameObject.Find("Pendant 0");
        bool studio=first==null;
        if(studio){
            var ui=scripts.First(m=>m.GetType().Name=="NativeInteractionUI");
            var root=ui.GetComponent<UIDocument>().rootVisualElement;
            var scroll=root.Q<ScrollView>();var button=root.Q<Button>();
            var halo=GameObject.Find("Halo");
            var hit=(Func<Vector2,bool>)Delegate.CreateDelegate(typeof(Func<Vector2,bool>),ui,"OverControl");
            var bounds=root.panel.visualTree.worldBound;
            var p=scroll.worldBound.center;
            var over=hit(new Vector2(p.x*Screen.width/bounds.width,(1-p.y/bounds.height)*Screen.height));
            var canvas=hit(new Vector2(.67f*Screen.width,.48f*Screen.height));
            scroll.scrollOffset=new Vector2(0,25);
            Write($"Scroll hit {over}, canvas hit {canvas}, offset {scroll.scrollOffset.y:F2}, button {button.text}");
            bool start=halo.activeSelf;
            void Submit(){using(var e=NavigationSubmitEvent.GetPooled()){e.target=button;button.SendEvent(e);}}
            Submit();bool toggled=halo.activeSelf!=start;Submit();
            Write($"UI toggled {toggled}, restored {halo.activeSelf==start}");
            var enamel=GameObject.Find("Enamel");
            var mf=enamel.GetComponent<MeshFilter>().sharedMesh;
            Write($"UV1 {mf.uv2.Length}/{mf.vertexCount}");
        }
        restart();
        float last=0;
        foreach(int t in new[]{1,8,10,13,15,20,27,36,65,114,159}){
            advance(t-last);last=t;
            if(studio)Write($"t={t} rotorZ={GameObject.Find("Rotor").transform.localEulerAngles.z:F3} enamelY={GameObject.Find("Enamel").transform.localPosition.y:F4} liftY={GameObject.Find("Lift").transform.localPosition.y:F4} satelliteX={GameObject.Find("Satellite").transform.localPosition.x:F4}");
            else Write($"t={t} firstY={first.transform.localPosition.y:F4} firstAngleY={first.transform.localEulerAngles.y:F3} lastY={GameObject.Find("Pendant 6").transform.localPosition.y:F4}");
            if(t==20){
                // The probe jumps in time during a single rendered frame. Invalidate
                // per-frame shadow caches before capturing the newly sampled pose.
                foreach(var map in scripts.Where(m=>m.GetType().Name=="NativeShadowMap"))
                    map.GetType().GetMethod("RequestRefresh")?.Invoke(map,null);
                Capture(sceneCamera);
            }
        }
        restart();
        float maxPosition=0,maxAngle=0;
        var pendants=studio?null:Enumerable.Range(0,7).Select(i=>GameObject.Find("Pendant "+i).transform).ToArray();
        var rotor=studio?GameObject.Find("Rotor").transform:null;
        var lift=studio?GameObject.Find("Lift").transform:null;
        var sat=studio?GameObject.Find("Satellite").transform:null;
        var orb=studio?GameObject.Find("Enamel").transform:null;
        for(int i=1;i<=9600;i++){
            float t=i/60f;advance(1f/60);
            if(studio){
                maxPosition=Mathf.Max(maxPosition,Mathf.Abs(lift.localPosition.y-(.35f+1.05f*Mathf.Min(1,t/12))),
                    Mathf.Abs(sat.localPosition.x-(2.6f+.83f*Mathf.Sin(Mathf.Max(0,t-18)*Mathf.PI/4))),
                    Mathf.Abs(orb.localPosition.y-(1.5f+.21f*Mathf.Sin(t*Mathf.PI/2))));
                maxAngle=Mathf.Max(maxAngle,Mathf.Abs(Mathf.DeltaAngle(-60*t,rotor.localEulerAngles.z)));
            }else for(int k=0;k<7;k++){
                float u=Mathf.Max(0,t-9-.25f*k);
                maxPosition=Mathf.Max(maxPosition,Mathf.Abs(pendants[k].localPosition.y-(.62f+.5f*Mathf.Sin(u*Mathf.PI/2))));
                maxAngle=Mathf.Max(maxAngle,Mathf.Abs(Mathf.DeltaAngle(-60*u,pendants[k].localEulerAngles.y)));
            }
        }
        Write($"160 s / 9600 steps: max position error {maxPosition:F6}, max angle error {maxAngle:F5} deg");
        var watch=new System.Diagnostics.Stopwatch();
        var timings=new double[9];
        for(int j=0;j<9;j++){
            restart();watch.Restart();
            for(int i=0;i<12000;i++)advance(1f/60);
            watch.Stop();timings[j]=watch.Elapsed.TotalMilliseconds*1000/12000;
        }
        Array.Sort(timings);Write($"Motion.Advance median {timings[4]:F3} us/call (9 runs x 12000 calls)");
        Write("Play mode probe finished");
    }
    static void Capture(Camera camera){
        var rt=RenderTexture.GetTemporary(1920,1080,24);
        var active=RenderTexture.active;var target=camera.targetTexture;var aspect=camera.aspect;
        var pixels=new Texture2D(1920,1080,TextureFormat.RGB24,false);
        try{
            camera.targetTexture=rt;camera.aspect=rt.width/(float)rt.height;camera.Render();RenderTexture.active=rt;
            pixels.ReadPixels(new Rect(0,0,1920,1080),0,0);pixels.Apply();
            File.WriteAllBytes(Path.Combine(Root,"camera-20.png"),pixels.EncodeToPNG());
        }finally{camera.aspect=aspect;camera.targetTexture=target;RenderTexture.active=active;RenderTexture.ReleaseTemporary(rt);UnityEngine.Object.DestroyImmediate(pixels);}
    }
    public static void Build(){
        var path=Path.Combine(Root,"Player","Meridian.exe");
        var report=BuildPipeline.BuildPlayer(new[]{ScenePath()},path,BuildTarget.StandaloneWindows64,BuildOptions.None);
        Write($"Windows x64 {report.summary.result} errors {report.summary.totalErrors} warnings {report.summary.totalWarnings} bytes {report.summary.totalSize}");
        if(report.summary.result!=UnityEditor.Build.Reporting.BuildResult.Succeeded)throw new Exception("Build failed");
    }
}
