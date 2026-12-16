using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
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
        public string Browser { get; set; }
    }

    internal static class Program
    {
        [STAThread]
        private static void Main(string[] args)
        {
            bool first;
            string identifier;
            using (var sha = SHA256.Create())
                identifier = Convert.ToBase64String(sha.ComputeHash(Encoding.UTF8.GetBytes(AppDomain.CurrentDomain.BaseDirectory))).Replace('\\', '_');
            using (var singleton = new Mutex(true, @"Local\EdgeObsidian-" + identifier, out first))
            {
                if (!first)
                {
                    MessageBox.Show("请使用已打开的收藏大师窗口。", "收藏大师");
                    return;
                }
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new MainWindow(args.Contains("--open-edge", StringComparer.Ordinal)));
            }
        }
    }

    internal sealed class MainWindow : Form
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
        private readonly ComboBox vault;
        private readonly Button archiveButton;
        private static readonly string[][] Platforms = {
            new[] { "xhs", "小红书" }, new[] { "douyin", "抖音" },
            new[] { "bilibili", "哔哩哔哩" }, new[] { "wechat", "微信文件传输助手" },
            new[] { "zhihu", "知乎" }, new[] { "csdn", "CSDN" },
            new[] { "tieba", "百度贴吧" }, new[] { "qzone", "QQ空间" },
            new[] { "weibo", "微博" }
        };
        private static readonly string[][] Browsers = {
            new[] { "edge", "Microsoft Edge" }, new[] { "chrome", "Chrome for Testing" }, new[] { "firefox", "Firefox" }
        };
        private const string BrowserHint = "点平台按钮，在所选浏览器中打开网站和归档页。";
        private Process browserWorker;
        private bool refreshing;

        internal MainWindow(bool openEdge)
        {
            settingsFile = Path.Combine(root, "state", "settings.json");
            settings = ReadSettings();
            if (!Browsers.Any(choice => choice[0] == settings.Browser)) settings.Browser = "edge";
            Text = "收藏大师";
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(720, 574);
            MinimumSize = new Size(680, 579);
            BackColor = Color.FromArgb(243, 244, 249);
            ForeColor = Ink;
            Font = new Font("Microsoft YaHei UI", 9F);
            AutoScaleMode = AutoScaleMode.Dpi;

            var layout = Grid(1, 4);
            layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 94));
            layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 136));
            layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 256));
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            Controls.Add(layout);

            var header = Grid(1, 2);
            header.BackColor = Ink;
            header.Padding = new Padding(24, 14, 24, 14);
            header.RowStyles.Add(new RowStyle(SizeType.Absolute, 39));
            header.Controls.Add(Label("收藏大师", 19F, FontStyle.Bold, Color.White), 0, 0);
            header.Controls.Add(Label("将浏览器收藏和扩展传入的内容保存到 Obsidian。", 9.5F, FontStyle.Regular, Color.FromArgb(224, 224, 242)), 0, 1);
            layout.Controls.Add(header, 0, 0);

            var destination = Card(2, 3, 14);
            destination.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            destination.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 120));
            destination.RowStyles.Add(new RowStyle(SizeType.Absolute, 29));
            destination.RowStyles.Add(new RowStyle(SizeType.Absolute, 34));
            var heading = Label("Obsidian 笔记库", 11F, FontStyle.Bold, Ink);
            destination.Controls.Add(heading, 0, 0);
            destination.SetColumnSpan(heading, 2);
            vault = new ComboBox { Dock = DockStyle.Fill, DropDownStyle = ComboBoxStyle.DropDownList, Margin = new Padding(0, 4, 6, 4), AccessibleName = "Obsidian 笔记库" };
            destination.Controls.Add(vault, 0, 1);
            var manage = Button("管理笔记库", false);
            destination.Controls.Add(manage, 1, 1);
            vaultStatus = Label("", 9F, FontStyle.Regular, Muted);
            destination.Controls.Add(vaultStatus, 0, 2);
            destination.SetColumnSpan(vaultStatus, 2);
            layout.Controls.Add(destination, 0, 1);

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
            browser.SetColumnSpan(browserHeading, columns - 1);
            var connect = Button("接入第三方扩展", false);
            connect.Font = new Font("Microsoft YaHei UI", 8.5F);
            connect.Margin = new Padding(5, 2, 0, 2);
            browser.Controls.Add(connect, columns - 1, 0);
            browserStatus = Label(BrowserHint, 9F, FontStyle.Regular, Muted);
            for (int index = 0; index < Browsers.Length; index++)
            {
                var choice = Browsers[index];
                var radio = new RadioButton { Text = choice[1], Checked = choice[0] == settings.Browser,
                    Dock = DockStyle.Fill, Margin = Padding.Empty, Cursor = Cursors.Hand };
                radio.CheckedChanged += delegate
                {
                    if (!radio.Checked) return;
                    settings.Browser = choice[0];
                    SetBrowserStatus(BrowserHint, Muted);
                    SaveBrowserSettings();
                };
                browser.Controls.Add(radio, index, 1);
            }
            for (int index = 0; index < Platforms.Length; index++)
            {
                var key = Platforms[index][0];
                var platform = Button(Platforms[index][1], true);
                platform.Margin = new Padding(index % columns == 0 ? 0 : 6, 5, 0, 5);
                platform.Click += delegate { OpenPlatform(settings.Browser, key); };
                browser.Controls.Add(platform, index % columns, 2 + index / columns);
            }
            browser.Controls.Add(browserStatus, 0, rows + 2);
            browser.SetColumnSpan(browserStatus, columns);
            layout.Controls.Add(browser, 0, 2);

            var footer = Grid(2, 2);
            footer.Margin = new Padding(33, 0, 24, 12);
            footer.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            footer.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 137));
            footer.RowStyles.Add(new RowStyle(SizeType.Absolute, 22));
            footer.Controls.Add(Label("最近归档", 9.5F, FontStyle.Bold, Ink), 0, 0);
            archiveStatus = Label("等待归档", 9F, FontStyle.Regular, Muted);
            footer.Controls.Add(archiveStatus, 0, 1);
            archiveButton = Button("打开笔记库", false);
            archiveButton.Margin = new Padding(8, 7, 0, 7);
            footer.Controls.Add(archiveButton, 1, 0);
            footer.SetRowSpan(archiveButton, 2);
            layout.Controls.Add(footer, 0, 3);

            RefreshVaults();
            Activated += delegate { RefreshVaults(); };
            vault.DropDown += delegate { RefreshVaults(); };
            vault.SelectedIndexChanged += delegate { if (!refreshing) SelectVault(vault.SelectedItem as string); };
            manage.Click += delegate
            {
                try { Process.Start(new ProcessStartInfo("obsidian://choose-vault") { UseShellExecute = true }); }
                catch (System.ComponentModel.Win32Exception) { SetVaultStatus("Windows 未能打开 Obsidian。", ErrorColor); }
            };
            connect.Click += delegate { ConnectExtension(); };
            archiveButton.Click += delegate { OpenArchive(); };
            Shown += delegate
            {
                if (openEdge) OpenPlatform("edge", null);
                else if (!settings.ArchiveInitialized) OpenPlatform(settings.Browser, null);
            };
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

        private static Button Button(string text, bool primary)
        {
            var button = new Button { Text = text, Dock = DockStyle.Fill, FlatStyle = FlatStyle.Flat, Cursor = Cursors.Hand,
                Margin = new Padding(5, 1, 0, 1), BackColor = primary ? Accent : Color.FromArgb(238, 233, 250),
                ForeColor = primary ? Color.White : Accent, Font = new Font("Microsoft YaHei UI", 9F, FontStyle.Bold),
                UseVisualStyleBackColor = false };
            button.FlatAppearance.BorderSize = 0;
            return button;
        }

        private void RefreshVaults()
        {
            var entries = VaultCatalog.Read();
            var paths = entries.Select(entry => entry.Path).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
            var opened = entries.Where(entry => entry.Open).ToList();
            var current = VaultCatalog.Resolve(settings.Vault, entries);
            var selected = current != null ? current.Path
                : opened.Count == 1 ? opened[0].Path : paths.Count == 1 ? paths[0] : null;
            refreshing = true;
            try
            {
                vault.Items.Clear();
                vault.Items.AddRange(paths.Cast<object>().ToArray());
                vault.SelectedItem = selected;
            }
            finally { refreshing = false; }
            SetVault(selected, paths.Count != 0);
        }

        private void SelectVault(string location)
        {
            var entries = VaultCatalog.Read();
            var selected = VaultCatalog.Resolve(location, entries);
            if (selected == null) { RefreshVaults(); return; }
            SetVault(selected.Path, true);
        }

        private void SetVault(string location, bool hasVaults)
        {
            var previous = settings.Vault;
            settings.Vault = location;
            try
            {
                if (!String.Equals(previous, location, StringComparison.Ordinal)) PersistSettings();
                if (location == null)
                    SetVaultStatus(hasVaults ? "请选择一个 Obsidian 笔记库。" : "请先在 Obsidian 中打开一个笔记库。", Muted);
                else
                    SetVaultStatus("笔记和附件按来源保存到当前笔记库。", Muted);
            }
            catch (Exception error)
            {
                settings.Vault = previous;
                SetVaultStatus(error.Message, ErrorColor);
            }
            UpdateArchiveButton();
        }

        private void UpdateArchiveButton()
        {
            archiveButton.Enabled = Directory.Exists(settings.Vault);
        }

        private void OpenArchive()
        {
            string directory = settings.Vault;
            if (!Directory.Exists(directory)) return;
            try { Process.Start(new ProcessStartInfo(directory) { UseShellExecute = true }); }
            catch (System.ComponentModel.Win32Exception) { SetVaultStatus("Windows 未能打开归档目录。", ErrorColor); }
        }

        private void ConnectExtension()
        {
            using (var dialog = new ClientDialog(Path.Combine(root, "state", "clients.json")))
                dialog.ShowDialog(this);
        }

        private void OpenPlatform(string browser, string platform)
        {
            try
            {
                string binary = FindBrowser(browser);
                string name = Browsers.First(choice => choice[0] == browser)[1];
                if (binary == null)
                {
                    SetBrowserStatus(browser == "chrome" ? "缺少随工具携带的 Chrome for Testing，请运行 install-chrome.ps1。" : "没有找到 " + name + "。", ErrorColor);
                    return;
                }
                SetBrowserStatus("正在打开 " + name + "…", Muted);
                if (browserWorker == null || browserWorker.HasExited)
                {
                    if (browserWorker != null) browserWorker.Dispose();
                    var worker = new Process { EnableRaisingEvents = true, StartInfo = new ProcessStartInfo {
                        FileName = "node.exe", Arguments = "\"" + Path.Combine(root, "edge.mjs") + "\" --desktop",
                        WorkingDirectory = root, CreateNoWindow = true, UseShellExecute = false,
                        RedirectStandardOutput = true, RedirectStandardInput = true, StandardOutputEncoding = Encoding.UTF8
                    } };
                    worker.OutputDataReceived += delegate(object sender, DataReceivedEventArgs args)
                    {
                        if (args.Data != null) OnUi(() => BrowserMessage(args.Data));
                    };
                    worker.Exited += delegate(object sender, EventArgs args)
                    {
                        var process = (Process)sender;
                        if (process.ExitCode != 0)
                            OnUi(() => { if (browserWorker == process && browserStatus.ForeColor != ErrorColor) SetBrowserStatus("浏览器启动工具已退出，可重试。", ErrorColor); });
                    };
                    worker.Start();
                    browserWorker = worker;
                    worker.BeginOutputReadLine();
                }
                var command = new JavaScriptSerializer().Serialize(new {
                    browser, platform, binary, version = browser == "edge" ? FileVersionInfo.GetVersionInfo(binary).ProductVersion : ""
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

        private string FindBrowser(string browser)
        {
            if (browser == "chrome")
            {
                string platform = Environment.Is64BitOperatingSystem ? "win64" : "win32";
                string directory = Path.Combine(root, "chrome-for-testing");
                string binary = Path.Combine(directory, "chrome-" + platform, "chrome.exe");
                return File.Exists(binary) && File.Exists(Path.Combine(directory, "chromedriver-" + platform, "chromedriver.exe")) ? binary : null;
            }
            string relative = browser == "edge" ? @"Microsoft\Edge\Application\msedge.exe" : @"Mozilla Firefox\firefox.exe";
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
