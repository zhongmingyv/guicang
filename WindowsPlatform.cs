using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Win32;

namespace EdgeObsidian
{
    internal sealed class WindowsPlatform : IDesktopPlatform
    {
        private readonly string root, executable;
        public string ResourceRoot { get { return root; } }
        public string StateDirectory { get { return Path.Combine(root, "state"); } }
        public ISecretStore Secrets { get; private set; }
        public IUpdatePlatform Updates { get; private set; }

        internal WindowsPlatform(string root, string executable)
        {
            this.root = root;
            this.executable = executable;
            Secrets = new WindowsSecretStore(Path.Combine(StateDirectory, "bots"));
            Updates = new WindowsUpdates(root);
        }

        public string ObsidianIndex
        {
            get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "obsidian", "obsidian.json"); }
        }

        public string BookmarkRoot(string browser)
        {
            var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            if (browser == "Edge") return Path.Combine(local, @"Microsoft\Edge\User Data");
            if (browser == "Chrome") return Path.Combine(local, @"Google\Chrome\User Data");
            throw new ArgumentException("不支持的书签来源", "browser");
        }

        private const string StartupPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private const string StartupName = "Guicang";
        internal string StartupCommand { get { return "\"" + executable + "\" --tray"; } }

        public bool StartupEnabled
        {
            get
            {
                using (var run = Registry.CurrentUser.OpenSubKey(StartupPath))
                    return run != null && String.Equals(run.GetValue(StartupName) as string, StartupCommand, StringComparison.OrdinalIgnoreCase);
            }
        }

        public void ChangeStartup(bool enable)
        {
            using (var run = Registry.CurrentUser.CreateSubKey(StartupPath))
            {
                if (enable) run.SetValue(StartupName, StartupCommand, RegistryValueKind.String);
                else if (String.Equals(run.GetValue(StartupName) as string, StartupCommand, StringComparison.OrdinalIgnoreCase))
                    run.DeleteValue(StartupName, false);
            }
        }

        public bool ObsidianInstalled
        {
            get
            {
                using (var key = Registry.ClassesRoot.OpenSubKey(@"obsidian\shell\open\command"))
                    if (key != null) return true;
                return File.Exists(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Programs\Obsidian\Obsidian.exe"));
            }
        }

        private static string FindVsCode()
        {
            foreach (var hive in new[] { Registry.CurrentUser, Registry.LocalMachine })
            using (var key = hive.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\App Paths\Code.exe"))
            {
                string registered = key == null ? null : key.GetValue(null) as string;
                if (File.Exists(registered)) return registered;
            }
            var candidates = new[] {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Programs\Microsoft VS Code\Code.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Microsoft VS Code\Code.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Microsoft VS Code\Code.exe") };
            var found = candidates.FirstOrDefault(File.Exists);
            if (found != null) return found;
            // 其余安装方式（如便携版、Scoop）通常把 code 命令放进 PATH。
            return (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';')
                .Select(directory => { try { return Path.Combine(directory.Trim(), "code.cmd"); } catch (ArgumentException) { return null; } })
                .FirstOrDefault(path => path != null && File.Exists(path));
        }

        public bool TryOpenCode(string directory)
        {
            string code = FindVsCode();
            if (code == null) return false;
            Process.Start(new ProcessStartInfo(code, "\"" + directory + "\"") { UseShellExecute = false, CreateNoWindow = true });
            return true;
        }

        public void Open(string target)
        {
            Process.Start(new ProcessStartInfo(target) { UseShellExecute = true });
        }

        public void OpenLog(string file)
        {
            Process.Start("notepad.exe", "\"" + file + "\"");
        }

        public string BrowserVersion(string browser, string binary)
        {
            return browser == "edge" ? FileVersionInfo.GetVersionInfo(binary).ProductVersion : "";
        }

        public Process CreateChromeInstaller()
        {
            var script = Path.Combine(root, "install-chrome.ps1");
            if (!File.Exists(script)) return null;
            return new Process { EnableRaisingEvents = true, StartInfo = new ProcessStartInfo {
                FileName = "powershell.exe",
                Arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"" + script + "\"",
                WorkingDirectory = root, CreateNoWindow = true, UseShellExecute = false,
                RedirectStandardOutput = true, RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8
            } };
        }

        // 安装包自带 node\node.exe；开发目录里没有时用系统 PATH 上的 Node。
        public string NodeBinary
        {
            get
            {
                var bundled = Path.Combine(root, "node", "node.exe");
                return File.Exists(bundled) ? bundled : "node.exe";
            }
        }

        public string FindBrowser(string browser)
        {
            if (browser == "chrome")
            {
                string platform = Environment.Is64BitOperatingSystem ? "win64" : "win32";
                string directory = Path.Combine(root, "chrome-for-testing");
                string binary = Path.Combine(directory, "chrome-" + platform, "chrome.exe");
                return File.Exists(binary) ? binary : null;
            }
            string relative = browser == "edge" ? @"Microsoft\Edge\Application\msedge.exe"
                : browser == "qq" ? @"Tencent\QQBrowser\QQBrowser.exe" : @"Mozilla Firefox\firefox.exe";
            if (browser == "firefox")
            {
                foreach (var hive in new[] { Registry.CurrentUser, Registry.LocalMachine })
                using (var key = hive.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\App Paths\firefox.exe"))
                {
                    string registered = key == null ? null : key.GetValue(null) as string;
                    if (File.Exists(registered)) return registered;
                }
            }
            return new[] { Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
                Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData) }
                .Where(directory => !String.IsNullOrEmpty(directory)).Select(directory => Path.Combine(directory, relative)).FirstOrDefault(File.Exists);
        }
    }

    internal sealed class WindowsUpdates : IUpdatePlatform
    {
        private readonly string root;
        internal WindowsUpdates(string root) { this.root = root; }
        public bool Installed { get { return File.Exists(Path.Combine(root, "unins000.exe")); } }
        public string Manifest { get { return "https://echoshorts.win/guicang/update.json"; } }
        public string PackageExtension { get { return ".exe"; } }
        public void Install(string verifiedPackage)
        {
            Process.Start(new ProcessStartInfo(verifiedPackage, "/SILENT /SUPPRESSMSGBOXES /NORESTART /CLOSEAPPLICATIONS") { UseShellExecute = true });
        }
    }

    // 保持已发布版本的 DPAPI 用户范围、文件名和附加熵，已有绑定和收件箱无须迁移。
    internal sealed class WindowsSecretStore : ISecretStore
    {
        private readonly string directory;
        internal WindowsSecretStore(string directory) { this.directory = directory; }
        private string Location(string name)
        {
            if (String.IsNullOrEmpty(name) || name.Any(c => !(Char.IsLetterOrDigit(c) || c == '-')))
                throw new ArgumentException("无效的凭据名称", "name");
            return Path.Combine(directory, name + ".dat");
        }
        private static byte[] Entropy(string name)
        {
            return name == "inbox-key" ? null : Encoding.UTF8.GetBytes(name);
        }
        public bool Exists(string name) { return File.Exists(Location(name)); }
        public void Delete(string name) { File.Delete(Location(name)); }
        public byte[] Read(string name)
        {
            return ProtectedData.Unprotect(File.ReadAllBytes(Location(name)), Entropy(name), DataProtectionScope.CurrentUser);
        }
        public void Write(string name, byte[] data, bool replace)
        {
            var file = Location(name);
            Directory.CreateDirectory(directory);
            var encrypted = ProtectedData.Protect(data, Entropy(name), DataProtectionScope.CurrentUser);
            var temp = file + ".tmp";
            File.WriteAllBytes(temp, encrypted);
            if (replace && File.Exists(file)) File.Replace(temp, file, null);
            else File.Move(temp, file);
        }
    }
}
