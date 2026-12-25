using System;
using System.Diagnostics;
using System.IO;
using System.Text;

namespace EdgeObsidian
{
    // 桌面宿主注入系统服务。资源目录可以是只读的，设置、队列和日志只放在 StateDirectory。
    // 不向业务代码暴露注册表、钥匙串、托盘或窗口控件类型。
    internal interface IDesktopPlatform
    {
        string ResourceRoot { get; }
        string StateDirectory { get; }
        string NodeBinary { get; }
        string ObsidianIndex { get; }
        string BookmarkRoot(string browser);
        string FindBrowser(string browser);
        string BrowserVersion(string browser, string binary);
        Process CreateChromeInstaller();
        bool StartupEnabled { get; }
        void ChangeStartup(bool enable);
        bool ObsidianInstalled { get; }
        bool TryOpenCode(string directory);
        void Open(string target);
        void OpenLog(string file);
        ISecretStore Secrets { get; }
        IUpdatePlatform Updates { get; }
    }

    // 逻辑名称为机器人标识或 inbox-key。实现必须使用系统保护，读取失败不能用新密钥覆盖原记录。
    internal interface ISecretStore
    {
        bool Exists(string name);
        byte[] Read(string name);
        void Write(string name, byte[] data, bool replace);
        void Delete(string name);
    }

    internal interface IUpdatePlatform
    {
        bool Installed { get; }
        string Manifest { get; }
        string PackageExtension { get; }
        void Install(string verifiedPackage);
    }

    internal static class DesktopWorkers
    {
        // 四类后台程序共用启动参数和标准流协议。凭据、路径和用户输入通过 stdin 传送。
        internal static Process CreateWorker(this IDesktopPlatform desktop, string script, string argument = "--desktop")
        {
            return new Process { EnableRaisingEvents = true, StartInfo = new ProcessStartInfo {
                FileName = desktop.NodeBinary,
                Arguments = "\"" + Path.Combine(desktop.ResourceRoot, script) + "\" " + argument,
                WorkingDirectory = desktop.ResourceRoot, CreateNoWindow = true, UseShellExecute = false,
                RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8
            } };
        }
    }
}
