using System;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace EdgeObsidian
{
    internal static class Program
    {
        [STAThread]
        private static void Main(string[] args)
        {
            bool background = args.Contains("--tray", StringComparer.Ordinal);
            bool first;
            string identifier;
            using (var sha = SHA256.Create())
                identifier = Convert.ToBase64String(sha.ComputeHash(Encoding.UTF8.GetBytes(AppDomain.CurrentDomain.BaseDirectory))).Replace('\\', '_');
            // 窗口可能缩在托盘里：再次启动时通知已运行的实例显示窗口。
            using (var show = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\EdgeObsidian-show-" + identifier))
            using (var singleton = new Mutex(true, @"Local\EdgeObsidian-" + identifier, out first))
            {
                if (!first)
                {
                    if (!background) show.Set();
                    return;
                }
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                var desktop = new WindowsPlatform(AppDomain.CurrentDomain.BaseDirectory, Application.ExecutablePath);
                Application.Run(new MainWindow(desktop, args.Contains("--open-edge", StringComparer.Ordinal), show, background));
            }
        }
    }

    // WinForms 宿主负责单实例、托盘和屏幕信息。macOS 宿主可独立接入相同的后台协议。
    internal sealed partial class MainWindow
    {
        private NotifyIcon tray;
        private RegisteredWaitHandle showWait;
        private bool trayHintShown;

        private void NotifyUpdate(string version)
        {
            tray.ShowBalloonTip(8000, "归仓有新版本 " + version, "点这里查看并更新。", ToolTipIcon.Info);
        }

        private object[] WorkAreas()
        {
            var currentScreen = Screen.FromControl(this);
            return Screen.AllScreens
                .OrderByDescending(screen => screen.DeviceName == currentScreen.DeviceName)
                .Select(screen => screen.WorkingArea)
                .Select(area => new { left = area.Left, top = area.Top, width = area.Width, height = area.Height })
                .ToArray();
        }

        // 点右上角关闭只隐藏到系统托盘；托盘图标双击显示窗口，右键菜单可显示或退出。
        private void SetupTray(EventWaitHandle show)
        {
            // 图标编译时嵌入为资源 guicang.ico：窗口用多尺寸图标，托盘取小图标尺寸，避免缩放发糊。
            Icon trayIcon = null;
            try
            {
                using (var stream = typeof(MainWindow).Assembly.GetManifestResourceStream("guicang.ico"))
                    if (stream != null)
                    {
                        var data = new MemoryStream();
                        stream.CopyTo(data);
                        data.Position = 0;
                        Icon = new Icon(data);
                        data.Position = 0;
                        trayIcon = new Icon(data, SystemInformation.SmallIconSize);
                    }
            }
            catch (Exception) { /* 使用系统图标 */ }
            if (trayIcon == null) Icon = trayIcon = SystemIcons.Application;
            var menu = new ContextMenuStrip();
            menu.Items.Add("显示归仓", null, delegate { ShowFromTray(); });
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("退出", null, delegate { exiting = true; Close(); });
            tray = new NotifyIcon { Icon = trayIcon, Text = "归仓", ContextMenuStrip = menu, Visible = true };
            tray.DoubleClick += delegate { ShowFromTray(); };
            tray.BalloonTipClicked += delegate
            {
                if (pendingUpdate == null || updating) return;
                ShowFromTray();
                OfferUpdate(pendingUpdate);
            };
            FormClosing += (sender, args) =>
            {
                // 标题栏关闭为 UserClosing，任务栏缩略图等发来的 WM_CLOSE 为 None；关机、任务管理器结束时照常退出。
                if (exiting || (args.CloseReason != CloseReason.UserClosing && args.CloseReason != CloseReason.None)) return;
                args.Cancel = true;
                Hide();
                if (!trayHintShown)
                {
                    trayHintShown = true;
                    tray.ShowBalloonTip(3000, "归仓仍在运行", "已缩小到系统托盘，定时同步会继续。右键托盘图标可以退出。", ToolTipIcon.Info);
                }
            };
            FormClosed += delegate
            {
                StopClawbot();
                StopAppBots();
                StopOcr();
                tray.Visible = false;
                tray.Dispose();
                if (showWait != null) showWait.Unregister(null);
            };
            showWait = ThreadPool.RegisterWaitForSingleObject(show, delegate { OnUi(ShowFromTray); }, null, Timeout.Infinite, false);
        }

        private void ShowFromTray()
        {
            if (!ShowInTaskbar) ShowInTaskbar = true;
            Show();
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            Activate();
        }
    }
}
