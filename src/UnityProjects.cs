using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;

namespace ThreeToUnity
{
    internal sealed class UnityInstall
    {
        public string Version, Path;
        public override string ToString() { return Version; }
    }

    internal static class UnityProjects
    {
        private static readonly StringComparer IgnoreCase = StringComparer.OrdinalIgnoreCase;
        private static readonly Dictionary<string, UnityInstall> Manual = new Dictionary<string, UnityInstall>(IgnoreCase);
        private static readonly Dictionary<string, UnityInstall> Selected = new Dictionary<string, UnityInstall>(IgnoreCase);
        internal static readonly string Hub = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "UnityHub");
        private const string VersionPattern = @"[0-9]+\.[0-9]+\.[0-9]+(?:[a-z][0-9]+)+";

        public static UnityInstall FromFile(string exe)
        {
            UnityInstall item = Inspect(exe);
            if (item == null) throw new InvalidDataException("请选择已安装的 Unity 编辑器目录中的 Unity.exe，不能使用 Unity Hub 或游戏程序。");
            lock (Manual) Manual[item.Version] = item;
            return item;
        }

        private static UnityInstall Inspect(string exe)
        {
            if (String.IsNullOrWhiteSpace(exe) || !File.Exists(exe)) return null;
            exe = UnityAutomation.ExpandProjectPath(exe);
            if (!IgnoreCase.Equals(Path.GetFileName(exe), "Unity.exe") ||
                !File.Exists(Path.Combine(Path.GetDirectoryName(exe), @"Data\Managed\UnityEditor.dll"))) return null;
            string product = FileVersionInfo.GetVersionInfo(exe).ProductVersion ?? "";
            Match m = Regex.Match(product, "^(" + VersionPattern + @")(?:[_\s]|$)");
            return m.Success ? new UnityInstall { Version = m.Groups[1].Value, Path = exe } : null;
        }

        public static UnityInstall[] Detect()
        {
            var paths = new HashSet<string>(IgnoreCase);
            var installs = new Dictionary<string, UnityInstall>(IgnoreCase);
            string[] preferred;
            lock (Manual) preferred = Manual.Values.Select(item => item.Path).ToArray();
            foreach (var process in Process.GetProcessesByName("Unity"))
                using (process)
                    try { paths.Add(process.MainModule.FileName); }
                    catch (System.ComponentModel.Win32Exception) { }
                    catch (InvalidOperationException) { }
            string unity = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Unity");
            CollectFolder(paths, Path.Combine(unity, "Hub", "Editor"));
            paths.Add(Path.Combine(unity, "Editor", "Unity.exe"));
            CollectRegistry(paths);
            foreach (string name in new[] { "editors-v2.json", "editors.json", "secondaryInstallPath.json", "hubConfig.json" })
            {
                string file = Path.Combine(Hub, name);
                if (!File.Exists(file)) continue;
                try
                {
                    object data = new JavaScriptSerializer { MaxJsonLength = 16777216 }.DeserializeObject(File.ReadAllText(file));
                    CollectHub(paths, data, name == "secondaryInstallPath.json" ? "installPath" : "");
                }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
                catch (ArgumentException) { }
                catch (InvalidOperationException) { }
            }
            foreach (string candidate in preferred.Concat(paths).Distinct(IgnoreCase))
            {
                try
                {
                    var item = Inspect(candidate);
                    if (item != null && !installs.ContainsKey(item.Version)) installs.Add(item.Version, item);
                }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
                catch (System.ComponentModel.Win32Exception) { }
            }
            return installs.Values.OrderByDescending(i => Regex.Replace(i.Version, "[0-9]+", n => n.Value.PadLeft(9, '0')), IgnoreCase).ToArray();
        }

        // Standalone installers do not always register with Hub. Treat their paths as
        // hints only; moved or removed installations are checked against Unity.exe.
        private static void CollectRegistry(HashSet<string> paths)
        {
            try
            {
                string location = Registry.GetValue(@"HKEY_CURRENT_USER\Software\Unity Technologies\Installer\Unity", "Location x64", null) as string;
                if (!String.IsNullOrEmpty(location)) paths.Add(Path.Combine(location, "Editor", "Unity.exe"));
                using (var uninstall = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"))
                {
                    if (uninstall == null) return;
                    foreach (string name in uninstall.GetSubKeyNames().Where(k => Regex.IsMatch(k, @"^Unity \d")))
                    using (var key = uninstall.OpenSubKey(name))
                    {
                        string icon = key == null ? null : key.GetValue("DisplayIcon") as string;
                        if (icon != null) paths.Add(Regex.Replace(icon, @",\d+$", "").Trim('"'));
                    }
                }
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            catch (System.Security.SecurityException) { }
            catch (ArgumentException) { }
        }

        private static void CollectFolder(HashSet<string> paths, string folder)
        {
            if (!Directory.Exists(folder)) return;
            try
            {
                paths.Add(Path.Combine(folder, "Editor", "Unity.exe"));
                foreach (string sub in Directory.EnumerateDirectories(folder))
                    paths.Add(Path.Combine(sub, "Editor", "Unity.exe"));
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }

        private static void CollectHub(HashSet<string> paths, object node, string key)
        {
            var map = node as Dictionary<string, object>;
            if (map != null)
            {
                foreach (var pair in map) CollectHub(paths, pair.Value, pair.Key);
                return;
            }
            string path = node as string;
            if (path == null)
            {
                if (node is IEnumerable) foreach (object entry in (IEnumerable)node) CollectHub(paths, entry, key);
                return;
            }
            if (!Regex.IsMatch(path, @"^[a-zA-Z]:[\\/]")) return;
            if (IgnoreCase.Equals(key, "installPath") || IgnoreCase.Equals(key, "secondaryInstallPath") || IgnoreCase.Equals(key, "editorInstallPath"))
                CollectFolder(paths, path);
            else if (IgnoreCase.Equals(key, "location") || IgnoreCase.Equals(key, "folderPath") || IgnoreCase.Equals(key, "path"))
            {
                if (IgnoreCase.Equals(Path.GetFileName(path), "Unity.exe")) paths.Add(path);
                else
                {
                    paths.Add(Path.Combine(path, "Unity.exe"));
                    paths.Add(Path.Combine(path, "Editor", "Unity.exe"));
                }
            }
        }

        internal static bool IsProject(string folder)
        {
            return Directory.Exists(Path.Combine(folder, "Assets")) && File.Exists(Path.Combine(folder, "ProjectSettings", "ProjectVersion.txt"));
        }

        internal static string ProjectVersion(string folder)
        {
            string text = File.ReadAllText(Path.Combine(folder, "ProjectSettings", "ProjectVersion.txt"));
            Match m = Regex.Match(text, @"(?m)^[ \t]*m_EditorVersion:[ \t]*(" + VersionPattern + @")\s*$");
            if (!m.Success) throw new InvalidDataException("无法读取工程的 Unity 版本，请检查 ProjectSettings/ProjectVersion.txt。");
            return m.Groups[1].Value;
        }

        public static string VersionAt(string folder)
        {
            if (!Directory.Exists(folder)) return "";
            try
            {
                for (DirectoryInfo d = new DirectoryInfo(folder); d != null; d = d.Parent)
                    if (IsProject(d.FullName)) return ProjectVersion(d.FullName);
            }
            catch (IOException) { }
            catch (InvalidDataException) { }
            catch (UnauthorizedAccessException) { }
            return "";
        }

        internal static void CheckSupport(string version)
        {
            var release = new Version(Regex.Match(version, @"^\d+\.\d+").Value);
            if (release < new Version(2022, 2))
                throw new NotSupportedException("Unity " + version + " 不支持本转换器使用的 UI Toolkit 运行时样式和 TextCore 字体接口，请选择 Unity 2022.2 或更高版本。");
        }

        internal static UnityInstall EditorFor(string project)
        {
            string version = ProjectVersion(project);
            CheckSupport(version);
            string ticket = UnitySetup.Pending(project);
            UnityInstall editor;
            lock (Manual)
            {
                if (Selected.TryGetValue(ticket, out editor))
                {
                    var exact = Inspect(editor.Path);
                    if (exact != null && IgnoreCase.Equals(exact.Version, version)) return exact;
                    throw new IOException("创建工程时指定的 Unity " + version + " 不再可用，请检查 " + editor.Path);
                }
            }
            editor = Detect().FirstOrDefault(e => IgnoreCase.Equals(e.Version, version));
            if (editor == null) throw new FileNotFoundException("未找到工程对应的 Unity " + version + "，请安装该版本或手动添加其 Unity.exe。");
            return editor;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern SafeFileHandle CreateFile(string path, uint access, FileShare share, IntPtr security,
            FileMode mode, uint flags, IntPtr template);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern uint GetFinalPathNameByHandle(SafeFileHandle file, StringBuilder path, uint length, uint flags);

        private static void CheckLocation(DirectoryInfo directory, bool resolveLinks)
        {
            for (DirectoryInfo d = directory; d != null; d = d.Parent)
            {
                if (!d.Exists) continue;
                if (File.Exists(Path.Combine(d.FullName, "ProjectSettings", "ProjectVersion.txt")) ||
                    (Directory.Exists(Path.Combine(d.FullName, "Assets")) && Directory.Exists(Path.Combine(d.FullName, "ProjectSettings"))))
                    throw new IOException("不能在已有 Unity 工程中嵌套创建新工程，请更换保存目录。\r\n" + d.FullName);
                // A directory junction can point directly into another project's Assets hierarchy.
                if (!resolveLinks || (d.Attributes & FileAttributes.ReparsePoint) == 0) continue;
                using (var handle = CreateFile(d.FullName, 0, FileShare.ReadWrite | FileShare.Delete,
                    IntPtr.Zero, FileMode.Open, 0x02000000 /* FILE_FLAG_BACKUP_SEMANTICS */, IntPtr.Zero))
                {
                    var path = new StringBuilder(32768);
                    uint length = handle.IsInvalid ? 0 : GetFinalPathNameByHandle(handle, path, (uint)path.Capacity, 0);
                    if (length == 0 || length >= path.Capacity) throw new IOException("无法核对链接目录的实际位置，请选择实际目录。\r\n" + d.FullName);
                    string resolved = path.ToString();
                    if (resolved.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase)) resolved = @"\\" + resolved.Substring(8);
                    else if (resolved.StartsWith(@"\\?\", StringComparison.Ordinal)) resolved = resolved.Substring(4);
                    CheckLocation(new DirectoryInfo(resolved), false);
                }
            }
        }

        public static string Create(string parent, string name, UnityInstall editor, string pipeline, Action<string> log)
        {
            if (editor == null) throw new ArgumentException("请选择用于创建工程的 Unity 版本。");
            UnityInstall selected = Inspect(editor.Path);
            if (selected == null || !IgnoreCase.Equals(selected.Version, editor.Version))
                throw new FileNotFoundException("所选的 Unity " + editor.Version + " 已不可用，请重新检测编辑器。");
            CheckSupport(selected.Version);
            if (pipeline != "Built-in" && pipeline != "URP" && pipeline != "HDRP")
                throw new ArgumentException("请选择 Built-in、URP 或 HDRP 渲染管线。");
            if (String.IsNullOrWhiteSpace(parent)) throw new ArgumentException("请选择新工程的保存目录。");
            if (String.IsNullOrWhiteSpace(name) || name != name.Trim() || name.EndsWith(".") ||
                name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || Regex.IsMatch(name, @"^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:[.]|$)", RegexOptions.IgnoreCase))
                throw new ArgumentException("工程名称须是有效的单个文件夹名，不能包含路径或保留名称。");
            var location = new DirectoryInfo(UnityAutomation.ExpandProjectPath(parent));
            string target = Path.Combine(location.FullName, name);
            if (File.Exists(target) || Directory.Exists(target))
                throw new IOException("同名文件或目录已存在，为避免覆盖，请更换工程名称或保存目录。\r\n" + target);
            CheckLocation(location, true);

            // Stage outside the final folder. Directory.Move is also the no-overwrite check if another process races us.
            location.Create();
            string stage = Path.Combine(location.FullName, ".three-unity-" + Guid.NewGuid().ToString("N"));
            log("正在创建 Unity " + selected.Version + " " + pipeline + " 工程  " + target);
            Directory.CreateDirectory(stage);
            try
            {
                string ticket = UnitySetup.Write(stage, name, selected, pipeline, log);
                Directory.Move(stage, target);
                lock (Manual) Selected[ticket] = selected;
                return target;
            }
            finally
            {
                try { if (Directory.Exists(stage)) Directory.Delete(stage, true); }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
        }

        internal static string PipelineVerification(string package)
        {
            for (DirectoryInfo d = new DirectoryInfo(package); d != null; d = d.Parent)
                if (IsProject(d.FullName)) return UnitySetup.PendingVerification(d.FullName);
            return "";
        }

        internal static void FinishSetup(string root)
        {
            string ticket = UnitySetup.Pending(root);
            if (ticket.Length == 0) return;
            File.Delete(Path.Combine(root, UnitySetup.PendingFile));
            lock (Manual) Selected.Remove(ticket);
        }
    }
}
