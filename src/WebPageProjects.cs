using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;

namespace ThreeToUnity
{
    internal static partial class WebProjectPackage
    {
        private static void PreparePageProjects(string root,string stage,string defaultPage,string work,bool ready,Action<string> log)
        {
            var pages=Pages(stage,defaultPage).ToArray();
            var projects=new Dictionary<string,List<string>>(StringComparer.OrdinalIgnoreCase);
            foreach(string page in pages){
                string origin=Path.GetDirectoryName(Path.Combine(root,Relative(stage,page)));
                while(!String.Equals(origin.TrimEnd('\\'),root.TrimEnd('\\'),StringComparison.OrdinalIgnoreCase)){
                    if(File.Exists(Path.Combine(origin,"package.json")))break;
                    origin=Path.GetDirectoryName(origin);
                    if(origin==null)throw new InvalidDataException("入口不在源码目录内："+page);
                }
                if(origin.TrimEnd('\\').Equals(root.TrimEnd('\\'),StringComparison.OrdinalIgnoreCase))origin=root;
                List<string> group;
                if(!projects.TryGetValue(origin,out group))projects.Add(origin,group=new List<string>());
                group.Add(page);
            }
            string[] scopes=projects.Keys.Where(p=>!p.Equals(root,StringComparison.OrdinalIgnoreCase))
                .Select(p=>Path.GetFullPath(Path.Combine(stage,Relative(root,p)))).OrderByDescending(p=>p.Length).ToArray();
            int ordinal=0;
            foreach(var project in projects){
                bool nested=!root.Equals(project.Key,StringComparison.OrdinalIgnoreCase);
                string site=nested?Path.GetFullPath(Path.Combine(stage,Relative(root,project.Key))):stage;
                string scratch=nested?Path.Combine(work,"page-project-"+(++ordinal)):work;
                Directory.CreateDirectory(scratch);
                Func<string,bool> owns=file=>{
                    string closest=scopes.FirstOrDefault(dir=>file.StartsWith(dir+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase));
                    return nested?String.Equals(closest,site,StringComparison.OrdinalIgnoreCase):closest==null;
                };
                if(nested){
                    string pub=Path.Combine(project.Key,"public");
                    if(Directory.Exists(pub)&&!HasLink(root,pub)){
                        foreach(string asset in Files(pub).Where(PublicAsset)){
                            string dest=Path.Combine(site,Relative(pub,asset));
                            if(!File.Exists(dest))Copy(asset,dest);
                        }
                    }
                }
                var bundler=new WebPackageModules(project.Key,site,scratch,log,ready&&!nested);
                try{
                    bundler.PrepareSources(owns);
                    foreach(string page in project.Value){
                        try{bundler.PreparePage(page);}
                        catch(InvalidDataException e){
                            if(pages.Length==1)throw;
                            RecordPageFailure(stage,work,page,e.Message,log);
                        }
                    }
                }catch(InvalidDataException e){
                    if(pages.Length==1)throw;
                    foreach(string page in project.Value)RecordPageFailure(stage,work,page,e.Message,log);
                }finally{bundler.Finish();}
                if(nested)MountAssetUrls(stage,site,owns);
            }
        }

        private static void RecordPageFailure(string stage,string work,string page,string message,Action<string> log){
            string path=Path.Combine(work,"page-errors",Relative(stage,page))+".txt";
            Directory.CreateDirectory(Path.GetDirectoryName(path));File.WriteAllText(path,message,Utf8);
            log("入口依赖未能打包  "+Relative(stage,page)+"  "+message);
        }

        // Mount each nested package's public and generated worker assets at its URL prefix.
        // Site-wide links and external URLs retain their authored destinations.
        private static void MountAssetUrls(string stage,string site,Func<string,bool> owns){
            string mount="/"+String.Join("/",Relative(stage,site).Replace('\\','/').Split('/').Select(Uri.EscapeDataString));
            var literal=new Regex(@"(?<q>[""'\x60])(?<p>/(?!/)[^""'\x60\\\r\n<>]{1,512})\k<q>|(?<css>url\(\s*)(?<p>/(?!/)[^\s""')\\]{1,512})(?<end>\s*\))",RegexOptions.IgnoreCase,TimeSpan.FromSeconds(5));
            var cache=new Dictionary<string,bool>(StringComparer.Ordinal);
            foreach(string file in Files(site).Where(f=>owns(f)&&Regex.IsMatch(f,@"\.(?:html?|[cm]?js|css|json)$",RegexOptions.IgnoreCase))){
                if(new FileInfo(file).Length>24*1024*1024)continue;
                string text=File.ReadAllText(file);
                string mapped=literal.Replace(text,m=>{
                    string url=m.Groups["p"].Value, raw=url.Split('#','?')[0];
                    if(raw.Length<2||raw.StartsWith(mount+"/",StringComparison.OrdinalIgnoreCase))return m.Value;
                    bool present;
                    if(!cache.TryGetValue(raw,out present)){
                        try{string target=Local(site,file,raw);present=target!=null&&(File.Exists(target)||Directory.Exists(target));}
                        catch(ArgumentException){present=false;}catch(IOException){present=false;}catch(NotSupportedException){present=false;}
                        catch(InvalidDataException){present=false;}
                        cache[raw]=present;
                    }
                    return present?m.Value.Insert(m.Groups["p"].Index-m.Index,mount):m.Value;
                });
                if(mapped!=text)File.WriteAllText(file,mapped,Utf8);
            }
        }
    }
}
