using System;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;

namespace EdgeObsidian
{
    // 只操作测试进程指定的空目录，不写注册表，不启动浏览器或读取现有绑定。
    internal static class WindowsPlatformTests
    {
        private static void Check(bool ok, string label)
        {
            if (!ok) throw new Exception(label);
        }

        private static void Write(string file, string value)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(file));
            File.WriteAllText(file, value);
        }

        public static void Main(string[] args)
        {
            var root = args.Single();
            var exe = Path.Combine(root, "归仓.exe");
            var windows = new WindowsPlatform(root, exe);
            IDesktopPlatform host = windows;
            Check(host.StateDirectory == Path.Combine(root, "state"), "state");
            Check(windows.StartupCommand == "\"" + exe + "\" --tray", "startup");
            Check(!host.Updates.Installed && host.Updates.PackageExtension == ".exe", "developer build");
            Write(Path.Combine(root, "unins000.exe"), "");
            Check(host.Updates.Installed && host.Updates.Manifest == "https://echoshorts.win/guicang/update.json", "update");
            Updater.MarkChecked(host.StateDirectory);
            Check(Updater.LastCheck(host.StateDirectory) != DateTime.MinValue &&
                File.Exists(Path.Combine(root, "state", "update-check.txt")), "update-check");

            Check(host.NodeBinary == "node.exe", "node PATH fallback");
            var node = Path.Combine(root, "node", "node.exe");
            Write(node, "");
            foreach (var script in new[] { "edge.mjs", "clawbot.mjs", "bot-worker.mjs", "ocr-worker.mjs" })
            {
                var arg = script == "bot-worker.mjs" ? "feishu" : "--desktop";
                using (var worker = host.CreateWorker(script, arg))
                {
                    var info = worker.StartInfo;
                    Check(info.FileName == node && info.WorkingDirectory == root &&
                        info.Arguments == "\"" + Path.Combine(root, script) + "\" " + arg, "worker: " + script);
                    Check(!info.UseShellExecute && info.CreateNoWindow && info.RedirectStandardInput &&
                        info.RedirectStandardOutput && info.RedirectStandardError && info.StandardOutputEncoding == Encoding.UTF8,
                        "stdio: " + script);
                }
            }
            Check(host.CreateChromeInstaller() == null && host.FindBrowser("chrome") == null, "no Chrome");
            var chrome = Path.Combine(root, "chrome-for-testing", Environment.Is64BitOperatingSystem ? "chrome-win64" : "chrome-win32", "chrome.exe");
            Write(chrome, "");
            Write(Path.Combine(root, "install-chrome.ps1"), "");
            using (var installer = host.CreateChromeInstaller())
                Check(host.FindBrowser("chrome") == chrome && installer.StartInfo.FileName == "powershell.exe" &&
                    installer.StartInfo.Arguments.EndsWith("\"" + Path.Combine(root, "install-chrome.ps1") + "\""), "Chrome");

            // 用旧版格式生成模拟记录，验证双向兼容。仅测试临时随机数据。
            foreach (var name in new[] { "inbox-key", "feishu", "dingtalk", "qqbot", "wecom" })
            {
                var file = Path.Combine(root, "state", "bots", name + ".dat");
                Directory.CreateDirectory(Path.GetDirectoryName(file));
                var entropy = name == "inbox-key" ? null : Encoding.UTF8.GetBytes(name);
                var bytes = Guid.NewGuid().ToByteArray();
                File.WriteAllBytes(file, ProtectedData.Protect(bytes, entropy, DataProtectionScope.CurrentUser));
                Check(host.Secrets.Exists(name) && host.Secrets.Read(name).SequenceEqual(bytes), "read legacy " + name);
                if (name == "inbox-key")
                {
                    bool refused = false;
                    try { host.Secrets.Write(name, Guid.NewGuid().ToByteArray(), false); }
                    catch (IOException) { refused = true; }
                    Check(refused && host.Secrets.Read(name).SequenceEqual(bytes), "preserve inbox");
                }
                host.Secrets.Delete(name);
                Check(!host.Secrets.Exists(name), "delete temporary " + name);
                host.Secrets.Write(name, bytes, false);
                if (name != "inbox-key") host.Secrets.Write(name, bytes = Guid.NewGuid().ToByteArray(), true);
                var saved = File.ReadAllBytes(file);
                Check(ProtectedData.Unprotect(saved, entropy, DataProtectionScope.CurrentUser).SequenceEqual(bytes), "legacy reader " + name);
            }

            var vault = Path.Combine(root, "测试库");
            Directory.CreateDirectory(vault);
            Func<string, string> profiles = name => Path.Combine(root, "profiles", name);
            foreach (var name in new[] { "Chrome", "Edge" })
            {
                Check(host.BookmarkRoot(name).EndsWith(name + @"\User Data"), "profile " + name);
                Write(Path.Combine(profiles(name), "Default", "Bookmarks"),
                    "{\"roots\":{\"bookmark_bar\":{\"children\":[{\"type\":\"url\",\"name\":\"example\",\"url\":\"https://example.org\"}]}}}");
            }
            BrowserBookmarks.Export(vault, profiles);
            foreach (var name in new[] { "Chrome", "Edge" })
            {
                var note = File.ReadAllText(Path.Combine(vault, "浏览器书签", name + " 书签.md"));
                Check(note.Contains(name == "Chrome" ? "书签栏" : "收藏夹栏") && note.Contains("https://example.org"), "bookmark " + name);
            }
        }
    }
}
