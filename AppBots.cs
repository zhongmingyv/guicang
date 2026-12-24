using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace EdgeObsidian
{
    internal sealed partial class MainWindow
    {
        // 所有收件箱使用本机随机密钥，再按绑定派生。只把密钥传给子进程的标准输入。
        private string InboxKey()
        {
            var directory = Path.Combine(root, "state", "bots");
            Directory.CreateDirectory(directory);
            var file = Path.Combine(directory, "inbox-key.dat");
            if (!File.Exists(file))
            {
                var key = new byte[32];
                using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(key);
                File.WriteAllBytes(file + ".tmp", ProtectedData.Protect(key, null, DataProtectionScope.CurrentUser));
                File.Move(file + ".tmp", file);
            }
            return Convert.ToBase64String(ProtectedData.Unprotect(File.ReadAllBytes(file), null, DataProtectionScope.CurrentUser));
        }

        private static void SetBotButton(Button button, string name, string state)
        {
            if (button.Tag == null)
            {
                var tip = new ToolTip();
                button.Tag = tip;
                button.Disposed += delegate { tip.Dispose(); };
                button.Paint += (sender, args) =>
                {
                    var label = button.AccessibleDescription;
                    if (String.IsNullOrEmpty(label)) return;
                    var color = label == "已连接" || label == "已绑定" ? Color.FromArgb(105, 236, 185)
                        : label == "未连接" ? Color.LightSalmon : Color.Khaki;
                    var size = Math.Max(6, button.Height / 5);
                    args.Graphics.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
                    using (var brush = new SolidBrush(color)) args.Graphics.FillEllipse(brush, button.Width - size - 4, 4, size, size);
                };
            }
            button.Text = name + (state.Length == 0 ? "" : " ▾");
            button.AccessibleName = name + (state.Length == 0 ? "" : " · " + state);
            button.AccessibleDescription = state;
            ((ToolTip)button.Tag).SetToolTip(button, state.Length == 0 ? "绑定" + name : button.AccessibleName);
            button.Invalidate();
        }

        // 每个平台有自己的进程和 Windows 用户绑定。应用密钥只经标准输入传递，不进入命令行。
        private sealed class Credentials
        {
            public string appId { get; set; }
            public string appSecret { get; set; }
            public string robotCode { get; set; }
            public string userId { get; set; }
        }

        private sealed class AppBot
        {
            internal string Key, Name, File;
            internal Button Button;
            internal Process Worker;
            internal PairDialog Pairing;

            internal void ShowState(string state)
            {
                SetBotButton(Button, Name, state);
            }

            internal void Save(Credentials credentials)
            {
                Directory.CreateDirectory(Path.GetDirectoryName(File));
                byte[] data = Encoding.UTF8.GetBytes(new JavaScriptSerializer().Serialize(credentials));
                var encrypted = ProtectedData.Protect(data, Encoding.UTF8.GetBytes(Key), DataProtectionScope.CurrentUser);
                var temp = File + ".tmp";
                System.IO.File.WriteAllBytes(temp, encrypted);
                if (System.IO.File.Exists(File)) System.IO.File.Replace(temp, File, null);
                else System.IO.File.Move(temp, File);
            }

            internal Credentials Read()
            {
                var data = ProtectedData.Unprotect(System.IO.File.ReadAllBytes(File), Encoding.UTF8.GetBytes(Key), DataProtectionScope.CurrentUser);
                return new JavaScriptSerializer().Deserialize<Credentials>(Encoding.UTF8.GetString(data));
            }

            internal void Stop()
            {
                var process = Worker;
                Worker = null;
                if (process == null) return;
                try
                {
                    process.StandardInput.Close();
                    if (!process.WaitForExit(2200)) process.Kill();
                }
                catch (Exception) { /* 已退出 */ }
                process.Dispose();
            }
        }

        private readonly List<AppBot> appBots = new List<AppBot>();

        private Button AddAppBot(string key, string name)
        {
            var bot = new AppBot { Key = key, Name = name, File = Path.Combine(root, "state", "bots", key + ".dat"),
                Button = Button(name, true) };
            SetLogo(bot.Button, key);
            bot.Button.Margin = new Padding(8, 3, 0, 4);
            bot.ShowState(File.Exists(bot.File) ? "已绑定" : "");
            bot.Button.Click += delegate
            {
                if (!File.Exists(bot.File)) { PairBot(bot); return; }
                var menu = new ContextMenuStrip();
                menu.Items.Add("打开保存目录", null, delegate
                {
                    if (!Directory.Exists(settings.Vault)) { SetBotStatus("请先选择笔记库。", ErrorColor); return; }
                    var directory = Path.Combine(settings.Vault, bot.Name);
                    Directory.CreateDirectory(directory);
                    OpenUrl(directory);
                });
                menu.Items.Add("重新连接", null, delegate { RestoreBot(bot); });
                menu.Items.Add("重新绑定…", null, delegate { PairBot(bot); });
                menu.Items.Add(new ToolStripSeparator());
                menu.Items.Add("解除绑定", null, delegate
                {
                    if (MessageBox.Show(this, "解除后这台电脑将不再接收该机器人的消息。已保存的笔记不受影响。",
                        "解除" + name + "绑定", MessageBoxButtons.OKCancel, MessageBoxIcon.Question) != DialogResult.OK) return;
                    try
                    {
                        File.Delete(bot.File);
                        bot.Stop();
                        bot.ShowState("");
                        SetBotStatus("已解除" + name + "绑定。", Muted);
                    }
                    catch (Exception) { SetBotStatus("未能删除本机绑定，请检查文件权限。", ErrorColor); }
                });
                menu.Closed += delegate { BeginInvoke((Action)menu.Dispose); };
                menu.Show(bot.Button, new Point(0, bot.Button.Height));
            };
            appBots.Add(bot);
            return bot.Button;
        }

        private void StopAppBots()
        {
            foreach (var bot in appBots) bot.Stop();
        }

        private void RestoreBot(AppBot bot)
        {
            if (!File.Exists(bot.File)) return;
            try
            {
                var credentials = bot.Read();
                if (String.IsNullOrWhiteSpace(credentials.userId)) throw new InvalidDataException();
                ConnectBot(bot, credentials, null);
            }
            catch (Exception)
            {
                bot.ShowState("未连接");
                SetBotStatus("无法读取" + bot.Name + "的本机绑定，请重新绑定。", ErrorColor);
            }
        }

        private void PairBot(AppBot bot)
        {
            if (!Directory.Exists(settings.Vault)) { SetBotStatus("请先选择笔记库，再绑定" + bot.Name + "。", ErrorColor); return; }
            using (var dialog = new PairDialog(bot, OpenUrl))
            {
                bot.Pairing = dialog;
                bool started = false;
                dialog.Connect += (credentials, code) =>
                {
                    started = true;
                    ConnectBot(bot, credentials, code);
                };
                var result = dialog.ShowDialog(this);
                bot.Pairing = null;
                if (result != DialogResult.OK && started)
                {
                    bot.Stop();
                    bot.ShowState("");
                    SetBotStatus("已取消本次" + bot.Name + "配对。", Muted);
                    RestoreBot(bot);
                }
            }
        }

        private void ConnectBot(AppBot bot, Credentials credentials, string code)
        {
            bot.Stop();
            bot.ShowState("连接中");
            var process = new Process { EnableRaisingEvents = true, StartInfo = new ProcessStartInfo {
                FileName = NodeBinary(), Arguments = "\"" + Path.Combine(root, "bot-worker.mjs") + "\" " + bot.Key,
                WorkingDirectory = root, CreateNoWindow = true, UseShellExecute = false,
                RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8
            } };
            process.OutputDataReceived += (sender, args) =>
            {
                if (String.IsNullOrEmpty(args.Data)) return;
                OnUi(() =>
                {
                    if (process != bot.Worker) return;
                    Dictionary<string, string> data;
                    try { data = new JavaScriptSerializer().Deserialize<Dictionary<string, string>>(args.Data); }
                    catch (Exception) { return; }
                    if (data == null || !data.ContainsKey("event") || !data.ContainsKey("channel") || data["channel"] != bot.Key) return;
                    if (data["event"] == "paired" && code != null && bot.Pairing != null && data.ContainsKey("userId"))
                    {
                        try
                        {
                            credentials.userId = data["userId"];
                            bot.Save(credentials);
                            code = null;
                            bot.ShowState("已连接");
                            SetBotStatus(bot.Name + " 已绑定，可以在私聊中转发消息或查笔记。", Success);
                            bot.Pairing.DialogResult = DialogResult.OK;
                        }
                        catch (Exception)
                        {
                            bot.Stop();
                            bot.Pairing.Status("无法保存加密绑定，请检查本机用户和目录权限后重试。", ErrorColor);
                        }
                    }
                    else if (data["event"] == "transport")
                    {
                        bool ok = data["level"] == "success";
                        bot.ShowState(ok ? (code == null ? "已连接" : "待配对") : "未连接");
                        SetBotStatus(data["text"], ok ? Success : ErrorColor);
                        if (bot.Pairing != null) bot.Pairing.Status(data["text"], ok ? Success : ErrorColor);
                    }
                    else if (data["event"] == "status" && bot.Pairing != null) bot.Pairing.Status(data["text"], ErrorColor);
                    else if (code == null) BotEvent(args.Data);
                });
            };
            // SDK 的异常中可能含有请求凭据，界面只显示后台程序给出的状态。
            process.ErrorDataReceived += delegate { };
            process.Exited += delegate
            {
                OnUi(() =>
                {
                    if (process != bot.Worker) return;
                    bot.Worker = null;
                    process.Dispose();
                    bot.ShowState("未连接");
                    string text = bot.Name + " 后台已退出，请检查应用配置并重新连接。";
                    SetBotStatus(text, ErrorColor);
                    if (bot.Pairing != null) bot.Pairing.Status(text, ErrorColor);
                });
            };
            try
            {
                var inboxKey = InboxKey();
                bot.Worker = process;
                process.Start();
                process.BeginOutputReadLine();
                process.BeginErrorReadLine();
                process.StandardInput.WriteLine(new JavaScriptSerializer().Serialize(new {
                    credentials.appId, credentials.appSecret, credentials.robotCode, credentials.userId, pairCode = code, inboxKey
                }));
                process.StandardInput.Flush();
            }
            catch (Exception)
            {
                bot.Stop();
                bot.ShowState("未连接");
                var text = "未能启动" + bot.Name + "，请检查归仓运行环境。";
                SetBotStatus(text, ErrorColor);
                if (bot.Pairing != null) bot.Pairing.Status(text, ErrorColor);
            }
        }

        private sealed class PairDialog : Form
        {
            internal event Action<Credentials, string> Connect;
            private readonly Label status;
            private readonly TextBox code;
            private readonly Timer timer = new Timer { Interval = 600000 };

            internal PairDialog(AppBot bot, Action<string> open)
            {
                bool feishu = bot.Key == "feishu", ding = bot.Key == "dingtalk", wecom = bot.Key == "wecom";
                Text = "绑定" + bot.Name + "机器人";
                StartPosition = FormStartPosition.CenterParent;
                FormBorderStyle = FormBorderStyle.FixedDialog;
                MinimizeBox = MaximizeBox = ShowInTaskbar = false;
                Font = new Font("Microsoft YaHei UI", 9F);
                AutoScaleMode = AutoScaleMode.Dpi;
                ClientSize = new Size(570, ding ? 458 : 418);
                BackColor = Color.White;
                ForeColor = Ink;

                var layout = Grid(2, 11);
                layout.Padding = new Padding(22, 15, 22, 14);
                layout.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 126));
                layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
                foreach (var h in new[] { 32, 48, 40, 40, ding ? 40 : 0, 42, 42, 40, 40, 27, 38 })
                    layout.RowStyles.Add(new RowStyle(SizeType.Absolute, h));
                Controls.Add(layout);
                var heading = MainWindow.Label("1   连接" + bot.Name + "机器人", 11F, FontStyle.Bold, Ink);
                layout.Controls.Add(heading, 0, 0);
                layout.SetColumnSpan(heading, 2);
                var guide = MainWindow.Label(feishu
                    ? "创建企业自建应用，添加机器人。连接后选长连接，订阅接收消息和卡片回传交互，开通单聊、发送消息和资源权限并发布。"
                    : ding ? "创建企业内部应用并添加机器人，接收模式选择 Stream。开通单聊发送、附件下载和媒体上传权限，发布给自己使用。"
                    : wecom ? "在企业微信创建智能机器人，选择 API 模式和长连接，复制 Bot ID 和 Secret。将可用范围设为自己。"
                    : "在 QQ 开放平台创建 QQ 机器人，启用单聊消息，使用 WebSocket 长连接。复制 App ID 和 App Secret。", 9F, FontStyle.Regular, Muted);
                layout.Controls.Add(guide, 0, 1);
                layout.SetColumnSpan(guide, 2);

                var id = Input(layout, ding ? "Client ID" : wecom ? "Bot ID" : "App ID", 2);
                var secret = Input(layout, ding ? "Client Secret" : wecom ? "Secret" : "App Secret", 3);
                secret.UseSystemPasswordChar = true;
                var robot = ding ? Input(layout, "RobotCode（选填）", 4) : null;
                var console = new LinkLabel { Text = "打开开发者后台", AutoSize = true, Anchor = AnchorStyles.Left, LinkColor = Accent };
                console.LinkClicked += delegate { open(feishu ? "https://open.feishu.cn/app" : ding ? "https://open-dev.dingtalk.com/"
                    : wecom ? "https://work.weixin.qq.com/wework_admin/frame" : "https://q.qq.com/"); };
                layout.Controls.Add(console, 0, 5);
                var connect = MainWindow.Button("连接并生成配对码", true);
                connect.Margin = new Padding(3, 3, 3, 4);
                layout.Controls.Add(connect, 1, 5);
                var title = MainWindow.Label("2   用本人账号私聊机器人，发送下方完整指令", 10F, FontStyle.Bold, Ink);
                layout.Controls.Add(title, 0, 6);
                layout.SetColumnSpan(title, 2);
                code = Input(layout, "配对指令", 7);
                code.ReadOnly = true;
                code.Font = new Font("Microsoft YaHei UI", 11F, FontStyle.Bold);
                status = MainWindow.Label("配对码 10 分钟内有效，请勿发到群里或分享给其他人。", 9F, FontStyle.Regular, Muted);
                layout.Controls.Add(status, 0, 8);
                layout.SetColumnSpan(status, 2);
                var help = MainWindow.Label("仅绑定者可私聊使用。应用凭据由当前 Windows 用户加密保存在本机。", 9F, FontStyle.Regular, Muted);
                layout.Controls.Add(help, 0, 9);
                layout.SetColumnSpan(help, 2);
                var cancel = MainWindow.Button("取消", false);
                cancel.DialogResult = DialogResult.Cancel;
                layout.Controls.Add(cancel, 0, 10);
                CancelButton = cancel;
                var copy = MainWindow.Button("复制配对指令", false);
                copy.Enabled = false;
                layout.Controls.Add(copy, 1, 10);
                copy.Click += delegate
                {
                    try { Clipboard.SetText(code.Text); }
                    catch (Exception) { code.SelectAll(); code.Focus(); }
                };
                timer.Tick += delegate
                {
                    timer.Stop();
                    bot.Stop();
                    code.Clear();
                    copy.Enabled = false;
                    Status("配对码已过期，请重新连接。", ErrorColor);
                };
                FormClosed += delegate { timer.Dispose(); };
                connect.Click += delegate
                {
                    if (String.IsNullOrWhiteSpace(id.Text) || String.IsNullOrWhiteSpace(secret.Text))
                    {
                        Status("请填写应用 ID 和应用密钥。", ErrorColor);
                        return;
                    }
                    var credentials = new Credentials { appId = id.Text.Trim(), appSecret = secret.Text.Trim() };
                    credentials.robotCode = robot == null || String.IsNullOrWhiteSpace(robot.Text) ? credentials.appId : robot.Text.Trim();
                    var nonce = Guid.NewGuid().ToString("N").Substring(0, 10).ToUpperInvariant();
                    code.Text = "绑定 " + nonce;
                    copy.Enabled = true;
                    timer.Stop();
                    timer.Start();
                    Status("正在连接" + bot.Name + "，连接后请在 10 分钟内发送配对指令。", Muted);
                    Connect(credentials, nonce);
                };
            }

            private static TextBox Input(TableLayoutPanel layout, string text, int row)
            {
                layout.Controls.Add(MainWindow.Label(text, 9F, FontStyle.Regular, Ink), 0, row);
                var field = new TextBox { AccessibleName = text, Dock = DockStyle.Fill, Margin = new Padding(3, 8, 3, 2) };
                layout.Controls.Add(field, 1, row);
                return field;
            }

            internal void Status(string text, Color color)
            {
                status.Text = text;
                status.ForeColor = color;
            }
        }
    }
}
