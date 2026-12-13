using System;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;

namespace ThreeToUnity
{
    internal sealed class OutputSize
    {
        public readonly int Width,Height;
        public OutputSize(int width,int height)
        {
            if(width<240||height<240||width>8192||height>8192||(long)width*height>33554432)
                throw new ArgumentException("宽、高须为 240 到 8192 之间的整数，画面不超过 3355 万像素。");
            Width=width;Height=height;
        }
        public override string ToString(){return Width+" × "+Height;}
    }
    internal sealed class SceneJob
    {
        internal string Source,Output,ProjectName,Pipeline;
        internal string Language;
        internal UnityInstall Editor;
        internal bool Create;
        internal OutputSize Size;
        internal static bool SupportedFile(string file)
        {
            return Regex.IsMatch(file,@"\.(?:zip|[mc]?[jt]sx?|html?)$",RegexOptions.IgnoreCase);
        }
        static bool Contains(string folder,string path){
            return (path.TrimEnd('\\')+"\\").StartsWith(folder.TrimEnd('\\')+"\\",StringComparison.OrdinalIgnoreCase);
        }
        internal ConversionResult Run(Action<string> progress)
        {
            if(String.IsNullOrWhiteSpace(Source)||!Directory.Exists(Source)&&!(File.Exists(Source)&&SupportedFile(Source)))
                throw new ArgumentException("请先选择 Three.js 源码、HTML、ZIP 或项目文件夹。");
            if(String.IsNullOrWhiteSpace(Output)||File.Exists(Output))
                throw new ArgumentException(Create?"请设置新工程的存放位置。":"请选择已有 Unity 工程的根目录。");
            var source=UnityAutomation.ExpandProjectPath(Source);
            var project=UnityAutomation.ExpandProjectPath(Output);
            var target=Create?Path.GetFullPath(Path.Combine(project,ProjectName)):project;
            if(Directory.Exists(source)&&Contains(source,target))
                throw new ArgumentException("Unity 工程不能放在待转换的源码文件夹内，请另选存放位置。");

            progress("源项目  "+source);
            progress("画面尺寸  "+Size);
            if(Create){
                project=UnityProjects.Create(project,ProjectName,Editor,Pipeline,progress);
            }else{
                if(UnityProjects.VersionAt(project).Length==0)throw new ArgumentException("此目录没有 Unity 工程。请选中包含 Assets 和 ProjectSettings 的目录，或切换到新建工程。");
                var dir=new DirectoryInfo(project);
                while(dir!=null&&!UnityProjects.IsProject(dir.FullName))dir=dir.Parent;
                if(dir==null)throw new InvalidDataException("未找到已有工程。");
                project=dir.FullName;
            }
            progress("目标工程  "+project);
            try{return Exporter.Convert(source,project,progress,Size,Language);}
            catch{
                if(Create)progress("已保留新工程，检查错误后可通过“已有工程”重试。工程目录  "+project);
                throw;
            }
        }
    }
}
