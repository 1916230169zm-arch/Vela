using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

namespace ThreeToUnity
{
    // Installs browser libraries as inert files. Project lifecycle scripts are never needed
    // for this resolver; esbuild reads the same package exports and browser conditions as usual.
    internal sealed class WebPackageDependencies
    {
        readonly string root,work;
        readonly Action<string> log;
        readonly Dictionary<string,object> manifest, locked;
        readonly HashSet<string> installing=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        int downloads;
        long bytes;
        internal WebPackageDependencies(string root,string work,Action<string> log){
            this.root=root;this.work=work;this.log=log;
            manifest=Read(Path.Combine(root,"package.json"));
            var lockfile=Read(Path.Combine(root,"package-lock.json"));
            locked=Dict(lockfile,"packages");
            if(locked.Count==0)foreach(var p in Dict(lockfile,"dependencies"))locked["node_modules/"+p.Key]=p.Value;
        }
        internal static Dictionary<string,object> Json(string s){
            return new JavaScriptSerializer{MaxJsonLength=64*1024*1024}.Deserialize<Dictionary<string,object>>(s)??new Dictionary<string,object>();
        }
        internal static Dictionary<string,object> Dict(Dictionary<string,object> d,string key){
            object val;return d!=null&&d.TryGetValue(key,out val)&&val is Dictionary<string,object>?(Dictionary<string,object>)val:new Dictionary<string,object>();
        }
        static string Str(Dictionary<string,object> d,string key){object v;return d!=null&&d.TryGetValue(key,out v)?v as string:null;}
        static Dictionary<string,object> Read(string path){return File.Exists(path)?Json(File.ReadAllText(path)):new Dictionary<string,object>();}
        internal static string Name(string spec){
            var m=Regex.Match(spec,@"^(?<n>(?:@[a-z0-9._-]+/)?[a-z0-9][a-z0-9._-]*)(?:/|$)",RegexOptions.IgnoreCase);
            return m.Success?m.Groups["n"].Value:null;
        }
        internal string Ensure(string name,string importer,string spec=null)
        {
            string local=Path.Combine(root,"node_modules",name);
            if(Directory.Exists(local)&&!WebProjectPackage.HasLink(root,local))return local;
            string range=Str(Dict(manifest,"dependencies"),name)??Str(Dict(manifest,"devDependencies"),name)??Str(Dict(manifest,"peerDependencies"),name);
            // Source directories that already shipped TypeScript can legitimately import a package
            // declared by a parent package. Resolve its declared range only within this project.
            if(importer!=null){
                string npmDir=Path.Combine(work,"node_modules")+Path.DirectorySeparatorChar;
                if(importer.StartsWith(npmDir,StringComparison.OrdinalIgnoreCase)){
                    for(string folder=Path.GetDirectoryName(importer);folder!=null&&folder.StartsWith(npmDir,StringComparison.OrdinalIgnoreCase);folder=Path.GetDirectoryName(folder)){
                        var packageFile=Path.Combine(folder,"package.json");
                        if(!File.Exists(packageFile))continue;
                        var dep=Read(packageFile);range=Str(Dict(dep,"dependencies"),name)??Str(Dict(dep,"peerDependencies"),name)??range;break;
                    }
                }
            }
            string rel="node_modules/"+name;
            if(name=="three"&&range==null&&!locked.ContainsKey(rel))range="0.170.0";
            if(range==null&&!locked.ContainsKey(rel))throw new InvalidDataException("代码引用了未提供的依赖 "+name+"。请在 package.json 中声明版本、附上本地 node_modules，或提供已构建的网页目录。");
            bool portableThree=name=="three"&&spec!=null&&!NeedsFullThree(spec);
            return Install(name,range,rel,0,portableThree);
        }
        private static bool NeedsFullThree(string spec){
            return !(spec=="three"||spec=="three/build/three.module.js"||spec.StartsWith("three/examples/jsm/")||spec.StartsWith("three/addons/"));
        }
        internal string ExactThree(string version,string subpath)
        {
            return Install("three",version,"web-cdn/"+version+"/node_modules/three",0);
        }

        // Keep the upstream tarball out of the distribution. Verify both fresh
        // downloads and cache hits, then extract into this job's isolated tree.
        const string ThreeFile="three-0.170.0.tgz";
        const string ThreeHash="sha512-FQK+LEpYc0fBD+J8g6oSEyyNzjp+Q7Ks1C568WWaoMRLW+TkNNWmenWeGgJjV105Gd+p/2ql1ZcjYvNiPZBhuQ==";
        static readonly object cacheLock=new object();
        static byte[] ThreeArchive(Action<string> progress){
            lock(cacheLock){
                var parent=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"Fanliduo","Vela","cache");
                var cache=Path.Combine(parent,ThreeFile);
                const int maxBytes=96*1024*1024;
                try{
                    var info=new FileInfo(cache);
                    if(info.Exists&&info.Length<=maxBytes){
                        byte[] cached=File.ReadAllBytes(cache);
                        Verify(ThreeHash,cached);
                        return cached;
                    }
                }catch(InvalidDataException){}catch(IOException){}catch(UnauthorizedAccessException){}
                progress("正在获取网页依赖  three@0.170.0");
                ServicePointManager.SecurityProtocol|=SecurityProtocolType.Tls12;
                byte[] packed;
                try{packed=Fetch("https://registry.npmjs.org/three/-/"+ThreeFile,maxBytes);}
                catch(WebException ex){throw new InvalidDataException("Could not download three@0.170.0. Connect to npm or provide the project's local Three.js files.",ex);}
                Verify(ThreeHash,packed);
                var temp=cache+"."+Guid.NewGuid().ToString("N")+".tmp";
                try{
                    Directory.CreateDirectory(parent);
                    File.WriteAllBytes(temp,packed);
                    if(File.Exists(cache))File.Replace(temp,cache,null);
                    else File.Move(temp,cache);
                }catch(IOException){}catch(UnauthorizedAccessException){}
                finally{
                    try{if(File.Exists(temp))File.Delete(temp);}
                    catch(IOException){}catch(UnauthorizedAccessException){}
                }
                return packed;
            }
        }
        internal static string PrepareThree(string work,Action<string> progress){
            string vendor=Path.Combine(work,"three");
            if(!Directory.Exists(vendor)){
                var folder=vendor+"-"+Guid.NewGuid().ToString("N");
                ExtractThree(folder,progress);
                Directory.Move(folder,vendor);
            }
            return vendor;
        }
        static void ExtractThree(string dest,Action<string> progress){
            var packed=ThreeArchive(progress);
            long size=0;
            Directory.CreateDirectory(dest);
            Extract(packed,dest,ref size);
        }
        string Install(string name,string range,string rel,int depth,bool portableThree=false)
        {
            if(depth>32||++downloads>350)throw new InvalidDataException("网页依赖树超出打包限制。");
            string dest=Path.Combine(work,rel.Replace('/','\\'));
            if(File.Exists(Path.Combine(dest,"package.json"))||!installing.Add(rel))return dest;
            var pin=Dict(locked,rel);
            string version=Str(pin,"version");
            if(name=="three"&&(version=="0.170.0"||(version==null&&Allows("0.170.0",range)&&
               Regex.IsMatch(range??"",@"^[~^=]?\s*0\.170(?:\.0)?$")))){
                ExtractThree(dest,log);return dest;
            }
            ServicePointManager.SecurityProtocol|=SecurityProtocolType.Tls12;
            string url=Str(pin,"resolved"),integrity=Str(pin,"integrity");
            try{
                if(!Registry(url)||string.IsNullOrWhiteSpace(integrity)||string.IsNullOrEmpty(version)){
                    string metadataUrl="https://registry.npmjs.org/"+name.Replace("/","%2f");
                    Dictionary<string,object> meta;
                    if(version!=null||Regex.IsMatch(range??"",@"^\d+\.\d+\.\d+(?:-[\w.-]+)?$")){
                        meta=FetchJson(metadataUrl+"/"+Uri.EscapeDataString(version??range));
                    }else{
                        var pack=FetchJson(metadataUrl);var versions=Dict(pack,"versions");
                        string published=Str(Dict(pack,"dist-tags"),range??"latest");
                        version=published??versions.Keys.Where(v=>Allows(v,range)).OrderByDescending(Parts).FirstOrDefault();
                        if(version==null)throw new InvalidDataException("依赖 "+name+" 的版本 "+range+" 无法从 npm 解析。");
                        meta=Dict(versions,version);
                    }
                    version=Str(meta,"version");var dist=Dict(meta,"dist");url=Str(dist,"tarball");
                    integrity=Str(dist,"integrity");if(integrity==null&&Str(dist,"shasum")!=null)integrity="hexsha1-"+Str(dist,"shasum");
                }
                if(!Registry(url)||string.IsNullOrEmpty(integrity))throw new InvalidDataException("依赖 "+name+" 缺少可验证的 npm 发布包。");
                log("正在获取网页依赖  "+name+"@"+version);
                byte[] packed=Fetch(url,96*1024*1024);
                Verify(integrity,packed);Directory.CreateDirectory(dest);Extract(packed,dest,ref bytes);
            }catch(WebException ex){
                if(portableThree){
                    ExtractThree(dest,log);
                    string reason="无法下载源码声明的 three@"+(version??range)+"，使用已校验的 three@0.170.0 尝试采集。版本差异可能影响几何和渲染。";
                    log(reason);File.AppendAllText(Path.Combine(work,"source-action-notes.txt"),reason+Environment.NewLine,WebProjectPackage.Utf8);
                    return dest;
                }
                throw new InvalidDataException("无法从 npm 获取 "+name+"@"+(version??range)+"。可附上本地依赖或构建后的网页目录。"+ex.Message,ex);
            }
            var actual=Read(Path.Combine(dest,"package.json"));
            if(Str(actual,"name")!=name||Str(actual,"version")!=version)throw new InvalidDataException("npm 依赖的名称或版本校验失败："+name);
            foreach(var child in Dict(actual,"dependencies")){
                string childRange=child.Value as string;
                if(childRange==null||Name(child.Key)!=child.Key)throw new InvalidDataException("不支持的 npm 依赖名称："+child.Key);
                string childRel=rel+"/node_modules/"+child.Key;
                // npm locks store the physical install layout. Check each ancestor's node_modules
                // to preserve hoisted and nested versions, while permitting cycles to reuse nodes.
                string parentRel=rel;
                while(!locked.ContainsKey(childRel)){
                    int sep=parentRel.LastIndexOf("/node_modules/",StringComparison.Ordinal);
                    string ancestor=sep<0?"node_modules/"+child.Key:parentRel.Substring(0,sep)+"/node_modules/"+child.Key;
                    if(locked.ContainsKey(ancestor)||Allows(Str(Read(Path.Combine(work,ancestor,"package.json")),"version"),childRange)){childRel=ancestor;break;}
                    if(sep<0)break;
                    parentRel=parentRel.Substring(0,sep);
                }
                Install(child.Key,childRange,childRel,depth+1);
            }
            return dest;
        }
        static Version Parts(string version){
            Version v;return Version.TryParse((version??"").Split('-','+')[0],out v)?v:new Version(0,0);
        }
        static bool Allows(string version,string range){
            if(string.IsNullOrEmpty(version)||string.IsNullOrWhiteSpace(range))return false;
            if(version==range||range=="*"||range.Equals("latest",StringComparison.OrdinalIgnoreCase))return true;
            if(version.Contains("-"))return false;
            foreach(string alt in range.Split(new[]{"||"},StringSplitOptions.None)){
                string[] terms=alt.Trim().Split(new[]{' '},StringSplitOptions.RemoveEmptyEntries);
                if(terms.Length>0&&terms.All(t=>Accept(Parts(version),t)))return true;
            }
            return false;
        }
        static bool Accept(Version version,string term){
            var m=Regex.Match(term,@"^(?<op>\^|~|>=|<=|>|<|=|v)?(?<a>\d+)(?:\.(?<b>\d+|x|\*))?(?:\.(?<c>\d+|x|\*))?$",RegexOptions.IgnoreCase);
            if(!m.Success)return term=="*"||term=="x";
            int a,b,c;
            if(!int.TryParse(m.Groups["a"].Value,out a))return false;
            bool minor=int.TryParse(m.Groups["b"].Value,out b),patch=int.TryParse(m.Groups["c"].Value,out c);
            var lo=new Version(a,b,c);
            switch(m.Groups["op"].Value){
                case ">=":return version>=lo;case ">":return version>lo;case "<":return version<lo;case "<=":return version<=lo;
                case "^":return version>=lo&&(a>0?version.Major==a:(!minor?version.Major==0:(b>0||!patch)?version.Major==0&&version.Minor==b:version==lo));
                case "~":return version>=lo&&version.Major==a&&(!minor||version.Minor==b);
                default:return version.Major==a&&(!minor||b==version.Minor)&&(!patch||c==version.Build);
            }
        }
        static bool Registry(string url){Uri u;return Uri.TryCreate(url,UriKind.Absolute,out u)&&u.Scheme=="https"&&u.Host.Equals("registry.npmjs.org",StringComparison.OrdinalIgnoreCase)&&u.IsDefaultPort;}
        static Dictionary<string,object> FetchJson(string url){return Json(Encoding.UTF8.GetString(Fetch(url,60*1024*1024)));}
        static byte[] Fetch(string url,int limit){
            var req=(HttpWebRequest)WebRequest.Create(url);
            req.Timeout=25000;req.ReadWriteTimeout=25000;req.AllowAutoRedirect=false;req.AutomaticDecompression=DecompressionMethods.GZip|DecompressionMethods.Deflate;req.Accept="application/vnd.npm.install-v1+json, application/json, */*";
            using(var response=req.GetResponse())using(var stream=response.GetResponseStream())using(var data=new MemoryStream()){
                if(response.ContentLength>limit)throw new InvalidDataException("npm 发布包超过大小限制。");
                byte[] buf=new byte[65536];int n;while((n=stream.Read(buf,0,buf.Length))>0){if(data.Length+n>limit)throw new InvalidDataException("npm 响应过大。");data.Write(buf,0,n);}
                return data.ToArray();
            }
        }
        static void Verify(string integrity,byte[] data){
            foreach(string item in integrity.Split(' ')){
                var pos=item.IndexOf('-');if(pos<0)continue;
                string alg=item.Substring(0,pos),sum=item.Substring(pos+1);
                using(HashAlgorithm hash=alg=="sha512"?(HashAlgorithm)SHA512.Create():alg=="sha256"?SHA256.Create():alg=="sha1"||alg=="hexsha1"?(HashAlgorithm)SHA1.Create():null){
                    if(hash==null)continue;var got=hash.ComputeHash(data);
                    if((alg=="hexsha1"?BitConverter.ToString(got).Replace("-","").ToLowerInvariant():Convert.ToBase64String(got))==sum)return;
                }
            }
            throw new InvalidDataException("npm 发布包完整性校验失败。");
        }
        static string SafeTarPath(string root,string name){
            string rel=name.Replace('\\','/').TrimEnd('/');
            if(rel.Length==0 ||rel.Split('/').Any(p=>p==""||p==".."||p=="."||p.EndsWith(".")||p.EndsWith(" ")||p.IndexOfAny(Path.GetInvalidFileNameChars())>=0||Regex.IsMatch(p,@"^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)",RegexOptions.IgnoreCase)))throw new InvalidDataException("依赖包路径无效。");
            string dest=Path.GetFullPath(Path.Combine(root,rel));WebProjectPackage.Relative(root,dest);return dest;
        }
        static void ReadExactly(Stream s,byte[] buffer,int n){
            int i=0;while(i<n){int j=s.Read(buffer,i,n-i);if(j<=0)throw new EndOfStreamException("npm 包不完整。");i+=j;}
        }
        static string Field(byte[] head,int p,int n){return Encoding.UTF8.GetString(head,p,n).TrimEnd('\0',' ');}
        static void Extract(byte[] packed,string dest,ref long bytes){
            using(var src=new GZipStream(new MemoryStream(packed),CompressionMode.Decompress)){
                byte[] h=new byte[512],buffer=new byte[65536];string extended=null;int count=0;
                while(true){
                    ReadExactly(src,h,512);if(h.All(b=>b==0))return;
                    if(++count>45000)throw new InvalidDataException("npm 包文件过多。");
                    string name=Field(h,0,100),prefix=Field(h,345,155);if(prefix.Length>0)name=prefix+"/"+name;
                    long len=Convert.ToInt64(Field(h,124,12).Trim(),8);
                    if(len<0||len>256L*1024*1024||(bytes+=len)>1024L*1024*1024)throw new InvalidDataException("npm 解包内容超过大小限制。");
                    byte kind=h[156];int pad=(int)((512-len%512)%512);
                    if(kind=='L'||kind=='x'){
                        if(len>65536)throw new InvalidDataException("npm 包的扩展路径过长。");
                        ReadExactly(src,buffer,(int)len);string value=Encoding.UTF8.GetString(buffer,0,(int)len).TrimEnd('\0');
                        var m=Regex.Match(value,@"(?:^|\n)\d+ path=([^\n]+)");extended=kind=='L'?value:m.Success?m.Groups[1].Value:null;
                    }else{
                        name=extended??name;extended=null;
                        Stream output=Stream.Null;
                        if((kind==0||kind=='0')&&name.Contains("/")){
                            string file=SafeTarPath(dest,name.Substring(name.IndexOf('/')+1));Directory.CreateDirectory(Path.GetDirectoryName(file));output=new FileStream(file,FileMode.CreateNew);
                        }
                        using(output)for(long left=len;left>0;){int n=(int)Math.Min(left,buffer.Length);ReadExactly(src,buffer,n);output.Write(buffer,0,n);left-=n;}
                    }
                    ReadExactly(src,buffer,pad);
                }
            }
        }
    }
}
