using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Markup;
using System.Windows.Media.Imaging;
using System.Windows.Threading;


namespace ThreeToUnity
{
    internal sealed partial class MainForm
    {
        public readonly Window Window;
        readonly DispatcherTimer notice = new DispatcherTimer { Interval = TimeSpan.FromSeconds(6) };
        UnityInstall[] installs = new UnityInstall[0];
        ConversionResult result;
        string source = "", autoName = "";
        bool running, scanning;
        T Get<T>(string name) where T: FrameworkElement { return (T)Window.FindName(name); }
        Button Btn(string name) { return Get<Button>(name); }
        TextBox Field(string name) { return Get<TextBox>(name); }
        ComboBox Combo(string name) { return Get<ComboBox>(name); }
        TextBlock Label(string name) { return Get<TextBlock>(name); }
        bool On(string name) { return Get<RadioButton>(name).IsChecked == true; }
        void Show(string name,bool show) { Get<FrameworkElement>(name).Visibility = show ? Visibility.Visible : Visibility.Collapsed; }
        static string Clean(string path) { return path.Trim().Trim('"').Trim(); }

        public MainForm(string[] paths, bool elevated)
        {
            var assembly = typeof(MainForm).Assembly;
            using (var stream = assembly.GetManifestResourceStream("studio-xaml"))
                Window = (Window)XamlReader.Load(stream);
            SynchronizationContext.SetSynchronizationContext(new DispatcherSynchronizationContext(Window.Dispatcher));
            using (var stream = assembly.GetManifestResourceStream("sail-photo"))
            {
                var image = new BitmapImage();
                image.BeginInit();
                image.CacheOption = BitmapCacheOption.OnLoad;
                image.StreamSource = stream;
                image.EndInit();
                image.Freeze();
                Get<Image>("Photo").Source = image;
            }
            var work = SystemParameters.WorkArea;
            double scale = Math.Min(1,Math.Min((work.Height-26)/Window.Height,(work.Width-26)/Window.Width));
            Window.MinWidth = Math.Min(Window.MinWidth,work.Width-8);
            Window.MinHeight = Math.Min(Window.MinHeight,work.Height-8);
            Window.Width *= scale;
            Window.Height *= scale;
            Window.Closing += (s,e) => {
                if(running){e.Cancel=true;Tell("正在生成场景。请等写入完成后再退出。");}
            };
            notice.Tick += delegate { HideNotice(); };
            Get<Border>("Notice").MouseDown += delegate { HideNotice(); };
            Btn("Min").Click += delegate { Window.WindowState = WindowState.Minimized; };
            Btn("Max").Click += delegate { ToggleMax(); };
            Btn("Close").Click += delegate { Window.Close(); };
            Get<Grid>("Handle").MouseLeftButtonDown += (s,e) => {
                if(e.ClickCount==2) ToggleMax();
                else if(e.LeftButton == MouseButtonState.Pressed) Window.DragMove();
            };
            Btn("Editors").Click += delegate { EditorMenu(); };
            Btn("SourcePick").Click += delegate { BrowseFile(); };
            Btn("FilePick").Click += delegate { BrowseFile(); };
            Btn("FolderPick").Click += delegate { BrowseFolder(null); };
            Btn("ExistingBrowse").Click += delegate { BrowseFolder("ExistingFolder"); };
            Btn("ParentBrowse").Click += delegate { BrowseFolder("ParentFolder"); };
            Btn("EditSource").Click += delegate {
                Field("PathEntry").Text = source;
                Show("Prompt",true);
                Get<Grid>("Settings").IsEnabled=false;
                Btn("Editors").IsEnabled=false;
                Btn("Locale").IsEnabled=false;
                Field("PathEntry").Focus();
                Field("PathEntry").SelectAll();
            };
            Btn("Dismiss").Click += delegate { Dismiss(false); };
            Btn("Apply").Click += delegate { Dismiss(true); };
            Window.PreviewKeyDown += (s,e) => {
                if(LocaleOpen){
                    if(e.Key==Key.Escape){e.Handled=true;EndLocale(false);}
                    return;
                }
                if (Get<Border>("Prompt").Visibility == Visibility.Visible && (e.Key == Key.Enter || e.Key == Key.Escape))
                    { e.Handled=true; Dismiss(e.Key==Key.Enter); }
                else if(e.Key==Key.Escape && !running) { Panel(false); HideNotice(); }
            };
            Window.PreviewDragOver += (s,e) => {
                bool ok=CanDrop() && e.Data.GetDataPresent(DataFormats.FileDrop);
                e.Effects=ok ? DragDropEffects.Copy : DragDropEffects.None;
                Show("DropFeedback",ok);
                e.Handled=true;
            };
            Window.PreviewDragLeave += delegate { Show("DropFeedback",false); };
            Window.PreviewDrop += (s,e) => {
                e.Handled=true;
                Show("DropFeedback",false);
                if(!CanDrop())return;
                bool parent=On("Create") && Field("ParentFolder").IsMouseOver;
                bool existing=On("Existing") && Field("ExistingFolder").IsMouseOver;
                AcceptPaths(e.Data.GetData(DataFormats.FileDrop) as string[],parent?"ParentFolder":existing?"ExistingFolder":null);
            };
            foreach (var mode in new[]{"Existing","Create"})
                Get<RadioButton>(mode).Checked += delegate {
                    HideNotice(); Show("NewConfig",On("Create")); Show("OldConfig",!On("Create"));
                };
            Field("ExistingFolder").TextChanged += delegate { CheckExisting(); };
            Field("ParentFolder").Text = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),"Unity");
            Combo("Version").SelectionChanged += delegate {
                var v=Combo("Version").SelectedItem as UnityInstall;
                if(v!=null)Combo("Version").ToolTip=v.Path;
            };
            Combo("PixelsX").ItemsSource=new[]{"1280","1600","1920","2560","3840","1080","720"};
            Combo("PixelsY").ItemsSource=new[]{"720","900","1080","1440","2160","1920","1280"};
            Combo("PixelsX").Text="1920";
            Combo("PixelsY").Text="1080";
            Btn("Convert").Click += delegate { ConvertScene(); };
            Btn("History").Click += delegate { Panel(true); };
            Btn("Back").Click += delegate { Panel(false); };
            Btn("Launch").Click += delegate { OpenResult("launch"); };
            Btn("Locate").Click += delegate { OpenResult("scene"); };
            Btn("OpenFolder").Click += delegate { OpenResult("folder"); };
            Btn("OpenReport").Click += delegate { OpenResult("report"); };
            InitReport();InitLocale();
            Scan(null);
            if(elevated) Tell("当前以管理员权限启动，系统可能阻止拖入。可使用选择文件或以普通权限启动。");
            if(paths!=null && paths.Length>0) AcceptPaths(paths,null);
        }

        void ToggleMax() { Window.WindowState=Window.WindowState==WindowState.Maximized ? WindowState.Normal : WindowState.Maximized; }
        void HideNotice() { notice.Stop(); Show("Notice",false); }
        void Tell(string message)
        {
            notice.Stop(); Label("NoticeText").Text=R(message); Show("Notice",true); notice.Start();
        }
        static bool Supported(UnityInstall v)
        {
            try{UnityProjects.CheckSupport(v.Version);return true;}
            catch(NotSupportedException){return false;}
        }
        async void Scan(UnityInstall preferred)
        {
            if(scanning||running)return;
            scanning=true;
            var versions=Combo("Version");
            preferred=preferred ?? versions.SelectedItem as UnityInstall;
            Label("Count").Text=R("正在检测 Unity");
            versions.IsEnabled=false;
            try{
                installs=await Task.Run(()=>UnityProjects.Detect());
                var usable=installs.Where(Supported).ToArray();
                versions.ItemsSource=usable;
                versions.SelectedItem=usable.FirstOrDefault(v=>preferred!=null && v.Version==preferred.Version)
                    ?? usable.FirstOrDefault(v=>v.Version.StartsWith("2022.3.")) ?? usable.FirstOrDefault();
                Label("Count").Text=F("Unity  ·  {0} 个版本",installs.Length);
                if(usable.Length==0) Tell("未检测到可用的 Unity 2022.2 或更高版本。点击右上角手动添加 Unity.exe。");
                CheckExisting();
            }catch(Exception ex){Label("Count").Text=R("管理 Unity");Tell(ex.Message);}
            finally{versions.IsEnabled=true;scanning=false;}
        }
        void EditorMenu()
        {
            if(scanning||running)return;
            var menu=new ContextMenu{PlacementTarget=Btn("Editors"),Placement=System.Windows.Controls.Primitives.PlacementMode.Bottom,FontSize=14};
            foreach(var v in installs){
                var item=new MenuItem{Header="Unity "+v.Version+(Supported(v)?"":R("    版本过低")),ToolTip=v.Path,
                    IsEnabled=Supported(v),IsChecked=On("Create")&&v==Combo("Version").SelectedItem};
                item.Click+=delegate{Get<RadioButton>("Create").IsChecked=true;Combo("Version").SelectedItem=v;};
                menu.Items.Add(item);
            }
            if(installs.Length>0)menu.Items.Add(new Separator());
            var refresh=new MenuItem{Header=R("重新检测")};
            var add=new MenuItem{Header=R("添加 Unity.exe…")};
            refresh.Click+=delegate{Scan(null);};
            add.Click+=delegate{
                var dlg=new Microsoft.Win32.OpenFileDialog{Title=R("添加 Unity 编辑器"),Filter=R("Unity 编辑器|Unity.exe")};
                if(dlg.ShowDialog(Window)==true){
                    try{var v=UnityProjects.FromFile(dlg.FileName);Scan(v);UnityProjects.CheckSupport(v.Version);}
                    catch(Exception ex){Tell(ex.Message);}
                }
            };
            menu.Items.Add(refresh);menu.Items.Add(add);
            menu.IsOpen=true;
        }
        void CheckExisting()
        {
            var path=Clean(Field("ExistingFolder").Text);
            string info=R("选择工程后自动匹配 Unity 版本，沿用工程的渲染管线");
            if(path.Length>0){
                var version=UnityProjects.VersionAt(path);
                var found=installs.FirstOrDefault(v=>v.Version==version);
                info=version.Length==0 ? R("未找到工程，请选择包含 Assets 和 ProjectSettings 的目录") :
                    "Unity "+version+"    ·    "+R(found==null?"未检测到对应版本，请在右上角添加":Supported(found)?"沿用工程的渲染管线":"版本过低，需 Unity 2022.2 或更高版本");
            }
            Label("ProjectVersion").Text=info;
        }
        void Dismiss(bool apply)
        {
            Show("Prompt",false);
            Get<Grid>("Settings").IsEnabled=true;
            Btn("Editors").IsEnabled=true;Btn("Locale").IsEnabled=true;
            if(apply)AcceptPaths(new[]{Field("PathEntry").Text},null);
        }
        bool CanDrop() { return !running && !LocaleOpen && Get<Border>("Prompt").Visibility!=Visibility.Visible; }
        void BrowseFile()
        {
            var dlg=new Microsoft.Win32.OpenFileDialog{Title=R("导入场景"),Filter=R("Three.js、HTML 或压缩包|*.zip;*.html;*.htm;*.js;*.mjs;*.cjs;*.jsx;*.ts;*.tsx;*.mts;*.cts|所有文件|*.*")};
            if(dlg.ShowDialog(Window)==true)AcceptPaths(new[]{dlg.FileName},null);
        }
        void BrowseFolder(string target)
        {
            try{
                string title=R(target==null?"选择 Three.js 或 HTML 源项目文件夹":target=="ParentFolder"?"选择新工程的存放位置":"选择 Unity 工程根目录");
                var selected=FolderPicker.Pick(Window,title,target==null?source:Clean(Field(target).Text),R("选择文件夹"));
                if(!String.IsNullOrEmpty(selected))AcceptPaths(new[]{selected},target);
            }catch(Exception e){Tell(e.Message);}
        }
        void AcceptPaths(string[] paths,string target)
        {
            if(paths==null||paths.Length==0||running)return;
            try{
                HideNotice(); Panel(false);
                string input=null,output=null;
                foreach(var value in paths){
                    string path=Clean(value);
                    if(path.Length==0)throw new IOException("请填写源项目路径。");
                    path=Path.GetFullPath(path);
                    if(!Directory.Exists(path)&&!File.Exists(path))throw new IOException(R("找不到路径  ")+path);
                    if(Directory.Exists(path)&&(target!=null||UnityProjects.IsProject(path)||UnityProjects.VersionAt(path).Length>0&&String.Equals(Path.GetFileName(path),"Assets",StringComparison.OrdinalIgnoreCase))){
                        if(output!=null)throw new IOException("一次只能选择一个目标目录。");
                        output=path;
                    }else{
                        if(input!=null)throw new IOException("一次只能转换一个源项目。可同时拖入源项目和 Unity 工程目录。");
                        if(!Directory.Exists(path)&&!SceneJob.SupportedFile(path))throw new IOException("请选择 Three.js、HTML、ZIP 或项目文件夹。");
                        input=path;
                    }
                }
                if(output!=null){
                    if(target!="ParentFolder")Get<RadioButton>("Existing").IsChecked=true;
                    Field(target??"ExistingFolder").Text=output;
                }
                if(input==null)return;
                source=input;
                var folder=Directory.Exists(source);
                var name=folder?new DirectoryInfo(source).Name:Path.GetFileName(source);
                Label("SourceTitle").Text=name;
                Label("SourceDetail").Text=source;
                Btn("SourcePick").ToolTip=source;
                if(String.IsNullOrWhiteSpace(Field("ProjectName").Text)||Field("ProjectName").Text==autoName){
                    string stem=folder?name:Path.GetFileNameWithoutExtension(name);
                    if(new[]{"index","main","app"}.Contains(stem,StringComparer.OrdinalIgnoreCase))
                        stem=new DirectoryInfo(Path.GetDirectoryName(source)).Name;
                    autoName=stem.Trim('.',' ');
                    Field("ProjectName").Text=autoName;
                }
            }catch(Exception ex){Tell(ex.Message);}
        }

        void Panel(bool open)
        {
            Show("Settings",!open); Show("Report",open); Show("History",Field("Log").Text.Length>0);
            Btn("Editors").IsEnabled=!open;
        }
        int conversionNumber;
        async void ConvertScene()
        {
            if(running)return;
            if(scanning){Tell("正在检测 Unity，请稍候。");return;}
            var job=new SceneJob{Language=language,Source=source,Create=On("Create"),Editor=Combo("Version").SelectedItem as UnityInstall,
                Output=Clean(Field(On("Create")?"ParentFolder":"ExistingFolder").Text),
                ProjectName=Field("ProjectName").Text.Trim(),Pipeline=On("Hdrp")?"HDRP":On("Urp")?"URP":"Built-in"};
            try{
                if(source.Length==0)throw new ArgumentException("请先拖入 Three.js、HTML、ZIP 或项目文件夹。");
                if(job.Create && job.Editor==null)throw new ArgumentException("请先在右上角添加可用的 Unity 编辑器。");
                if(job.Create && job.ProjectName.Length==0)throw new ArgumentException("请输入工程名称。");
                if(job.Output.Length==0)throw new ArgumentException(job.Create?"请选择存放位置。":"请选择已有 Unity 工程目录。");
                int w,h;
                if(!Int32.TryParse(Combo("PixelsX").Text,out w)||!Int32.TryParse(Combo("PixelsY").Text,out h))
                    throw new ArgumentException("请用整数填写宽度和高度。");
                job.Size=new OutputSize(w,h);
            }catch(Exception ex){Tell(ex.Message);return;}
            HideNotice();
            result=null;running=true;
            Field("Log").Clear();
            Panel(true);
            foreach(var id in new[]{"Launch","Locate","OpenFolder","OpenReport","Back"}) Show(id,false);
            BeginReport(job);
            int sequence=++conversionNumber;
            try{
                UnityAutomation.KeepEditorScene=true;
                IProgress<string> messages=new Progress<string>(line=>{if(sequence==conversionNumber&&running)Append(line);});
                result=await Task.Run(()=>job.Run(messages.Report));
                bool ready=File.Exists(result.ScenePath);
                string[] scenes=result.ScenePaths??new string[0];
                Append("资源目录  "+result.Folder);
                if(ready) Append("Unity 场景  "+result.ScenePath);
                foreach(var scene in scenes)if(scene!=result.ScenePath)Append("Unity 场景  "+scene);
                bool pending=ready && UnityAutomation.DeferredSceneJob(result.Folder)!=null;
                Show("Launch",pending);
                Show("Locate",ready);
                Show("OpenFolder",Directory.Exists(result.Folder));
                Show("OpenReport",File.Exists(result.ReportPath));
                if(result.Issues>0)Append("转换报告中列出了画面和行为的兼容性提示。");
                running=false;FinishReport(true,ready);
            }catch(Exception ex){
                running=false;FinishReport(false,false);
                Append(ex.GetBaseException().Message);
            }finally{
                running=false;Show("Back",true);
            }
        }
        void OpenResult(string item)
        {
            if(result==null)return;
            try{
                if(item=="scene" || item=="launch"){
                    if(!File.Exists(result.ScenePath))throw new IOException("场景文件已移动。");
                    if(item=="launch"){
                        var job=UnityAutomation.DeferredSceneJob(result.Folder);
                        if(job==null){Show("Launch",false);Tell("已处理打开请求，仍可点击定位场景。");return;}
                        UnityAutomation.OpenDeferredScene(job);
                        Tell("已请求 Unity 打开场景。若当前场景有修改，请在编辑器中选择是否保存。");
                        return;
                    }
                    Process.Start(new ProcessStartInfo("explorer.exe","/select,\""+result.ScenePath+"\""){UseShellExecute=false});
                }else{
                    var path=item=="folder"?result.Folder:result.ReportPath;
                    if(!File.Exists(path)&&!Directory.Exists(path))throw new IOException("路径已经移动。");
                    Process.Start(new ProcessStartInfo(path){UseShellExecute=true});
                }
            }catch(Exception ex){Tell(ex.Message);}
        }
    }
}
