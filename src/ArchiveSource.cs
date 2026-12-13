using System;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text.RegularExpressions;

namespace ThreeToUnity
{
    internal static class ArchiveSource
    {
        internal static string Extract(string archive, string destination)
        {
            Directory.CreateDirectory(destination);
            string prefix = Path.GetFullPath(destination).TrimEnd('\\') + "\\";
            long total = 0;
            using (ZipArchive zip = ZipFile.OpenRead(archive))
            {
                if (zip.Entries.Count > 100000) throw new InvalidDataException("ZIP 包中的文件数量超过 100,000。");
                foreach (ZipArchiveEntry entry in zip.Entries)
                {
                    string rel = entry.FullName.Replace('\\', '/');
                    while(rel.StartsWith("./",StringComparison.Ordinal)) rel=rel.Substring(2);
                    if(rel.Length==0 || rel==".")continue;
                    var parts = rel.TrimEnd('/').Split('/');
                    if (parts.Any(p => p.Length == 0 || p == "." || p == ".." || p.EndsWith(".") || p.EndsWith(" ") ||
                        p.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || Regex.IsMatch(p, @"^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)", RegexOptions.IgnoreCase)))
                        throw new InvalidDataException("ZIP 包含无效路径：" + rel);
                    if (parts.Any(p => p == ".git" || p == "__MACOSX")) continue;
                    string full = Path.GetFullPath(Path.Combine(destination, rel));
                    if (!full.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("ZIP 路径越界。");
                    if (rel.EndsWith("/")) continue;
                    if (entry.Length > 1024L * 1024 * 1024 || (total += entry.Length) > 4L * 1024 * 1024 * 1024)
                        throw new InvalidDataException("ZIP 解包大小超过本版支持范围。");
                    Directory.CreateDirectory(Path.GetDirectoryName(full));
                    using (Stream input = entry.Open())
                    using (FileStream output = new FileStream(full, FileMode.CreateNew))
                        input.CopyTo(output);
                }
            }
            string root = destination;
            for (int level = 0; level < 12; ++level)
            {
                if (File.Exists(Path.Combine(root, "index.html")) || File.Exists(Path.Combine(root, "package.json"))) break;
                string[] children = Directory.GetDirectories(root).Where(x => !Path.GetFileName(x).StartsWith(".")).ToArray();
                if (children.Length != 1 || Directory.GetFiles(root).Any(x => SourceExtension(x))) break;
                root = children[0];
            }
            return root;
        }

        private static bool SourceExtension(string path)
        {
            return Regex.IsMatch(path, @"\.(?:[cm]?[jt]sx?|html?)$", RegexOptions.IgnoreCase);
        }
    }
}
