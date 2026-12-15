using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;

namespace ThreeToUnity
{
    internal static partial class WebProjectPackage
    {
        internal static readonly Encoding Utf8 = new UTF8Encoding(false);
        internal static readonly Regex Scripts = new Regex(@"<!--[\s\S]*?(?:-->|$)|<script\b(?<attrs>(?:[^'""<>]|'[^']*'|""[^""]*"")*)>(?<body>[\s\S]*?)</script\s*>",RegexOptions.IgnoreCase,TimeSpan.FromSeconds(5));
        private static readonly Regex Attribute = new Regex(@"(?<key>[^\s=/>]+)(?:\s*=\s*(?:""(?<v>[^""]*)""|'(?<v>[^']*)'|(?<v>[^\s>]+)))?",RegexOptions.IgnoreCase);
        private static readonly HashSet<string> Skip = new HashSet<string>(new[]{"node_modules",".git","__MACOSX","Library","obj","Temp","ProjectSettings","Logs","UserSettings","__pycache__","coverage"},StringComparer.OrdinalIgnoreCase);
        private static readonly HashSet<string> Assets = new HashSet<string>(
            (".html .htm .css .js .mjs .cjs .ts .tsx .jsx .mts .cts .json .map .txt .xml .svg .png .jpg .jpeg .gif .webp .avif .ico .bmp .tga .tif .tiff .hdr .exr .dds .pvr .ktx .ktx2 .basis .bin .wasm .data .mem .bundle .glb .gltf .drc .fbx .obj .mtl .ply .stl .dae .bvh .3ds .usdz .vrm .lwo .vox .splat .spz .zip .gz .br .msh .mesh .meshopt .atlas .lut .cube .dat .mp3 .wav .ogg .oga .opus .flac .aac .m4a .mp4 .m4v .webm .ogv .mov .vtt .ttf .otf .woff .woff2 .eot .wgsl .glsl .frag .vert .vs .fs .webmanifest .manifest .csv .yaml .yml .lottie .riv .cur").Split(' '),StringComparer.OrdinalIgnoreCase);
        private static readonly string[] ReadyDirectories = {"dist","build","out","public"};
        internal static string Attr(string attrs,string key)
        {
            foreach(Match m in Attribute.Matches(attrs)) if(m.Groups["key"].Value.Equals(key,StringComparison.OrdinalIgnoreCase))return WebUtility.HtmlDecode(m.Groups["v"].Value);
            return null;
        }
        internal static string Relative(string root,string path)
        {
            string prefix=Path.GetFullPath(root).TrimEnd('\\')+"\\";
            path=Path.GetFullPath(path);
            if(!path.StartsWith(prefix,StringComparison.OrdinalIgnoreCase))throw new InvalidDataException("引用超出网页工程目录。");
            return path.Substring(prefix.Length).Replace('\\','/');
        }
        internal static string ToUrl(string file,string target)
        {
            string value=new Uri(Path.GetFullPath(file)).MakeRelativeUri(new Uri(Path.GetFullPath(target))).ToString();
            return value.StartsWith("../",StringComparison.Ordinal)?value:"./"+value;
        }
        internal static bool External(string url)
        {
            return string.IsNullOrWhiteSpace(url)||url.StartsWith("#")||url.StartsWith("//")||Regex.IsMatch(url,@"^[a-z][a-z\d+.-]*:",RegexOptions.IgnoreCase);
        }
        internal static string Local(string root,string page,string url)
        {
            if(External(url))return null;
            string segment=Uri.UnescapeDataString(url.Split('?','#')[0]).Replace('/','\\');
            if(segment.Length==0)return null;
            string full=Path.GetFullPath(Path.Combine(segment.StartsWith("\\")?root:Path.GetDirectoryName(page),segment.TrimStart('\\')));
            Relative(root,full);
            return full;
        }
        internal static IEnumerable<string> Files(string root)
        {
            var folders=new Stack<string>();folders.Push(root);
            while(folders.Count>0){
                string parent=folders.Pop();
                foreach(string name in Directory.EnumerateFileSystemEntries(parent)){
                    string leaf=Path.GetFileName(name);
                    // An OBJ model collection can share its directory name with a .NET intermediate directory.
                    bool modelFolder=leaf.Equals("obj",StringComparison.OrdinalIgnoreCase)&&
                        !Directory.EnumerateFiles(parent,"*.*proj").Any();
                    if(leaf.StartsWith(".",StringComparison.Ordinal)||(Skip.Contains(leaf)&&!modelFolder))continue;
                    FileAttributes flags=File.GetAttributes(name);
                    if((flags & (FileAttributes.ReparsePoint|FileAttributes.System))!=0)continue;
                    if((flags&FileAttributes.Directory)!=0)folders.Push(name);else yield return name;
                }
            }
        }
        private static bool Html(string file){return Regex.IsMatch(file,@"\.html?$",RegexOptions.IgnoreCase);}
        private static bool Script(string file){return Regex.IsMatch(file,@"\.[cm]?[jt]sx?$",RegexOptions.IgnoreCase)&&!file.EndsWith(".d.ts",StringComparison.OrdinalIgnoreCase);}
        private static string DefaultPage(string root)
        {
            foreach(string name in new[]{"index.html","index.htm"})if(File.Exists(Path.Combine(root,name)))return Path.Combine(root,name);
            return null;
        }
        private static bool HasRuntime(string file)
        {
            if(!File.Exists(file)||new FileInfo(file).Length>7000000)return false;
            string js=File.ReadAllText(file);
            return Regex.IsMatch(js,@"(?:new\s+(?:THREE\.)?(?:WebGLRenderer|WebGPURenderer)\b|(?:createRoot|ReactDOM\.render)\s*\(|document\.(?:body|querySelector|getElementById|createElement)\b)")
                && !Regex.IsMatch(Path.GetFileName(file),@"^(?:vite|rollup|webpack|eslint)\.config\.",RegexOptions.IgnoreCase);
        }
        private static bool IsWebFile(string path)
        {
            string name=Path.GetFileName(path);
            if(Regex.IsMatch(name,@"^(?:(?:vite|webpack|rollup|eslint|postcss|tailwind)\.config\.|(?:package-lock|npm-shrinkwrap|package|tsconfig(?:\..*)?|jsconfig)\.json$)",RegexOptions.IgnoreCase))return false;
            return Assets.Contains(Path.GetExtension(path))||name.StartsWith("LICENSE",StringComparison.OrdinalIgnoreCase)||
                Regex.IsMatch(path.Replace('\\','/'),@"/(?:assets|textures|models|fonts|sounds|audio|shaders|images)/",RegexOptions.IgnoreCase);
        }
        private static bool PublicAsset(string path)
        {
            string name=Path.GetFileName(path);
            return !name.StartsWith(".")&&!Regex.IsMatch(name,@"^(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|(?:pnpm-lock|yarn\.lock).*)$|\.(?:pfx|p12|pem|key|csproj|sln|exe|dll|pdb|cmd|bat|ps1)$",RegexOptions.IgnoreCase);
        }
        private static bool PrebuiltPublic(string path)
        {
            if(!File.Exists(path))return false;
            string html=File.ReadAllText(path);
            if(html.IndexOf("%PUBLIC_URL%",StringComparison.OrdinalIgnoreCase)>=0)return false;
            foreach(Match m in Scripts.Matches(html)){
                var src=Attr(m.Groups["attrs"].Value,"src");
                if(!External(src)){
                    try{if(!File.Exists(Local(Path.GetDirectoryName(path),path,src)))return false;}
                    catch(InvalidDataException){return false;}
                }
            }
            return true;
        }
        private static string Find(string source,out string root,out bool ready,out bool single)
        {
            source=Path.GetFullPath(source);
            single=File.Exists(source); ready=false;
            root=single?Path.GetDirectoryName(source):source;
            if(single)return Html(source)||(Script(source)&&HasRuntime(source))?source:null;
            if(!Directory.Exists(root))return null;
            // Ignore ordinary archive wrappers. A readme beside the actual project is common.
            for(int depth=0;depth<12;depth++){
                if(DefaultPage(root)!=null||File.Exists(Path.Combine(root,"package.json")))break;
                var ds=Directory.GetDirectories(root).Where(d=>!Path.GetFileName(d).StartsWith(".")&&!Skip.Contains(Path.GetFileName(d)) && (File.GetAttributes(d)&FileAttributes.ReparsePoint)==0).ToArray();
                if(ds.Length!=1||Directory.GetFiles(root).Any(f=>Html(f)||Script(f)))break;
                root=ds[0];
            }
            string top=DefaultPage(root);
            foreach(string dir in ReadyDirectories){
                string built=Path.Combine(root,dir), page=DefaultPage(built);
                if(page==null)continue;
                if(dir=="public"&&(top!=null||!PrebuiltPublic(page)))continue;
                ready=true;root=built;return page;
            }
            if(top!=null){ready=ReadyDirectories.Contains(new DirectoryInfo(root).Name,StringComparer.OrdinalIgnoreCase);return top;}
            string baseDir=root;
            var pages=Files(root).Where(Html).OrderBy(f=>Regex.IsMatch(Relative(baseDir,f),@"(?:^|/)(?:doc[s]?|test[s]?|vendor)(?:/|$)",RegexOptions.IgnoreCase)?1:0)
                .ThenBy(f=>Relative(baseDir,f).Count(c=>c=='/')).ThenBy(f=>!Path.GetFileName(f).Equals("index.html",StringComparison.OrdinalIgnoreCase)).ThenBy(f=>f,StringComparer.OrdinalIgnoreCase).ToArray();
            if(pages.Length>0){
                // A launcher script beside a complete static site can stop the wrapper
                // scan above. Use the document's mount when root-relative references
                // resolve there, without breaking pages that share a parent asset tree.
                string page=pages[0], mount=Path.GetDirectoryName(page);
                if(pages.Length==1&&mount!=root&&!HasLink(root,page)&&!File.Exists(Path.Combine(root,"package.json"))){
                    string markup=File.ReadAllText(page);
                    var paths=Regex.Matches(markup,@"\b(?:href|src)\s*=\s*['""]/(?!/)([^'""]+)['""]",RegexOptions.IgnoreCase)
                        .Cast<Match>().Select(m=>m.Groups[1].Value.Split('?','#')[0]).Where(s=>s.Length>0&&!s.Contains("..")&&!s.Contains(":")&&!s.Contains("\\")).ToArray();
                    if(paths.Length>0&&!Regex.IsMatch(markup,@"['""]\.\./")&&
                        paths.Any(p=>File.Exists(Path.Combine(mount,p)))&&!paths.Any(p=>File.Exists(Path.Combine(baseDir,p))))root=mount;
                }
                return page;
            }
            foreach(string stem in new[]{"src/main","src/index","main","index","app","src/app"})
                foreach(string ext in new[]{".tsx",".ts",".jsx",".js",".mjs"}){string f=Path.Combine(root,stem+ext);if(HasRuntime(f))return f;}
            // Loose project archives often contain just an author-named entry script.
            // A renderer plus a driving call identifies a self-starting app more reliably
            // than the name of any object, model, or demo.
            var looseEntries=Files(root).Where(Script).Where(f=>!Regex.IsMatch(Relative(baseDir,f),
                @"(?:^|/)(?:docs?|tests?|vendor|lib|libraries|three)(?:/|$)|(?:\.min|\.test|\.spec)\.[cm]?[jt]sx?$",RegexOptions.IgnoreCase))
                .Where(f=>new FileInfo(f).Length<=7000000).Select(f=>new{file=f,code=File.ReadAllText(f)})
                .Where(x=>Regex.IsMatch(x.code,@"\bnew\s+(?:[\w$]+\s*\.\s*)?(?:WebGLRenderer|WebGPURenderer)\s*\(")
                    && Regex.IsMatch(x.code,@"\.\s*(?:render|renderAsync|setAnimationLoop)\s*\("))
                .OrderBy(x=>Relative(baseDir,x.file).Count(c=>c=='/')).ThenBy(x=>x.file,StringComparer.OrdinalIgnoreCase)
                .Select(x=>x.file).FirstOrDefault();
            if(looseEntries!=null)return looseEntries;
            return null;
        }
        // A selected loose HTML/JS file can reside in Downloads or Desktop. Follow its local
        // resource graph and customary asset folders rather than exporting unrelated files.
        private static IEnumerable<string> LooseFiles(string root,string page)
        {
            var seen=new HashSet<string>(StringComparer.OrdinalIgnoreCase);var queue=new Queue<string>();queue.Enqueue(page);
            foreach(string name in new[]{"assets","textures","models","fonts","sounds","audio","shaders","images","public"}){
                string dir=Path.Combine(root,name);
                if(Directory.Exists(dir)&&(File.GetAttributes(dir)&FileAttributes.ReparsePoint)==0)foreach(string f in Files(dir))queue.Enqueue(f);
            }
            // A bare module specifier is resolved relative to its declaring map, even in
            // nested JS files. Only stage referenced local files under the selected root.
            var prefixes=new List<KeyValuePair<string,string>>();
            if(Html(page))foreach(Match script in Scripts.Matches(File.ReadAllText(page))){
                if(!String.Equals(Attr(script.Groups["attrs"].Value,"type"),"importmap",StringComparison.OrdinalIgnoreCase))continue;
                var map=WebPackageDependencies.Json(script.Groups["body"].Value);
                var imports=new[]{WebPackageDependencies.Dict(map,"imports")}.Concat(
                    WebPackageDependencies.Dict(map,"scopes").Values.OfType<Dictionary<string,object>>());
                foreach(var table in imports)foreach(var pair in table){
                    var url=pair.Value as string;
                    if(pair.Key.Length>0 && pair.Key.EndsWith("/",StringComparison.Ordinal) && !External(url) &&
                       url.EndsWith("/",StringComparison.Ordinal))prefixes.Add(new KeyValuePair<string,string>(pair.Key,url));
                }
            }
            var refs=new Regex(@"(?:[""'](?<u>[^""'\r\n<>]{1,500})[""']|url\(\s*(?<u>[^'""()\r\n]{1,500})\s*\)|(?:src|href)\s*=\s*(?<u>[^\s<>""']+))",RegexOptions.IgnoreCase,TimeSpan.FromSeconds(4));
            while(queue.Count>0){
                string f=queue.Dequeue();if(!seen.Add(f)||!File.Exists(f)||!PublicAsset(f)||HasLink(root,f))continue;
                yield return f;
                if(!Regex.IsMatch(f,@"\.(?:html?|[cm]?[jt]sx?|css|json|gltf|mtl|svg)$",RegexOptions.IgnoreCase)||new FileInfo(f).Length>16000000)continue;
                foreach(Match m in refs.Matches(File.ReadAllText(f))){
                    string u=WebUtility.HtmlDecode(m.Groups["u"].Value.Trim());
                    if(External(u)||u.IndexOfAny(new[]{'*','<','>','|','\0','\\'})>=0)continue;
                    foreach(var prefix in prefixes){
                        if(!u.StartsWith(prefix.Key,StringComparison.Ordinal)||u.Length==prefix.Key.Length)continue;
                        try{
                            var mapped=Local(root,page,prefix.Value+u.Substring(prefix.Key.Length));
                            if(mapped!=null && File.Exists(mapped))queue.Enqueue(mapped);
                        }catch(Exception ex){if(!(ex is ArgumentException||ex is NotSupportedException||ex is InvalidDataException||ex is PathTooLongException))throw;}
                    }
                    string local;
                    try{local=Local(root,f,u);}catch(Exception ex){if(ex is ArgumentException||ex is NotSupportedException||ex is InvalidDataException||ex is PathTooLongException)continue;throw;}
                    if(local==null)continue;
                    if(File.Exists(local))queue.Enqueue(local);
                    else if(Path.GetExtension(local)=="")foreach(var e in new[]{".ts",".tsx",".js",".mjs",".jsx","/index.js","/index.ts"})if(File.Exists(local+e)){queue.Enqueue(local+e);break;}
                }
            }
        }
        internal static bool HasLink(string root,string file)
        {
            for(string p=file;p!=null;p=Path.GetDirectoryName(p)){
                if((File.Exists(p)||Directory.Exists(p))&&(File.GetAttributes(p)&FileAttributes.ReparsePoint)!=0)return true;
                if(p.Equals(root,StringComparison.OrdinalIgnoreCase))return false;
            }
            return true;
        }
        internal static void Copy(string source,string to)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(to));
            File.Copy(source,to,true);
            // File.Copy preserves ReadOnly. The capture pipeline rewrites staged HTML and scripts.
            FileAttributes flags=File.GetAttributes(to);
            if((flags&FileAttributes.ReadOnly)!=0)File.SetAttributes(to,flags&~FileAttributes.ReadOnly);
        }
        public static bool TryPrepare(string source,string work,Action<string> log,out string hostRoot,out string entry,out string title,bool fromArchive=false)
        {
            hostRoot=null;entry=null;title=null;
            string root;bool ready,single;
            string page=Find(source,out root,out ready,out single);
            if(page==null)return false;
            if(HasLink(root,page))throw new InvalidDataException("网页入口包含符号链接。");
            string stage=Path.Combine(work,"web-site");
            Directory.CreateDirectory(stage);
            string pageRel=Relative(root,page);
            log("已定位网页入口  "+page+(ready?"（静态发布目录）":""));
            long total=0;int count=0;
            bool fullSite=fromArchive||ready||ReadyDirectories.Contains(new DirectoryInfo(root).Name,StringComparer.OrdinalIgnoreCase);
            foreach(string file in single?LooseFiles(root,page):Files(root).Where(f=>fullSite?PublicAsset(f):IsWebFile(f))){
                if(++count>100000||(total+=new FileInfo(file).Length)>4L*1024*1024*1024)throw new InvalidDataException("网页资源超过打包容量限制。");
                Copy(file,Path.Combine(stage,Relative(root,file)));
            }
            // Vite serves files from public/ at site root, including binary assets fetched by JS.
            string publicDir=Path.Combine(root,"public");
            if(!ready&&Directory.Exists(publicDir)&&!HasLink(root,publicDir))foreach(string file in Files(publicDir).Where(PublicAsset)){
                string to=Path.Combine(stage,Relative(publicDir,file));if(!File.Exists(to))Copy(file,to);
            }
            string builtPage=Path.Combine(stage,pageRel);
            if(!Html(page)){
                string js=File.ReadAllText(page);
                bool module=Regex.IsMatch(js,@"(?:^|\n|;)\s*(?:import|export)\b|\brequire\s*\(\s*[""']")||Regex.IsMatch(page,@"\.(?:tsx?|jsx|[cm]js|[cm]ts)$",RegexOptions.IgnoreCase);
                builtPage=Path.Combine(stage,"index.html");
                string url=ToUrl(builtPage,Path.Combine(stage,pageRel));
                string tag="<script "+(module?"type=\"module\" ":"")+"src=\""+WebUtility.HtmlEncode(url)+"\"></script>";
                if(!module&&Regex.IsMatch(js,@"\bTHREE\.")){
                    var literal=new System.Web.Script.Serialization.JavaScriptSerializer().Serialize(url);
                    tag="<script type=\"module\">import * as THREE from 'three';window.THREE=THREE;const s=document.createElement('script');s.src="+literal+";document.head.appendChild(s);</script>";
                }
                File.WriteAllText(builtPage,"<!doctype html><html><head><meta charset=\"utf-8\"><style>html,body{margin:0;height:100%}canvas{display:block}</style></head><body><div id=\"app\"><div id=\"root\"></div></div>"+tag+"</body></html>",Utf8);
            }
            if(!ready && Relative(root,page).Equals("public/index.html",StringComparison.OrdinalIgnoreCase)){
                string template=File.ReadAllText(builtPage).Replace("%PUBLIC_URL%","");
                string app=null;
                foreach(string stem in new[]{"index","main"})foreach(string extension in new[]{".tsx",".ts",".jsx",".js"}){
                    string candidate=Path.Combine(root,"src",stem+extension);
                    if(app==null&&HasRuntime(candidate))app=candidate;
                }
                if(app!=null && !Scripts.Matches(template).Cast<Match>().Any(s=>s.Groups["attrs"].Success&&Attr(s.Groups["attrs"].Value,"src")!=null)){
                    builtPage=Path.Combine(stage,"index.html");
                    string tag="<script type=\"module\" src=\""+WebUtility.HtmlEncode(ToUrl(builtPage,Path.Combine(stage,Relative(root,app))))+"\"></script>";
                    int pos=template.LastIndexOf("</body",StringComparison.OrdinalIgnoreCase);
                    template=pos<0?template+tag:template.Insert(pos,tag);
                    File.WriteAllText(builtPage,template,Utf8);
                }
            }
            NativeSourceActions.Prepare(stage,work,log);
            PreparePageProjects(root,stage,builtPage,work,ready,log);
            string markup=File.ReadAllText(builtPage);
            Match match=Regex.Match(markup,@"<title\b[^>]*>([\s\S]*?)</title\s*>",RegexOptions.IgnoreCase);
            title=match.Success?WebUtility.HtmlDecode(Regex.Replace(match.Groups[1].Value,@"\s+"," ").Trim()):Path.GetFileNameWithoutExtension(page);
            if(string.IsNullOrWhiteSpace(title)||title.Equals("index",StringComparison.OrdinalIgnoreCase))title=new DirectoryInfo(root).Name;
            string prefix=HostingPrefix(stage,builtPage,markup);
            hostRoot=stage;entry=builtPage;
            if(prefix.Length!=0){
                hostRoot=Path.Combine(work,"capture-site");
                string mount=Path.Combine(hostRoot,prefix.Replace('/',Path.DirectorySeparatorChar)).TrimEnd(Path.DirectorySeparatorChar);
                entry=Path.Combine(mount,Relative(stage,builtPage));
                Directory.CreateDirectory(Path.GetDirectoryName(mount));Directory.Move(stage,mount);
            }
            return true;
        }
        internal static IEnumerable<string> Pages(string root,string entry)
        {
            var seen=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            // ZIP entries use forward slashes. Directory enumeration returns the same
            // files with native separators, even for nested project roots.
            entry=Path.GetFullPath(entry);
            var pending=new Queue<string>();pending.Enqueue(entry);
            // A ZIP can contain independent, unlinked demos using shared scripts or assets.
            foreach(var file in Files(root).Where(Html).OrderBy(f=>f,StringComparer.OrdinalIgnoreCase)){
                string rel=Relative(root,file);
                if(Regex.IsMatch(rel,@"(?:^|/)(?:docs?|tests?|vendor|three-entry-[^/]*-vendor|examples/jsm)(?:/|$)",RegexOptions.IgnoreCase))continue;
                if(!file.Equals(entry,StringComparison.OrdinalIgnoreCase) && StandaloneScenePage(root,file))pending.Enqueue(file);
            }
            while(pending.Count>0){
                string file=Path.GetFullPath(pending.Dequeue());if(!seen.Add(file))continue;
                string markup=File.ReadAllText(file);
                foreach(Match match in Regex.Matches(markup,@"(?:\bhref\s*=\s*|\b(?:location|location\.href)\s*=\s*)[""'](?<url>[^""']+)[""']",RegexOptions.IgnoreCase)){
                    string link;
                    try{link=Local(root,file,match.Groups["url"].Value);}
                    catch(InvalidDataException){continue;}catch(ArgumentException){continue;}
                    catch(PathTooLongException){continue;}catch(NotSupportedException){continue;}
                    if(link!=null&&Directory.Exists(link))link=DefaultPage(link);
                    if(link!=null&&Html(link)&&File.Exists(link)&&!HasLink(root,link))pending.Enqueue(link);
                }
                yield return file;
            }
        }
        private static bool StandaloneScenePage(string root,string page)
        {
            if(new FileInfo(page).Length>4*1024*1024)return false;
            var pattern=new Regex(@"(?:\b(?:WebGLRenderer|WebGPURenderer|isWebGLRenderer)\b|\b(?:from|import)\s*[(]?\s*[""']three(?:/|[""'])|\bTHREE\s*\.\s*Scene\b)");
            var sources=new Queue<string>();
            foreach(Match block in Scripts.Matches(File.ReadAllText(page))){
                if(!block.Groups["attrs"].Success)continue;
                if(pattern.IsMatch(block.Groups["body"].Value))return true;
                string src=Attr(block.Groups["attrs"].Value,"src");
                if(!External(src))try{sources.Enqueue(Local(root,page,src));}catch(InvalidDataException){}
            }
            var seen=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            while(sources.Count>0 && seen.Count<96){
                string script=sources.Dequeue();
                if(!seen.Add(script) || !File.Exists(script) || HasLink(root,script) || new FileInfo(script).Length>9*1024*1024)continue;
                string code=File.ReadAllText(script);if(pattern.IsMatch(code))return true;
                foreach(Match m in Regex.Matches(code,@"\b(?:from|import)\s*\(?\s*[""'](?<path>\.{1,2}/[^'""\r\n]+)[""']"))
                    try{sources.Enqueue(Local(root,script,m.Groups["path"].Value));}catch(InvalidDataException){}
            }
            return false;
        }
        private static string HostingPrefix(string root,string page,string html)
        {
            var baseTag=Regex.Match(html,@"<base\b(?<attrs>[^>]+)>",RegexOptions.IgnoreCase);
            if(baseTag.Success){
                string href=Attr(baseTag.Groups["attrs"].Value,"href");
                if(href!=null&&Regex.IsMatch(href,@"^/(?:[a-z0-9_-]+/)+$",RegexOptions.IgnoreCase)&&!Directory.Exists(Path.Combine(root,href.Trim('/'))))
                    return href.TrimStart('/');
            }
            foreach(Match m in Regex.Matches(html,@"\b(?:src|href)\s*=\s*[""']/(?<path>[^/""'?#][^""'?#]*)[""']",RegexOptions.IgnoreCase)){
                string raw=m.Groups["path"].Value;
                if(File.Exists(Path.Combine(root,raw)))continue;
                string[] parts=raw.Split('/');
                for(int i=1;i<parts.Length;i++)if(parts.Take(i).All(p=>Regex.IsMatch(p,@"^[\w.-]+$")&&p!=".."&&p!=".")&&File.Exists(Path.Combine(root,string.Join("/",parts.Skip(i)))))return string.Join("/",parts.Take(i))+"/";
            }
            return "";
        }
    }
}
