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
    internal sealed class WebPackageModules
    {
        private readonly string root,stage,work;
        private readonly Action<string> log;
        private readonly bool ready;
        private readonly WebPackageDependencies dependencies;
        private readonly string marker="three-entry-"+Guid.NewGuid().ToString("N").Substring(0,8);
        private readonly Dictionary<string,string> outputs=new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
        // Workers run in a separate module graph and cannot use the document's import map.
        private readonly Dictionary<string,List<string>> workerInputs=new Dictionary<string,List<string>>(StringComparer.OrdinalIgnoreCase);
        private readonly Dictionary<string,string> workerBundles=new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
        private static readonly Regex ModuleWorker=new Regex(@"\bnew\s+(?:Shared)?Worker\s*\(\s*new\s+URL\s*\(\s*(?<q>['""])(?<path>(?:\.{1,2}/|/(?!/))[^'""?#\r\n]+)\k<q>\s*,\s*import\.meta\.url\s*\)\s*,\s*\{[^{}]{0,240}?\btype\s*:\s*['""]module['""]",RegexOptions.CultureInvariant,TimeSpan.FromSeconds(3));
        private int serial;
        private string executable;
        private readonly HashSet<string> unavailable=new HashSet<string>(StringComparer.Ordinal);
        private static readonly Regex KnownCdn=new Regex(@"(?<q>[""'])(?:https:)?//(?:cdn\.jsdelivr\.net/npm/|unpkg\.com/)three@(?<version>\d+\.\d+\.\d+)/(?<path>[a-zA-Z0-9_./-]+)\k<q>",RegexOptions.IgnoreCase,TimeSpan.FromSeconds(3));
        private static readonly Regex RootImport=new Regex(@"(?<prefix>\b(?:from\s*|import\s*(?:\(\s*)?|require\s*\(\s*))(?<q>[""'])(?<path>/[^/""'\r\n]+)\k<q>",RegexOptions.IgnoreCase,TimeSpan.FromSeconds(3));
        private static readonly Regex AssetUrl=new Regex(@"\bnew\s+URL\(\s*(?<q>[""'])(?<path>\.{1,2}/[^""'\r\n]+)\k<q>\s*,\s*import\.meta\.url\s*\)",RegexOptions.CultureInvariant,TimeSpan.FromSeconds(3));
        private static readonly Regex SourceAttr=new Regex(@"\bsrc\s*=\s*(?:""[^""]*""|'[^']*'|[^\s>]+)",RegexOptions.IgnoreCase);
        private static readonly Regex Bare=new Regex(@"(?:^|[;\r\n])\s*(?:import|export)\s+(?:(?!\bfrom\b)[^;""'\n])*?(?:from\s*)?[""'](?<n>[@\w][^""']*)[""']|\bimport\(\s*[""'](?<n>[@\w][^""']*)[""']",RegexOptions.Multiline,TimeSpan.FromSeconds(2));
        internal WebPackageModules(string root,string stage,string work,Action<string> log,bool ready)
        {
            this.root=root;this.stage=stage;this.work=work;this.log=log;this.ready=ready;dependencies=new WebPackageDependencies(root,work,log);
        }
        internal void PrepareSources(Func<string,bool> owns = null)
        {
            var authorFiles=WebProjectPackage.Files(stage).Where(f=>(owns==null||owns(f)) && Regex.IsMatch(f,@"\.(?:html?|[cm]?[jt]sx?)$",RegexOptions.IgnoreCase)).ToArray();
            foreach(string file in authorFiles){
                if(new FileInfo(file).Length>12*1024*1024)continue;
                string code=File.ReadAllText(file), updated=code;
                if(code.IndexOf("three@",StringComparison.Ordinal)>=0)
                    updated=KnownCdn.Replace(updated,m=>LocalCdn(file,m));
                if(!ready&&!Regex.IsMatch(file,@"\.html?$",RegexOptions.IgnoreCase)){
                    updated=PrepareWorkerReferences(file,updated);
                    updated=RootImport.Replace(updated,m=>{
                        string url=m.Groups["path"].Value,target=WebProjectPackage.Local(stage,file,url);
                        if(target==null||!File.Exists(target))return m.Value;
                        string q=m.Groups["q"].Value;int suffix=url.IndexOfAny(new[]{'#','?'});
                        return m.Groups["prefix"].Value+q+WebProjectPackage.ToUrl(file,target)+(suffix<0?"":url.Substring(suffix))+q;
                    });
                    // A module may be merged into a different entry's output directory. Pin
                    // literal asset URLs to their original location before esbuild combines it.
                    updated=AssetUrl.Replace(updated,m=>{
                        string raw=m.Groups["path"].Value,target=WebProjectPackage.Local(stage,file,raw);
                        if(target==null||!File.Exists(target))return m.Value;
                        string q=m.Groups["q"].Value;int suffix=raw.IndexOfAny(new[]{'#','?'});
                        string absolute="/"+string.Join("/",WebProjectPackage.Relative(stage,target).Split('/').Select(Uri.EscapeDataString));
                        return "new URL("+q+absolute+(suffix<0?"":raw.Substring(suffix))+q+", import.meta.url)";
                    });
                }
                if(updated!=code)File.WriteAllText(file,updated,WebProjectPackage.Utf8);
            }
        }
        private string PrepareWorkerReferences(string file,string code)
        {
            return ModuleWorker.Replace(code,m=>{
                var path=m.Groups["path"];
                string input=WebProjectPackage.Local(stage,file,path.Value), output;
                if(input==null||!File.Exists(input))return m.Value;
                if(!workerBundles.TryGetValue(input,out output)){
                    output=Path.Combine(Path.GetDirectoryName(input),marker+"-worker-"+(++serial)+".js");
                    workerBundles.Add(input,output);
                }
                List<string> children;
                if(!workerInputs.TryGetValue(file,out children))workerInputs.Add(file,children=new List<string>());
                if(!children.Contains(input))children.Add(input);
                string url="/"+string.Join("/",WebProjectPackage.Relative(stage,output).Split('/').Select(Uri.EscapeDataString));
                return m.Value.Substring(0,path.Index-m.Index)+url+m.Value.Substring(path.Index-m.Index+path.Length);
            });
        }
        private string LocalCdn(string file,Match match)
        {
            string sub=match.Groups["path"].Value,version=match.Groups["version"].Value,q=match.Groups["q"].Value;
            if(sub.Split('/').Any(s=>s=="."||s=="..")||unavailable.Contains(version))return match.Value;
            try{
                string src=dependencies.ExactThree(version,sub);
                string path=Path.Combine(src,sub.Replace('/','\\'));
                if(!File.Exists(path)&&!Directory.Exists(path))return match.Value;
                string target=Path.Combine(stage,marker+"-vendor","three-"+version);
                CopyPackageTree(src,target);
                string local=Path.Combine(target,sub.Replace('/','\\'));
                if(!File.Exists(local)&&File.Exists(path))WebProjectPackage.Copy(path,local);
                string url=WebProjectPackage.ToUrl(file,local);if(sub.EndsWith("/")&&!url.EndsWith("/"))url+="/";
                return q+url+q;
            }catch(InvalidDataException ex){
                unavailable.Add(version); log("three@"+version+" 未缓存，保留项目原本的 CDN 地址。"+ex.Message);return match.Value;
            }
        }
        internal void PreparePage(string page)
        {
            var html=File.ReadAllText(page);
            var mapped=new HashSet<string>(StringComparer.Ordinal);
            foreach(Match script in WebProjectPackage.Scripts.Matches(html)){
                if(!string.Equals(WebProjectPackage.Attr(script.Groups["attrs"].Value,"type"),"importmap",StringComparison.OrdinalIgnoreCase))continue;
                var map=WebPackageDependencies.Json(script.Groups["body"].Value);
                foreach(var pair in WebPackageDependencies.Dict(map,"imports")){
                    mapped.Add(pair.Key);if(pair.Value is string)CopyModuleUrl(page,(string)pair.Value);
                }
                foreach(var scope in WebPackageDependencies.Dict(map,"scopes").Values.OfType<Dictionary<string,object>>())
                    foreach(var pair in scope){if(pair.Value is string)CopyModuleUrl(page,(string)pair.Value);}
            }
            string transformed=WebProjectPackage.Scripts.Replace(html,m=>{
                if(!m.Groups["attrs"].Success)return m.Value;
                string attrs=m.Groups["attrs"].Value, type=WebProjectPackage.Attr(attrs,"type")??"",src=WebProjectPackage.Attr(attrs,"src");
                if(src!=null)CopyModuleUrl(page,src);
                if(!string.Equals(type,"module",StringComparison.OrdinalIgnoreCase)&&!Regex.IsMatch(type,@"(?:typescript|tsx|jsx)$",RegexOptions.IgnoreCase))return m.Value;
                if(src!=null&&WebProjectPackage.External(src))return m.Value;
                string asset=src==null?null:WebProjectPackage.Local(stage,page,src);
                if(asset!=null&&!File.Exists(asset)){
                    // A prebuilt Vite base can include its deployment subdirectory.
                    if(ready&&src.StartsWith("/")&&File.Exists(Path.Combine(stage,src.TrimStart('/').Split('/').Last())))return m.Value;
                    if(ready&&src.StartsWith("/")&&Enumerable.Range(1,src.TrimStart('/').Split('/').Length).Any(i=>File.Exists(Path.Combine(stage,string.Join("/",src.TrimStart('/').Split('/').Skip(i))))))return m.Value;
                    throw new InvalidDataException("网页入口引用的脚本未找到："+src+"（"+WebProjectPackage.Relative(stage,page)+"）");
                }
                string code=asset==null?m.Groups["body"].Value:File.ReadAllText(asset);
                bool typed=(asset!=null&&Regex.IsMatch(asset,@"\.(?:[cm]?tsx?|jsx)$",RegexOptions.IgnoreCase))||!type.Equals("module",StringComparison.OrdinalIgnoreCase);
                bool unresolved=Bare.Matches(code).Cast<Match>().Any(b=>!WebProjectPackage.External(b.Groups["n"].Value)&&
                    !mapped.Any(k=>k==b.Groups["n"].Value||(k.EndsWith("/")&&b.Groups["n"].Value.StartsWith(k,StringComparison.Ordinal))));
                bool workers=!ready && (workerBundles.Count>0 || (src==null && ModuleWorker.IsMatch(code)));
                if(!typed&&!unresolved&&(ready||mapped.Count>0)&&!workers)return m.Value;
                if(src!=null && Regex.IsMatch(src,@"\.min\.m?js(?:[?#]|$)",RegexOptions.IgnoreCase)&&!unresolved&&!workers)return m.Value;
                string input=asset;
                if(input==null){
                    string ext=Regex.IsMatch(type,"tsx|jsx",RegexOptions.IgnoreCase)?".tsx":(typed?".ts":".js");
                    input=Path.Combine(Path.GetDirectoryName(page),marker+"-inline-"+(++serial)+ext);
                    File.WriteAllText(input,workers?PrepareWorkerReferences(input,code):code,WebProjectPackage.Utf8);
                }
                string output;
                try{output=Compile(input,mapped);}finally{if(asset==null)File.Delete(input);}
                string cleared=SourceAttr.Replace(attrs,"");
                cleared=Regex.Replace(cleared,@"\b(?:integrity|type)\s*=\s*(?:""[^""]*""|'[^']*'|[^\s>]+)","",RegexOptions.IgnoreCase);
                var css=Path.ChangeExtension(output,".css");
                string link=File.Exists(css)?"<link rel=\"stylesheet\" href=\""+WebProjectPackage.ToUrl(page,css)+"\">":"";
                return link+"<script type=\"module\" src=\""+WebProjectPackage.ToUrl(page,output)+"\" "+cleared+"></script>";
            });
            if(transformed!=html)File.WriteAllText(page,transformed,WebProjectPackage.Utf8);
        }
        private void CopyModuleUrl(string page,string url)
        {
            if(WebProjectPackage.External(url)||url.IndexOf("node_modules/",StringComparison.OrdinalIgnoreCase)<0)return;
            string target=WebProjectPackage.Local(stage,page,url);if(target==null)return;
            string rel=WebProjectPackage.Relative(stage,target);
            string original=Path.Combine(root,rel);
            if(!File.Exists(original)&&!Directory.Exists(original)){
                // Authored browser URLs may point directly to an npm package. Make that package
                // available on the same URL with all of its relative chunks and addon imports.
                var match=Regex.Match(rel,@"(?:^|/)node_modules/(?<pkg>@[^/]+/[^/]+|[^/]+)(?:/|$)");
                if(match.Success){
                    string name=match.Groups["pkg"].Value;
                    string installed=dependencies.Ensure(name,null);
                    if(installed!=null){
                        string pkgPath=Path.Combine(stage,rel.Substring(0,match.Groups["pkg"].Index+name.Length));
                        CopyPackageTree(installed,pkgPath);
                    }
                }
            }else{
                var match=Regex.Match(rel,@"(?:^|/)node_modules/(?<pkg>@[^/]+/[^/]+|[^/]+)(?:/|$)");
                if(match.Success){string baseRel=rel.Substring(0,match.Groups["pkg"].Index+match.Groups["pkg"].Length);CopyPackageTree(Path.Combine(root,baseRel),Path.Combine(stage,baseRel));}
            }
        }
        private readonly HashSet<string> copied=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        private void CopyPackageTree(string from,string to)
        {
            if(!copied.Add(to))return;
            if((File.GetAttributes(from)&FileAttributes.ReparsePoint)!=0)throw new InvalidDataException("依赖目录包含符号链接："+from);
            foreach(string file in WebProjectPackage.Files(from))WebProjectPackage.Copy(file,Path.Combine(to,WebProjectPackage.Relative(from,file)));
        }
        internal static string Quote(string value){return "\""+Regex.Replace(value,@"(\\*)(""|$)",m=>new string('\\',m.Groups[1].Length*2)+(m.Groups[2].Value=="\""?"\\\"":""))+"\"";}
        private string Compile(string input,HashSet<string> mapped,string workerOutput=null)
        {
            string key=input+"\n"+workerOutput+"\n"+string.Join("\n",mapped.OrderBy(x=>x,StringComparer.Ordinal));string output;
            if(outputs.TryGetValue(key,out output))return output;
            if(executable==null){
                executable=Path.Combine(work,"web-esbuild.exe");
                using(var dest=File.Create(executable))using(var embed=Exporter.Resource("web-esbuild"))embed.CopyTo(dest);
            }
            serial++;
            output=workerOutput??Path.Combine(Path.GetDirectoryName(input),marker+"-"+serial+".js");
            string metafile=Path.Combine(work,"web-meta-"+serial+".json");
            var args=new List<string>{input,"--bundle","--format=esm","--platform=browser","--charset=utf8","--target=es2020","--supported:top-level-await=true","--log-level=warning","--color=false","--log-limit=12","--jsx=automatic","--outfile="+output,"--metafile="+metafile,"--asset-names="+marker+"-assets/[name]-[hash]",
                "--define:process.env.NODE_ENV=\"production\"","--define:import.meta.env.MODE=\"production\"","--define:import.meta.env.PROD=true","--define:import.meta.env.DEV=false","--define:import.meta.env.BASE_URL=\"/\""};
            foreach(string ext in ".glb .gltf .bin .woff .woff2 .ttf .otf .png .jpg .jpeg .avif .webp .gif .svg .hdr .exr .ktx2 .wasm .mp3 .ogg .wav .mp4 .webm .fbx .drc".Split(' '))args.Add("--loader:"+ext+"=file");
            foreach(string ext in new[]{".glsl",".vert",".frag",".wgsl"})args.Add("--loader:"+ext+"=text");
            foreach(string spec in mapped)args.Add("--external:"+spec+(spec.EndsWith("/")?"*":""));
            string tsconfig=Path.Combine(root,"tsconfig.json");
            if(File.Exists(tsconfig)&&!WebProjectPackage.HasLink(root,tsconfig)){
                // Keep baseUrl/paths relative to the copied site; do not publish editor config.
                string cfg=File.ReadAllText(tsconfig);
                string localCfg=Path.Combine(stage,marker+"-tsconfig.json");File.WriteAllText(localCfg,cfg,WebProjectPackage.Utf8);args.Add("--tsconfig="+localCfg);
                configToRemove=localCfg;
            }
            for(int attempt=0;attempt<40;attempt++){
                var start=new ProcessStartInfo(executable,string.Join(" ",args.Select(Quote))){WorkingDirectory=stage,UseShellExecute=false,CreateNoWindow=true,RedirectStandardError=true,RedirectStandardOutput=true,StandardErrorEncoding=Encoding.UTF8};
                start.EnvironmentVariables["NODE_PATH"]=Path.Combine(work,"node_modules")+";"+Path.Combine(root,"node_modules");
                string errors;int exit;
                using(var p=Process.Start(start)){
                    Task<string> stderr=p.StandardError.ReadToEndAsync(),stdout=p.StandardOutput.ReadToEndAsync();
                    if(!p.WaitForExit(120000)){try{p.Kill();}catch(InvalidOperationException){}throw new TimeoutException("网页模块构建超时。");}
                    Task.WaitAll(stderr,stdout);errors=stderr.Result;exit=p.ExitCode;
                }
                if(exit==0){
                    var meta=WebPackageDependencies.Json(File.ReadAllText(metafile));
                    var workers=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                    foreach(string f in WebPackageDependencies.Dict(meta,"inputs").Keys){
                        string full=Path.GetFullPath(Path.Combine(stage,f));
                        if(!AllowedInput(full))throw new InvalidDataException("模块引用了项目目录以外的文件："+f);
                        List<string> references;
                        if(workerInputs.TryGetValue(full,out references))workers.UnionWith(references);
                    }
                    outputs[key]=output;
                    foreach(string worker in workers)Compile(worker,new HashSet<string>(StringComparer.Ordinal),workerBundles[worker]);
                    return output;
                }
                bool added=false;
                foreach(Match m in Regex.Matches(errors,@"Could not resolve ""(?<name>[^""]+)""\s+(?<file>[^\r\n]+?):\d+:\d+:",RegexOptions.IgnoreCase)){
                    string spec=m.Groups["name"].Value;
                    if(WebProjectPackage.External(spec)||spec.StartsWith(".")||spec.StartsWith("/"))continue;
                    string name=WebPackageDependencies.Name(spec);if(name==null)continue;
                    string importer=Path.GetFullPath(Path.Combine(stage,m.Groups["file"].Value.Trim()));
                    if(retries.Add(spec+"\n"+importer)&&dependencies.Ensure(name,importer,spec)!=null)added=true;
                }
                if(!added)throw new InvalidDataException("无法打包网页模块 "+WebProjectPackage.Relative(stage,input)+"。\n"+errors.Trim()+"\n使用自定义构建插件的项目也可以拖入已构建的 dist 目录。");
            }
            throw new InvalidDataException("网页模块的依赖未能全部解析："+input);
        }
        private readonly HashSet<string> retries=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        private string configToRemove;
        internal void Finish(){if(configToRemove!=null&&File.Exists(configToRemove))File.Delete(configToRemove);}
        private bool AllowedInput(string f)
        {
            foreach(string allowed in new[]{stage,Path.Combine(work,"node_modules"),Path.Combine(root,"node_modules")})
                if(f.StartsWith(Path.GetFullPath(allowed).TrimEnd('\\')+"\\",StringComparison.OrdinalIgnoreCase))return true;
            return false;
        }
    }
}
