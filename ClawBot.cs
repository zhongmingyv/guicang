using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace EdgeObsidian
{
    // 「绑定 Bot」一栏：ClawBot 由后台的 clawbot.mjs 收消息并写入笔记库，这里只负责启动它、显示二维码和状态。
    internal sealed partial class MainWindow
    {
        private Process clawbot;
        private Button clawbotButton;
        private Label botStatus;
        private BindDialog bindDialog;
        private ChatLogDialog chatLogDialog;
        private bool clawbotBound;

        private string ClawbotAccount { get { return Path.Combine(root, "state", "clawbot", "account.json"); } }

        private TableLayoutPanel BuildBotCard()
        {
            var card = Card(5, 2, 0);
            for (int i = 0; i < 5; i++) card.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 20));
            card.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            card.RowStyles.Add(new RowStyle(SizeType.Absolute, 41));
            var heading = Label("绑定 Bot", 11F, FontStyle.Bold, Ink);
            card.Controls.Add(heading, 0, 0);
            clawbotButton = Button("ClawBot", true);
            SetLogo(clawbotButton, "clawbot");
            clawbotButton.Margin = new Padding(0, 3, 0, 4);
            clawbotButton.Click += delegate { ClawbotClicked(); };
            card.Controls.Add(clawbotButton, 0, 1);
            card.Controls.Add(AddAppBot("feishu", "飞书"), 1, 1);
            card.Controls.Add(AddAppBot("dingtalk", "钉钉"), 2, 1);
            card.Controls.Add(AddAppBot("qqbot", "QQ"), 3, 1);
            card.Controls.Add(AddAppBot("wecom", "企业微信"), 4, 1);
            botStatus = Label("", 9F, FontStyle.Regular, Muted);
            card.Controls.Add(botStatus, 1, 0);
            card.SetColumnSpan(botStatus, 4);
            clawbotBound = File.Exists(ClawbotAccount);
            UpdateClawbotButton();
            SetBotStatus(clawbotBound ? "正在连接 ClawBot…" : "可同时绑定多个机器人，私聊保存消息、查笔记或接收登录二维码。", Muted);
            return card;
        }

        private void UpdateClawbotButton()
        {
            SetBotButton(clawbotButton, "ClawBot", clawbotBound ? "已绑定" : "");
        }

        private void SetBotStatus(string text, Color color)
        {
            botStatus.Text = text;
            botStatus.ForeColor = color;
        }

        private void ClawbotClicked()
        {
            if (!clawbotBound)
            {
                BeginBind();
                return;
            }
            var menu = new ContextMenuStrip();
            menu.Items.Add("打开保存目录", null, delegate
            {
                if (!Directory.Exists(settings.Vault)) { SetBotStatus("请先选择笔记库目录。", ErrorColor); return; }
                var directory = Path.Combine(settings.Vault, "ClawBot");
                Directory.CreateDirectory(directory);
                OpenUrl(directory);
            });
            if (clawbot == null || clawbot.HasExited) menu.Items.Add("重新连接", null, delegate { StartClawbot(); });
            menu.Items.Add("重新绑定…", null, delegate { BeginBind(); });
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("解除绑定", null, delegate
            {
                if (MessageBox.Show(this, "解除后，转发给 ClawBot 的内容不会再保存到这台电脑。已经保存的笔记不受影响。\n\n要彻底解绑，还需要在手机微信「我 → 设置 → 插件 → ClawBot」里操作。",
                    "解除 ClawBot", MessageBoxButtons.OKCancel, MessageBoxIcon.Question) != DialogResult.OK) return;
                if (clawbot != null && !clawbot.HasExited) SendClawbot("unbind");
                else
                {
                    try { File.Delete(ClawbotAccount); } catch (Exception) { /* 下次启动仍会提示重新绑定 */ }
                    clawbotBound = false;
                    UpdateClawbotButton();
                    SetBotStatus("已在电脑上解除 ClawBot。", Muted);
                }
            });
            menu.Show(clawbotButton, new Point(0, clawbotButton.Height));
        }

        // 所有机器人共用一份对话记录，保留原有日志的位置。
        private void ShowChatLog()
        {
            if (chatLogDialog == null || chatLogDialog.IsDisposed)
            {
                chatLogDialog = new ChatLogDialog(Path.Combine(root, "state", "clawbot", "chat.log"));
                chatLogDialog.Show(this);
            }
            else
            {
                if (chatLogDialog.WindowState == FormWindowState.Minimized) chatLogDialog.WindowState = FormWindowState.Normal;
                chatLogDialog.Activate();
            }
        }

        private void BeginBind()
        {
            if (!Directory.Exists(settings.Vault))
            {
                SetBotStatus("请先选择笔记库目录，再绑定 ClawBot。", ErrorColor);
                return;
            }
            if (!StartClawbot()) return;
            if (bindDialog == null || bindDialog.IsDisposed)
            {
                bindDialog = new BindDialog();
                bindDialog.PinEntered += pin => SendClawbot("pin", pin);
                bindDialog.FormClosed += delegate
                {
                    if (bindDialog != null && !bindDialog.Bound) SendClawbot("cancel");
                    bindDialog = null;
                };
                bindDialog.Show(this);
            }
            else bindDialog.Activate();
            SendClawbot("bind");
        }

        // 启动后台程序；已绑定时它会自动开始收消息。
        private bool StartClawbot()
        {
            if (clawbot != null && !clawbot.HasExited) return true;
            var script = Path.Combine(root, "clawbot.mjs");
            if (!File.Exists(script))
            {
                SetBotStatus("缺少 clawbot.mjs，请重新安装归仓。", ErrorColor);
                return false;
            }
            var process = new Process { EnableRaisingEvents = true, StartInfo = new ProcessStartInfo {
                FileName = NodeBinary(), Arguments = "\"" + script + "\" --desktop", WorkingDirectory = root,
                CreateNoWindow = true, UseShellExecute = false, RedirectStandardInput = true,
                RedirectStandardOutput = true, StandardOutputEncoding = Encoding.UTF8,
                RedirectStandardError = true, StandardErrorEncoding = Encoding.UTF8
            } };
            process.OutputDataReceived += (sender, args) => { if (args.Data != null) OnUi(() => BotEvent(args.Data)); };
            process.ErrorDataReceived += (sender, args) =>
            {
                if (String.IsNullOrWhiteSpace(args.Data) || args.Data.Contains("ExperimentalWarning") || args.Data.Contains("--trace-warnings")) return;
                WorkerLog("[ClawBot] " + args.Data);
            };
            process.Exited += delegate
            {
                int code = process.ExitCode;
                OnUi(() =>
                {
                    if (clawbot != process) return;
                    clawbot = null;
                    if (exiting || code == 0) return;
                    WorkerLog("[ClawBot] 后台程序退出，代码 " + code);
                    SetBotStatus("ClawBot 后台程序已退出，点 ClawBot 按钮可重新连接（详情见 state\\worker.log）。", ErrorColor);
                });
            };
            try
            {
                var inboxKey = InboxKey();
                process.Start();
                process.BeginOutputReadLine();
                process.BeginErrorReadLine();
                clawbot = process;
                SendClawbot("init", inboxKey);
                return true;
            }
            catch (Exception error)
            {
                process.Dispose();
                SetBotStatus("无法启动 ClawBot 后台程序：" + error.Message, ErrorColor);
                return false;
            }
        }

        private void SendClawbot(string command, string value = null)
        {
            if (clawbot == null || clawbot.HasExited) return;
            try
            {
                var line = new JavaScriptSerializer().Serialize(new Dictionary<string, string> { { "cmd", command }, { "value", value ?? "" } });
                clawbot.StandardInput.WriteLine(line);
                clawbot.StandardInput.Flush();
            }
            catch (Exception) { /* 进程正在退出 */ }
        }

        private void BotEvent(string line)
        {
            Dictionary<string, object> data;
            try { data = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(line); }
            catch (Exception) { return; }
            if (data == null || !data.ContainsKey("event")) return;
            Func<string, string> text = key => data.ContainsKey(key) && data[key] != null ? Convert.ToString(data[key]) : "";
            string source = data.ContainsKey("source") ? text("source") : "ClawBot";
            switch (text("event"))
            {
                case "status":
                    var color = text("level") == "error" ? ErrorColor : text("level") == "success" ? Success : Muted;
                    SetBotStatus(text("text"), color);
                    if (source == "ClawBot" && bindDialog != null) bindDialog.SetStatus(text("text"), color);
                    break;
                case "qr":
                    if (bindDialog != null) bindDialog.ShowQr(text("file"));
                    break;
                case "pin":
                    if (bindDialog != null) bindDialog.AskPin(text("retry") == "True");
                    break;
                case "bound":
                case "connected":
                    clawbotBound = true;
                    UpdateClawbotButton();
                    if (bindDialog != null) { bindDialog.Bound = true; bindDialog.Close(); }
                    break;
                case "bindFailed":
                    if (bindDialog != null) bindDialog.SetStatus("绑定未完成：" + text("text"), ErrorColor);
                    break;
                case "unbound":
                    clawbotBound = false;
                    UpdateClawbotButton();
                    if (text("text").Length > 0) SetBotStatus(text("text"), Muted);
                    else if (bindDialog == null) SetBotStatus("绑定后可以私聊机器人保存消息、查笔记或接收登录二维码。三个入口可同时使用。", Muted);
                    break;
                case "saved":
                    archiveStatus.Text = source + " 已保存：" + text("title");
                    archiveStatus.ForeColor = Success;
                    break;
                case "clip":
                    // 链接要抓全文：用当前选择的浏览器在后台打开对应平台的归档页，由它领取任务。
                    if (FindBrowser(settings.Browser) == null)
                    {
                        SetBotStatus(source + " 收到的链接需要浏览器抓全文，但没有找到所选的浏览器，请在「打开平台」里选择一个已安装的浏览器。", ErrorColor);
                        break;
                    }
                    SetBotStatus(text("mode") == "channels" ? "正在检查视频号分享页能否保存视频…" :
                        "正在用浏览器抓取「" + text("title") + "」的全文…", Muted);
                    OpenPlatform(settings.Browser, text("plugin"), true);
                    break;
                case "login":
                    // 确保所选浏览器在后台运行，由浏览器工作进程领取登录请求。
                    if (FindBrowser(settings.Browser) == null)
                    {
                        SetBotStatus(source + " 要帮你登录" + text("name") + "，但没有找到所选的浏览器，请在「打开平台」里选择一个已安装的浏览器。", ErrorColor);
                        break;
                    }
                    SetBotStatus("正在浏览器里打开" + text("name") + "的登录页，二维码会发到" + source + "…", Muted);
                    OpenPlatform(settings.Browser, text("plugin"), true);
                    break;
            }
        }

        // 退出或更新前结束后台程序：先关闭标准输入让它正常收尾，稍后仍在运行就强制结束。
        private void StopClawbot()
        {
            var process = clawbot;
            clawbot = null;
            if (process == null || process.HasExited) return;
            try
            {
                process.StandardInput.Close();
                if (!process.WaitForExit(2500)) process.Kill();
            }
            catch (Exception) { /* 进程已结束 */ }
        }
    }

    // 扫码绑定窗口：显示二维码；手机上出现数字时在这里输入。
    // 对话记录窗口：每 2 秒读一次 chat.log 的末尾，有新内容就滚到最下面。
    internal sealed class ChatLogDialog : Form
    {
        private readonly string file;
        private readonly TextBox box;
        private readonly Timer timer;
        private long lastLength = -1;
        private DateTime lastWrite;

        internal ChatLogDialog(string file)
        {
            this.file = file;
            Text = "机器人对话记录";
            StartPosition = FormStartPosition.CenterParent;
            AutoScaleMode = AutoScaleMode.Dpi;
            Font = new Font("Microsoft YaHei UI", 9F);
            BackColor = Color.White;
            ClientSize = new Size(720, 520);
            MinimumSize = new Size(420, 300);
            box = new TextBox { Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Vertical, WordWrap = true,
                Dock = DockStyle.Fill, BackColor = Color.White, BorderStyle = BorderStyle.None, Font = new Font("Microsoft YaHei UI", 9.5F) };
            var bar = new FlowLayoutPanel { Dock = DockStyle.Bottom, Height = 40, FlowDirection = FlowDirection.RightToLeft, Padding = new Padding(8, 6, 8, 6) };
            var close = new Button { Text = "关闭", Size = new Size(84, 28) };
            close.Click += delegate { Close(); };
            var folder = new Button { Text = "打开记录文件", Size = new Size(110, 28) };
            folder.Click += delegate
            {
                try { if (File.Exists(file)) Process.Start("notepad.exe", "\"" + file + "\""); } catch (Exception) { /* 打不开就算了 */ }
            };
            bar.Controls.Add(close);
            bar.Controls.Add(folder);
            var margin = new Panel { Dock = DockStyle.Fill, Padding = new Padding(12, 10, 6, 0), BackColor = Color.White };
            margin.Controls.Add(box);
            Controls.Add(margin);
            Controls.Add(bar);
            timer = new Timer { Interval = 2000 };
            timer.Tick += delegate { Reload(); };
            Shown += delegate { Reload(); timer.Start(); };
            FormClosed += delegate { timer.Dispose(); };
        }

        private void Reload()
        {
            try
            {
                if (!File.Exists(file))
                {
                    if (lastLength != 0) box.Text = "还没有记录。转发给机器人的消息、回复和登录进度会显示在这里。";
                    lastLength = 0;
                    return;
                }
                var info = new FileInfo(file);
                if (info.Length == lastLength && info.LastWriteTimeUtc == lastWrite) return;
                lastLength = info.Length;
                lastWrite = info.LastWriteTimeUtc;
                string text;
                using (var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                {
                    // 只显示最后约 200 KB。
                    if (stream.Length > 200 * 1024) stream.Seek(-200 * 1024, SeekOrigin.End);
                    using (var reader = new StreamReader(stream, Encoding.UTF8)) text = reader.ReadToEnd();
                }
                box.Text = text.Replace("\r\n", "\n").Replace("\n", "\r\n");
                box.SelectionStart = box.TextLength;
                box.ScrollToCaret();
            }
            catch (IOException) { /* 正在写入，下次再读 */ }
        }
    }

    internal sealed class BindDialog : Form
    {
        private readonly PictureBox picture;
        private readonly Label status;
        private readonly Panel pinPanel;
        private readonly TextBox pinBox;
        internal event Action<string> PinEntered;
        internal bool Bound { get; set; }

        internal BindDialog()
        {
            Text = "绑定 ClawBot";
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = MinimizeBox = false;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.CenterParent;
            AutoScaleMode = AutoScaleMode.Dpi;
            Font = new Font("Microsoft YaHei UI", 9F);
            BackColor = Color.White;
            ClientSize = new Size(360, 500);

            var intro = new Label { Text = "1. 手机微信打开「我 → 设置 → 插件 → ClawBot」\n2. 用微信扫描下面的二维码并确认",
                Location = new Point(20, 14), Size = new Size(320, 44) };
            picture = new PictureBox { Location = new Point(30, 62), Size = new Size(300, 300), SizeMode = PictureBoxSizeMode.Zoom,
                BorderStyle = BorderStyle.FixedSingle };
            status = new Label { Text = "正在获取二维码…", Location = new Point(20, 370), Size = new Size(320, 48), ForeColor = Color.FromArgb(80, 87, 111) };
            pinPanel = new Panel { Location = new Point(20, 420), Size = new Size(320, 32), Visible = false };
            pinBox = new TextBox { Location = new Point(0, 4), Size = new Size(150, 24), MaxLength = 10 };
            var submit = new Button { Text = "提交数字", Location = new Point(160, 2), Size = new Size(90, 28) };
            submit.Click += delegate { SubmitPin(); };
            pinBox.KeyDown += (sender, args) => { if (args.KeyCode == Keys.Enter) { args.SuppressKeyPress = true; SubmitPin(); } };
            pinPanel.Controls.Add(pinBox);
            pinPanel.Controls.Add(submit);
            var cancel = new Button { Text = "取消", Location = new Point(250, 460), Size = new Size(90, 28), DialogResult = DialogResult.Cancel };
            cancel.Click += delegate { Close(); };
            CancelButton = cancel;
            Controls.AddRange(new Control[] { intro, picture, status, pinPanel, cancel });
        }

        internal void ShowQr(string file)
        {
            try
            {
                // 先读进内存再显示，避免占用文件，后台程序换新二维码时可以覆盖。
                var image = Image.FromStream(new MemoryStream(File.ReadAllBytes(file)));
                var old = picture.Image;
                picture.Image = image;
                if (old != null) old.Dispose();
                pinPanel.Visible = false;
            }
            catch (Exception error) { SetStatus("二维码显示失败：" + error.Message, Color.FromArgb(157, 45, 62)); }
        }

        internal void AskPin(bool retry)
        {
            pinPanel.Visible = true;
            pinBox.Text = "";
            pinBox.Focus();
        }

        internal void SetStatus(string text, Color color)
        {
            status.Text = text;
            status.ForeColor = color;
        }

        private void SubmitPin()
        {
            var pin = pinBox.Text.Trim();
            if (pin.Length == 0) return;
            pinPanel.Visible = false;
            SetStatus("已提交，请稍候…", Color.FromArgb(80, 87, 111));
            if (PinEntered != null) PinEntered(pin);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing && picture.Image != null) picture.Image.Dispose();
            base.Dispose(disposing);
        }
    }
}
