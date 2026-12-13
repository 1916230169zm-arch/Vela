using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace ThreeToUnity
{
    internal static class NativeSourceActions
    {
        private sealed class Script
        {
            public string name, code;
            public int offset,lineOffset;
            public string file;
            public int embeddedOffset,embeddedSize;
            public HashSet<int> statementStarts;
        }
        private sealed class Replacement
        {
            public int index, other, replace;
            public bool closing;
            public string value;
        }
        internal sealed class Edit
        {
            public int start {get;set;}
            public int end {get;set;}
            public object[] actions {get;set;}
        }
        internal sealed class Controller {public int start {get;set;} public int end {get;set;} public string prefix {get;set;}}
        internal sealed class Embedded
        {
            public int start {get;set;} public int end {get;set;}
            public string code {get;set;} public string name {get;set;}
            public Analysis result {get;set;}
        }
        internal sealed class Analysis
        {
            public int[] statementStarts {get;set;}
            public Embedded[] embedded {get;set;}
            public Controller[] controllers {get;set;}
            public Edit[] assetBases {get;set;}
            public Edit[] edits {get;set;}
            public Edit[] orbits {get;set;}
            public Edit[] animationCalls {get;set;}
            public Edit[] sceneControls {get;set;}
            public Registration[] registrations {get;set;}
            public EventSite[] eventSites {get;set;}
            public int prologue {get;set;} public string eventLedger {get;set;}
            public QueryMode[] queryModes {get;set;}
            public UiEdit[] uiEdits {get;set;}
            public Diagnostic[] diagnostics {get;set;}
            public Baseline[] baselines {get;set;}
            public int skipped {get;set;}
        }
        internal sealed class Registration
        {
            public int start {get;set;} public int end {get;set;} public string registration {get;set;}
        }
        internal sealed class UiEdit
        {
            public int start {get;set;} public int end {get;set;}
            public int siteStart {get;set;}
            public object[] rules {get;set;} public string eventName {get;set;}
        }
        internal sealed class EventSite
        {
            public int start {get;set;} public int end {get;set;} public int siteStart {get;set;}
            public string method {get;set;} public string registration {get;set;} public bool unsupported {get;set;} public bool motion {get;set;} public bool global {get;set;}
        }
        internal sealed class QueryMode { public int start {get;set;} public int end {get;set;} public string[] queries {get;set;} }
        internal sealed class Diagnostic
        {
            public int line {get;set;} public string reason {get;set;}
        }
        internal sealed class Baseline
        {
            public int start {get;set;}
            public int end {get;set;}
            public string symbol {get;set;}
            public string property {get;set;}
            public string axis {get;set;}
        }
        private static bool Candidate(string source)
        {
            return Regex.IsMatch(source,@"\b(?:import\.meta|OrbitControls|minPolarAngle|clipAction|requestAnimationFrame|setAnimationLoop|addEventListener|removeEventListener|onkeydown|onkeyup|onclick|oninput|onchange|keydown|setHud|key|update|interact|pulse|emissiveIntensity|emissive)\b") ||
                Regex.IsMatch(source,@"\breturn\s*\{[\s\S]{0,2048}?\b\w+\s*\([^()]*\)\s*\{");
        }
        // A data script can contain JavaScript-looking text. Inspect actual
        // type attributes, skipping quoted values of unrelated attributes.
        private static bool DataBlock(string attributes)
        {
            foreach(Match m in Regex.Matches(attributes,@"(?<key>[^\s=""'<>/]+)(?:\s*=\s*(?:""(?<v>[^""]*)""|'(?<v>[^']*)'|(?<v>[^\s""'<>]+)))?")){
                if(!String.Equals(m.Groups["key"].Value,"type",StringComparison.OrdinalIgnoreCase))continue;
                string type=m.Groups["v"].Value.Split(';')[0].Trim().ToLowerInvariant();
                return type=="importmap" || type=="speculationrules" || type=="application/json" ||
                    type=="text/json" || type.EndsWith("+json",StringComparison.Ordinal) ||
                    type=="x-shader/x-vertex" || type=="x-shader/x-fragment" ||
                    type=="text/x-glsl" || type=="text/x-vertex" || type=="text/x-fragment" ||
                    type=="application/glsl" || type=="text/wgsl" || type=="text/plain" || type=="text/html";
            }
            return false;
        }
        private static void Wrap(List<Replacement> changes,Script script,int start,int end,string prefix,string suffix)
        {
            if(start<0||end<=start||end>script.code.Length)throw new InvalidDataException("源码插桩位置无效");
            // A new '(' at the beginning of a statement may bind to the
            // previous expression when the source relies on automatic
            // semicolon insertion. Separate only parser-verified statements,
            // once per location, outside all nested wrappers.
            if(prefix.StartsWith("(",StringComparison.Ordinal) && script.statementStarts.Remove(start))
                changes.Add(new Replacement{index=script.offset+start,other=Int32.MaxValue-1,value=";"});
            changes.Add(new Replacement{index=script.offset+start,other=end,value=prefix});
            changes.Add(new Replacement{index=script.offset+end,other=start,closing=true,value=suffix});
        }
        static string Apply(string source,List<Replacement> edits)
        {
            var modified=new StringBuilder(source);
            // A wrapped argument may be wrapped again at the same offset.
            // Replace embedded literals first, then insert the nested wrappers.
            foreach(var item in edits.Select((r,i)=>new{r,i}).OrderByDescending(x=>x.r.index)
                    .ThenByDescending(x=>x.r.replace).ThenBy(x=>x.r.closing).ThenBy(x=>x.r.other).ThenBy(x=>x.r.closing?-x.i:x.i)){
                if(item.r.replace>0)modified.Remove(item.r.index,item.r.replace);
                modified.Insert(item.r.index,item.r.value);
            }
            return modified.ToString();
        }

        internal static void Prepare(string stage,string work,Action<string> log)
        {
            var scripts=new List<Script>();
            int bytes=0, omitted=0;
            foreach(string file in WebProjectPackage.Files(stage)){
                string name=WebProjectPackage.Relative(stage,file);
                if(!Regex.IsMatch(name,@"\.(?:html?|[cm]?[jt]sx?)$",RegexOptions.IgnoreCase) ||
                    Regex.IsMatch(name,@"(?:^|/)(?:vendor|node_modules|three-entry-[^/]+-vendor)/|(?:^|/)three(?:\.module|\.core)?(?:\.min)?\.js$",RegexOptions.IgnoreCase))continue;
                long size=new FileInfo(file).Length;
                if(size>4*1024*1024 || size+bytes>16*1024*1024){omitted++;continue;}
                string source=File.ReadAllText(file);
                if(!Candidate(source))continue;
                bytes+=(int)size;
                if(!Regex.IsMatch(name,@"\.html?$",RegexOptions.IgnoreCase)) {
                    scripts.Add(new Script{file=file,name=name,code=source});
                    continue;
                }
                foreach(Match script in WebProjectPackage.Scripts.Matches(source)) {
                    var body=script.Groups["body"];
                    if(body.Success && !DataBlock(script.Groups["attrs"].Value) && Candidate(body.Value))scripts.Add(new Script{file=file,name=name,code=body.Value,offset=body.Index,
                        lineOffset=source.Take(body.Index).Count(c=>c=='\n')});
                }
            }
            if(scripts.Count==0 && omitted==0)return;
            var json=new JavaScriptSerializer{MaxJsonLength=128*1024*1024,RecursionLimit=128};
            var diagnostics=new List<string>();
            if(omitted>0)diagnostics.Add("源文件体积超出逐条按键分析范围："+omitted+" 个。");
            if(scripts.Count>0) {
                string directory=Path.Combine(work,"source-action-analysis");
                Directory.CreateDirectory(directory);
                try {
                    foreach(string key in new[]{"runner","qjs"})using(var from=Exporter.Resource(key))
                        using(var dest=File.Create(Path.Combine(directory,key=="qjs"?"qjs.exe":"runner.mjs")))from.CopyTo(dest);
                    string input=json.Serialize(new {mode="native-actions",scripts=scripts.Select(s=>new {s.name,s.code,s.lineOffset,s.offset}).ToArray()});
                    File.WriteAllText(Path.Combine(directory,"input.json"),input,WebProjectPackage.Utf8);
                    using(var process=Process.Start(new ProcessStartInfo(Path.Combine(directory,"qjs.exe"),"--memory-limit 655360 runner.mjs"){
                        UseShellExecute=false,CreateNoWindow=true,WorkingDirectory=directory,RedirectStandardError=true
                    })){
                        Task<string> trace=process.StandardError.ReadToEndAsync();
                        if(!process.WaitForExit(90000)){process.Kill();process.WaitForExit();throw new InvalidDataException("动作语法分析超时");}
                        if(process.ExitCode!=0)throw new InvalidDataException("动作语法分析器退出 "+process.ExitCode+"。"+trace.GetAwaiter().GetResult().Split('\n')[0]);
                    }
                    var results=json.Deserialize<Analysis[]>(File.ReadAllText(Path.Combine(directory,"output.json")));
                    if(results==null||results.Length!=scripts.Count)throw new InvalidDataException("动作分析结果不完整");
                    var analyses=results.ToList();
                    for(int i=0;i<results.Length;i++){
                        var parent=scripts[i];
                        foreach(var part in results[i].embedded??new Embedded[0]){
                            if(part.result==null||part.code==null||part.start<0||part.end<=part.start||part.end>parent.code.Length)
                                throw new InvalidDataException("内嵌脚本的范围无效");
                            scripts.Add(new Script{file=parent.file,name=part.name,code=part.code,
                                embeddedOffset=parent.offset+part.start,embeddedSize=part.end-part.start});
                            analyses.Add(part.result);
                        }
                    }
                    // A source bundle may include both standalone files and an
                    // identical embedded copy. Report each issue once, but
                    // instrument every copy because either can be executed.
                    foreach(var group in Enumerable.Range(0,scripts.Count).GroupBy(i=>
                        String.Join("\n",scripts[i].code.Replace("\r\n","\n").Replace('\r','\n')
                            .Split('\n').Select(line=>line.TrimEnd(' ','\t'))).TrimEnd('\n'))){
                        var notes=group.SelectMany(i=>(analyses[i].diagnostics??new Diagnostic[0])
                            .Select(d=>new {script=scripts[i],d}));
                        foreach(var rows in notes.GroupBy(row=>new {row.d.line,row.d.reason})){
                            string names=String.Join(" / ",rows.Select(row=>row.script.name).Distinct());
                            diagnostics.Add(names+":"+rows.Key.line+" · "+rows.Key.reason);
                        }
                        foreach(var missing in group.GroupBy(i=>analyses[i].skipped-(analyses[i].diagnostics??new Diagnostic[0]).Length))
                            if(missing.Key>0)diagnostics.Add(String.Join(" / ",missing.Select(i=>scripts[i].name).Distinct())+
                                " 另有 "+missing.Key+" 处脚本表达式需核对。");
                    }
                    var changes=new Dictionary<string,List<Replacement>>(StringComparer.OrdinalIgnoreCase);
                    int count=0;
                    for(int i=0;i<analyses.Count;i++){
                        var script=scripts[i];var result=analyses[i];
                        script.statementStarts=new HashSet<int>(result.statementStarts??new int[0]);
                        List<Replacement> outer;
                        if(!changes.TryGetValue(script.file,out outer))changes.Add(script.file,outer=new List<Replacement>());
                        var inserts=script.embeddedSize>0?new List<Replacement>():outer;
                        foreach(var b in result.assetBases??new Edit[0]){
                            string path="/"+String.Join("/",script.name.Split('/').Select(Uri.EscapeDataString));
                            Wrap(inserts,script,b.start,b.end,"new URL("+json.Serialize(path)+",",").href");
                        }
                        foreach(var c in result.controllers??new Controller[0])
                            Wrap(inserts,script,c.start,c.end,c.prefix,")");
                        foreach(var mode in result.queryModes??new QueryMode[0]){
                            string list=json.Serialize(mode.queries).Replace("<","\\u003c");
                            Wrap(inserts,script,mode.start,mode.end,"((v)=>{(globalThis.__threeUnityQueryModes??=new Set());for(const q of "+list+")globalThis.__threeUnityQueryModes.add(q);return v;})(",")");
                        }
                        foreach(var call in result.animationCalls??new Edit[0])
                            Wrap(inserts,script,call.start,call.end,"((globalThis.__THREE_UNITY_ANIMATION__ || (a=>a))(", "))");
                        foreach(var control in result.sceneControls??new Edit[0])
                            Wrap(inserts,script,control.start,control.end,"((o)=>{(globalThis.__threeUnitySceneInputs??=new WeakSet()).add(o);return o;})(",")");
                        foreach(var signal in result.registrations??new Registration[0]){
                            string key=json.Serialize(signal.registration).Replace("<","\\u003c");
                            Wrap(inserts,script,signal.start,signal.end,"((v)=>{(globalThis.__threeUnityRegistered??=new Set()).add("+key+");return v;})(",")");
                        }
                        var uiEdits=result.uiEdits??new UiEdit[0];
                        var events=result.eventSites??new EventSite[0];
                        var sites=new HashSet<int>(events.Select(x=>x.siteStart));
                        bool ledger=false;
                        foreach(var ev in events){
                            if(ev.unsupported)continue;
                            var rules=uiEdits.Where(u=>u.siteStart==ev.siteStart).SelectMany(u=>u.rules??new object[0]).ToArray();
                            if(ev.method!="removeEventListener" && rules.Length==0 && String.IsNullOrEmpty(ev.registration) && !ev.motion)continue;
                            string args=json.Serialize(ev.method)+","+json.Serialize(ev.registration)+","+json.Serialize(rules).Replace("<","\\u003c");
                            string owner=ev.motion?",()=>this":"";
                            // Keep an identifier at the start of a bare global call. A leading
                            // '(' turns a preceding semicolon-free call into a chained call.
                            if(ev.global)Wrap(inserts,script,ev.start,ev.end,"globalThis.__threeUnityEventLedger.receiver(globalThis,"+args+owner+").","");
                            else Wrap(inserts,script,ev.start,ev.end,"globalThis.__threeUnityEventLedger.receiver((", "),"+args+owner+")");
                            ledger=true;
                        }
                        foreach(var ui in uiEdits){
                            if(sites.Contains(ui.siteStart))continue;
                            if(ui.rules==null||ui.rules.Length==0)continue;
                            string rules=json.Serialize(ui.rules).Replace("<","\\u003c");
                            Wrap(inserts,script,ui.start,ui.end,"globalThis.__threeUnityEventLedger.legacy((", "),"+rules+")");
                            ledger=true;
                        }
                        if(ledger){
                            if(result.prologue<0 || result.prologue>script.code.Length || String.IsNullOrEmpty(result.eventLedger))
                                throw new InvalidDataException("事件登记器的插入位置无效");
                            inserts.Add(new Replacement{index=script.offset+result.prologue,other=Int32.MaxValue,value="\n"+result.eventLedger});
                        }
                        foreach(var orbit in result.orbits??new Edit[0]){
                            Wrap(inserts,script,orbit.start,orbit.end,"((globalThis.__THREE_UNITY_ORBIT__ || (o=>o))(", "))");
                        }
                        foreach(var edit in result.edits??new Edit[0]){
                            string actions=json.Serialize(edit.actions).Replace("<","\\u003c");
                            string tag="(function(o){if(o&&o.isObject3D){const rules=(o.__threeUnityRules??=[]);rules.push(..."+actions+");"+
                                "Object.defineProperty(o,'__threeUnityNativeActions',{get(){return rules.filter(a=>globalThis.__threeUnityRegistered?.has(a.registration));},configurable:true});}return o;})(";
                            Wrap(inserts,script,edit.start,edit.end,tag,")");
                            count+=edit.actions.Length;
                        }
                        foreach(var b in result.baselines??new Baseline[0]){
                            string probe="(globalThis.__THREE_UNITY_BEFORE__?.("+b.symbol+","+json.Serialize(b.property)+","+json.Serialize(b.axis)+"),";
                            Wrap(inserts,script,b.start,b.end,probe,")");
                        }
                        if(script.embeddedSize>0&&inserts.Count>0){
                            string module=Apply(script.code,inserts);
                            outer.Add(new Replacement{index=script.embeddedOffset,replace=script.embeddedSize,
                                value=json.Serialize(module).Replace("<","\\u003c")});
                        }
                    }
                    foreach(var file in changes){
                        if(file.Value.Count==0)continue;
                        File.WriteAllText(file.Key,Apply(File.ReadAllText(file.Key),file.Value),WebProjectPackage.Utf8);
                    }
                    if(count>0)log("已识别 "+count+" 条可生成 Unity 行为的对象变换或显隐规则。");
                }catch(InvalidDataException e){diagnostics.Add(e.Message+"；需核对源码动作。");}
            }
            if(diagnostics.Count>0)File.WriteAllLines(Path.Combine(work,"source-action-notes.txt"),diagnostics,WebProjectPackage.Utf8);
        }
    }
}
