using System;
using System.IO;
using System.Security.Cryptography;
using System.Linq;

namespace ThreeToUnity
{
    internal static class NativeWorkerPackage
    {
        public static void InstallRuntime(string project)
        {
            string root=Path.Combine(project,"Assets","ThreeToUnityRuntime","Plugins","x86_64");
            Directory.CreateDirectory(root);
            Install("native-worker-dll",Path.Combine(root,"ThreeSourceWorker_1.dll"));
            Install("native-worker-license",Path.Combine(root,"ThreeSourceWorker_License-0.18.0.txt"));
        }
        static void Install(string resource,string path)
        {
            using(var source=Exporter.Resource(resource)){
                string temp=path+"."+Guid.NewGuid().ToString("N")+".tmp";
                try {
                    using(var output=File.Create(temp))source.CopyTo(output);
                    if(!File.Exists(path)){
                        try{File.Move(temp,path);return;}catch(IOException){if(!File.Exists(path))throw;}
                    }
                    using(var hash=SHA256.Create())
                    using(var prior=File.OpenRead(path))
                    using(var next=File.OpenRead(temp))
                        if(!hash.ComputeHash(prior).SequenceEqual(hash.ComputeHash(next)))
                            throw new IOException("现有 Unity 原生插件资源与转换器版本不同："+path);
                }finally{if(File.Exists(temp))File.Delete(temp);}
            }
        }
    }
}
