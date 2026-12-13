using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;

namespace ThreeToUnity
{
    internal static class UnityAutomation
    {
        internal static bool KeepEditorScene {get;set;}
        private static readonly UTF8Encoding Utf8 = new UTF8Encoding(false);

        public static string EnsureProject(string output, Action<string> log)
        {
            DirectoryInfo selected = new DirectoryInfo(ExpandProjectPath(output));
            for (DirectoryInfo dir = selected; dir != null; dir = dir.Parent)
                if (UnityProjects.IsProject(dir.FullName)) return ExistingProject(dir.FullName);

            string project = selected.FullName;
            if (Directory.Exists(project) && Directory.EnumerateFileSystemEntries(project).Any())
            {
                project = Path.Combine(project, "ThreeToUnityProject");
                if (UnityProjects.IsProject(project)) return ExistingProject(project);
                if (File.Exists(project) || Directory.Exists(project))
                    project += "-" + Guid.NewGuid().ToString("N").Substring(0, 8);
            }
            // Preserve the legacy CLI's automatic destination for an empty output folder.
            UnityInstall install = UnityProjects.Detect().FirstOrDefault();
            if (install == null) throw new FileNotFoundException("未找到 Unity 编辑器，请在 Unity Hub 中安装或定位 Unity。");
            UnityProjects.CheckSupport(install.Version);
            string editor = install.Path;
            Directory.CreateDirectory(project);
            // Keep the log outside the new, empty project while Unity creates it.
            string jobLog = Path.Combine(Path.GetTempPath(), "three-to-unity-create-" + Guid.NewGuid().ToString("N") + ".log");
            log("正在使用 Unity 创建工程  " + project);
            using (Process p = Run(editor, "-batchmode -nographics -quit -createProject " + Quote(project)
                + " -logFile " + Quote(jobLog)))
            {
                if (!p.WaitForExit(1200000)) throw new TimeoutException("Unity 创建工程超时，日志位于 " + jobLog);
                if (p.ExitCode != 0 || !UnityProjects.IsProject(project)) throw BatchFailure("Unity 创建工程失败", jobLog);
            }
            try { File.Delete(jobLog); } catch (IOException) { } catch (UnauthorizedAccessException) { }
            return project;
        }

        // Fail before publishing any scripts into an unsupported or unavailable installation.
        private static string ExistingProject(string project)
        {
            UnityProjects.CheckSupport(UnityProjects.ProjectVersion(project));
            using (Process active = ActiveEditor(project))
                if (active == null) UnityProjects.EditorFor(project);
            return project;
        }

        // Unity can lose MonoScript type bindings when the project path contains a Windows 8.3 alias.
        internal static string ExpandProjectPath(string path)
        {
            string full = Path.GetFullPath(path);
            if (full.IndexOf('~') < 0) return full;
            DirectoryInfo existing = new DirectoryInfo(full);
            var suffix = new Stack<string>();
            while (existing != null && !existing.Exists)
            {
                suffix.Push(existing.Name);
                existing = existing.Parent;
            }
            if (existing == null) return full;
            var expanded = new StringBuilder(32768);
            uint count = GetLongPathName(existing.FullName, expanded, (uint)expanded.Capacity);
            if (count == 0 || count >= expanded.Capacity) return full;
            return suffix.Aggregate(expanded.ToString(), Path.Combine);
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
        private static extern uint GetLongPathName(string path, StringBuilder result, uint capacity);

        public static void Prepare(string packageDirectory, string id, string builder, int width, int height,string language)
        {
            if (!Regex.IsMatch(id, @"^[A-Za-z_][A-Za-z0-9_]*$")) throw new ArgumentException("导入编号格式有误。");
            string code;
            using (Stream stream = typeof(UnityAutomation).Assembly.GetManifestResourceStream("auto-template"))
            {
                if (stream == null) throw new InvalidDataException("程序缺少 Unity 自动导入模板。");
                using (StreamReader reader = new StreamReader(stream, Encoding.UTF8)) code = reader.ReadToEnd();
            }
            string verification = UnityProjects.PipelineVerification(packageDirectory);
            code = code.Replace("__IMPORT_ID__", id).Replace("__NAMESPACE__", "ThreeToUnity_" + id)
                .Replace("__BUILDER__", builder)
                .Replace("__PIXEL_WIDTH__", width.ToString(System.Globalization.CultureInfo.InvariantCulture))
                .Replace("__PIXEL_HEIGHT__", height.ToString(System.Globalization.CultureInfo.InvariantCulture))
                .Replace("__NEW_PROJECT__", String.IsNullOrEmpty(verification) ? "false" : "true")
                .Replace("__VERIFY_PIPELINE__", verification);
            code=AuditTranslations.Apply(code,language);
            string folder = Path.Combine(packageDirectory, "Editor");
            Directory.CreateDirectory(folder);
            using (var license = Exporter.Resource("Vela-LICENSE.txt"))
            using (var output = File.Create(Path.Combine(packageDirectory, "Vela-LICENSE.txt")))
                license.CopyTo(output);
            File.WriteAllText(Path.Combine(folder, "AutoSceneBuilder.cs"), code, Utf8);
        }

        public static void Publish(string projectRoot, string staged, string final, Action<string> log)
        {
            using (Process editor=ActiveEditor(projectRoot)) {
                if(editor!=null) {
                    string flag=Path.Combine(projectRoot,"Temp","ThreeToUnity-play-"+editor.Id+"-"+(editor.StartTime.ToFileTimeUtc()/TimeSpan.TicksPerSecond));
                    if(File.Exists(flag)) {
                        log("已完成采集。Unity 正在播放，退出 Play 后将自动写入场景。");
                        var timer=Stopwatch.StartNew();
                        while(!editor.HasExited && File.Exists(flag)) {
                            if(timer.Elapsed.TotalMinutes>=30)throw new TimeoutException("等待 Unity 退出播放超时。");
                            Thread.Sleep(400);
                        }
                    }
                }
            }
            Directory.Move(staged,final);
        }

        public static string Generate(string projectRoot, string exportFolder, Action<string> log)
        {
            projectRoot = new DirectoryInfo(projectRoot).FullName;
            DirectoryInfo package = new DirectoryInfo(exportFolder);
            string id = package.Name;
            string expected = Path.Combine(projectRoot, "Assets", "ThreeImports", id);
            if (!package.Exists || !String.Equals(package.FullName, expected, StringComparison.OrdinalIgnoreCase)
                || !Regex.IsMatch(id, @"^[A-Za-z_][A-Za-z0-9_]*$"))
                throw new IOException("找不到工程中本次生成的导入目录。");
            string jobs = Path.Combine(projectRoot, "Library", "ThreeToUnity", id);
            Directory.CreateDirectory(jobs);
            string request = Path.Combine(jobs, "request");
            string done = Path.Combine(jobs, "done");
            if (File.Exists(done)) return ResultPath(projectRoot, package.FullName, done);
            if(KeepEditorScene)File.WriteAllText(Path.Combine(jobs,"keep-editor-scene"),"");
            using (new FileStream(request, FileMode.CreateNew, FileAccess.Write, FileShare.None)) { }
            string batchLog = Path.Combine(jobs, "editor.log");
            try
            {
                using (Process active = ActiveEditor(projectRoot))
                {
                    if (active != null)
                    {
                        log("正在由已打开的 Unity 工程导入并生成场景…");
                        RequestRefresh(active);
                        WaitForEditor(active, jobs, false, log);
                    }
                    else
                    {
                        UnityInstall editor = UnityProjects.EditorFor(projectRoot);
                        log("正在启动匹配的 Unity " + editor.Version + "，导入并保存场景…");
                        string args = "-batchmode -nographics -quit -projectPath " + Quote(projectRoot)
                            + " -executeMethod ThreeToUnity_" + id + ".AutoSceneBuilder.RunBatch -logFile " + Quote(batchLog);
                        using (Process batch = Run(editor.Path, args))
                        {
                            try { WaitForEditor(batch, jobs, true, log); }
                            catch (InvalidOperationException)
                            {
                                // The user may have opened the project while Unity was starting.
                                using (Process opened = ActiveEditor(projectRoot))
                                {
                                    if (opened == null || !File.Exists(request)) throw;
                                    log("工程已由 Unity 编辑器打开，继续在该编辑器中生成场景…");
                                    RequestRefresh(opened);
                                    WaitForEditor(opened, jobs, false, log);
                                }
                            }
                        }
                    }
                }
                string scene = ResultPath(projectRoot, package.FullName, done);
                UnityProjects.FinishSetup(projectRoot);
                return scene;
            }
            catch
            {
                log("本次导入目录  "+package.FullName+"。若本次生成的脚本导致编译错误，请先关闭工程，备份后仅移出这一目录。");
                throw;
            }
            finally
            {
                // A late script reload must not start a job after the desktop operation has ended.
                try { if (File.Exists(request)) File.Move(request, Path.Combine(jobs, "cancelled")); }
                catch (IOException) { }
            }
        }

        private static string ResultPath(string project, string package, string done)
        {
            if (!File.Exists(done)) throw new IOException("Unity 没有返回场景完成标记。");
            string relative = File.ReadAllText(done, Utf8).Trim();
            string path = Path.GetFullPath(Path.Combine(project, relative.Replace('/', '\\')));
            if (!path.StartsWith(package + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)
                || !path.EndsWith(".unity", StringComparison.OrdinalIgnoreCase) || !File.Exists(path)
                || new FileInfo(path).Length == 0 || !File.Exists(path + ".meta"))
                throw new IOException("Unity 返回的场景文件或其导入元数据缺失。");
            return path;
        }

        public static string DeferredSceneJob(string folder)
        {
            var package = new DirectoryInfo(folder);
            var imports = package.Parent;
            if (imports == null || imports.Name != "ThreeImports" || imports.Parent == null ||
                imports.Parent.Name != "Assets" || imports.Parent.Parent == null) return null;
            string job = Path.Combine(imports.Parent.Parent.FullName, "Library", "ThreeToUnity", package.Name);
            return File.Exists(Path.Combine(job, "open-manually")) ? job : null;
        }

        public static void OpenDeferredScene(string job)
        {
            var project = new DirectoryInfo(job).Parent.Parent.Parent.FullName;
            using (var active = ActiveEditor(project)) {
                string editor = active == null ? UnityProjects.EditorFor(project).Path : null;
                using (File.Open(Path.Combine(job, "open-request"), FileMode.OpenOrCreate, FileAccess.Write, FileShare.ReadWrite)) { }
                if (active == null)
                    using (Process.Start(new ProcessStartInfo(editor, "-projectPath " + Quote(project)) { UseShellExecute = false })) { }
            }
        }

        private static void WaitForEditor(Process editor, string jobs, bool batch, Action<string> log)
        {
            Stopwatch timer = Stopwatch.StartNew();
            string done = Path.Combine(jobs, "done");
            string error = Path.Combine(jobs, "error");
            string jobLog = Path.Combine(jobs, "editor.log");
            bool building = false, playing = false, retriedRefresh = false;
            long seen=0;
            int milestone=0;
            while (timer.Elapsed < TimeSpan.FromMinutes(30))
            {
                if (File.Exists(error)) throw new IOException("Unity 生成场景时出错。\r\n" + File.ReadAllText(error, Utf8));
                if (File.Exists(done))
                {
                    log("正在核验场景");
                    if (batch && !editor.WaitForExit(120000)) throw new TimeoutException("场景已保存，但批处理 Unity 尚未退出。日志位于 " + jobLog);
                    if (batch && editor.ExitCode != 0) throw BatchFailure("Unity 批处理退出异常", jobLog);
                    return;
                }
                if (editor.HasExited)
                {
                    // The marker is committed before the batch process exits.
                    if (File.Exists(done)) continue;
                    if (File.Exists(error)) continue;
                    if (batch) throw BatchFailure("Unity 未能生成场景", jobLog);
                    throw new IOException("执行导入的 Unity 编辑器已经关闭。");
                }
                if(batch&&!building&&milestone<4&&File.Exists(jobLog)){
                    // Read only this batch job's new bytes. Progress is optional
                    // and must never hold the log open between attempts.
                    try{
                        using(var trace=new FileStream(jobLog,FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete)){
                            if(trace.Length<seen)seen=0;
                            if(trace.Length>seen){
                                trace.Position=Math.Max(0,seen-64);
                                byte[] part=new byte[(int)Math.Min(262144,trace.Length-trace.Position)];
                                int size=trace.Read(part,0,part.Length);seen=trace.Position;
                                var chunk=Utf8.GetString(part,0,size);
                                int next=chunk.Contains("Start importing Assets/ThreeImports")?4:
                                    chunk.Contains("Loaded All Assemblies")?3:chunk.Contains("[Package Manager] Registered")?2:
                                    chunk.Contains("Initialize engine version")?1:0;
                                if(next>milestone){milestone=next;log("Unity 导入阶段 "+milestone+"/4");}
                            }
                        }
                    }catch(IOException){}catch(UnauthorizedAccessException){}
                }
                if (!playing && File.Exists(Path.Combine(jobs, "playing")))
                {
                    log("Unity 正处于播放模式，转换会在编辑器退出播放后继续。");
                    playing = true;
                }
                if (!building && File.Exists(Path.Combine(jobs, "running")))
                {
                    log("Unity 正在写入原生场景和资源…");
                    building = true;
                }
                if (!batch && !building && !playing && !retriedRefresh && timer.Elapsed.TotalSeconds >= 30)
                {
                    RequestRefresh(editor);
                    retriedRefresh = true;
                }
                if (!batch && !building && !playing && timer.Elapsed > TimeSpan.FromMinutes(8))
                    throw new TimeoutException("Unity 未能编译并启动场景生成，请查看目标工程 Console 中的编译或导入错误。");
                Thread.Sleep(450);
            }
            throw new TimeoutException("等待 Unity 生成场景超过 30 分钟。" + (batch ? "日志位于 " + jobLog : "请检查目标工程 Console。"));
        }

        private static Process ActiveEditor(string root)
        {
            string instance = Path.Combine(root, "Library", "EditorInstance.json");
            if (!File.Exists(instance) || !File.Exists(Path.Combine(root, "Temp", "UnityLockfile"))) return null;
            Process p = null;
            try
            {
                Dictionary<string, object> info = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(File.ReadAllText(instance));
                p = Process.GetProcessById(Convert.ToInt32(info["process_id"]));
                if (p.ProcessName.Equals("Unity", StringComparison.OrdinalIgnoreCase)
                    && String.Equals(Path.GetFullPath(p.MainModule.FileName), Path.GetFullPath((string)info["app_path"]), StringComparison.OrdinalIgnoreCase)
                    && p.StartTime.ToUniversalTime() <= File.GetLastWriteTimeUtc(instance).AddSeconds(4)
                    && p.MainWindowHandle != IntPtr.Zero) return p;
            }
            catch (ArgumentException) { }
            catch (InvalidOperationException) { }
            catch (IOException) { }
            catch (System.ComponentModel.Win32Exception) { }
            catch (KeyNotFoundException) { }
            if (p != null) p.Dispose();
            return null;
        }

        internal static string ShaderCompilerPath(string project)
        {
            using (Process active = ActiveEditor(project))
            {
                string editor = active == null ? UnityProjects.EditorFor(project).Path : active.MainModule.FileName;
                return Path.Combine(Path.GetDirectoryName(editor), "Data", "Tools", "spirv-cross-c-shared.dll");
            }
        }

        private static string Quote(string path) { return "\"" + path.TrimEnd('\\', '/') + "\""; }

        private static Process Run(string editor, string arguments)
        {
            return Process.Start(new ProcessStartInfo(editor, arguments)
            {
                UseShellExecute = false, CreateNoWindow = true, WindowStyle = ProcessWindowStyle.Hidden
            });
        }

        private static InvalidOperationException BatchFailure(string msg, string file)
        {
            string detail = "";
            try
            {
                if (File.Exists(file))
                {
                    using (var input = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                    {
                        input.Position = Math.Max(0, input.Length - 120000);
                        using (var reader = new StreamReader(input, Encoding.UTF8))
                            detail = String.Join("\r\n", reader.ReadToEnd().Split('\n').Where(line =>
                                Regex.IsMatch(line, @"error CS\d+|Aborting batchmode|Failed to|already open|licens(?:e|ing).*fail|resolving packages|cannot be found|invalid dependencies", RegexOptions.IgnoreCase))
                                .Select(line => line.Trim()).Take(4));
                    }
                }
            }
            catch (IOException) { }
            return new InvalidOperationException(msg + "。日志位于 " + file + (detail.Length > 0 ? "\r\n" + detail : ""));
        }

        private static void RequestRefresh(Process editor)
        {
            editor.Refresh();
            IntPtr hwnd = editor.MainWindowHandle;
            if (hwnd == IntPtr.Zero) return;
            // Find the exact native Assets > Refresh command. No global keystrokes.
            IntPtr top = GetMenu(hwnd);
            for (int i = 0; i < GetMenuItemCount(top); i++)
            {
                string heading = MenuName(top, i);
                if (!Matches(heading, "assets", "资源", "資源", "資產", "アセット", "에셋")) continue;
                IntPtr assets = GetSubMenu(top, i);
                for (int j = 0; j < GetMenuItemCount(assets); j++)
                {
                    if (!Matches(MenuName(assets, j), "refresh", "刷新", "重新整理", "リフレッシュ", "새로 고침")) continue;
                    uint command = GetMenuItemID(assets, j);
                    if (command > 0 && command < 65535 && PostMessage(hwnd, 0x0111, (IntPtr)command, IntPtr.Zero)) return;
                }
            }
            if (KeepEditorScene) return;
            // On editors with a custom menu, regaining focus triggers their normal asset refresh.
            if (IsIconic(hwnd)) ShowWindowAsync(hwnd, 9);
            SetForegroundWindow(hwnd);
        }

        private static bool Matches(string value, params string[] options) { return options.Contains(value, StringComparer.OrdinalIgnoreCase); }

        private static string MenuName(IntPtr menu, int position)
        {
            StringBuilder text = new StringBuilder(128);
            GetMenuString(menu, (uint)position, text, text.Capacity, 0x400);
            return text.ToString().Split('\t')[0].Replace("&", "").Trim();
        }

        [DllImport("user32.dll")] private static extern IntPtr GetMenu(IntPtr hwnd);
        [DllImport("user32.dll")] private static extern IntPtr GetSubMenu(IntPtr menu, int pos);
        [DllImport("user32.dll")] private static extern int GetMenuItemCount(IntPtr menu);
        [DllImport("user32.dll")] private static extern uint GetMenuItemID(IntPtr menu, int pos);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetMenuString(IntPtr menu, uint item, StringBuilder text, int max, uint flags);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern bool PostMessage(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam);
        [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hwnd);
        [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hwnd);
        [DllImport("user32.dll")] private static extern bool ShowWindowAsync(IntPtr hwnd, int command);
    }
}
