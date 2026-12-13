using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

namespace ThreeToUnity
{
    internal static partial class Exporter
    {
        private sealed class SceneEntry
        {
            internal string file,route,target,label,folder,title,key,output;
            internal string[] steps=new string[0];
            internal Dictionary<string,object> stats,ui;
            internal Dictionary<string,object>[] links;
        }
        private static string PageRoute(string root,string page){
            return "/"+String.Join("/",WebProjectPackage.Relative(root,page).Split('/').Select(Uri.EscapeDataString));
        }
        private static List<SceneEntry> CaptureEntries(string root,string page,string package,string work,string fallback,
            Action<string> log,List<string> warnings,JavaScriptSerializer json,bool recovery,OutputSize size)
        {
            var files=(recovery?new[]{page}:WebProjectPackage.Pages(root,page)).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
            var jobs=new List<SceneEntry>();
            foreach(var file in files)jobs.Add(new SceneEntry{file=file,route=PageRoute(root,file)});
            var routesByFile=jobs.ToDictionary(e=>e.route,StringComparer.Ordinal);
            for(int routeIndex=0;routeIndex<files.Length;routeIndex++){
                var entry=jobs[routeIndex];
                var markup=File.ReadAllText(entry.file);
                foreach(Match a in Regex.Matches(markup,@"<a\b(?<attrs>(?:[^'""<>]|'[^']*'|""[^""]*"")*)>",RegexOptions.IgnoreCase)){
                    string href=WebProjectPackage.Attr(a.Groups["attrs"].Value,"href");
                    if(String.IsNullOrEmpty(href)||href.Length>1024||!(href.Contains("?")||href.Contains("#/")))continue;
                    var origin=new Uri("http://three.local"+entry.route);Uri url;
                    if(!Uri.TryCreate(origin,href,out url) || url.Scheme!=origin.Scheme || url.Host!=origin.Host || url.Port!=origin.Port)continue;
                    SceneEntry pageEntry;
                    if(!routesByFile.TryGetValue(url.AbsolutePath,out pageEntry) && !routesByFile.TryGetValue(url.AbsolutePath+"index.html",out pageEntry))continue;
                    string route=pageEntry.route+url.Query+(url.Fragment.StartsWith("#/",StringComparison.Ordinal)?url.Fragment:"");
                    if(jobs.Any(j=>j.route==route))continue;
                    if(jobs.Count>=files.Length+64){warnings.Add("本地参数或哈希场景入口超过 64 个，本次未展开其余入口。");continue;}
                    jobs.Add(new SceneEntry{file=pageEntry.file,route=route});
                }
            }
            var captured=new List<SceneEntry>();
            var titles=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            for(int i=0;i<jobs.Count;i++){
                var entry=jobs[i];
                string preflight=Path.Combine(work,"page-errors",WebProjectPackage.Relative(root,entry.file))+".txt";
                if(File.Exists(preflight)){warnings.Add(entry.route+" 未能打包。"+File.ReadAllText(preflight));continue;}
                string folder=captured.Count==0?"":"Scenes/Entry"+(i+1).ToString("D3")+"/";
                entry.folder=folder;
                string capture=Path.Combine(package,folder+"Capture");
                if(jobs.Count>1)log("正在采集场景入口 "+(i+1)+"/"+jobs.Count+"  "+entry.route+" "+entry.label);
                var pages=jobs.Where(j=>j.steps.Length==0).Select(j=>j.route).ToArray();
                var plan=json.Serialize(new{pages,entry.route,entry.steps,entry.target});
                try{
                    string suffix=entry.route.Substring(PageRoute(root,entry.file).Length);
                    using(var host=new CaptureHost(root,entry.file,capture,work,log,size,plan,suffix))entry.title=host.Run(work);
                    entry.stats=ReadManifest(capture,"stats.json",json);
                    object queryModes;
                    if(entry.steps.Length==0 && entry.route==PageRoute(root,entry.file) && entry.stats.TryGetValue("queryModes",out queryModes)){
                        foreach(string query in (queryModes as object[]??new object[0]).OfType<string>().Distinct().Take(12)){
                            if(!Regex.IsMatch(query,@"^\?[A-Za-z0-9.!~*'()%_-]+=[A-Za-z0-9.!~*'()%_-]*$"))continue;
                            string route=entry.route+query;
                            if(jobs.Any(j=>j.route==route)||jobs.Count>=files.Length+64)continue;
                            jobs.Add(new SceneEntry{file=entry.file,route=route,label=(entry.title??fallback)+" ("+Uri.UnescapeDataString(query.Substring(1))+")"});
                        }
                    }
                    entry.ui=ReadManifest(capture,"native-interactions.json",json);
                    object discovered;
                    if(entry.ui!=null && entry.ui.TryGetValue("sceneRoutes",out discovered)){
                        foreach(string route in (discovered as object[]??new object[0]).OfType<string>()){
                            if(route.Length>1024 || !route.StartsWith("/",StringComparison.Ordinal) || jobs.Any(j=>j.route==route))continue;
                            SceneEntry owner;
                            if(!routesByFile.TryGetValue(route.Split('?','#')[0],out owner))continue;
                            if(jobs.Count(j=>j.steps.Length==0)>=files.Length+64){warnings.Add("运行时导航入口超过采集上限："+route);continue;}
                            jobs.Add(new SceneEntry{file=owner.file,route=route});
                        }
                    }
                    var navigation=entry.stats.ContainsKey("navigation")?entry.stats["navigation"] as Dictionary<string,object>:null;
                    entry.key=Field(navigation,"key");
                    entry.links=Rows(navigation,"links");
                    if(navigation!=null && navigation.ContainsKey("warnings"))
                        warnings.AddRange((navigation["warnings"] as object[]??new object[0]).OfType<string>());
                    foreach(var link in entry.links){
                        string target=Field(link,"target");
                        if(target.Length==0 || target==entry.key || captured.Any(c=>c.route==entry.route && c.key==target) ||
                            jobs.Any(j=>j.route==entry.route&&j.target==target))continue;
                        if(jobs.Count(j=>j.steps.Length!=0)>=48){warnings.Add("同页可切换场景超过 48 个，本次未展开其余分支。");continue;}
                        jobs.Add(new SceneEntry{file=entry.file,route=entry.route,target=target,label=Field(link,"title"),
                            steps=entry.steps.Concat(new[]{Field(link,"selector")}).ToArray()});
                    }
                }catch(Exception ex){
                    if(!SourceError(ex))throw;
                    if(jobs.Count==1)throw new SourceCaptureFailure(ex.Message,ex);
                    string message=entry.route+" "+entry.label+" 未能生成场景。"+ex.Message;
                    warnings.Add(message);log(message);continue;
                }
                if(!String.IsNullOrWhiteSpace(entry.label))entry.title=entry.label;
                if(recovery || String.IsNullOrWhiteSpace(entry.title) || entry.title==Path.GetFileName(root))
                    entry.title=i==0?fallback:Path.GetFileNameWithoutExtension(entry.file);
                string stem=entry.title.Trim();
                foreach(char c in Path.GetInvalidFileNameChars())stem=stem.Replace(c,'_');
                stem=stem.Trim().TrimEnd('.');
                if(stem.Length>75)stem=stem.Substring(0,75).TrimEnd('.');
                if(stem.Length==0)stem="ConvertedScene";
                if(Regex.IsMatch(stem,@"^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)",RegexOptions.IgnoreCase))stem="_"+stem;
                entry.output=stem;
                for(int n=2;!titles.Add(entry.output);n++)entry.output=stem+" ("+n+")";
                captured.Add(entry);
                File.WriteAllText(Path.Combine(capture,"scene-title.txt"),entry.title,Utf8);
            }
            if(!captured.Any(e=>Count(e.stats,"geometries")>0 ||
                (Field(e.stats,"navigationPage").Equals("true",StringComparison.OrdinalIgnoreCase)&&Rows(e.ui,"elements").Length>0)))
                throw new SourceCaptureFailure("入口没有产生可绘制的 Three.js 网格或可编辑的 HTML 界面。"+String.Join("\n",warnings),null);
            var routes=captured.Select(e=>new {folder=e.folder,title=e.output,route=e.route,primary=e.steps.Length==0,
                links=e.links.Select(l=>new{input=Field(l,"input"),to=captured.Find(t=>t.route==e.route&&t.key==Field(l,"target"))})
                    .Where(l=>l.to!=null).Select(l=>new{l.input,title=l.to.output}).ToArray()}).ToArray();
            File.WriteAllText(Path.Combine(package,"scene-catalog.json"),json.Serialize(new{scenes=routes}),Utf8);
            return captured;
        }
    }
}
