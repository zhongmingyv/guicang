using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Web.Script.Serialization;

namespace EdgeObsidian
{
    // 读取本机 Edge 和 Chrome 日常使用的书签文件（不是归仓自己的独立配置），
    // 每个浏览器配置写一篇按文件夹分组的链接清单。
    internal static class BrowserBookmarks
    {
        private sealed class Source
        {
            public string Browser, Profile, File;
        }

        private static readonly string[][] Browsers = {
            new[] { "Edge", @"Microsoft\Edge\User Data", "收藏夹栏", "其他收藏夹", "移动设备收藏夹" },
            new[] { "Chrome", @"Google\Chrome\User Data", "书签栏", "其他书签", "移动设备书签" }
        };

        internal static string Export(string vault)
        {
            if (!Directory.Exists(vault)) throw new InvalidOperationException("请先选择笔记库目录。");
            var sources = FindSources();
            if (sources.Count == 0) throw new InvalidOperationException("没有找到 Edge 或 Chrome 的书签文件。");
            var directory = Path.Combine(vault, "浏览器书签");
            Directory.CreateDirectory(directory);
            int links = 0, notes = 0, changed = 0;
            foreach (var group in sources.GroupBy(source => source.Browser))
            {
                bool several = group.Count() > 1;
                foreach (var source in group)
                {
                    var labels = Browsers.First(browser => browser[0] == source.Browser);
                    int count;
                    var text = Render(source, labels, out count);
                    if (text == null) continue;
                    var name = source.Browser + " 书签" + (several ? "（" + SafeName(source.Profile) + "）" : "") + ".md";
                    if (Write(Path.Combine(directory, name), text)) changed++;
                    links += count;
                    notes++;
                }
            }
            if (notes == 0) throw new InvalidOperationException("书签文件无法读取，请稍后重试。");
            return "浏览器书签 · " + notes + " 份清单，共 " + links + " 个链接" + (changed == 0 ? "，没有变化" : "，已更新 " + changed + " 份");
        }

        // 导入浏览器导出的 HTML 书签文件（Netscape 书签格式，QQ浏览器、360、Firefox、Safari 等都支持导出），
        // 写成「导入书签 - 文件名.md」；再次导入同名文件时整篇重写。
        internal static string ImportHtml(string vault, string file)
        {
            if (!Directory.Exists(vault)) throw new InvalidOperationException("请先选择笔记库目录。");
            var html = ReadHtml(file);
            if (html.IndexOf("<a", StringComparison.OrdinalIgnoreCase) < 0 || html.IndexOf("href", StringComparison.OrdinalIgnoreCase) < 0)
                throw new InvalidOperationException("这个文件里没有找到书签链接。");
            var root = ParseHtml(html);
            var source = SafeName(Path.GetFileNameWithoutExtension(file));
            var title = "导入书签 - " + source;
            var body = new StringBuilder();
            int count = Folder(root, new List<string> { "书签" }, body);
            if (count == 0) throw new InvalidOperationException("这个文件里没有可用的网页链接。");
            var head = new StringBuilder();
            head.Append("---\n");
            head.Append("title: ").Append(Quote(title)).Append('\n');
            head.Append("browser: ").Append(Quote("导入的 HTML 书签")).Append('\n');
            head.Append("source_file: ").Append(Quote(Path.GetFileName(file))).Append('\n');
            head.Append("links: ").Append(count).Append('\n');
            head.Append("bookmarks_updated: ").Append(Quote(File.GetLastWriteTime(file).ToString("yyyy-MM-dd HH:mm"))).Append('\n');
            head.Append("tags:\n  - \"收藏大师\"\n  - \"浏览器书签\"\n---\n\n");
            head.Append("# ").Append(Escape(title)).Append("\n\n");
            head.Append("来源文件：").Append(Escape(Path.GetFileName(file))).Append(" · 共 ").Append(count)
                .Append(" 个链接 · 再次导入同名文件时整篇重写，请不要在这里编辑。\n");
            var directory = Path.Combine(vault, "浏览器书签");
            Directory.CreateDirectory(directory);
            bool changed = Write(Path.Combine(directory, title + ".md"), head.Append(body).ToString());
            return "导入书签 · " + source + "，共 " + count + " 个链接" + (changed ? "" : "，没有变化");
        }

        // 导出文件一般是 UTF-8；个别旧版浏览器导出为 GBK。
        private static string ReadHtml(string file)
        {
            var bytes = File.ReadAllBytes(file);
            try { return new UTF8Encoding(false, true).GetString(bytes).TrimStart('﻿'); }
            catch (DecoderFallbackException) { return Encoding.GetEncoding(936).GetString(bytes); }
        }

        // 把书签 HTML 转成和 Chromium 书签文件相同的节点结构（children/type/name/url），复用 Folder 输出。
        private static Dictionary<string, object> ParseHtml(string html)
        {
            var root = new Dictionary<string, object> { { "children", new List<object>() } };
            var stack = new Stack<Dictionary<string, object>>();
            var current = root;
            Dictionary<string, object> pendingFolder = null;
            bool topLevel = true;
            var token = new System.Text.RegularExpressions.Regex(
                @"<h3[^>]*>(?<folder>[\s\S]*?)</h3>|<a\s(?<attrs>[^>]*)>(?<title>[\s\S]*?)</a>|<dl[^>]*>|</dl\s*>",
                System.Text.RegularExpressions.RegexOptions.IgnoreCase);
            var href = new System.Text.RegularExpressions.Regex(@"\bhref\s*=\s*(?:""([^""]*)""|'([^']*)'|([^\s>]+))",
                System.Text.RegularExpressions.RegexOptions.IgnoreCase);
            foreach (System.Text.RegularExpressions.Match match in token.Matches(html))
            {
                var value = match.Value;
                if (match.Groups["folder"].Success)
                {
                    pendingFolder = new Dictionary<string, object> { { "type", "folder" }, { "name", PlainText(match.Groups["folder"].Value) },
                        { "children", new List<object>() } };
                    ((List<object>)current["children"]).Add(pendingFolder);
                }
                else if (match.Groups["attrs"].Success)
                {
                    var link = href.Match(match.Groups["attrs"].Value);
                    if (!link.Success) continue;
                    var url = System.Net.WebUtility.HtmlDecode(link.Groups[1].Success ? link.Groups[1].Value
                        : link.Groups[2].Success ? link.Groups[2].Value : link.Groups[3].Value).Trim();
                    ((List<object>)current["children"]).Add(new Dictionary<string, object> { { "type", "url" },
                        { "name", PlainText(match.Groups["title"].Value) }, { "url", url } });
                }
                else if (value.StartsWith("</", StringComparison.Ordinal))
                {
                    if (stack.Count > 0) current = stack.Pop();
                }
                else if (topLevel && pendingFolder == null)
                {
                    topLevel = false; // 最外层的 <DL> 就是根节点
                }
                else
                {
                    topLevel = false;
                    stack.Push(current);
                    current = pendingFolder ?? current;
                    pendingFolder = null;
                }
            }
            Finish(root);
            return root;
        }

        // Folder 读取 object[] 形式的 children。
        private static void Finish(Dictionary<string, object> node)
        {
            object children;
            if (!node.TryGetValue("children", out children) || !(children is List<object>)) return;
            var list = (List<object>)children;
            foreach (var child in list.OfType<Dictionary<string, object>>()) Finish(child);
            node["children"] = list.ToArray();
        }

        private static string PlainText(string html)
        {
            var text = System.Text.RegularExpressions.Regex.Replace(html, "<[^>]*>", "");
            return System.Net.WebUtility.HtmlDecode(text).Replace("\r", " ").Replace("\n", " ").Trim();
        }

        private static List<Source> FindSources()
        {
            var result = new List<Source>();
            var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            foreach (var browser in Browsers)
            {
                var root = Path.Combine(local, browser[1]);
                if (!Directory.Exists(root)) continue;
                var names = ProfileNames(Path.Combine(root, "Local State"));
                foreach (var profile in Directory.GetDirectories(root).OrderBy(path => path, StringComparer.OrdinalIgnoreCase))
                {
                    var folder = Path.GetFileName(profile);
                    var file = Path.Combine(profile, "Bookmarks");
                    if (folder != "Default" && !folder.StartsWith("Profile ", StringComparison.Ordinal)) continue;
                    if (!File.Exists(file)) continue;
                    string display;
                    result.Add(new Source { Browser = browser[0], File = file,
                        Profile = names.TryGetValue(folder, out display) && !String.IsNullOrWhiteSpace(display) ? display : folder });
                }
            }
            return result;
        }

        private static Dictionary<string, string> ProfileNames(string localState)
        {
            var names = new Dictionary<string, string>();
            try
            {
                var state = new JavaScriptSerializer { MaxJsonLength = Int32.MaxValue }.DeserializeObject(File.ReadAllText(localState)) as Dictionary<string, object>;
                var profile = Child(state, "profile");
                var cache = Child(profile, "info_cache");
                if (cache == null) return names;
                foreach (var entry in cache)
                {
                    var info = entry.Value as Dictionary<string, object>;
                    object name;
                    if (info != null && info.TryGetValue("name", out name) && name is string) names[entry.Key] = (string)name;
                }
            }
            catch (Exception) { /* 没有配置名称时使用目录名 */ }
            return names;
        }

        private static string Render(Source source, string[] labels, out int count)
        {
            count = 0;
            Dictionary<string, object> roots;
            DateTime modified;
            try
            {
                // 浏览器运行时会改写此文件，按共享方式读取。
                string json;
                using (var stream = new FileStream(source.File, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                using (var reader = new StreamReader(stream, Encoding.UTF8))
                    json = reader.ReadToEnd();
                modified = File.GetLastWriteTime(source.File);
                roots = Child(new JavaScriptSerializer { MaxJsonLength = Int32.MaxValue }.DeserializeObject(json) as Dictionary<string, object>, "roots");
            }
            catch (Exception) { return null; }
            if (roots == null) return null;

            var body = new StringBuilder();
            var rootNames = new[] { "bookmark_bar", "other", "synced" };
            for (int index = 0; index < rootNames.Length; index++)
            {
                var node = Child(roots, rootNames[index]);
                if (node != null) count += Folder(node, new List<string> { labels[2 + index] }, body);
            }
            var title = source.Browser + " 书签";
            var head = new StringBuilder();
            head.Append("---\n");
            head.Append("title: ").Append(Quote(title)).Append('\n');
            head.Append("browser: ").Append(Quote(source.Browser)).Append('\n');
            head.Append("profile: ").Append(Quote(source.Profile)).Append('\n');
            head.Append("links: ").Append(count).Append('\n');
            head.Append("bookmarks_updated: ").Append(Quote(modified.ToString("yyyy-MM-dd HH:mm"))).Append('\n');
            head.Append("tags:\n  - \"收藏大师\"\n  - \"浏览器书签\"\n---\n\n");
            head.Append("# ").Append(title).Append("\n\n");
            head.Append("配置：").Append(Escape(source.Profile)).Append(" · 共 ").Append(count).Append(" 个链接 · 每次同步按浏览器中的书签整篇重写，请不要在这里编辑。\n");
            return head.Append(body).ToString();
        }

        // 写出一个文件夹：先列出直接包含的链接，再依次写子文件夹。返回链接数。
        private static int Folder(Dictionary<string, object> node, List<string> path, StringBuilder output)
        {
            object children;
            if (!node.TryGetValue("children", out children) || !(children is object[])) return 0;
            var items = ((object[])children).OfType<Dictionary<string, object>>().ToList();
            var links = new StringBuilder();
            int count = 0;
            foreach (var item in items)
            {
                if (Text(item, "type") != "url") continue;
                var url = Text(item, "url");
                Uri parsed;
                if (!Uri.TryCreate(url, UriKind.Absolute, out parsed) || (parsed.Scheme != "http" && parsed.Scheme != "https")) continue;
                var name = Text(item, "name").Trim();
                links.Append("- [").Append(Escape(name.Length == 0 ? parsed.Host : name)).Append("](<")
                    .Append(url.Replace("<", "%3C").Replace(">", "%3E").Replace(" ", "%20")).Append(">)\n");
                count++;
            }
            int nested = 0;
            var sub = new StringBuilder();
            foreach (var item in items)
            {
                if (Text(item, "type") != "folder") continue;
                var name = Text(item, "name").Trim();
                nested += Folder(item, new List<string>(path) { name.Length == 0 ? "未命名文件夹" : name }, sub);
            }
            if (count + nested == 0) return 0;
            // 标题层级跟随文件夹深度，超过六级时用完整路径。
            int level = Math.Min(6, path.Count + 1);
            var heading = path.Count + 1 > 6 ? String.Join(" / ", path) : path[path.Count - 1];
            output.Append('\n').Append(new string('#', level)).Append(' ').Append(Escape(heading).Replace("\n", " ")).Append('\n');
            if (count > 0) output.Append('\n').Append(links);
            output.Append(sub);
            return count + nested;
        }

        private static bool Write(string file, string text)
        {
            if (File.Exists(file) && File.ReadAllText(file, Encoding.UTF8) == text) return false;
            var pending = file + ".tmp";
            File.WriteAllText(pending, text, new UTF8Encoding(false));
            if (File.Exists(file)) File.Replace(pending, file, null);
            else File.Move(pending, file);
            return true;
        }

        private static Dictionary<string, object> Child(Dictionary<string, object> parent, string key)
        {
            object value;
            return parent != null && parent.TryGetValue(key, out value) ? value as Dictionary<string, object> : null;
        }

        private static string Text(Dictionary<string, object> node, string key)
        {
            object value;
            return node.TryGetValue(key, out value) && value is string ? (string)value : "";
        }

        private static string Escape(string value)
        {
            var result = new StringBuilder();
            foreach (var character in value.Replace("\r", " ").Replace("\n", " "))
            {
                if ("\\`*_[]<>#|~".IndexOf(character) >= 0) result.Append('\\');
                result.Append(character);
            }
            return result.ToString();
        }

        private static string Quote(string value)
        {
            return new JavaScriptSerializer().Serialize(value);
        }

        private static string SafeName(string value)
        {
            var invalid = Path.GetInvalidFileNameChars();
            var name = new string(value.Select(character => invalid.Contains(character) || "[]#^|".IndexOf(character) >= 0 ? ' ' : character).ToArray()).Trim();
            return name.Length == 0 ? "配置" : name.Length > 40 ? name.Substring(0, 40) : name;
        }
    }
}
