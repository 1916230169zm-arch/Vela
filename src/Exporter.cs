using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Text.RegularExpressions;
using System.Linq;
using System.Reflection;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace ThreeToUnity
{
    internal sealed class ConversionResult
    {
        public string Folder;
        public int Nodes;
        public int Issues;
        public string Menu;
        public string ReportPath;
        public string ScenePath;
        public string[] ScenePaths;
        public string OutputDescription;
    }
    internal sealed class SourceCaptureFailure : Exception
    {
        public SourceCaptureFailure(string message,Exception cause):base(message,cause){}
    }
    internal sealed class NoStaticGeometry : InvalidOperationException
    {
        public NoStaticGeometry(string message):base(message){}
    }

    internal static partial class Exporter
    {
        private static readonly Encoding Utf8 = new UTF8Encoding(false);


        public static ConversionResult Convert(string source, string output, Action<string> onProgress,OutputSize size=null,string language=null)
        {
            language=language==null?ReportLocale.ReadLanguage(ReportLocale.SettingsPath):ReportLocale.Normalize(language);
            if(size==null)size=new OutputSize(1920,1080);
            source = Path.GetFullPath(source);
            string project = UnityAutomation.EnsureProject(output, onProgress);
            using (OwnedFolder work = new OwnedFolder(project))
            {
                string entry = source;
                bool fromArchive = File.Exists(source) && Path.GetExtension(source).Equals(".zip", StringComparison.OrdinalIgnoreCase);
                if (fromArchive)
                {
                    onProgress("正在解压 " + Path.GetFileName(source) + "…");
                    entry = ArchiveSource.Extract(source, Path.Combine(work.PathName, "source"));
                }
                string root=null, page=null, title=null, reason=null;
                try{WebProjectPackage.TryPrepare(entry, work.PathName, onProgress, out root, out page, out title, fromArchive);}
                catch(Exception ex){if(!SourceError(ex))throw;reason=ex.Message;page=null;}
                if(page!=null){
                    try{return Capture(source,root,page,work.PathName,title,project,onProgress,size,language);}
                    catch(SourceCaptureFailure ex){reason=ex.Message;}
                }
                if(reason!=null)onProgress("原入口未生成可用的三维内容，正在检查包内模型和可静态还原的源码。"+Environment.NewLine+reason);
                string recovery=Path.Combine(work.PathName,"model-recovery");
                if(NativeModelPackage.Prepare(entry,recovery,out root,out page)){
                    // Source snippets can describe a complete procedural scene without a renderer.
                    // Preserve those authored placements when a static mesh is actually present.
                    if(reason==null){
                        try{return ConvertStatic(source,entry,project,onProgress,null,size,language,true);}
                        catch(NoStaticGeometry){ }
                    }
                    string note="按包内模型重建。模型内部层级和材质会保留，不同模型的摆放和取景由转换器生成，原应用交互需要核对。";
                    if(reason!=null)note+=" 原入口提示："+reason;
                    try{
                        onProgress("正在读取包内的模型、贴图与材质，生成 Unity 原生模型场景。");
                        return Capture(source,root,page,recovery,SourceName(source),project,onProgress,size,language,note);
                    }catch(SourceCaptureFailure ex){reason=note+" 模型解码："+ex.Message;}
                }
                return ConvertStatic(source, entry, project, onProgress,reason,size,language);
            }
        }

        private static string SourceName(string source){return Directory.Exists(source)?new DirectoryInfo(source).Name:Path.GetFileNameWithoutExtension(source);}
        private static bool SourceError(Exception e){
            return e is IOException || e is InvalidDataException || e is InvalidOperationException || e is TimeoutException ||
                e is System.Net.WebException || e is System.ComponentModel.Win32Exception || e is NotSupportedException;
        }
        private static ConversionResult Capture(string original, string root, string html, string work, string projectTitle, string project, Action<string> log,OutputSize size,string language,string recoveryNote=null)
        {
            var t=new ReportLocale(language);
            string reportName=ReportLocale.ReportFile(language);
            string package = Path.Combine(work, "package");
            string capture = Path.Combine(package, "Capture");
            var warnings = new List<string>();
            if(recoveryNote!=null)warnings.Add(recoveryNote);
            var json = new JavaScriptSerializer { MaxJsonLength = 64 * 1024 * 1024, RecursionLimit = 128 };
            var entries=CaptureEntries(root,html,package,work,String.IsNullOrWhiteSpace(projectTitle)?SourceName(original):projectTitle,
                msg=>{if(recoveryNote!=null && msg.StartsWith("模型提示",StringComparison.Ordinal))lock(warnings)warnings.Add(msg);log(msg);},warnings,json,recoveryNote!=null,size);
            log("正在转换资源");
            var first=entries[0];string title=first.title;
            var stats=first.stats;
            bool hasControls=entries.Any(e=>Rows(e.ui,"elements").Length>0 || Rows(e.ui,"audio").Length>0);
            int audioCount=CopySourceAudio(root,capture,warnings);
            if(entries.Any(e=>Rows(e.ui,"faces").Length>0)){
                int licenses=0;
                foreach(string file in WebProjectPackage.Files(root)){
                    if(licenses>=64)break;
                    if(!Regex.IsMatch(Path.GetFileName(file),@"^(?:[\w.-]+[-_])?(?:OFL|FONT-LICENSE|LICENSE-FONT)(?:\.txt|\.md)?$",RegexOptions.IgnoreCase)||new FileInfo(file).Length>262144)continue;
                    var directory=Path.Combine(package,"FontNotices");
                    Directory.CreateDirectory(directory);
                    File.Copy(file,Path.Combine(directory,(++licenses)+"-"+Path.GetFileNameWithoutExtension(file)+".txt"));
                }
                log("已按 CSS 字族与字重导入 "+entries.Sum(e=>Rows(e.ui,"faces").Length)+" 个本地字体声明。");
            }
            int nodes=entries.Sum(e=>Count(e.stats,"nodes"));
            log(String.Format("已采集 {0} 个场景、{1:N0} 个场景节点、{2:N0} 个网格和 {3:N0} 张贴图。",
                entries.Count,nodes,entries.Sum(e=>Count(e.stats,"geometries")),entries.Sum(e=>Count(e.stats,"textures"))));
            string id = "World_" + Guid.NewGuid().ToString("N").Substring(0, 10);
            int convertedPrograms=0;
            foreach(var entry in entries)
                convertedPrograms+=EmitInstanceShaders(Path.Combine(package,entry.folder+"Capture"),
                    project,id+"/"+entry.folder,json,warnings);
            if(convertedPrograms>0)log("已转换 "+convertedPrograms+" 个 Unity 原生着色器。");
            foreach (string name in typeof(Exporter).Assembly.GetManifestResourceNames())
            {
                const string prefix = "capture-unity/";
                if (!name.StartsWith(prefix, StringComparison.Ordinal)) continue;
                bool template = name.EndsWith(".txt", StringComparison.Ordinal);
                string rel = name.Substring(prefix.Length);
                if(!hasControls && rel.StartsWith("UI/",StringComparison.Ordinal))continue;
                if (template) rel = rel.Substring(0, rel.Length - 4);
                string file = Path.Combine(package, rel.Replace('/', '\\'));
                Directory.CreateDirectory(Path.GetDirectoryName(file));
                if (template) WriteTemplate(name, file, id, language);
                else using (var source = Resource(name)) using (var dest = File.Create(file)) source.CopyTo(dest);
            }
            File.WriteAllText(Path.Combine(capture, "scene-title.txt"), title, Utf8);
            string license = Path.Combine(root, "LICENSE");
            if (File.Exists(license) && new FileInfo(license).Length < 1024 * 1024) File.Copy(license, Path.Combine(package, "Source-LICENSE.txt"));
            var report = new StringBuilder();
            report.AppendLine(title+" · Three.js → Unity · "+t.T("names"));
            report.AppendLine(t.T("source")+"  "+original);
            report.AppendLine(t.T("viewport")+"  "+Count(stats,"viewportWidth")+" × "+Count(stats,"viewportHeight")+" CSS px");
            report.AppendLine(t.T("resolution")+"  "+size+"    "+t.T("dimensions"));
            if(convertedPrograms>0)report.AppendLine(t.T("shaders")+"  "+convertedPrograms+"    "+t.T("edit"));
            if(entries.Any(e=>File.Exists(Path.Combine(package,e.folder+"Capture/native-workers.json"))))report.AppendLine(t.T("worker"));
            report.AppendLine(t.T("native"));
            if(audioCount>0)report.AppendLine(t.T("audio")+"  "+audioCount+"    Capture/AudioAssets");
            foreach(var entry in entries){
                if(entries.Count>1)report.AppendLine(t.T("scene")+" "+entry.route+" "+entry.label+" → Generated/"+entry.output+".unity");
                if(entry.stats.ContainsKey("warningMessages"))
                    warnings.AddRange((entry.stats["warningMessages"] as object[]??new object[0]).Select(x=>System.Convert.ToString(x)));
                // Only links whose destination was actually exported are native
                // actions. A button that selects the current world is a no-op.
                var destinations=entries.Where(e=>e.route==entry.route)
                    .SelectMany(e=>e.links.Select(l=>new{from=e,input=Field(l,"input"),to=entries.FirstOrDefault(target=>target.route==entry.route&&target.key==Field(l,"target"))}))
                    .Where(l=>l.to!=null&&!String.IsNullOrWhiteSpace(l.input)).ToArray();
                var sceneInputs=destinations.Where(l=>l.from==entry || l.to==entry).Select(l=>l.input).Distinct().ToArray();
                foreach(var link in destinations.Where(l=>l.from==entry))report.AppendLine(t.T("switch")+" "+link.input+" → "+link.to.output+".unity");
                DescribeBehaviours(Path.Combine(package,entry.folder+"Capture"),work,json,entry.stats,entry.ui,report,warnings,sceneInputs,language);
            }
            var distinct=warnings.Where(s=>!String.IsNullOrWhiteSpace(s)).Distinct().ToArray();
            int issues=Math.Max(distinct.Length,entries.Max(e=>Count(e.stats,"warnings")));
            if(issues>0)report.AppendLine(t.T("review"));
            foreach(string warning in distinct)report.AppendLine("• "+t.Warning(warning));
            report.AppendLine(t.T("stats"));
            report.AppendLine(String.Format(t.UI("{0} 个场景 · {1} 个节点 · {2} 个网格 · {3} 张贴图"),
                entries.Count,nodes,entries.Sum(e=>Count(e.stats,"geometries")),entries.Sum(e=>Count(e.stats,"textures"))));
            foreach(var entry in entries){
                var fields=entry.stats;
                report.AppendLine();
                report.AppendLine(t.T("scene")+"    Generated/"+entry.output+".unity");
                foreach(string key in new[]{"nodes","geometries","materials","textures","instances","triangles","shadowLights","shadowResponseMeshes","litShaderPatches","observedChannels","rateChannels","periodicChannels","finiteChannels","sampledLoops","motionKeys","uv1Geometries","uvSlots"})
                    if(fields.ContainsKey(key))report.AppendLine(t.T(key=="geometries"?"meshes":key)+"  "+Count(fields,key));
                report.AppendLine(t.T("raw")+"    "+entry.folder+"Capture/stats.json");
            }
            File.WriteAllText(Path.Combine(package, reportName), report.ToString(), new UTF8Encoding(true));
            File.WriteAllText(Path.Combine(package, "import-source.txt"), original, Utf8);
            UnityAutomation.Prepare(package, id, "CaptureSceneBuilder",size.Width,size.Height,language);
            if(entries.Any(e=>File.Exists(Path.Combine(package,e.folder+"Capture/native-workers.json"))))NativeWorkerPackage.InstallRuntime(project);
            string parent = Path.Combine(project, "Assets", "ThreeImports");
            Directory.CreateDirectory(parent);
            string final = Path.Combine(parent, id);
            UnityAutomation.Publish(project,package,final,log);
            log("采集资源已写入 " + final);
            string scene = UnityAutomation.Generate(project, final, log);
            log("正在核验场景");
            var scenePaths=entries.Select(e=>Path.Combine(final,"Generated",e.output+".unity")).ToArray();
            if(scenePaths.Any(p=>!File.Exists(p)))throw new IOException("Unity 没有生成场景目录中的全部文件。");
            return new ConversionResult {Folder=final, ScenePath=scene,ScenePaths=scenePaths, Nodes=nodes, Issues=issues, ReportPath=Path.Combine(final, reportName),
                OutputDescription=recoveryNote!=null?"已按包内模型生成原生场景":issues>0?"已生成原生场景，请查看转换差异":"已生成原生场景"};
        }

        private static bool CompletePcm(string file)
        {
            if(!File.Exists(file))return false;
            using(var input=File.OpenRead(file)){
                byte[] header=new byte[44];
                return input.Read(header,0,44)==44 && input.Length>44 &&
                    Encoding.ASCII.GetString(header,0,4)=="RIFF" && Encoding.ASCII.GetString(header,8,8)=="WAVEfmt " &&
                    BitConverter.ToUInt32(header,4)==input.Length-8 && BitConverter.ToUInt32(header,40)==input.Length-44;
            }
        }
        private static int CopySourceAudio(string root,string capture,List<string> warnings)
        {
            var extensions=new HashSet<string>(new[]{".wav",".ogg",".mp3",".aif",".aiff"},StringComparer.OrdinalIgnoreCase);
            string output=Path.Combine(capture,"AudioAssets");
            var visited=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            int count=0,opaque=0;
            foreach(string file in WebProjectPackage.Files(root).Where(f=>extensions.Contains(Path.GetExtension(f)))){
                string rel=WebProjectPackage.Relative(root,file);
                if(rel.StartsWith("public/",StringComparison.OrdinalIgnoreCase) && File.Exists(Path.Combine(root,rel.Substring(7))))
                    continue;
                string target=Path.Combine(output,rel);
                if(CaptureHost.IsOggOpus(file)){
                    string hash;
                    using(var input=File.OpenRead(file))
                    using(var sha=System.Security.Cryptography.SHA256.Create())
                        hash=BitConverter.ToString(sha.ComputeHash(input)).Replace("-","").ToLowerInvariant();
                    string wav=Path.Combine(output,"opus-"+hash+".wav");
                    if(CompletePcm(wav))count++;
                    else{
                        if(File.Exists(wav))File.Move(wav,wav+".bytes");
                        WebProjectPackage.Copy(file,target+".bytes");
                        opaque++;
                    }
                }else{
                    if(File.Exists(target))target=Path.Combine(output,"source-"+Guid.NewGuid().ToString("N")+Path.GetExtension(file));
                    WebProjectPackage.Copy(file,target);
                    count++;
                }
                string dir=Path.GetDirectoryName(file);
                if(visited.Add(dir))foreach(string item in Directory.EnumerateFiles(dir)){
                    if(System.Text.RegularExpressions.Regex.IsMatch(Path.GetFileName(item),@"^(?:licen[cs]e|copying)(?:\.txt|\.md)?$",System.Text.RegularExpressions.RegexOptions.IgnoreCase)
                        && !WebProjectPackage.HasLink(root,item))WebProjectPackage.Copy(item,Path.Combine(output,WebProjectPackage.Relative(root,item)));
                }
            }
            if(opaque>0)warnings.Add(opaque+" 个 Ogg Opus 音频超出解码预算或未能解码，原始数据已保存为 .ogg.bytes，未作为 Unity AudioClip 导入。");
            return count;
        }

        private static void DescribeBehaviours(string capture,string work,JavaScriptSerializer json,Dictionary<string,object> stats,Dictionary<string,object> manifest,StringBuilder report,List<string> warnings,string[] sceneInputs,string language)
        {
            var bt=new BehaviourTranslations(language);
            var actions=ReadManifest(capture,"object-actions.json",json);
            var rules=Rows(actions,"actions");
            var inputs=new HashSet<string>(rules.Where(x=>{
                string trigger=Field(x,"trigger");
                return trigger=="click" || trigger=="input" || trigger=="change";
            }).Select(x=>Field(x,"input")).Where(x=>x.Length>0),StringComparer.Ordinal);
            var controls=Rows(manifest,"elements");
            object ids;
            var choices=stats!=null && stats.TryGetValue("variantInputs",out ids) && ids is object[]
                ? ((object[])ids).OfType<string>().Distinct().ToArray() : new string[0];
            inputs.UnionWith(choices);
            inputs.UnionWith(sceneInputs);
            var states=Rows(ReadManifest(capture,"native-control-effects.json",json),"states");
            var effectInputs=states.Select(s=>Field(s,"control")).Distinct().ToArray();
            inputs.UnionWith(effectInputs);
            var restart=ReadManifest(capture,"native-restart.json",json);
            if(Field(restart,"start").Length>0){
                inputs.Add(Field(restart,"start"));
                if(!String.IsNullOrEmpty(Field(restart,"expand")))inputs.Add(Field(restart,"expand"));
                object actor,gridData,updates;
                if(restart.TryGetValue("rules",out updates)&&updates is Dictionary<string,object>){
                    var logic=(Dictionary<string,object>)updates;
                    var listeners=Rows(logic,"events");
                    if(listeners.Length>0){
                        var listenerIds=listeners.Select(e=>Field(e,"id")).Where(k=>!String.IsNullOrEmpty(k)).Distinct().ToArray();
                        inputs.UnionWith(listenerIds);
                        report.AppendLine(bt.Get("Events",listenerIds.Length,listeners.Length));
                    }
                    if(Field(logic,"again").Length>0)inputs.Add(Field(logic,"again"));
                    object panelValue;
                    if(logic.TryGetValue("ui",out panelValue)&&panelValue is Dictionary<string,object>){
                        var panel=(Dictionary<string,object>)panelValue;
                        var buttons=new[]{Field(panel,"pause"),Field(panel,"reset")}.Where(k=>!String.IsNullOrEmpty(k)).Distinct().ToArray();
                        inputs.UnionWith(buttons);
                        if(buttons.Length>0)report.AppendLine(bt.Get("Panel",bt.Join(buttons)));
                    }
                    report.AppendLine(bt.Get("Restart",Count(stats,"ruleOps"),Rows(logic,"bindings").Length,Rows(restart,"keys").Length));
                    report.AppendLine(bt.Get("Frame"));
                }else if(restart.TryGetValue("grid",out gridData)&&gridData is Dictionary<string,object>){
                    var grid=(Dictionary<string,object>)gridData;
                    var stages=Rows(grid,"stages");
                    var commands=Rows(grid,"actions");
                    inputs.Add(Field(grid,"again"));
                    inputs.UnionWith(commands.Select(a=>Field(a,"id")));
                    report.AppendLine(bt.Get("Grid",stages.Length,commands.Length,Rows(grid,"pieces").Length,stages.Sum(s=>Rows(s,"routes").Length)));
                    report.AppendLine(bt.Get("Routes"));
                }else if(restart.TryGetValue("actor",out actor)&&actor is Dictionary<string,object>){
                    var a=(Dictionary<string,object>)actor;
                    object courseData;
                    if(a.TryGetValue("inertia",out courseData)&&courseData is Dictionary<string,object>){
                        var c=(Dictionary<string,object>)courseData;
                        inputs.Add(Field(c,"again"));
                        report.AppendLine(bt.Get("Inertia",Rows(c,"stages").Length));
                        report.AppendLine(bt.Get("Keys",Field(c,"reset"),Field(c,"brake")));
                    }else if(a.TryGetValue("course",out courseData)&&courseData is Dictionary<string,object>){
                        var c=(Dictionary<string,object>)courseData;
                        inputs.Add(Field(c,"again"));
                        report.AppendLine(bt.Get("Course",Rows(c,"stages").Length,Rows(c,"goals").Length));
                        if(c.ContainsKey("protection"))report.AppendLine(bt.Get("Protection"));
                    }else{
                        if(Rows(a,"streams").Length>0)report.AppendLine(bt.Get("Streams"));
                        if(a.ContainsKey("burst"))report.AppendLine(bt.Get("Burst"));
                    }
                    report.AppendLine(bt.Get("Actor",Rows(restart,"keys").Length,Rows(a,"joints").Length,Rows(a,"lines").Length,Rows(a,"timers").Length));
                }else report.AppendLine(bt.Get("RestartKeys",Rows(restart,"keys").Length));
                object mode,shot;
                if(restart.TryGetValue("aim",out mode)&&mode is Dictionary<string,object>){
                    var aim=(Dictionary<string,object>)mode;
                    inputs.Add(Field(aim,"control"));
                    if(aim.TryGetValue("capture",out shot)&&shot is Dictionary<string,object>){
                        inputs.Add(Field((Dictionary<string,object>)shot,"button"));
                        object flow;
                        if(restart.TryGetValue("collection",out flow)&&flow is Dictionary<string,object>){
                            var collection=(Dictionary<string,object>)flow;
                            inputs.Add(Field(collection,"again"));
                            report.AppendLine(bt.Get("Collection",Rows(collection,"stages").Length,Rows((Dictionary<string,object>)shot,"slots").Length));
                        }else report.AppendLine(bt.Get("Projection"));
                    }
                }
            }
            if(states.Any(s=>s.ContainsKey("framePreview")))report.AppendLine(bt.Get("FramePreview"));
            // Other native components subscribe independently of the translated DOM rules.
            var workerBindings=new HashSet<string>(StringComparer.Ordinal);
            foreach(var program in Rows(ReadManifest(capture,"native-workers.json",json),"programs")){
                if(Field(program,"source").Length==0 || Field(program,"adapter").Length==0 ||
                    !controls.Any(e=>Field(e,"id")==Field(program,"canvasId")))continue;
                workerBindings.UnionWith(Rows(program,"widths").Select(h=>Field(h,"id")));
                workerBindings.UnionWith(Rows(program,"steps").Select(h=>Field(h,"id")));
                workerBindings.UnionWith(Rows(program,"history").Select(h=>Field(h,"id")));
                foreach(string key in new[]{"numericIds","variantIds"}){
                    object values;
                    if(program.TryGetValue(key,out values))workerBindings.UnionWith((values as object[]??new object[0]).OfType<string>());
                }
            }
            inputs.UnionWith(workerBindings);
            inputs.UnionWith(Rows(manifest,"initialStates").Where(s=>Rows(s,"items").Length>0).Select(s=>Field(s,"control")));
            var presentation=ReadManifest(capture,"native-presentations.json",json);
            if(Rows(presentation,"items").Length>0)inputs.Add(Field(presentation,"control"));
            report.AppendLine(bt.Get("Interface"));
            if(workerBindings.Count>0)report.AppendLine(bt.Get("Workers",bt.Join(workerBindings.OrderBy(k=>k))));
            if(effectInputs.Length>0) report.AppendLine(bt.Get("Effects",bt.Join(effectInputs),states.Length));
            int parameters=states.Sum(s=>Rows(s,"uniforms").Length);
            if(parameters>0)report.AppendLine(bt.Get("Parameters",parameters));
            if(Count(stats,"shadowLights")>0)report.AppendLine(bt.Get("Shadows",Count(stats,"shadowLights"),Count(stats,"shadowSamplers")));
            if(Count(stats,"environmentSamples")>0)report.AppendLine(bt.Get("Environment"));
            if(Field(stats,"gradeMode").Length>0)report.AppendLine(bt.Get("Grade",Field(stats,"gradeMode")));
            if(Count(stats,"bloomLevels")>0)report.AppendLine(bt.Get("Bloom",Count(stats,"bloomLevels")));
            int observed=Count(stats,"observedChannels");
            if(observed>0)report.AppendLine(bt.Get("Observed",observed));
            object controller;
            if(stats!=null&&stats.TryGetValue("controllerMotion",out controller)){
                var data=controller as Dictionary<string,object>;
                object bindings;
                if(data!=null && data.TryGetValue("controls",out bindings)){
                    var names=(bindings as object[]??new object[0]).OfType<string>().Distinct();
                    var mode=data.ContainsKey("direct")||data.ContainsKey("character")?bt.Get("Direct"):bt.Get("Duration",Field(data,"seconds"));
                    report.AppendLine(bt.Motion(String.Equals(Field(data,"freeCamera"),"true",StringComparison.OrdinalIgnoreCase),data.ContainsKey("character"),mode,Field(data,"tracks"),bt.Join(names)));
                }
            }
            if(controls.Length>0)report.AppendLine(bt.Get("Elements",controls.Length));
            var orbits=Rows(ReadManifest(capture,"native-orbits.json",json),"orbits");
            foreach(var orbit in orbits) {
                var bindings=new List<string>();
                foreach(var key in new[]{"enableRotate","enablePan","enableZoom","zoomToCursor","keyPan","doubleClick","doubleTap","homeKey","zeroKey"}){
                    if(Field(orbit,key)=="True")bindings.Add(key=="homeKey"?"Home":key=="zeroKey"?"0":bt.Get(key));
                }
                foreach(var pair in new[]{"equalZoom =","plusZoom +","minusZoom -"}){
                    var key=pair.Split(' ');
                    double factor;
                    if(Double.TryParse(Field(orbit,key[0]),out factor)&&factor>0)bindings.Add(key[1]+" "+bt.Get("enableZoom"));
                }
                object framing;
                if(orbit.TryGetValue("framing",out framing)&&Rows(framing as Dictionary<string,object>,"grid").Length>0)bindings.Add(bt.Get("Framing"));
                report.AppendLine(bt.Get("Camera",Field(orbit,"node"),Field(orbit,"active")=="True"?"":bt.Get("Inactive"),bt.Join(bindings)));
            }
            if(orbits.Length>0)report.AppendLine(bt.Get("CameraNote"));
            report.AppendLine(bt.Get("ObjectActions",rules.Length));
            if(rules.Length>0)report.AppendLine(bt.Get("Targets"));
            if(Count(manifest,"translatedUiActions")>0)report.AppendLine(bt.Get("UiActions",Count(manifest,"translatedUiActions")));
            object motion;
            if(stats!=null && stats.TryGetValue("motion",out motion)) {
                int clips=Count(motion as Dictionary<string,object>,"clips");
                if(clips>0)report.AppendLine(bt.Get("Clips",clips));
            }
            if(Rows(manifest,"audio").Length>0)report.AppendLine(bt.Get("Audio",Rows(manifest,"audio").Length));
            if(choices.Length>0)report.AppendLine(bt.Get("Variants",choices.Length));
            object uiWarnings;
            if(manifest!=null && manifest.TryGetValue("warnings",out uiWarnings))
                warnings.AddRange((uiWarnings as object[] ?? new object[0]).OfType<string>());
            foreach(var e in controls) {
                string kind=Field(e,"kind"), id=Field(e,"id");
                if(kind!="button" && kind!="select" && kind!="slider" && kind!="range" && kind!="toggle" && kind!="checkbox")continue;
                if(inputs.Contains(id) || Field(e,"target").Length>0 || Rows(e,"rules").Length>0)continue;
                warnings.Add("控件“"+Field(e,"label")+"”（"+id+"）没有识别到可转换的处理逻辑。");
            }
            report.AppendLine(bt.Get("Limitations"));
            string notes=Path.Combine(work,"source-action-notes.txt");
            if(File.Exists(notes))warnings.AddRange(File.ReadAllLines(notes));
        }
        private static int EmitInstanceShaders(string capture,string project,string prefix,JavaScriptSerializer json,List<string> warnings)
        {
            const string file="native-programs.json";
            string input=Path.Combine(capture,file);
            if(!File.Exists(input))return 0;
            int converted=0;
            try {
                var programs=Rows(ReadManifest(capture,file,json),"programs");
                var folder=Path.Combine(capture,"Programs");
                Directory.CreateDirectory(folder);
                using(var compiler=new SpirvCompiler(UnityAutomation.ShaderCompilerPath(project))) {
                    foreach(var p in programs) {
                        string key=Field(p,"id");
                        if(!System.Text.RegularExpressions.Regex.IsMatch(key,@"\An[0-9]{1,10}\z"))
                            throw new InvalidDataException("实例标识无效。");
                        try {
                            string vertex=compiler.Compile(System.Convert.FromBase64String(Field(p,"vertex")));
                            string fragment=compiler.Compile(System.Convert.FromBase64String(Field(p,"fragment")));
                            string shader=InstanceShader("ThreeNative/"+prefix+key,p,vertex,fragment);
                            File.WriteAllText(Path.Combine(folder,key+".shader"),shader,Utf8);
                            converted++;
                        } catch(Exception e){warnings.Add("自定义着色器 "+key+" 无法生成，已保留基础网格。"+e.Message);}
                    }
                }
            } catch(Exception e){warnings.Add("自定义着色器编译不可用。"+e.Message);}
            finally {File.Delete(input);}
            return converted;
        }

        private static Dictionary<string,object> ReadManifest(string folder,string filename,JavaScriptSerializer json)
        {
            string file=Path.Combine(folder,filename);
            return File.Exists(file)?json.DeserializeObject(File.ReadAllText(file)) as Dictionary<string,object>:null;
        }
        private static Dictionary<string,object>[] Rows(Dictionary<string,object> values,string key)
        {
            object data;
            return values!=null && values.TryGetValue(key,out data) && data is object[] ? ((object[])data).OfType<Dictionary<string,object>>().ToArray():new Dictionary<string,object>[0];
        }
        private static string Field(Dictionary<string,object> values,string key)
        {
            object data;
            return values!=null && values.TryGetValue(key,out data)?System.Convert.ToString(data):"";
        }

        private static int Count(Dictionary<string,object> stats, string key)
        {
            object value; int n;
            return stats != null && stats.TryGetValue(key, out value) && Int32.TryParse(System.Convert.ToString(value), out n) ? n : 0;
        }

        private static ConversionResult ConvertStatic(string source, string entry, string project, Action<string> onProgress,string recoveryNote,OutputSize size,string language,bool preferAuthoredMesh=false)
        {
            var t=new ReportLocale(language);
            string reportName=ReportLocale.ReportFile(language);
            onProgress("正在读取源码和本地资源索引…");
            SourceInput input;
            try{input=SourceInput.Load(entry);}
            catch(IOException e){if(preferAuthoredMesh)throw new NoStaticGeometry(e.Message);if(recoveryNote==null)throw;throw new InvalidDataException("无法生成原生场景。"+recoveryNote+Environment.NewLine+e.Message,e);}
            onProgress("正在分析 " + input.Files.Count + " 个源码模块…");
            JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 256 * 1024 * 1024, RecursionLimit = 256 };
            Dictionary<string, object> scene;
            try{scene=Analyze(input,json);}
            catch(Exception e){if(preferAuthoredMesh && SourceError(e))throw new NoStaticGeometry(e.Message);throw;}
            object[] nodes = scene["nodes"] as object[];
            if (nodes == null) throw new InvalidDataException("分析器没有返回场景节点。");
            bool hasScene = nodes.OfType<Dictionary<string,object>>().Any(n=>
                Field(n,"kind")=="mesh" && n.ContainsKey("geometry") && n["geometry"]!=null ||
                Field(n,"kind")=="model" && !String.IsNullOrWhiteSpace(Field(n,"asset")));
            bool drawable=nodes.OfType<Dictionary<string,object>>().Any(n=>Field(n,"kind")=="mesh" && n.ContainsKey("geometry") && n["geometry"]!=null);
            if(preferAuthoredMesh && !drawable)throw new NoStaticGeometry("静态源码没有包含可绘制的网格。");
            if(recoveryNote!=null && !drawable)
                throw new InvalidDataException("无法恢复可绘制的原生几何。"+Environment.NewLine+recoveryNote);
            string assetRoot = Path.Combine(project, "Assets");
            string packageParent = Path.Combine(assetRoot, "ThreeImports");
            string id = "Import_" + DateTime.Now.ToString("yyyyMMdd_HHmmss", CultureInfo.InvariantCulture)
                + "_" + Guid.NewGuid().ToString("N").Substring(0, 8);
            string final = Path.Combine(packageParent, id);
            string menu = hasScene ? "Three to Unity/" + id + "/"+t.T("menu") : "";
            string exportRoot = Directory.GetParent(assetRoot).FullName;
            Directory.CreateDirectory(exportRoot);
            using (OwnedFolder work = new OwnedFolder(exportRoot))
            {
                string package = Path.Combine(work.PathName, "package");
                Directory.CreateDirectory(package);
                if (hasScene)
                {
                    onProgress("正在整理模型、纹理和 Unity 脚本…");
                    AssetCopier.Copy(input, scene, package);
                    Directory.CreateDirectory(Path.Combine(package, "Editor"));
                    WriteTemplate("scene-template", Path.Combine(package, "Editor", "ThreeSceneBuilder.cs"), id, language);
                    WriteTemplate("spin-template", Path.Combine(package, "ThreeSpin.cs"), id, language);
                    WriteTemplate("capture-unity/NativePipeline.cs.txt", Path.Combine(package, "NativePipeline.cs"), id, language);
                    File.WriteAllText(Path.Combine(package, "import-source.txt"), source, Utf8);
                    UnityAutomation.Prepare(package, id, "ThreeSceneBuilder",size.Width,size.Height,language);
                }
                List<Dictionary<string, object>> issues = GatherIssues(input, scene);
                if(recoveryNote!=null)issues.Add(new Dictionary<string,object>{{"file",SourceName(source)},{"line",1},{"message","原入口未能运行，已按源码中的静态几何和变换生成近似场景。"+recoveryNote}});
                scene["issues"] = issues;
                File.WriteAllText(Path.Combine(package, "scene-data.json"), json.Serialize(scene), Utf8);
                WriteReport(Path.Combine(package, reportName), source, input, nodes.Length, menu, t, issues);
                Directory.CreateDirectory(packageParent);
                // Stage outside Assets so Unity never sees a partially written import.
                UnityAutomation.Publish(project,package,final,onProgress);
                onProgress(hasScene ? "资源已写入 " + final : "未识别到可生成的场景，已保存分析报告。");
                if (!hasScene) throw new InvalidDataException("没有识别到可生成的场景。报告：" + Path.Combine(final, reportName));
                string scenePath = UnityAutomation.Generate(project, final, onProgress);
                return new ConversionResult {
                    Folder = final, Nodes = nodes.Length, Issues = issues.Count,
                    Menu = menu, ReportPath = Path.Combine(final, reportName), ScenePath = scenePath,
                    OutputDescription="已按静态源码生成原生场景"
                };
            }
        }

        private static Dictionary<string, object> Analyze(SourceInput input, JavaScriptSerializer json)
        {
            using (OwnedFolder work = new OwnedFolder(Path.GetTempPath()))
            {
                string helper = Path.Combine(work.PathName, "qjs.exe");
                CopyResource("qjs", helper);
                CopyResource("runner", Path.Combine(work.PathName, "runner.mjs"));
                File.WriteAllText(Path.Combine(work.PathName, "input.json"), json.Serialize(input.Files), Utf8);
                ProcessStartInfo start = new ProcessStartInfo {
                    FileName = helper, Arguments = "--memory-limit 655360 runner.mjs",
                    WorkingDirectory = work.PathName, UseShellExecute = false, CreateNoWindow = true,
                    RedirectStandardError = true, StandardErrorEncoding = Utf8
                };
                using (Process proc = Process.Start(start))
                {
                    Task<string> errors = proc.StandardError.ReadToEndAsync();
                    if (!proc.WaitForExit(180000))
                    {
                        try { proc.Kill(); } catch (InvalidOperationException) { }
                        proc.WaitForExit();
                        throw new TimeoutException("源码分析超过三分钟。请选择具体的入口文件，以缩小分析范围。");
                    }
                    string detail = errors.GetAwaiter().GetResult().Trim();
                    if (proc.ExitCode != 0)
                        throw new InvalidDataException("源码分析器退出。\r\n" + (detail.Length > 1500 ? detail.Substring(0, 1500) : detail));
                }
                string result = Path.Combine(work.PathName, "output.json");
                if (!File.Exists(result)) throw new InvalidDataException("分析器没有生成结果。");
                return (Dictionary<string, object>)json.DeserializeObject(File.ReadAllText(result, Utf8));
            }
        }

        private static List<Dictionary<string, object>> GatherIssues(SourceInput input, Dictionary<string, object> scene)
        {
            List<Dictionary<string, object>> issues = new List<Dictionary<string, object>>(input.Issues);
            foreach (object item in (object[])scene["issues"])
                issues.Add((Dictionary<string, object>)item);
            foreach (Dictionary<string, object> issue in issues)
            {
                object file;
                if (issue.TryGetValue("file", out file) && file is string)
                    issue["file"] = input.DisplayPath((string)file);
            }
            return issues;
        }

        private static void WriteReport(string path, string source, SourceInput input, int count, string menu,
            ReportLocale t, List<Dictionary<string, object>> issues)
        {
            StringBuilder report = new StringBuilder();
            report.AppendLine("Three.js → Unity · "+t.T("names"));
            report.AppendLine(t.T("source")+"  "+Path.GetFullPath(source));
            report.AppendLine(t.T("modules")+"  "+input.Files.Count+"    "+t.T("nodes")+"  "+count+"    "+t.UI("转换提示")+"  "+issues.Count);
            report.AppendLine();
            if(menu.Length>0)report.AppendLine(t.T("generated"));
            report.AppendLine(t.UI("转换提示"));
            if(issues.Count==0)report.AppendLine(t.T("clean"));
            foreach(var issue in issues){
                var file=System.Convert.ToString(issue["file"]);
                report.AppendLine((file=="项目"?t.T("project"):file)+"  "+t.T("line")+" "+issue["line"]+"   "+t.Warning(System.Convert.ToString(issue["message"])));
            }
            report.AppendLine();
            report.AppendLine(t.T("files"));
            HashSet<string> shown = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (Dictionary<string, object> file in input.Files)
            {
                string name = input.DisplayPath((string)file["path"]);
                if (shown.Add(name)) report.AppendLine(name);
            }
            File.WriteAllText(path, report.ToString(), new UTF8Encoding(true));
        }

        internal static Stream Resource(string key)
        {
            Stream stream = typeof(Exporter).Assembly.GetManifestResourceStream(key);
            if (stream == null) throw new InvalidOperationException("程序缺少内置组件 " + key);
            return stream;
        }

        private static void CopyResource(string key, string path)
        {
            using (Stream from = Resource(key))
            using (FileStream to = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                from.CopyTo(to);
        }

        private static void WriteTemplate(string key, string file, string id, string language)
        {
            using (StreamReader reader = new StreamReader(Resource(key), Encoding.UTF8))
            {
                string code = reader.ReadToEnd().Replace("\r\n","\n").Replace('\r','\n').Replace("__IMPORT_ID__", id).Replace("__NAMESPACE__", "ThreeToUnity_" + id);
                if(key=="capture-unity/Editor/NativeInteractionBuilder.cs.txt")code=AuditTranslations.Apply(code,language);
                if(key=="scene-template")code=code.Replace("/生成场景\"","/"+new ReportLocale(language).T("menu")+"\"");
                File.WriteAllText(file, code, Utf8);
            }
        }

        private sealed class OwnedFolder : IDisposable
        {
            public readonly string PathName;
            private readonly string parent;
            private readonly string name;

            public OwnedFolder(string root)
            {
                parent = new DirectoryInfo(root).FullName;
                name = ".three-to-unity-" + Guid.NewGuid().ToString("N");
                PathName = Path.Combine(parent, name);
                if (Directory.Exists(PathName)) throw new IOException("临时目录命名冲突，请重新转换。");
                Directory.CreateDirectory(PathName);
            }

            public void Dispose()
            {
                DirectoryInfo dir = new DirectoryInfo(PathName);
                if (!dir.Exists || dir.Parent == null || dir.Name != name ||
                    !String.Equals(dir.Parent.FullName.TrimEnd('\\'), parent.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase))
                    return;
                try { dir.Delete(true); }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
        }
    }
}
