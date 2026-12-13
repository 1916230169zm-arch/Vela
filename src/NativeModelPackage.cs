using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

namespace ThreeToUnity
{
    internal static class NativeModelPackage
    {
        private static readonly HashSet<string> Models = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
            ".gltf",".glb",".obj",".fbx",".dae",".ply",".stl",".3mf",".3ds"
        };
        private static readonly HashSet<string> Resources = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
            ".bin",".buffer",".drc",".meshopt",".mtl",".png",".jpg",".jpeg",".webp",".avif",".gif",".bmp",".tga",".dds",".ktx2",".basis",".hdr",".exr"
        };

        private static bool ModelFile(string file)
        {
            string ext=Path.GetExtension(file);
            if(Models.Contains(ext))return true;
            if(!String.Equals(ext,".json",StringComparison.OrdinalIgnoreCase))return false;
            using(var stream=File.OpenText(file)){
                var head=new char[8192];
                var text=new string(head,0,stream.ReadBlock(head,0,head.Length));
                return Regex.IsMatch(text,@"""metadata""\s*:\s*\{[^{}]{0,1024}""type""\s*:\s*""Object""",RegexOptions.IgnoreCase);
            }
        }

        public static bool Prepare(string entry,string work,out string site,out string page)
        {
            site=null;page=null;
            if (!Directory.Exists(entry))return false;
            string[] files=WebProjectPackage.Files(entry).ToArray();
            string[] models=files.Where(ModelFile).OrderBy(f=>f,StringComparer.OrdinalIgnoreCase).ToArray();
            if(models.Length==0)return false;
            var chosen=new HashSet<string>(models,StringComparer.OrdinalIgnoreCase);
            site=Path.Combine(work,"models");
            foreach(var file in files){
                var ext=Path.GetExtension(file);
                if(!chosen.Contains(file) && !Resources.Contains(ext) &&
                    !Path.GetFileName(file).Equals("LICENSE",StringComparison.OrdinalIgnoreCase))continue;
                string dest=Path.Combine(site,WebProjectPackage.Relative(entry,file));
                Directory.CreateDirectory(Path.GetDirectoryName(dest));File.Copy(file,dest);
            }
            File.WriteAllText(Path.Combine(site,"models-list.json"),new JavaScriptSerializer().Serialize(models.Select(
                f=>WebProjectPackage.Relative(entry,f).Replace('\\','/')).ToArray()),WebProjectPackage.Utf8);
            page=Path.Combine(site,"preview.html");
            File.WriteAllText(page,"<!doctype html><html><head><meta charset=\"utf-8\"></head><body><script type=\"module\" src=\"/__three_unity__/capture/asset-preview.mjs\"></script></body></html>",WebProjectPackage.Utf8);
            return true;
        }
    }
}
