using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

namespace EdgeObsidian
{
    internal sealed class AppSettings
    {
        public string Vault { get; set; }
        public bool ArchiveInitialized { get; set; }
        public string Browser { get; set; }
        public Dictionary<string, ClawBotSearchOptions> ClawBotSearch { get; set; }
    }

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
                Application.Run(new MainWindow(args.Contains("--open-edge", StringComparer.Ordinal), show, background));
            }
        }
    }

    internal sealed partial class MainWindow : Form
    {
        private static readonly Color Ink = Color.FromArgb(26, 28, 51);
        private static readonly Color Muted = Color.FromArgb(80, 87, 111);
        private static readonly Color Accent = Color.FromArgb(80, 58, 158);
        private static readonly Color ErrorColor = Color.FromArgb(157, 45, 62);
        private static readonly Color Success = Color.FromArgb(24, 112, 85);

        private readonly string root = AppDomain.CurrentDomain.BaseDirectory;
        private readonly string settingsFile;
        private readonly AppSettings settings;
        private readonly Label browserStatus, vaultStatus, archiveStatus;
        private readonly TextBox vault;
        private readonly Button archiveButton;
        private static readonly string[][] Platforms = {
            new[] { "xhs", "小红书" }, new[] { "douyin", "抖音" },
            new[] { "bilibili", "哔哩哔哩" }, new[] { "wechat", "微信文件传输助手" },
            new[] { "zhihu", "知乎" }, new[] { "csdn", "CSDN" },
            new[] { "tieba", "百度贴吧" }, new[] { "toutiao", "今日头条" },
            new[] { "yuque", "语雀" }, new[] { "yinxiang", "印象笔记" },
            new[] { "youdao", "有道云笔记" }, new[] { "notion", "Notion" },
            new[] { "siyuan", "思源笔记" }, new[] { "qzone", "QQ空间" },
            new[] { "weibo", "微博" }, new[] { "bookmarks", "浏览器书签" }
        };
        private static readonly string[][] Browsers = {
            new[] { "edge", "Microsoft Edge", "https://www.microsoft.com/zh-cn/edge/download" },
            new[] { "chrome", "Chrome for Testing", "https://googlechromelabs.github.io/chrome-for-testing/" },
            new[] { "firefox", "Firefox", "https://www.mozilla.org/zh-CN/firefox/new/" },
            new[] { "qq", "QQ浏览器", "https://browser.qq.com/" }
        };
        private const string Website = "https://www.echoshorts.win";
        private const string FeedbackMail = "supports@echoshorts.win";
        private const string BrowserHint = "点平台按钮，在所选浏览器中打开网站和归档页。";
        private Process browserWorker;
        private NotifyIcon tray;
        private RegisteredWaitHandle showWait;
        private bool exiting, trayHintShown, updating;
        private readonly LinkLabel updateLink;
        private System.Windows.Forms.Timer updateTimer;
        private UpdateInfo pendingUpdate;

        internal MainWindow(bool openEdge, EventWaitHandle show, bool background = false)
        {
            settingsFile = Path.Combine(root, "state", "settings.json");
            settings = ReadSettings();
            if (!Browsers.Any(choice => choice[0] == settings.Browser)) settings.Browser = "edge";
            Text = "归仓";
            StartPosition = FormStartPosition.CenterScreen;
            // 平台按钮每行 3 个，每多一行窗口加高 44；「绑定 Bot」一栏高 BotCardHeight。
            int extra = ((Platforms.Length + 2) / 3 - 3) * 44;
            const int BotCardHeight = 98;
            const int HeaderHeight = 104;
            int height = HeaderHeight + 186 + BotCardHeight + 256 + extra + 46;
            ClientSize = new Size(720, height);
            MinimumSize = SizeFromClientSize(new Size(680, height - 8));
            BackColor = Color.FromArgb(243, 244, 249);
            ForeColor = Ink;
            Font = new Font("Microsoft YaHei UI", 9F);
            AutoScaleMode = AutoScaleMode.Dpi;

            var layout = Grid(1, 5);
            layout.RowStyles.Add(new RowStyle(SizeType.Absolute, HeaderHeight));
            layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 186));
            layout.RowStyles.Add(new RowStyle(SizeType.Absolute, BotCardHeight));
            layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 256 + extra));
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            Controls.Add(layout);

            var header = Grid(2, 2);
            header.BackColor = Ink;
            header.Padding = new Padding(24, 10, 24, 10);
            header.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            header.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 94));
            header.RowStyles.Add(new RowStyle(SizeType.Absolute, 39));
            header.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            header.Controls.Add(Label("归仓", 19F, FontStyle.Bold, Color.White), 0, 0);
            header.Controls.Add(Label("本地笔记库，无需部署服务器。本机直连已绑定的 Bot，无需第三方中转。\n私聊 Bot 即可查询本地知识库，查询结果只通过对应的 Bot 回给你。",
                9.5F, FontStyle.Regular, Color.FromArgb(224, 224, 242)), 0, 1);
            var settingsButton = BuildSettingsButton();
            header.Controls.Add(settingsButton, 1, 0);
            header.SetRowSpan(settingsButton, 2);
            layout.Controls.Add(header, 0, 0);

            // 笔记库就是一个本地文件夹，不要求安装 Obsidian。
            var destination = Card(3, 5, 14);
            destination.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            destination.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 86));
            destination.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 129));
            destination.RowStyles.Add(new RowStyle(SizeType.Absolute, 29));
            destination.RowStyles.Add(new RowStyle(SizeType.Absolute, 34));
            destination.RowStyles.Add(new RowStyle(SizeType.Absolute, 30));
            destination.RowStyles.Add(new RowStyle(SizeType.Absolute, 26));
            destination.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            var heading = Label("笔记库", 11F, FontStyle.Bold, Ink);
            destination.Controls.Add(heading, 0, 0);
            destination.SetColumnSpan(heading, 3);
            vault = new TextBox { Dock = DockStyle.Fill, ReadOnly = true, BackColor = Color.White, Margin = new Padding(0, 6, 6, 4),
                AccessibleName = "笔记库目录" };
            destination.Controls.Add(vault, 0, 1);
            var choose = Button("选择…", false);
            destination.Controls.Add(choose, 1, 1);
            archiveButton = Button("打开笔记库 ▾", false);
            archiveButton.Margin = new Padding(8, 1, 0, 1);
            destination.Controls.Add(archiveButton, 2, 1);
            vaultStatus = Label("", 9F, FontStyle.Regular, Muted);
            destination.Controls.Add(vaultStatus, 0, 2);
            destination.SetColumnSpan(vaultStatus, 3);
            var recent = Label("最近归档", 9.5F, FontStyle.Bold, Ink);
            destination.Controls.Add(recent, 0, 3);
            destination.SetColumnSpan(recent, 3);
            archiveStatus = Label("等待归档", 9F, FontStyle.Regular, Muted);
            destination.Controls.Add(archiveStatus, 0, 4);
            destination.SetColumnSpan(archiveStatus, 3);
            layout.Controls.Add(destination, 0, 1);
            layout.Controls.Add(BuildBotCard(), 0, 2);

            const int columns = 3;
            int rows = (Platforms.Length + columns - 1) / columns;
            var browser = Card(columns, rows + 3, 0);
            for (int column = 0; column < columns; column++) browser.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100F / columns));
            browser.RowStyles.Add(new RowStyle(SizeType.Absolute, 30));
            browser.RowStyles.Add(new RowStyle(SizeType.Absolute, 34));
            for (int row = 0; row < rows; row++) browser.RowStyles.Add(new RowStyle(SizeType.Absolute, 44));
            browser.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            var browserHeading = Label("打开平台", 11F, FontStyle.Bold, Ink);
            browser.Controls.Add(browserHeading, 0, 0);
            browser.SetColumnSpan(browserHeading, columns);
            browserStatus = Label(BrowserHint, 9F, FontStyle.Regular, Muted);
            // 浏览器选项比平台按钮的列数多，单独排成一行。
            var choices = new FlowLayoutPanel { Dock = DockStyle.Fill, Margin = Padding.Empty, WrapContents = false };
            browser.Controls.Add(choices, 0, 1);
            browser.SetColumnSpan(choices, columns);
            // 单选按钮必须放在同一个容器里才会互斥。没安装的浏览器：单选按钮不可选，名字是下载链接。
            var installed = Browsers.Where(choice => FindBrowser(choice[0]) != null).Select(choice => choice[0]).ToList();
            if (!installed.Contains(settings.Browser) && installed.Count > 0) settings.Browser = installed[0];
            for (int index = 0; index < Browsers.Length; index++)
            {
                var choice = Browsers[index];
                bool available = installed.Contains(choice[0]);
                var radio = new RadioButton { Text = available ? choice[1] : "", Checked = available && choice[0] == settings.Browser,
                    Enabled = available, AutoSize = true, Margin = new Padding(0, 7, available ? 16 : 0, 0),
                    Cursor = available ? Cursors.Hand : Cursors.Default, AccessibleName = choice[1] };
                radio.CheckedChanged += delegate
                {
                    if (!radio.Checked) return;
                    settings.Browser = choice[0];
                    SetBrowserStatus(BrowserHint, Muted);
                    SaveBrowserSettings();
                };
                choices.Controls.Add(radio);
                if (!available)
                {
                    var download = new LinkLabel { Text = choice[1] + "（点击下载）", AutoSize = true,
                        Margin = new Padding(0, 9, 16, 0), LinkColor = Accent };
                    // Chrome for Testing 由工具自己下载安装到工具目录；其他浏览器打开官网下载页。
                    if (choice[0] == "chrome")
                        download.LinkClicked += delegate { InstallChrome(radio, download); };
                    else download.LinkClicked += delegate { OpenUrl(choice[2]); };
                    choices.Controls.Add(download);
                }
            }
            for (int index = 0; index < Platforms.Length; index++)
            {
                var key = Platforms[index][0];
                var platform = Button(Platforms[index][1], true);
                SetLogo(platform, key);
                // 同列图标与文字分别对齐，名称长短不影响图标位置。
                platform.ImageAlign = platform.TextAlign = ContentAlignment.MiddleLeft;
                platform.Padding = new Padding(14, 0, 0, 0);
                platform.Margin = new Padding(index % columns == 0 ? 0 : 6, 5, 0, 5);
                if (key == "bookmarks")
                {
                    // 书签按钮弹出菜单：同步本机 Edge / Chrome 书签，或导入其他浏览器导出的 HTML 书签文件。
                    platform.Text += " ▾";
                    var bookmarkMenu = new ContextMenuStrip();
                    bookmarkMenu.Items.Add("同步 Edge / Chrome 书签", null, delegate { SyncBookmarks(true); });
                    bookmarkMenu.Items.Add("导入 HTML 书签文件…", null, delegate { ImportBookmarks(); });
                    platform.Click += delegate { bookmarkMenu.Show(platform, new Point(0, platform.Height)); };
                }
                else platform.Click += delegate { OpenPlatform(settings.Browser, key); };
                browser.Controls.Add(platform, index % columns, 2 + index / columns);
            }
            browser.Controls.Add(browserStatus, 0, rows + 2);
            browser.SetColumnSpan(browserStatus, columns);
            layout.Controls.Add(browser, 0, 3);

            var footer = Grid(2, 1);
            footer.Margin = new Padding(24, 0, 24, 12);
            footer.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            footer.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            var feedback = new LinkLabel { Text = "意见反馈：" + FeedbackMail, AutoSize = true, LinkColor = Accent, Anchor = AnchorStyles.Left, Margin = Padding.Empty };
            feedback.LinkArea = new LinkArea(5, FeedbackMail.Length);
            feedback.LinkClicked += delegate { OpenUrl("mailto:" + FeedbackMail + "?subject=" + Uri.EscapeDataString("归仓 意见反馈")); };
            footer.Controls.Add(feedback, 0, 0);
            var versionText = "版本 " + Updater.Current + " · ";
            updateLink = new LinkLabel { Text = versionText + "检查更新", AutoSize = true, LinkColor = Accent, Anchor = AnchorStyles.Right, Margin = Padding.Empty };
            updateLink.LinkArea = new LinkArea(versionText.Length, 4);
            updateLink.LinkClicked += delegate { if (pendingUpdate != null) OfferUpdate(pendingUpdate); else CheckForUpdate(true); };
            footer.Controls.Add(updateLink, 1, 0);
            layout.Controls.Add(footer, 0, 4);

            var openMenu = new ContextMenuStrip();
            openMenu.Items.Add("用 Obsidian 打开", null, delegate { OpenVaultWith("obsidian"); });
            openMenu.Items.Add("用 VS Code 打开", null, delegate { OpenVaultWith("vscode"); });
            openMenu.Items.Add("在文件资源管理器中打开", null, delegate { OpenVaultWith("explorer"); });
            archiveButton.Click += delegate { openMenu.Show(archiveButton, new Point(0, archiveButton.Height)); };
            choose.Click += delegate { ChooseVault(); };
            InitializeVault();
            if (background)
            {
                ShowInTaskbar = false;
                WindowState = FormWindowState.Minimized;
            }
            Shown += delegate
            {
                if (background) Hide();
                else if (openEdge) OpenPlatform("edge", null);
                else if (!settings.ArchiveInitialized) OpenPlatform(settings.Browser, null);
                // 书签清单只在内容变化时改写，启动时顺便同步一次。
                SyncBookmarks(false);
                // 各机器人独立恢复绑定和收消息。
                if (clawbotBound) StartClawbot();
                foreach (var bot in appBots) RestoreBot(bot);
            };
            // 安装版每次启动稍等片刻都检查一次更新（不受 24 小时限制）；之后每小时看一次是否已满 24 小时。
            if (Updater.Installed(root))
            {
                bool startup = true;
                updateTimer = new System.Windows.Forms.Timer { Interval = 20 * 1000 };
                updateTimer.Tick += delegate
                {
                    updateTimer.Interval = 60 * 60 * 1000;
                    if (startup || DateTime.UtcNow - Updater.LastCheck(root) >= TimeSpan.FromHours(24)) CheckForUpdate(false);
                    startup = false;
                };
                updateTimer.Start();
            }
            SetupTray(show);
        }

        private const string StartupPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private const string StartupName = "Guicang";
        private static string StartupCommand { get { return "\"" + Application.ExecutablePath + "\" --tray"; } }

        private static bool StartupEnabled()
        {
            using (var run = Registry.CurrentUser.OpenSubKey(StartupPath))
                return run != null && String.Equals(run.GetValue(StartupName) as string, StartupCommand, StringComparison.OrdinalIgnoreCase);
        }

        private static void ChangeStartup(bool enable)
        {
            using (var run = Registry.CurrentUser.CreateSubKey(StartupPath))
            {
                if (enable) run.SetValue(StartupName, StartupCommand, RegistryValueKind.String);
                else if (String.Equals(run.GetValue(StartupName) as string, StartupCommand, StringComparison.OrdinalIgnoreCase))
                    run.DeleteValue(StartupName, false);
            }
        }

        private Button BuildSettingsButton()
        {
            var button = Button("设置 ▾", false);
            button.Margin = new Padding(0, 6, 0, 44);
            button.BackColor = Color.FromArgb(56, 58, 89);
            button.ForeColor = Color.White;
            button.FlatAppearance.MouseOverBackColor = Accent;
            var panel = new ContextMenuStrip {
                ShowImageMargin = false, ShowCheckMargin = true, Font = new Font(Font.FontFamily, 10F), BackColor = Color.White, ForeColor = Ink,
                MinimumSize = new Size(154, 0), Padding = new Padding(10, 8, 10, 6), AccessibleName = "归仓设置"
            };
            panel.Items.Add("对话记录", null, delegate { ShowChatLog(); });
            panel.Items.Add("搜索访问", null, delegate { ShowSearchSettings(); });
            var startup = new ToolStripMenuItem("开机自启动") { ToolTipText = "登录 Windows 后自动运行归仓，隐藏到系统托盘" };
            panel.Items.Add(startup);
            panel.Opening += delegate
            {
                try { startup.Checked = StartupEnabled(); startup.Enabled = true; }
                catch (Exception) { startup.Enabled = false; }
            };
            startup.Click += delegate
            {
                try
                {
                    ChangeStartup(!startup.Checked);
                    startup.Checked = StartupEnabled();
                    SetBrowserStatus(startup.Checked ? "已开启自启动，登录 Windows 后归仓会在托盘运行。" : "已关闭开机自启动。", Success);
                }
                catch (Exception) { SetBrowserStatus("无法修改自启动设置，请检查 Windows 用户权限。", ErrorColor); }
            };
            panel.Items.Add(new ToolStripSeparator());
            panel.Items.Add("打开官网", null, delegate { OpenUrl(Website); });
            foreach (ToolStripMenuItem item in panel.Items.OfType<ToolStripMenuItem>())
                item.Padding = new Padding(0, 5, 0, 5);
            button.Click += delegate { panel.Show(button, new Point(button.Width, button.Height + 4), ToolStripDropDownDirection.BelowLeft); };
            button.Disposed += delegate { panel.Dispose(); };
            return button;
        }

        private void CheckForUpdate(bool manual)
        {
            if (updating) return;
            updating = true;
            if (manual) SetBrowserStatus("正在检查更新…", Muted);
            ThreadPool.QueueUserWorkItem(delegate
            {
                UpdateInfo info = null;
                Exception failure = null;
                try { info = Updater.Check(); }
                catch (Exception error) { failure = error; }
                if (failure == null) Updater.MarkChecked(root);
                OnUi(() =>
                {
                    updating = false;
                    if (failure != null)
                    {
                        if (manual) SetBrowserStatus("检查更新失败：" + failure.Message, ErrorColor);
                        return;
                    }
                    if (info == null)
                    {
                        if (manual) SetBrowserStatus("已是最新版本（" + Updater.Current + "）。", Success);
                        return;
                    }
                    // 窗口底部常驻「发现新版本」链接，直到更新完成；弹框或托盘气泡没看到也不会错过。
                    bool known = pendingUpdate != null && pendingUpdate.Version == info.Version;
                    pendingUpdate = info;
                    ShowUpdateAvailable(info);
                    if (!Visible && !manual)
                    {
                        if (!known) tray.ShowBalloonTip(8000, "归仓有新版本 " + info.Version, "点这里查看并更新。", ToolTipIcon.Info);
                        return;
                    }
                    if (manual || !known) OfferUpdate(info);
                });
            });
        }

        private void ShowUpdateAvailable(UpdateInfo info)
        {
            var text = "版本 " + Updater.Current + " · ";
            var link = "发现新版本 " + info.Version + "，点击更新";
            updateLink.Text = text + link;
            updateLink.LinkArea = new LinkArea(text.Length, link.Length);
            updateLink.LinkColor = ErrorColor;
            updateLink.Font = new Font(updateLink.Font, FontStyle.Bold);
        }

        private readonly object logLock = new object();

        // 追加一行到 state\worker.log；超过 1 MB 时先改名为 worker.old.log。
        private void WorkerLog(string line)
        {
            try
            {
                lock (logLock)
                {
                    var file = Path.Combine(root, "state", "worker.log");
                    Directory.CreateDirectory(Path.GetDirectoryName(file));
                    if (File.Exists(file) && new FileInfo(file).Length > 1024 * 1024)
                    {
                        var old = Path.Combine(root, "state", "worker.old.log");
                        if (File.Exists(old)) File.Delete(old);
                        File.Move(file, old);
                    }
                    File.AppendAllText(file, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss ") + line + "\r\n", new UTF8Encoding(false));
                }
            }
            catch (Exception) { /* 日志写不进去不影响使用 */ }
        }

        private void OfferUpdate(UpdateInfo info)
        {
            if (updating) return;
            if (!Updater.Installed(root))
            {
                SetBrowserStatus("有新版本 " + info.Version + "。当前是开发目录里的程序，请从官网下载安装包。", Muted);
                return;
            }
            var message = "发现新版本 " + info.Version + "（当前 " + Updater.Current + "）。" +
                (String.IsNullOrWhiteSpace(info.Notes) ? "" : "\n\n" + info.Notes) +
                "\n\n现在更新吗？更新时会关闭归仓和它打开的浏览器窗口，装好后自动重新打开。";
            if (MessageBox.Show(this, message, "归仓 更新", MessageBoxButtons.YesNo, MessageBoxIcon.Information) != DialogResult.Yes) return;
            updating = true;
            SetBrowserStatus("正在下载新版本…", Muted);
            ThreadPool.QueueUserWorkItem(delegate
            {
                string installer = null;
                Exception failure = null;
                try { installer = Updater.Download(info, percent => OnUi(() => SetBrowserStatus("正在下载新版本… " + percent + "%", Muted))); }
                catch (Exception error) { failure = error; }
                OnUi(() =>
                {
                    updating = false;
                    if (failure != null)
                    {
                        SetBrowserStatus("下载更新失败：" + failure.Message, ErrorColor);
                        return;
                    }
                    try
                    {
                        Process.Start(new ProcessStartInfo(installer, "/SILENT /SUPPRESSMSGBOXES /NORESTART /CLOSEAPPLICATIONS") { UseShellExecute = true });
                    }
                    catch (Exception error)
                    {
                        SetBrowserStatus("无法启动安装程序：" + error.Message, ErrorColor);
                        return;
                    }
                    // 先结束浏览器启动工具和机器人进程，再退出，让安装程序替换文件。
                    try { if (browserWorker != null && !browserWorker.HasExited) browserWorker.Kill(); }
                    catch (Exception) { /* 安装程序会再关闭占用文件的程序 */ }
                    StopClawbot();
                    StopAppBots();
                    exiting = true;
                    Close();
                });
            });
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

        private void SyncBookmarks(bool reportErrors)
        {
            if (!Directory.Exists(settings.Vault))
            {
                if (reportErrors) SetBrowserStatus("请先选择笔记库目录，再同步浏览器书签。", ErrorColor);
                return;
            }
            try
            {
                archiveStatus.Text = BrowserBookmarks.Export(settings.Vault);
                archiveStatus.ForeColor = Success;
                if (reportErrors) SetBrowserStatus("浏览器书签已写入笔记库的「浏览器书签」目录。", Success);
            }
            catch (Exception error)
            {
                if (reportErrors) SetBrowserStatus("书签同步未完成。" + error.Message, ErrorColor);
            }
        }

        private void ImportBookmarks()
        {
            if (!Directory.Exists(settings.Vault))
            {
                SetBrowserStatus("请先选择笔记库目录，再导入书签。", ErrorColor);
                return;
            }
            using (var dialog = new OpenFileDialog { Title = "选择浏览器导出的书签文件",
                Filter = "HTML 书签文件 (*.html;*.htm)|*.html;*.htm|所有文件 (*.*)|*.*", CheckFileExists = true })
            {
                if (dialog.ShowDialog(this) != DialogResult.OK) return;
                try
                {
                    archiveStatus.Text = BrowserBookmarks.ImportHtml(settings.Vault, dialog.FileName);
                    archiveStatus.ForeColor = Success;
                    SetBrowserStatus("书签已导入到笔记库的「浏览器书签」目录。", Success);
                }
                catch (Exception error)
                {
                    SetBrowserStatus("书签导入未完成。" + error.Message, ErrorColor);
                }
            }
        }

        private static TableLayoutPanel Grid(int columns, int rows)
        {
            return new TableLayoutPanel { ColumnCount = columns, RowCount = rows, Dock = DockStyle.Fill, Margin = Padding.Empty, GrowStyle = TableLayoutPanelGrowStyle.FixedSize };
        }

        private static TableLayoutPanel Card(int columns, int rows, int top)
        {
            var card = Grid(columns, rows);
            card.BackColor = Color.White;
            card.Margin = new Padding(24, top, 24, 12);
            card.Padding = new Padding(14, 8, 14, 8);
            return card;
        }

        private static Label Label(string text, float size, FontStyle style, Color color)
        {
            return new Label { Text = text, Font = new Font("Microsoft YaHei UI", size, style), Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleLeft, ForeColor = color, AutoEllipsis = true, Margin = Padding.Empty };
        }

        // 平台和机器人 logo 编译时嵌入为资源 logo-<键>.png，按屏幕 DPI 预先缩成按钮上的大小，
        // 每个按钮一样大；绘制时不再缩放，保持清晰。
        private static void SetLogo(Button button, string key)
        {
            using (var stream = typeof(MainWindow).Assembly.GetManifestResourceStream("logo-" + key + ".png"))
            {
                if (stream == null) return;
                int size, gap;
                using (var screen = Graphics.FromHwnd(IntPtr.Zero))
                {
                    size = (int)Math.Round(22 * screen.DpiX / 96F);
                    gap = (int)Math.Round(6 * screen.DpiX / 96F);
                }
                // 右侧留出透明空隙，让 logo 和文字隔开。
                var bitmap = new Bitmap(size + gap, size, PixelFormat.Format32bppArgb);
                using (var source = Image.FromStream(stream))
                using (var graphics = Graphics.FromImage(bitmap))
                using (var attributes = new ImageAttributes())
                {
                    graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
                    graphics.PixelOffsetMode = PixelOffsetMode.HighQuality;
                    graphics.CompositingQuality = CompositingQuality.HighQuality;
                    attributes.SetWrapMode(WrapMode.TileFlipXY);
                    graphics.DrawImage(source, new Rectangle(0, 0, size, size), 0, 0, source.Width, source.Height, GraphicsUnit.Pixel, attributes);
                }
                button.Image = bitmap;
            }
            button.ImageAlign = ContentAlignment.MiddleCenter;
            button.TextAlign = ContentAlignment.MiddleCenter;
            button.TextImageRelation = TextImageRelation.ImageBeforeText;
        }

        private static Button Button(string text, bool primary)
        {
            var button = new Button { Text = text, Dock = DockStyle.Fill, FlatStyle = FlatStyle.Flat, Cursor = Cursors.Hand,
                Margin = new Padding(5, 1, 0, 1), BackColor = primary ? Accent : Color.FromArgb(238, 233, 250),
                ForeColor = primary ? Color.White : Accent, Font = new Font("Microsoft YaHei UI", 9F, FontStyle.Bold),
                UseVisualStyleBackColor = false };
            button.FlatAppearance.BorderSize = 0;
            return button;
        }

        // 启动时沿用已保存的目录；还没设置过时，若本机 Obsidian 恰好只开着一个笔记库，就默认用它。
        private void InitializeVault()
        {
            string location = settings.Vault;
            if (!Directory.Exists(location))
            {
                var entries = VaultCatalog.Read();
                var opened = entries.Where(entry => entry.Open).ToList();
                location = opened.Count == 1 ? opened[0].Path : entries.Count == 1 ? entries[0].Path : null;
            }
            SetVault(location);
        }

        // 旧版本把内容存在笔记库下多一层「收藏大师」目录里；现在直接按来源放在笔记库根目录。
        // 把旧目录里的内容移上来（同名文件以根目录已有的为准，旧的留在原处），笔记之间的相对链接不受影响。
        // 同步记录下次读取时会按新位置自动更新。
        private static string MoveLegacyFolder(string vault)
        {
            var legacy = Path.Combine(vault, "收藏大师");
            if (!Directory.Exists(legacy)) return null;
            int moved = 0, kept = 0;
            try { MergeInto(legacy, vault, ref moved, ref kept); }
            catch (Exception error) { return "旧的「收藏大师」目录没能全部移出：" + error.Message; }
            return kept == 0 ? "已把旧的「收藏大师」目录里的内容移到笔记库根目录。"
                : "已把「收藏大师」里的内容移到笔记库根目录，" + kept + " 个同名文件仍留在「收藏大师」里。";
        }

        private static void MergeInto(string source, string target, ref int moved, ref int kept)
        {
            foreach (var entry in Directory.GetFileSystemEntries(source))
            {
                var destination = Path.Combine(target, Path.GetFileName(entry));
                bool directory = Directory.Exists(entry);
                if (directory && Directory.Exists(destination)) MergeInto(entry, destination, ref moved, ref kept);
                else if (Directory.Exists(destination) || File.Exists(destination)) kept++;
                else
                {
                    if (directory) Directory.Move(entry, destination); else File.Move(entry, destination);
                    moved++;
                }
            }
            if (Directory.GetFileSystemEntries(source).Length == 0) Directory.Delete(source);
        }

        private void ChooseVault()
        {
            using (var dialog = new FolderBrowserDialog { Description = "选择保存笔记和附件的文件夹（可新建文件夹）", ShowNewFolderButton = true })
            {
                if (Directory.Exists(settings.Vault)) dialog.SelectedPath = settings.Vault;
                if (dialog.ShowDialog(this) == DialogResult.OK) SetVault(dialog.SelectedPath);
            }
        }

        private void SetVault(string location)
        {
            var previous = settings.Vault;
            if (!Directory.Exists(location)) location = null;
            settings.Vault = location;
            vault.Text = location ?? "";
            try
            {
                if (!String.Equals(previous, location, StringComparison.Ordinal)) PersistSettings();
                string moved = location == null ? null : MoveLegacyFolder(location);
                SetVaultStatus(location == null ? "请点「选择…」指定一个文件夹作为笔记库。"
                    : moved ?? "笔记和附件按来源保存到这个文件夹。", location == null ? ErrorColor : Muted);
            }
            catch (Exception error)
            {
                settings.Vault = previous;
                vault.Text = previous ?? "";
                SetVaultStatus(error.Message, ErrorColor);
            }
            UpdateArchiveButton();
        }

        private void UpdateArchiveButton()
        {
            archiveButton.Enabled = Directory.Exists(settings.Vault);
        }

        // 用所选程序打开笔记库；程序没装时打开它的下载页。
        private void OpenVaultWith(string program)
        {
            string directory = settings.Vault;
            if (!Directory.Exists(directory)) return;
            try
            {
                if (program == "explorer")
                {
                    Process.Start(new ProcessStartInfo(directory) { UseShellExecute = true });
                    return;
                }
                if (program == "vscode")
                {
                    string code = FindVsCode();
                    if (code == null)
                    {
                        SetVaultStatus("没有找到 VS Code，已打开下载页。", ErrorColor);
                        OpenUrl("https://code.visualstudio.com/Download");
                        return;
                    }
                    Process.Start(new ProcessStartInfo(code, "\"" + directory + "\"") { UseShellExecute = false, CreateNoWindow = true });
                    return;
                }
                if (!ObsidianInstalled())
                {
                    SetVaultStatus("没有找到 Obsidian，已打开下载页。", ErrorColor);
                    OpenUrl("https://obsidian.md/download");
                    return;
                }
                var registered = VaultCatalog.Resolve(directory, VaultCatalog.Read());
                if (registered != null)
                    OpenUrl("obsidian://open?vault=" + Uri.EscapeDataString(registered.Id));
                else
                {
                    // Obsidian 只能由用户自己把文件夹登记为仓库：复制路径，打开它的仓库选择窗口。
                    Clipboard.SetText(directory);
                    OpenUrl("obsidian://choose-vault");
                    SetVaultStatus("Obsidian 里还没有这个笔记库：在弹出的窗口选「打开本地仓库」，路径已复制，可直接粘贴。", Muted);
                }
            }
            catch (Exception error)
            {
                SetVaultStatus("未能打开笔记库。" + error.Message, ErrorColor);
            }
        }

        private static bool ObsidianInstalled()
        {
            using (var key = Microsoft.Win32.Registry.ClassesRoot.OpenSubKey(@"obsidian\shell\open\command"))
                if (key != null) return true;
            return File.Exists(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Programs\Obsidian\Obsidian.exe"));
        }

        private static string FindVsCode()
        {
            foreach (var hive in new[] { Microsoft.Win32.Registry.CurrentUser, Microsoft.Win32.Registry.LocalMachine })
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

        private void OpenUrl(string url)
        {
            try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); }
            catch (Exception) { SetVaultStatus("Windows 未能打开 " + url, ErrorColor); }
        }

        // 机器人转来链接时在后台打开对应平台的归档页，不切换窗口。
        private void OpenPlatform(string browser, string platform, bool background = false)
        {
            try
            {
                string binary = FindBrowser(browser);
                string name = Browsers.First(choice => choice[0] == browser)[1];
                if (binary == null)
                {
                    SetBrowserStatus(browser == "chrome" ? "还没有安装 Chrome for Testing，请点它的「点击下载」。" : "没有找到 " + name + "。", ErrorColor);
                    return;
                }
                if (!background) SetBrowserStatus("正在打开 " + name + "…", Muted);
                if (browserWorker == null || browserWorker.HasExited)
                {
                    if (browserWorker != null) browserWorker.Dispose();
                    var worker = new Process { EnableRaisingEvents = true, StartInfo = new ProcessStartInfo {
                        FileName = NodeBinary(), Arguments = "\"" + Path.Combine(root, "edge.mjs") + "\" --desktop",
                        WorkingDirectory = root, CreateNoWindow = true, UseShellExecute = false,
                        RedirectStandardOutput = true, RedirectStandardInput = true, StandardOutputEncoding = Encoding.UTF8,
                        RedirectStandardError = true, StandardErrorEncoding = Encoding.UTF8
                    } };
                    // 后台程序的出错信息写入 state\worker.log；异常退出时把最后一条错误显示在窗口里。
                    string lastError = null;
                    WorkerLog("—— 启动浏览器启动工具（归仓 " + Updater.Current + "）");
                    worker.OutputDataReceived += delegate(object sender, DataReceivedEventArgs args)
                    {
                        if (args.Data != null) OnUi(() => BrowserMessage(args.Data));
                    };
                    worker.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs args)
                    {
                        if (String.IsNullOrWhiteSpace(args.Data) || args.Data.Contains("ExperimentalWarning") || args.Data.Contains("--trace-warnings")) return;
                        WorkerLog(args.Data);
                        var line = args.Data.Trim();
                        if (line.StartsWith("at ", StringComparison.Ordinal) || line == "^") return;
                        lastError = line;
                    };
                    worker.Exited += delegate(object sender, EventArgs args)
                    {
                        var process = (Process)sender;
                        int code = process.ExitCode;
                        if (code == 0) return;
                        WorkerLog("浏览器启动工具退出，代码 " + code + "（0x" + code.ToString("X8") + "）");
                        string detail = lastError ?? "退出代码 0x" + code.ToString("X8");
                        OnUi(() => { if (browserWorker == process && browserStatus.ForeColor != ErrorColor)
                            SetBrowserStatus("浏览器启动工具已退出，可重试。原因：" + detail + "（详情见 state\\worker.log）", ErrorColor); });
                    };
                    worker.Start();
                    browserWorker = worker;
                    worker.BeginOutputReadLine();
                    worker.BeginErrorReadLine();
                }
                var command = new JavaScriptSerializer().Serialize(new {
                    browser, platform, binary, version = browser == "edge" ? FileVersionInfo.GetVersionInfo(binary).ProductVersion : "", background
                });
                var input = browserWorker.StandardInput;
                input.WriteLine(Convert.ToBase64String(Encoding.UTF8.GetBytes(command)));
                input.Flush();
            }
            catch (Exception error)
            {
                SetBrowserStatus("无法打开浏览器。" + error.Message, ErrorColor);
            }
        }

        // 在后台运行 install-chrome.ps1 下载 Chrome for Testing（约 150 MB），脚本输出的每一行作为进度显示。
        private Process chromeInstaller;

        private void InstallChrome(RadioButton radio, LinkLabel link)
        {
            if (chromeInstaller != null) return;
            var script = Path.Combine(root, "install-chrome.ps1");
            if (!File.Exists(script))
            {
                SetBrowserStatus("缺少 install-chrome.ps1，请重新安装归仓。", ErrorColor);
                return;
            }
            link.Enabled = false;
            link.Text = "Chrome for Testing（正在下载…）";
            SetBrowserStatus("正在准备下载 Chrome for Testing…", Muted);
            var errors = new StringBuilder();
            var process = new Process { EnableRaisingEvents = true, StartInfo = new ProcessStartInfo {
                FileName = "powershell.exe",
                Arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"" + script + "\"",
                WorkingDirectory = root, CreateNoWindow = true, UseShellExecute = false,
                RedirectStandardOutput = true, RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8
            } };
            process.OutputDataReceived += (sender, args) =>
            {
                if (!String.IsNullOrWhiteSpace(args.Data)) OnUi(() => SetBrowserStatus(args.Data.Trim(), Muted));
            };
            process.ErrorDataReceived += (sender, args) =>
            {
                if (!String.IsNullOrWhiteSpace(args.Data)) lock (errors) errors.AppendLine(args.Data.Trim());
            };
            process.Exited += delegate
            {
                int code = process.ExitCode;
                OnUi(() =>
                {
                    chromeInstaller = null;
                    process.Dispose();
                    if (code == 0 && FindBrowser("chrome") != null)
                    {
                        RemoveControl(link);
                        radio.Text = "Chrome for Testing";
                        radio.Enabled = true;
                        radio.Cursor = Cursors.Hand;
                        radio.Margin = new Padding(0, 7, 22, 0);
                        radio.Checked = true;
                        SetBrowserStatus("Chrome for Testing 已安装，点平台按钮即可使用。", Success);
                        return;
                    }
                    link.Enabled = true;
                    link.Text = "Chrome for Testing（点击下载）";
                    string detail;
                    lock (errors) detail = errors.ToString().Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries).FirstOrDefault() ?? "";
                    SetBrowserStatus("Chrome for Testing 下载未完成，可再点一次重试。" + detail, ErrorColor);
                });
            };
            try
            {
                process.Start();
                process.BeginOutputReadLine();
                process.BeginErrorReadLine();
                chromeInstaller = process;
            }
            catch (Exception error)
            {
                process.Dispose();
                link.Enabled = true;
                link.Text = "Chrome for Testing（点击下载）";
                SetBrowserStatus("无法运行下载脚本：" + error.Message, ErrorColor);
            }
        }

        private static void RemoveControl(Control control)
        {
            if (control.Parent != null) control.Parent.Controls.Remove(control);
            control.Dispose();
        }

        // 安装包自带 node\node.exe；开发目录里没有时用系统 PATH 上的 Node。
        private string NodeBinary()
        {
            var bundled = Path.Combine(root, "node", "node.exe");
            return File.Exists(bundled) ? bundled : "node.exe";
        }

        private string FindBrowser(string browser)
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
                foreach (var hive in new[] { Microsoft.Win32.Registry.CurrentUser, Microsoft.Win32.Registry.LocalMachine })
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

        private void OnUi(Action action)
        {
            if (IsDisposed || !IsHandleCreated) return;
            try { BeginInvoke(action); } catch (InvalidOperationException) { /* closing */ }
        }

        private void BrowserMessage(string line)
        {
            Dictionary<string, string> message;
            try { message = new JavaScriptSerializer().Deserialize<Dictionary<string, string>>(line); }
            catch (ArgumentException) { return; }
            if (message == null || !message.ContainsKey("type") || !message.ContainsKey("message")) return;
            var type = message["type"];
            if (type == "archive")
            {
                archiveStatus.Text = message["message"];
                archiveStatus.ForeColor = Success;
                UpdateArchiveButton();
                return;
            }
            if (type == "ready" && !settings.ArchiveInitialized)
            {
                settings.ArchiveInitialized = true;
                SaveBrowserSettings();
            }
            string browser;
            if (!message.TryGetValue("browser", out browser) || browser == settings.Browser || type == "error")
                SetBrowserStatus(message["message"], type == "error" ? ErrorColor : type == "ready" ? Success : Muted);
        }

        private void SetVaultStatus(string message, Color color)
        {
            vaultStatus.Text = message;
            vaultStatus.ForeColor = color;
        }

        private void SetBrowserStatus(string message, Color color)
        {
            browserStatus.Text = message;
            browserStatus.ForeColor = color;
        }

        private void SaveBrowserSettings()
        {
            try { PersistSettings(); }
            catch (IOException) { SetBrowserStatus("未能保存浏览器设置。", ErrorColor); }
            catch (UnauthorizedAccessException) { SetBrowserStatus("未能保存浏览器设置。", ErrorColor); }
        }

        private AppSettings ReadSettings()
        {
            try
            {
                if (File.Exists(settingsFile)) return new JavaScriptSerializer().Deserialize<AppSettings>(File.ReadAllText(settingsFile)) ?? new AppSettings();
            }
            catch (Exception) { /* defaults remain usable */ }
            return new AppSettings();
        }

        private void PersistSettings()
        {
            Directory.CreateDirectory(Path.GetDirectoryName(settingsFile));
            var pending = settingsFile + ".tmp";
            File.WriteAllText(pending, new JavaScriptSerializer().Serialize(settings), new UTF8Encoding(false));
            if (File.Exists(settingsFile)) File.Replace(pending, settingsFile, null);
            else File.Move(pending, settingsFile);
        }
    }
}
