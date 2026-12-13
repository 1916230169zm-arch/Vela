using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

namespace ThreeToUnity
{
    internal static class AssetCopier
    {
        private static readonly HashSet<string> Models = Extensions(".fbx .gltf .glb");
        private static readonly HashSet<string> Textures = Extensions(".png .jpg .jpeg .bmp .tga .tif .tiff .psd .exr .hdr .dds .webp .ktx .ktx2 .basis .gif .avif");
        private static readonly HashSet<string> Buffers = Extensions(".bin .buffer .drc .meshopt");
        private static readonly char[] InvalidNames = Path.GetInvalidFileNameChars();
        private static readonly Regex Device = new Regex(@"^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
        private const int MaxGltfJsonBytes = 64 * 1024 * 1024;

        private static HashSet<string> Extensions(string words)
        {
            return new HashSet<string>(words.Split(' '), StringComparer.OrdinalIgnoreCase);
        }

        public static void Copy(SourceInput input, Dictionary<string, object> scene, string stagingFolder)
        {
            object raw;
            if (!scene.TryGetValue("nodes", out raw) || !(raw is object[])) return;
            var job = new Job(input, stagingFolder);
            foreach (object item in (object[])raw)
            {
                var node = item as Dictionary<string, object>;
                if (node == null) continue;
                job.CopyField(node, node, "asset", Models);
                object material;
                if (node.TryGetValue("material", out material) && material is Dictionary<string, object>)
                    job.CopyField(node, (Dictionary<string, object>)material, "texture", Textures);
            }
        }

        private sealed class Job
        {
            private readonly SourceInput input;
            private readonly string root;
            private readonly string staging;
            private readonly string output;
            private readonly HashSet<string> copied = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            private readonly HashSet<string> warnings = new HashSet<string>(StringComparer.Ordinal);
            private readonly Dictionary<string, string> resolved = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            private readonly Dictionary<string, List<string>> filenames = new Dictionary<string, List<string>>(StringComparer.OrdinalIgnoreCase);

            public Job(SourceInput input, string stagingFolder)
            {
                this.input = input;
                root = Path.GetFullPath(input.Root);
                staging = Path.GetFullPath(stagingFolder);
                output = Path.Combine(staging, "ResourcesSource");
                foreach (string key in input.Assets.Keys)
                {
                    string last = key.Substring(key.LastIndexOf('/') + 1);
                    List<string> paths;
                    if (!filenames.TryGetValue(last, out paths)) filenames.Add(last, paths = new List<string>());
                    paths.Add(key);
                }
            }

            public void CopyField(Dictionary<string, object> node, Dictionary<string, object> target, string field, HashSet<string> extensions)
            {
                object raw;
                if (!target.TryGetValue(field, out raw) || raw == null) return;
                target[field] = null;
                string path = raw as string;
                if (String.IsNullOrWhiteSpace(path)) return;
                try
                {
                    string lookup = CleanPath(path, true, false);
                    if (!extensions.Contains(Path.GetExtension(lookup))) throw new InvalidDataException("文件类型不属于可导入的资源类型。");
                    string sourcePath = Resolve(lookup);
                    if (!copied.Contains(sourcePath))
                    {
                        string source = Source(sourcePath);
                        string ext = Path.GetExtension(sourcePath);
                        if (ext.Equals(".gltf", StringComparison.OrdinalIgnoreCase) || ext.Equals(".glb", StringComparison.OrdinalIgnoreCase))
                        {
                            // Resolve the complete dependency list before publishing a model.
                            var dependencies = GltfDependencies(source, sourcePath, ext);
                            foreach (string dependency in dependencies) CopyOne(dependency);
                        }
                        CopyOne(sourcePath);
                    }
                    target[field] = sourcePath;
                }
                catch (Exception error)
                {
                    if (!(error is IOException || error is UnauthorizedAccessException || error is ArgumentException ||
                          error is InvalidOperationException || error is NotSupportedException || error is System.Security.SecurityException ||
                          error is InvalidDataException || error is FormatException)) throw;
                    object sourceFile, sourceLine;
                    node.TryGetValue("sourceFile", out sourceFile);
                    node.TryGetValue("sourceLine", out sourceLine);
                    string message = "资源未导出：" + Limit(path) + "。" + error.Message;
                    if (warnings.Add(sourceFile + "|" + sourceLine + "|" + message))
                        input.Issues.Add(new Dictionary<string, object> { { "file", input.DisplayPath(sourceFile as string) ?? path }, { "line", sourceLine ?? 1 }, { "message", message } });
                }
            }

            private string Resolve(string lookup)
            {
                string existing;
                if (resolved.TryGetValue(lookup, out existing)) return existing;
                if (input.Assets.ContainsKey(lookup)) return resolved[lookup] = ActualKey(lookup);
                var roots = new[] { "public/" + lookup, "static/" + lookup }.Where(input.Assets.ContainsKey).ToList();
                if (roots.Count == 1) return resolved[lookup] = ActualKey(roots[0]);
                if (roots.Count > 1) throw Ambiguous(roots);
                List<string> candidates;
                if (filenames.TryGetValue(Path.GetFileName(lookup), out candidates))
                {
                    var matches = candidates.Where(k => k.EndsWith("/" + lookup, StringComparison.OrdinalIgnoreCase)).ToList();
                    if (matches.Count == 1) return resolved[lookup] = matches[0];
                    if (matches.Count > 1) throw Ambiguous(matches);
                }
                throw new FileNotFoundException("在源码目录和静态资源目录中找不到该文件。");
            }

            private string ActualKey(string key)
            {
                // Preserve disk spelling for projects later opened on a case-sensitive filesystem.
                return filenames[Path.GetFileName(key)].First(k => String.Equals(key, k, StringComparison.OrdinalIgnoreCase));
            }

            private static Exception Ambiguous(List<string> matches)
            {
                return new InvalidDataException("有多个候选文件，请明确路径：" + String.Join("、", matches.OrderBy(p => p, StringComparer.OrdinalIgnoreCase).Take(5)));
            }

            private string Source(string key)
            {
                string actual;
                if (!input.Assets.TryGetValue(key, out actual)) throw new FileNotFoundException("缺少 glTF 的本地依赖：" + key);
                string expected = Under(root, key);
                if (!String.Equals(expected, Path.GetFullPath(actual), StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("资源索引路径与源码目录不匹配。");
                CheckReparse(root, expected);
                if (!File.Exists(expected)) throw new FileNotFoundException("源文件已不存在：" + key);
                return expected;
            }

            private void CopyOne(string key)
            {
                if (copied.Contains(key)) return;
                string from = Source(key);
                string to = Under(output, key);
                CheckReparse(staging, to);
                Directory.CreateDirectory(Path.GetDirectoryName(to));
                CheckReparse(staging, to);
                string temporary = Path.Combine(Path.GetDirectoryName(to), Guid.NewGuid().ToString("N") + ".part");
                try
                {
                    File.Copy(from, temporary, false);
                    File.SetAttributes(temporary, FileAttributes.Normal);
                    File.Move(temporary, to);
                }
                finally
                {
                    if (File.Exists(temporary)) File.Delete(temporary);
                }
                copied.Add(key);
            }

            private List<string> GltfDependencies(string source, string key, string ext)
            {
                string json = ReadGltfJson(source, ext);
                var parser = new JavaScriptSerializer { MaxJsonLength = MaxGltfJsonBytes, RecursionLimit = 160 };
                var document = parser.DeserializeObject(json) as Dictionary<string, object>;
                object asset, version;
                if (document == null || !document.TryGetValue("asset", out asset) || !(asset is Dictionary<string, object>) ||
                    !((Dictionary<string, object>)asset).TryGetValue("version", out version) || (version as string) != "2.0")
                    throw new InvalidDataException("仅支持 glTF 2.0 模型。");

                var allowedUriObjects = new HashSet<Dictionary<string, object>>();
                var dependencies = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                foreach (var group in new[] { "buffers", "images" })
                {
                    object raw;
                    if (!document.TryGetValue(group, out raw)) continue;
                    var entries = raw as object[];
                    if (entries == null) throw new InvalidDataException("glTF 的 " + group + " 字段格式无效。");
                    foreach (var value in entries)
                    {
                        var entry = value as Dictionary<string, object>;
                        object rawUri;
                        if (entry == null) throw new InvalidDataException("glTF 资源项格式无效。");
                        if (!entry.TryGetValue("uri", out rawUri)) continue;
                        allowedUriObjects.Add(entry);
                        string uri = rawUri as string;
                        if (String.IsNullOrWhiteSpace(uri)) throw new InvalidDataException("glTF 依赖的 URI 为空。");
                        if (uri.StartsWith("data:", StringComparison.OrdinalIgnoreCase)) continue;
                        string relative = CleanPath(uri, false, true);
                        var allowed = group == "buffers" ? Buffers : Textures;
                        if (!allowed.Contains(Path.GetExtension(relative))) throw new InvalidDataException("不支持此 glTF 依赖文件类型：" + Limit(uri));
                        string dir = key.LastIndexOf('/') >= 0 ? key.Substring(0, key.LastIndexOf('/') + 1) : "";
                        string full = Under(root, dir + relative);
                        string local = full.Substring(root.TrimEnd('\\', '/').Length + 1).Replace('\\', '/');
                        Source(local);
                        Under(output, dir + relative);
                        dependencies.Add(local);
                    }
                }
                CheckOtherUris(document, allowedUriObjects);
                return dependencies.ToList();
            }

            private static string ReadGltfJson(string source, string ext)
            {
                var utf8 = new UTF8Encoding(false, true);
                if (ext.Equals(".gltf", StringComparison.OrdinalIgnoreCase))
                {
                    if (new FileInfo(source).Length > MaxGltfJsonBytes) throw new InvalidDataException("glTF JSON 超出 64 MB 解析上限。");
                    return File.ReadAllText(source, utf8);
                }
                using (var reader = new BinaryReader(File.OpenRead(source)))
                {
                    if (reader.BaseStream.Length < 20 || reader.ReadUInt32() != 0x46546c67 || reader.ReadUInt32() != 2 ||
                        reader.ReadUInt32() != reader.BaseStream.Length) throw new InvalidDataException("GLB 文件头无效。");
                    uint size = reader.ReadUInt32();
                    if (reader.ReadUInt32() != 0x4e4f534a || size > MaxGltfJsonBytes || size > reader.BaseStream.Length - reader.BaseStream.Position)
                        throw new InvalidDataException("GLB 的 JSON 数据块无效或超过 64 MB。");
                    return utf8.GetString(reader.ReadBytes((int)size));
                }
            }

            private static void CheckOtherUris(object node, HashSet<Dictionary<string, object>> allowed)
            {
                var dict = node as Dictionary<string, object>;
                if (dict != null)
                {
                    foreach (var p in dict)
                    {
                        if (p.Key == "extras") continue;
                        if ((String.Equals(p.Key, "uri", StringComparison.OrdinalIgnoreCase) || String.Equals(p.Key, "url", StringComparison.OrdinalIgnoreCase)) &&
                            !(p.Key == "uri" && allowed.Contains(dict)))
                            throw new InvalidDataException("glTF 扩展含有尚不支持的外部引用。");
                        if (p.Value is Dictionary<string, object> || p.Value is object[]) CheckOtherUris(p.Value, allowed);
                    }
                }
                else if (node is object[]) foreach (object child in (object[])node) CheckOtherUris(child, allowed);
            }

            private static string Limit(string value) { return value.Length <= 180 ? value : value.Substring(0, 180) + "…"; }

            private static string CleanPath(string path, bool allowWebRoot, bool allowParents)
            {
                // Decode glTF URIs and web asset paths once, then validate Windows path semantics.
                if (path.IndexOfAny(new[] { '?', '#' }) >= 0) throw new InvalidDataException("带查询串或片段的路径需要手动处理。");
                string decoded = Uri.UnescapeDataString(path).Replace('\\', '/');
                if (Regex.IsMatch(decoded, "%[a-fA-F0-9]{2}")) throw new InvalidDataException("多次转义的 URI 路径需要手动处理。");
                if (decoded.StartsWith("//", StringComparison.Ordinal) || (!allowWebRoot && decoded.StartsWith("/", StringComparison.Ordinal)))
                    throw new InvalidDataException("仅支持源码目录内的本地相对路径。");
                if (allowWebRoot && decoded.StartsWith("/", StringComparison.Ordinal)) decoded = decoded.Substring(1);
                var parts = new List<string>();
                foreach (string part in decoded.Split('/'))
                {
                    if (part.Length == 0 || part == ".") continue;
                    if (part == ".." && allowParents) { parts.Add(part); continue; }
                    if (part == ".." || part.EndsWith(".", StringComparison.Ordinal) || part.EndsWith(" ", StringComparison.Ordinal) ||
                        part.IndexOfAny(InvalidNames) >= 0 || Device.IsMatch(part))
                        throw new InvalidDataException("引用含有不支持的路径成分。");
                    parts.Add(part);
                }
                if (parts.Count == 0) throw new InvalidDataException("资源路径为空。");
                return String.Join("/", parts);
            }

            private static string Under(string boundary, string key)
            {
                string prefix = Path.GetFullPath(boundary).TrimEnd('\\', '/') + Path.DirectorySeparatorChar;
                string full = Path.GetFullPath(Path.Combine(prefix, key.Replace('/', Path.DirectorySeparatorChar)));
                if (!full.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("引用越出本地资源目录。");
                return full;
            }

            private static void CheckReparse(string boundary, string target)
            {
                string rootPath = Path.GetFullPath(boundary).TrimEnd('\\', '/');
                string current = Path.GetFullPath(target);
                while (!String.IsNullOrEmpty(current))
                {
                    try
                    {
                        if ((File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0)
                            throw new InvalidDataException("资源路径经过符号链接或目录联接。");
                    }
                    catch (FileNotFoundException) { }
                    catch (DirectoryNotFoundException) { }
                    if (String.Equals(current.TrimEnd('\\', '/'), rootPath, StringComparison.OrdinalIgnoreCase)) return;
                    current = Path.GetDirectoryName(current);
                }
                throw new InvalidDataException("资源目录校验失败。");
            }
        }
    }
}
