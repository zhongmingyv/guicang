using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace EdgeObsidian
{
    internal sealed class AppSettings
    {
        public string Vault { get; set; }
        public bool ArchiveInitialized { get; set; }
        public bool AutoCollectFavorites { get; set; }
        public bool AutoOcr { get; set; }
        public string Browser { get; set; }
        public Dictionary<string, ClawBotSearchOptions> ClawBotSearch { get; set; }
    }

    internal sealed partial class MainWindow : Form
    {
        private static readonly Color Ink = Color.FromArgb(26, 28, 51);
        private static readonly Color Muted = Color.FromArgb(80, 87, 111);
        private static readonly Color Accent = Color.FromArgb(80, 58, 158);
        private static readonly Color ErrorColor = Color.FromArgb(157, 45, 62);
        private static readonly Color Success = Color.FromArgb(24, 112, 85);

        private readonly IDesktopPlatform desktop;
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
        private bool exiting, updating;
        private readonly LinkLabel updateLink;
        private System.Windows.Forms.Timer updateTimer;
        private UpdateInfo pendingUpdate;

        internal MainWindow(IDesktopPlatform desktop, bool openEdge, EventWaitHandle show, bool background = false)
        {
            this.desktop = desktop;
            settingsFile = Path.Combine(desktop.StateDirectory, "settings.json");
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
            var installed = Browsers.Where(choice => desktop.FindBrowser(choice[0]) != null).Select(choice => choice[0]).ToList();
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
                if (settings.AutoCollectFavorites && !Directory.Exists(settings.Vault))
                    SetBrowserStatus("启动采集已跳过，请先选择可用的笔记库。", Muted);
                else if (settings.AutoCollectFavorites)
                {
                    SetBrowserStatus("正在启动浏览器，检查已登录平台的新收藏…", Muted);
                    OpenPlatform(settings.Browser, null, true, true);
                }
                else if (!background && openEdge) OpenPlatform("edge", null);
                else if (!background && !settings.ArchiveInitialized) OpenPlatform(settings.Browser, null);
                // 书签清单只在内容变化时改写，启动时顺便同步一次。
                SyncBookmarks(false);
                // 各机器人独立恢复绑定和收消息。
                if (clawbotBound) StartClawbot();
                foreach (var bot in appBots) RestoreBot(bot);
                if (settings.AutoOcr) SendOcr("resume");
            };
            // 安装版每次启动稍等片刻都检查一次更新（不受 24 小时限制）；之后每小时看一次是否已满 24 小时。
            if (desktop.Updates.Installed)
            {
                bool startup = true;
                updateTimer = new System.Windows.Forms.Timer { Interval = 20 * 1000 };
                updateTimer.Tick += delegate
                {
                    updateTimer.Interval = 60 * 60 * 1000;
                    if (startup || DateTime.UtcNow - Updater.LastCheck(desktop.StateDirectory) >= TimeSpan.FromHours(24)) CheckForUpdate(false);
                    startup = false;
                };
                updateTimer.Start();
            }
            SetupTray(show);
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
            var collect = new ToolStripMenuItem("启动后自动采集收藏") {
                Checked = settings.AutoCollectFavorites,
                ToolTipText = "每次启动归仓，用所选浏览器检查已登录平台的个人收藏，只下载尚未归档的条目"
            };
            panel.Items.Add(collect);
            collect.Click += delegate
            {
                settings.AutoCollectFavorites = !collect.Checked;
                try
                {
                    PersistSettings();
                    collect.Checked = settings.AutoCollectFavorites;
                    SetBrowserStatus(collect.Checked ? "下次启动归仓时自动采集已登录平台的新收藏。" : "已关闭启动后自动采集收藏。", Success);
                }
                catch (Exception)
                {
                    settings.AutoCollectFavorites = collect.Checked;
                    SetBrowserStatus("未能保存自动采集设置，请检查目录权限。", ErrorColor);
                }
            };
            panel.Opening += delegate
            {
                try { startup.Checked = desktop.StartupEnabled; startup.Enabled = true; }
                catch (Exception) { startup.Enabled = false; }
            };
            startup.Click += delegate
            {
                try
                {
                    desktop.ChangeStartup(!startup.Checked);
                    startup.Checked = desktop.StartupEnabled;
                    SetBrowserStatus(startup.Checked ? "已开启自启动，登录 Windows 后归仓会在托盘运行。" : "已关闭开机自启动。", Success);
                }
                catch (Exception) { SetBrowserStatus("无法修改自启动设置，请检查 Windows 用户权限。", ErrorColor); }
            };
            AddOcrSettings(panel);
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
                try { info = Updater.Check(desktop.Updates); }
                catch (Exception error) { failure = error; }
                if (failure == null) Updater.MarkChecked(desktop.StateDirectory);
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
                        if (!known) NotifyUpdate(info.Version);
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
                    var file = Path.Combine(desktop.StateDirectory, "worker.log");
                    Directory.CreateDirectory(Path.GetDirectoryName(file));
                    if (File.Exists(file) && new FileInfo(file).Length > 1024 * 1024)
                    {
                        var old = Path.Combine(desktop.StateDirectory, "worker.old.log");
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
            if (!desktop.Updates.Installed)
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
                try { installer = Updater.Download(desktop.Updates, info, percent => OnUi(() => SetBrowserStatus("正在下载新版本… " + percent + "%", Muted))); }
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
                        desktop.Updates.Install(installer);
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

        private void SyncBookmarks(bool reportErrors)
        {
            if (!Directory.Exists(settings.Vault))
            {
                if (reportErrors) SetBrowserStatus("请先选择笔记库目录，再同步浏览器书签。", ErrorColor);
                return;
            }
            try
            {
                archiveStatus.Text = BrowserBookmarks.Export(settings.Vault, desktop.BookmarkRoot);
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
                var entries = VaultCatalog.Read(desktop.ObsidianIndex);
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
                    desktop.Open(directory);
                    return;
                }
                if (program == "vscode")
                {
                    if (!desktop.TryOpenCode(directory))
                    {
                        SetVaultStatus("没有找到 VS Code，已打开下载页。", ErrorColor);
                        OpenUrl("https://code.visualstudio.com/Download");
                        return;
                    }
                    return;
                }
                if (!desktop.ObsidianInstalled)
                {
                    SetVaultStatus("没有找到 Obsidian，已打开下载页。", ErrorColor);
                    OpenUrl("https://obsidian.md/download");
                    return;
                }
                var registered = VaultCatalog.Resolve(directory, VaultCatalog.Read(desktop.ObsidianIndex));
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

        private void OpenUrl(string url)
        {
            try { desktop.Open(url); }
            catch (Exception) { SetVaultStatus("Windows 未能打开 " + url, ErrorColor); }
        }

        // 手动打开、机器人收件和启动采集共用所选浏览器的独立配置。
        private void OpenPlatform(string browser, string platform, bool background = false, bool startupFavorites = false)
        {
            try
            {
                string binary = desktop.FindBrowser(browser);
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
                    var worker = desktop.CreateWorker("edge.mjs");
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
                // 只有手动打开平台时才恢复屏幕外的窗口。第一项是归仓所在屏，其他屏用于识别仍可见的窗口。
                var workAreas = background ? null : WorkAreas();
                var command = new JavaScriptSerializer().Serialize(new {
                    browser, platform, binary, version = desktop.BrowserVersion(browser, binary), background, workAreas, startupFavorites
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
            var process = desktop.CreateChromeInstaller();
            if (process == null)
            {
                SetBrowserStatus("缺少 install-chrome.ps1，请重新安装归仓。", ErrorColor);
                return;
            }
            link.Enabled = false;
            link.Text = "Chrome for Testing（正在下载…）";
            SetBrowserStatus("正在准备下载 Chrome for Testing…", Muted);
            var errors = new StringBuilder();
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
                    if (code == 0 && desktop.FindBrowser("chrome") != null)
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
                string file;
                if (message.TryGetValue("file", out file)) QueueOcr(file);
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
