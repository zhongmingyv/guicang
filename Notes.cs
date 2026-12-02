using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Web.Script.Serialization;

namespace EdgeObsidian
{
    internal sealed class VaultEntry
    {
        public string Id { get; set; }
        public string Path { get; set; }
        public bool Open { get; set; }
    }

    internal static class VaultCatalog
    {
        internal static List<VaultEntry> Read()
        {
            return Read(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "obsidian", "obsidian.json"));
        }

        internal static List<VaultEntry> Read(string indexFile)
        {
            var result = new List<VaultEntry>();
            try
            {
                if (!File.Exists(indexFile)) return result;
                var index = new JavaScriptSerializer().DeserializeObject(File.ReadAllText(indexFile)) as Dictionary<string, object>;
                object vaults;
                if (index == null || !index.TryGetValue("vaults", out vaults)) return result;
                var entries = vaults as Dictionary<string, object>;
                if (entries == null) return result;
                foreach (var entry in entries)
                {
                    var info = entry.Value as Dictionary<string, object>;
                    object path, open;
                    if (info == null || !info.TryGetValue("path", out path) || !Directory.Exists(path as string)) continue;
                    result.Add(new VaultEntry { Id = entry.Key, Path = (string)path, Open = info.TryGetValue("open", out open) && Object.Equals(open, true) });
                }
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            catch (ArgumentException) { }
            catch (InvalidOperationException) { }
            return result;
        }

        internal static VaultEntry Resolve(string selected, IEnumerable<VaultEntry> entries)
        {
            if (String.IsNullOrWhiteSpace(selected) || !Directory.Exists(selected)) return null;
            var normalized = NormalizedDirectory(selected);
            return entries.FirstOrDefault(item => String.Equals(normalized, NormalizedDirectory(item.Path), StringComparison.OrdinalIgnoreCase));
        }

        private static string NormalizedDirectory(string directory)
        {
            return Path.GetFullPath(directory).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        }
    }
}
