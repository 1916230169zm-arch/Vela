using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;

namespace ThreeToUnity
{
    internal sealed class SourceInput
    {
        public string Root;
        public readonly List<Dictionary<string, object>> Files = new List<Dictionary<string, object>>();
        public readonly List<Dictionary<string, object>> Issues = new List<Dictionary<string, object>>();
        public readonly Dictionary<string, string> Assets = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        private readonly Dictionary<string, string> virtualOwners = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        private readonly HashSet<string> visited = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        private readonly List<string> pages = new List<string>();
        private readonly List<string> scripts = new List<string>();
        private readonly Queue<string> pending = new Queue<string>();
        private bool sourceLimit;
        private long readBytes;
        private long htmlLinePadding;
        private static readonly string[] Extensions = { ".js", ".ts", ".tsx", ".jsx", ".mjs", ".cjs", ".mts", ".cts" };
        private static readonly HashSet<string> Media = new HashSet<string>(
            ".png .jpg .jpeg .tga .bmp .tif .tiff .psd .hdr .exr .fbx .glb .gltf .bin .ktx .ktx2 .basis .buffer .drc .meshopt .webp .dds .gif .avif .obj .mtl .dae".Split(' '),
            StringComparer.OrdinalIgnoreCase);
        private static readonly HashSet<string> SkipFolders = new HashSet<string>(
            "node_modules bower_components dist build builds out coverage obj Library Temp Logs UserSettings ProjectSettings __pycache__ vendor".Split(' '),
            StringComparer.OrdinalIgnoreCase);
        private static readonly Regex ScriptTags = new Regex(
            @"<!--[\s\S]*?(?:-->|$)|<script\b(?<attrs>(?:[^'""<>]|'[^']*'|""[^""]*"")*)>(?<body>[\s\S]*?)</script\s*>",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant, TimeSpan.FromSeconds(3));
        private static readonly Regex Attributes = new Regex(
            @"(?<key>[^\s=/>]+)(?:\s*=\s*(?:""(?<v>[^""]*)""|'(?<v>[^']*)'|(?<v>[^\s>]+)))?",
            RegexOptions.CultureInvariant, TimeSpan.FromSeconds(1));
        private static readonly Regex Dependencies = new Regex(
            @"(?<skip>//[^\r\n]*|/\*[\s\S]*?(?:\*/|$)|""(?:\\[\s\S]|[^""\\])*""|'(?:\\[\s\S]|[^'\\])*'|\x60(?:\\[\s\S]|[^\x60\\])*\x60)|(?<![\w$.])(?:from\s*|import\s*(?:\(\s*)?|require\s*\(\s*)(?<q>['""])(?<path>[^'""\r\n\\]+)\k<q>",
            RegexOptions.CultureInvariant, TimeSpan.FromSeconds(3));

        public static SourceInput Load(string source)
        {
            string path = Path.GetFullPath(source);
            bool directory = Directory.Exists(path);
            if (!directory && !File.Exists(path)) throw new IOException("源码路径不存在。");
            if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
                throw new IOException("请选择源码实际所在的文件或目录。");
            SourceInput input = new SourceInput();
            input.Root = directory ? new DirectoryInfo(path).FullName : ProjectRoot(Path.GetDirectoryName(path));
            input.Root = input.Root.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            if (String.Equals(input.Root, Path.GetPathRoot(path).TrimEnd('\\', '/'), StringComparison.OrdinalIgnoreCase))
                throw new IOException("请将源码放在独立的项目目录内，或选择具体的项目目录。");
            input.Scan(directory);
            if (directory) input.AddDirectoryEntries();
            else if (IsHtml(path)) input.ReadHtml(path);
            else if (IsScript(path)) input.Enqueue(path);
            else throw new IOException("请选择 JavaScript、TypeScript 或 HTML 源码文件。");
            input.ReadPending();
            if (input.Files.Count == 0)
            {
                string hint = input.Issues.Count == 0 ? "" : " " + input.Issues[0]["message"];
                throw new IOException("未找到可读取的本地 JavaScript 或 TypeScript 源码。" + hint);
            }
            return input;
        }

        public string DisplayPath(string relative)
        {
            string html;
            return relative != null && virtualOwners.TryGetValue(relative, out html) ? html : relative;
        }

        private static string ProjectRoot(string folder)
        {
            DirectoryInfo current = new DirectoryInfo(folder);
            string profile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            for (int depth = 0; current != null && current.Parent != null && depth < 10; depth++, current = current.Parent)
            {
                if (String.Equals(current.FullName, profile, StringComparison.OrdinalIgnoreCase)) break;
                if (File.Exists(Path.Combine(current.FullName, "package.json"))) return current.FullName;
                if ((current.Attributes & FileAttributes.ReparsePoint) != 0) break;
            }
            return folder;
        }

        private static bool IsScript(string path)
        {
            return Extensions.Contains(Path.GetExtension(path), StringComparer.OrdinalIgnoreCase)
                && !Regex.IsMatch(path, @"\.d\.[cm]?ts$", RegexOptions.IgnoreCase);
        }

        private static bool IsHtml(string path)
        {
            string ext = Path.GetExtension(path);
            return String.Equals(ext, ".html", StringComparison.OrdinalIgnoreCase) ||
                String.Equals(ext, ".htm", StringComparison.OrdinalIgnoreCase);
        }

        private static bool IsBundled(string path)
        {
            string name = Path.GetFileName(path);
            return Regex.IsMatch(name, @"(?:\.min\.[cm]?js$|^three(?:\.(?:module|cjs|core|webgpu|tsl|nodes))?\.[cm]?js$)", RegexOptions.IgnoreCase);
        }

        private string Relative(string path)
        {
            return path.Substring(Root.Length + 1).Replace('\\', '/');
        }

        private void Issue(string path, int line, string message)
        {
            if (Issues.Count >= 500) return;
            Issues.Add(new Dictionary<string, object> {
                { "file", DisplayPath(path) }, { "line", Math.Max(1, line) }, { "message", message }
            });
        }

        private static bool SkipRelative(string rel)
        {
            string[] parts = rel.Split('/');
            for (int i = 0; i < parts.Length; i++)
            {
                if (parts[i].StartsWith(".", StringComparison.Ordinal) || SkipFolders.Contains(parts[i])) return true;
                if (i > 0 && String.Equals(parts[i - 1], "Assets", StringComparison.OrdinalIgnoreCase)
                    && String.Equals(parts[i], "ThreeImports", StringComparison.OrdinalIgnoreCase)) return true;
            }
            return false;
        }

        private void Scan(bool collectScripts)
        {
            Queue<string> folders = new Queue<string>();
            folders.Enqueue(Root);
            int entries = 0;
            while (folders.Count > 0)
            {
                string folder = folders.Dequeue();
                try
                {
                    foreach (string path in Directory.EnumerateFileSystemEntries(folder))
                    {
                        if (++entries > 60000)
                        {
                            Issue("项目", 1, "目录项超过 60,000 个，已停止继续索引。可选择较小的源码目录以补全资源。");
                            return;
                        }
                        string rel = Relative(path);
                        if (SkipRelative(rel)) continue;
                        FileAttributes attr;
                        try { attr = File.GetAttributes(path); }
                        catch (IOException) { continue; }
                        catch (UnauthorizedAccessException) { continue; }
                        if ((attr & (FileAttributes.ReparsePoint | FileAttributes.Hidden | FileAttributes.System)) != 0) continue;
                        if ((attr & FileAttributes.Directory) != 0) folders.Enqueue(path);
                        else if (Media.Contains(Path.GetExtension(path))) Assets[rel] = path;
                        else if (collectScripts && IsHtml(path)) pages.Add(path);
                        else if (collectScripts && IsScript(path) && !IsBundled(path)) scripts.Add(path);
                    }
                }
                catch (IOException e) { Issue(folder == Root ? "项目" : Relative(folder), 1, e.Message); }
                catch (UnauthorizedAccessException e) { Issue(folder == Root ? "项目" : Relative(folder), 1, e.Message); }
            }
        }

        private int Rank(string path)
        {
            string rel = Relative(path).ToLowerInvariant();
            string bare = Path.GetFileNameWithoutExtension(rel);
            if (rel == "index.html" || rel == "index.htm") return 0;
            if (rel.StartsWith("src/") && rel.Count(c => c == '/') == 1 && bare == "main") return 1;
            if (!rel.Contains("/") && bare == "main") return 2;
            if (rel.StartsWith("src/") && rel.Count(c => c == '/') == 1 && (bare == "index" || bare == "app")) return 3;
            if (!rel.Contains("/") && (bare == "index" || bare == "app")) return 4;
            return 10 + rel.Count(c => c == '/');
        }

        private void AddDirectoryEntries()
        {
            List<string> html = pages.OrderBy(Rank).ThenBy(x => x, StringComparer.OrdinalIgnoreCase).ToList();
            List<string> js = scripts.OrderBy(Rank).ThenBy(x => x, StringComparer.OrdinalIgnoreCase).ToList();
            if (html.Count > 0 && (Rank(html[0]) == 0 || js.Count == 0 || Rank(js[0]) >= 10))
            {
                foreach (string entry in html)
                {
                    ReadHtml(entry);
                    ReadPending();
                    if (Files.Count > 0) return;
                }
            }
            foreach (string entry in js)
            {
                Enqueue(entry);
                ReadPending();
                if (Rank(entry) < 10 && Files.Count > 0) return;
            }
        }

        private string Slurp(string path)
        {
            if (sourceLimit) return null;
            try
            {
                long bytes = new FileInfo(path).Length;
                if (bytes > 4L * 1024 * 1024)
                {
                    Issue(Relative(path), 1, "此源码超过 4 MiB，已跳过。请使用拆分前的模块化源码。");
                    return null;
                }
                if (readBytes + bytes > 24L * 1024 * 1024 || Files.Count >= 512)
                {
                    sourceLimit = true;
                    Issue(Relative(path), 1, "源码达到 24 MiB 或 512 个模块的分析上限，后续文件已跳过。");
                    return null;
                }
                readBytes += bytes;
                return File.ReadAllText(path, Encoding.UTF8);
            }
            catch (IOException e) { Issue(Relative(path), 1, e.Message); }
            catch (UnauthorizedAccessException e) { Issue(Relative(path), 1, e.Message); }
            return null;
        }

        private string LocalPath(string folder, string url)
        {
            try
            {
                if (String.IsNullOrWhiteSpace(url) || url.StartsWith("//") || url.IndexOf(':') >= 0 || url.Contains("\\")) return null;
                string name = Uri.UnescapeDataString(url.Split('?', '#')[0]);
                if (name.Contains("\\") || name.Contains(":") || name.StartsWith("//") || name.Length == 0) return null;
                string path = Path.GetFullPath(Path.Combine(name.StartsWith("/") ? Root : folder, name.TrimStart('/').Replace('/', '\\')));
                if (!path.StartsWith(Root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) return null;
                string rel = Relative(path);
                if (SkipRelative(rel)) return null;
                string part = path;
                while (!String.Equals(part, Root, StringComparison.OrdinalIgnoreCase))
                {
                    if ((File.Exists(part) || Directory.Exists(part)) &&
                        (File.GetAttributes(part) & (FileAttributes.ReparsePoint | FileAttributes.Hidden | FileAttributes.System)) != 0) return null;
                    part = Path.GetDirectoryName(part);
                }
                return path;
            }
            catch (ArgumentException) { return null; }
            catch (NotSupportedException) { return null; }
            catch (IOException) { return null; }
            catch (UnauthorizedAccessException) { return null; }
        }

        private void Enqueue(string path)
        {
            if (visited.Add(path)) pending.Enqueue(path);
        }

        private void ReadPending()
        {
            while (pending.Count > 0 && !sourceLimit)
            {
                string file = pending.Dequeue();
                string body = Slurp(file);
                if (body != null) AddScript(Relative(file), body);
            }
        }

        private void AddScript(string relative, string body)
        {
            Files.Add(new Dictionary<string, object> { { "path", relative }, { "text", body } });
            string folder = Path.GetDirectoryName(Path.Combine(Root, relative));
            int previousOffset = 0;
            int line = 1;
            try
            {
                foreach (Match m in Dependencies.Matches(body))
                {
                    if (!m.Groups["path"].Success) continue;
                    string spec = m.Groups["path"].Value;
                    if (!spec.StartsWith("./") && !spec.StartsWith("../")) continue;
                    string clean = spec.Split('?', '#')[0];
                    if (clean.IndexOfAny(Path.GetInvalidPathChars()) >= 0) continue;
                    string ext = Path.GetExtension(clean);
                    if (ext.Length > 0 && !Extensions.Contains(ext, StringComparer.OrdinalIgnoreCase)) continue;
                    string path = LocalPath(folder, spec);
                    if (path != null && IsBundled(path)) continue;
                    string resolved = null;
                    if (path != null)
                    {
                        string stem = Regex.Replace(path, @"\.(?:mjs|cjs|js|jsx)$", "", RegexOptions.IgnoreCase);
                        IEnumerable<string> possible = new string[] { path }.Concat(Extensions.Select(x => stem + x))
                            .Concat(Extensions.Select(x => Path.Combine(path, "index" + x)));
                        foreach (string candidate in possible)
                        {
                            if (File.Exists(candidate) && IsScript(candidate) && LocalPath(Root, Relative(candidate)) != null)
                            { resolved = candidate; break; }
                        }
                    }
                    if (resolved != null) Enqueue(resolved);
                    else if (Issues.Count < 500)
                    {
                        AdvanceLine(body, m.Index, ref previousOffset, ref line);
                        Issue(relative, line, "未找到项目内的本地脚本依赖 " + spec);
                    }
                }
            }
            catch (RegexMatchTimeoutException) { Issue(relative, 1, "提取依赖超时，部分本地模块可能需要单独转换。"); }
        }

        private static void AdvanceLine(string text, int index, ref int previousOffset, ref int line)
        {
            for (int i = previousOffset; i < index; i++)
                if (text[i] == '\n' || (text[i] == '\r' && (i + 1 >= text.Length || text[i + 1] != '\n'))) line++;
            previousOffset = index;
        }

        private void ReadHtml(string path)
        {
            string html = Slurp(path);
            if (html == null) return;
            string rel = Relative(path);
            int index = 0;
            int previousOffset = 0;
            int line = 1;
            try
            {
                foreach (Match tag in ScriptTags.Matches(html))
                {
                    if (!tag.Groups["attrs"].Success) continue;
                    Dictionary<string, string> attr = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                    foreach (Match a in Attributes.Matches(tag.Groups["attrs"].Value))
                        if (!attr.ContainsKey(a.Groups["key"].Value))
                            attr[a.Groups["key"].Value] = System.Net.WebUtility.HtmlDecode(a.Groups["v"].Value);
                    string type;
                    attr.TryGetValue("type", out type);
                    type = (type ?? "").Trim().ToLowerInvariant().Split(';')[0];
                    if (type != "" && type != "module" && type != "text/javascript" && type != "application/javascript"
                        && type != "text/ecmascript" && type != "application/ecmascript" && type != "text/typescript") continue;
                    if (attr.ContainsKey("nomodule")) continue;
                    AdvanceLine(html, tag.Groups["body"].Index, ref previousOffset, ref line);
                    string src;
                    if (attr.TryGetValue("src", out src))
                    {
                        string cleanUrl = src.Split('?', '#')[0];
                        if (cleanUrl.IndexOfAny(Path.GetInvalidPathChars()) < 0 && IsBundled(cleanUrl)) continue;
                        string local = LocalPath(Path.GetDirectoryName(path), src);
                        if (local != null && IsScript(local) && File.Exists(local)) { Enqueue(local); ReadPending(); }
                        else Issue(rel, line, "未读取外链或缺失的脚本 " + src);
                        continue;
                    }
                    string body = tag.Groups["body"].Value;
                    if (String.IsNullOrWhiteSpace(body)) continue;
                    if (sourceLimit || Files.Count >= 512) { Issue(rel, line, "已达到源码分析上限。"); break; }
                    htmlLinePadding += line - 1;
                    if (htmlLinePadding > 8 * 1024 * 1024)
                    { Issue(rel, line, "内联脚本过多，已达到行号索引上限。请将脚本拆成独立文件。"); break; }
                    string key;
                    do { key = rel + ".inline-" + (++index) + (type == "text/typescript" ? ".ts" : ".js"); }
                    while (File.Exists(Path.Combine(Root, key)));
                    virtualOwners[key] = rel;
                    AddScript(key, new string('\n', line - 1) + body);
                    ReadPending();
                }
            }
            catch (RegexMatchTimeoutException) { Issue(rel, 1, "解析 HTML 超时，请选择实际的脚本入口。"); }
        }
    }
}
