using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

namespace ThreeToUnity
{
    internal static class UnitySetup
    {
        private static readonly Encoding Utf8 = new UTF8Encoding(false);
        private const string Universal = "com.unity.render-pipelines.universal";
        private const string HighDefinition = "com.unity.render-pipelines.high-definition";
        internal const string PendingFile = ".three-to-unity-pipeline";

        // Prepare the project on disk. The first and only Editor import also runs the scene builder.
        internal static string Write(string root, string name, UnityInstall editor, string pipeline, Action<string> log)
        {
            string manager = Path.Combine(Path.GetDirectoryName(editor.Path), @"Data\Resources\PackageManager");
            string packages = Path.Combine(manager, "BuiltInPackages");
            if (!Directory.Exists(packages)) throw new IOException("Unity 安装缺少内置包目录，请在 Unity Hub 修复此版本。\r\n" + packages);
            string renderPackage = pipeline == "URP" ? Universal : pipeline == "HDRP" ? HighDefinition : null;
            var dependencies = new SortedDictionary<string, string>(StringComparer.Ordinal);
            foreach (string module in Directory.GetDirectories(packages, "com.unity.modules.*"))
                dependencies.Add(Path.GetFileName(module), "1.0.0");
            dependencies.Add("com.unity.ugui", PackageVersion(packages, "com.unity.ugui"));
            // Unity 6.3 migrated to EntityId; later editors reject packages using GetInstanceID.
            var release = new Version(Regex.Match(editor.Version, @"^\d+\.\d+").Value);
            dependencies.Add("com.unity.inputsystem", release >= new Version(6000, 3) ? "1.19.0" : "1.11.2");
            string major = "";
            if (renderPackage != null)
            {
                string packageVersion = PackageVersion(packages, renderPackage);
                dependencies.Add(renderPackage, packageVersion);
                major = packageVersion.Split('.')[0];
                log("使用 Unity 自带的 " + pipeline + " " + packageVersion + "。");
            }
            Directory.CreateDirectory(Path.Combine(root, "Assets"));
            Directory.CreateDirectory(Path.Combine(root, "Packages"));
            string settings = Directory.CreateDirectory(Path.Combine(root, "ProjectSettings")).FullName;
            var json = new JavaScriptSerializer();
            File.WriteAllText(Path.Combine(root, "Packages", "manifest.json"), json.Serialize(new { dependencies = dependencies }), Utf8);
            File.WriteAllText(Path.Combine(settings, "ProjectVersion.txt"), "m_EditorVersion: " + editor.Version + "\n", Utf8);

            string template = FindTemplate(manager, release, pipeline, major);
            bool useTemplate = template != null;
            if (useTemplate)
            {
                log("正在读取渲染设置  " + Path.GetFileName(template));
                CopySettings(template, root);
            }
            else if (renderPackage != null)
                log("未缓存匹配的 " + pipeline + " 模板，将在导入时通过编辑器自带的管线包创建设置。");

            string player = Path.Combine(settings, "ProjectSettings.asset");
            string yaml = File.Exists(player) ? File.ReadAllText(player) :
                "%YAML 1.1\n%TAG !u! tag:unity3d.com,2011:\n--- !u!129 &1\nPlayerSettings:\n  serializedVersion: 24\n";
            // Persist the requested operation before publishing the project. A failed source
            // import can be retried in a later process without losing the chosen pipeline.
            string mode = !useTemplate && renderPackage != null ? "Init-" + pipeline : pipeline;
            string ticket = Guid.NewGuid().ToString("N") + " " + mode;
            yaml = Field(yaml, "productGUID", ProductId(ticket));
            yaml = Field(yaml, "companyName", "DefaultCompany");
            yaml = Field(yaml, "productName", json.Serialize(name));
            yaml = Field(yaml, "templateDefaultScene", "");
            yaml = Field(yaml, "activeInputHandler", "2"); // Both, for imported scripts and native UI
            if (renderPackage != null) yaml = Field(yaml, "m_ActiveColorSpace", "1");
            yaml = Regex.Replace(yaml, @"(?m)^  applicationIdentifier:[^\r\n]*(?:\r?\n    [^\r\n]+)*", "  applicationIdentifier: {}");
            File.WriteAllText(player, yaml, Utf8);
            File.WriteAllText(Path.Combine(root, PendingFile), ticket, Utf8);
            return ticket;
        }

        // Bind the random creation token and operation to this project's immutable product GUID.
        // Changing the operation or copying a ticket to another project invalidates the match.
        private static string ProductId(string ticket)
        {
            using (var hash = SHA256.Create())
                return BitConverter.ToString(hash.ComputeHash(Utf8.GetBytes(ticket)), 0, 16).Replace("-", "").ToLowerInvariant();
        }

        internal static string Pending(string root)
        {
            var file = new FileInfo(Path.Combine(root, PendingFile));
            if (!file.Exists) return "";
            if (file.Length <= 64 && (file.Attributes & FileAttributes.ReparsePoint) == 0)
            {
                string ticket = File.ReadAllText(file.FullName, Utf8);
                if (Regex.IsMatch(ticket, @"\A[0-9a-f]{32} (?:Built-in|(?:Init-)?(?:URP|HDRP))\z"))
                {
                    string player = Path.Combine(root, "ProjectSettings", "ProjectSettings.asset");
                    string id = "productGUID: " + ProductId(ticket);
                    if (File.Exists(player) && File.ReadLines(player).Any(line => line.Trim() == id)) return ticket;
                }
            }
            throw new InvalidDataException("待初始化的渲染管线记录损坏或不属于此工程，未修改工程。请核对 " + file.FullName);
        }

        internal static string PendingVerification(string root)
        {
            string ticket = Pending(root);
            if (ticket.Length == 0) return "";
            // Only use compiled-in code and constants. No project-provided text enters C# source.
            switch (ticket.Substring(33))
            {
                case "Built-in": return Verification("Built-in", true);
                case "URP": return Verification("URP", true);
                case "HDRP": return Verification("HDRP", true);
                case "Init-URP": return Verification("URP", false);
                case "Init-HDRP": return Verification("HDRP", false);
                default: throw new InvalidDataException("无法识别待初始化的渲染管线。");
            }
        }

        private static string PackageVersion(string packages, string name)
        {
            string path = Path.Combine(packages, name, "package.json");
            if (File.Exists(path))
            {
                var data = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(File.ReadAllText(path));
                object version;
                if (data != null && data.TryGetValue("version", out version) && version is string && !String.IsNullOrEmpty((string)version))
                    return (string)version;
            }
            throw new IOException("所选 Unity 缺少可用的 " + name + " 包，请在 Unity Hub 中修复此版本或选择其他版本。");
        }

        private static string Field(string yaml, string key, string value)
        {
            var field = new Regex(@"(?m)^  " + key + @":[^\r\n]*");
            string line = "  " + key + ": " + value;
            return field.IsMatch(yaml) ? field.Replace(yaml, m => line) : yaml.TrimEnd() + "\n" + line + "\n";
        }

        private static string FindTemplate(string manager, Version release, string pipeline, string major)
        {
            string pattern = pipeline == "Built-in" ? @"^com\.unity\.template\.3d-" +
                (release.Major >= 6000 ? "9" : "8") :
                pipeline == "URP" ? @"^com\.unity\.template\.(?:3d-cross-platform|urp-blank|universal)-" + major :
                @"^com\.unity\.template\.(?:3d-high-end|hdrp-blank|hd)-" + major;
            foreach (string dir in new[] { Path.Combine(manager, "ProjectTemplates"), Path.Combine(UnityProjects.Hub, "Templates") })
            {
                if (!Directory.Exists(dir)) continue;
                var match = Directory.EnumerateFiles(dir, "com.unity.template.*.tgz")
                    .Where(p => Regex.IsMatch(Path.GetFileName(p), pattern + @"\.\d+\.\d+\.tgz$"))
                    .OrderByDescending(p => Regex.Replace(Path.GetFileName(p), @"[0-9]+", n => n.Value.PadLeft(9, '0')), StringComparer.Ordinal).FirstOrDefault();
                if (match != null) return match;
            }
            return null;
        }

        // The desktop build targets .NET Framework. Read only the regular files needed from
        // Unity's npm tarballs, never links, tutorial scripts, sample scenes, or their build lists.
        private static void CopySettings(string tgz, string root)
        {
            const string prefix = "package/ProjectData~/";
            var allowed = new Regex(@"^(?:ProjectSettings/(?:ProjectSettings|GraphicsSettings|QualitySettings|InputManager|URPProjectSettings|HDRPProjectSettings|ShaderGraphSettings)\.asset|Assets/(?:Settings\.meta|UniversalRenderPipelineGlobalSettings\.asset(?:\.meta)?|Settings/(?:[\w -]+/)*[\w -]+(?:\.asset(?:\.meta)?|\.meta)))$");
            using (var archive = File.OpenRead(tgz))
            using (var gzip = new GZipStream(archive, CompressionMode.Decompress))
            using (var reader = new BinaryReader(gzip))
            {
                byte[] scratch = new byte[65536];
                for (;;)
                {
                    byte[] header = reader.ReadBytes(512);
                    if (header.Length != 512) throw new InvalidDataException("Unity 项目模板不完整，请在 Hub 中重新下载。");
                    if (header[0] == 0) break;
                    string member = Utf8.GetString(header, 0, 100).TrimEnd('\0');
                    int size = Convert.ToInt32(Encoding.ASCII.GetString(header, 124, 12).Trim(' ', '\0'), 8);
                    string rel = member.StartsWith(prefix, StringComparison.Ordinal) ? member.Substring(prefix.Length) : "";
                    int consumed = 0;
                    if ((header[156] == 0 || header[156] == '0') && allowed.IsMatch(rel))
                    {
                        if (size < 0 || size > 16777216) throw new InvalidDataException("Unity 模板的设置文件大小异常。");
                        string path = Path.Combine(root, rel.Replace('/', '\\'));
                        Directory.CreateDirectory(Path.GetDirectoryName(path));
                        byte[] data = reader.ReadBytes(size);
                        if (data.Length != size) throw new EndOfStreamException("Unity 模板的设置文件不完整。");
                        File.WriteAllBytes(path, data);
                        consumed = size;
                    }
                    long left = ((size + 511L) / 512) * 512 - consumed;
                    while (left > 0)
                    {
                        int read = reader.Read(scratch, 0, (int)Math.Min(left, scratch.Length));
                        if (read == 0) throw new EndOfStreamException("Unity 模板不完整。");
                        left -= read;
                    }
                }
            }
            if (!File.Exists(Path.Combine(root, "ProjectSettings", "GraphicsSettings.asset")))
                throw new InvalidDataException("所选 Unity 模板缺少 GraphicsSettings，请在 Hub 中重新下载。\r\n" + tgz);
        }

        private static string Verification(string pipeline, bool useTemplate)
        {
            string expected = pipeline == "URP" ? "UnityEngine.Rendering.Universal.UniversalRenderPipelineAsset" :
                pipeline == "HDRP" ? "UnityEngine.Rendering.HighDefinition.HDRenderPipelineAsset" : "";
            string setup = "";
            if (!useTemplate && expected.Length != 0)
            {
                string create = pipeline == "URP" ? @"
                    var rendererData = ScriptableObject.CreateInstance<UnityEngine.Rendering.Universal.UniversalRendererData>();
                    AssetDatabase.CreateAsset(rendererData, AssetDatabase.GenerateUniqueAssetPath(""Assets/Settings/UniversalRenderer.asset""));
                    var pipelineAsset = UnityEngine.Rendering.Universal.UniversalRenderPipelineAsset.Create(rendererData);" : @"
                    var pipelineAsset = ScriptableObject.CreateInstance<UnityEngine.Rendering.HighDefinition.HDRenderPipelineAsset>();";
                setup = @"
                if (!UnityEngine.Rendering.GraphicsSettings.defaultRenderPipeline)
                {
                    if (!AssetDatabase.IsValidFolder(""Assets/Settings"")) AssetDatabase.CreateFolder(""Assets"", ""Settings"");" + create + @"
                    AssetDatabase.CreateAsset(pipelineAsset, AssetDatabase.GenerateUniqueAssetPath(""Assets/Settings/RenderPipeline.asset""));
                    UnityEngine.Rendering.GraphicsSettings.defaultRenderPipeline = pipelineAsset;
                    AssetDatabase.SaveAssetIfDirty(pipelineAsset);
                }";
            }
            return setup + @"
                var projectPipeline = UnityEngine.Rendering.GraphicsSettings.defaultRenderPipeline;
                var activePipeline = QualitySettings.renderPipeline ? QualitySettings.renderPipeline : projectPipeline;
                if ((projectPipeline ? projectPipeline.GetType().FullName : """") != """ + expected + @""" ||
                    (activePipeline ? activePipeline.GetType().FullName : """") != """ + expected + @""")
                    throw new InvalidOperationException(""" + pipeline + @" · __VELA_PipelineInactive__"");
                Debug.Log(""[__VELA_Brand__] __VELA_PipelineVerified__ · " + pipeline + @""");";
        }
    }
}
