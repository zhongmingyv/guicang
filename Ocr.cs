using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace EdgeObsidian
{
    internal sealed partial class MainWindow
    {
        private Process ocrWorker;
        private ToolStripMenuItem ocrHistory;
        private bool recognizingHistory;

        private void AddOcrSettings(ContextMenuStrip panel)
        {
            var automatic = new ToolStripMenuItem("自动识别新归档图片（OCR）") {
                Checked = settings.AutoOcr, ToolTipText = "用本机系统识别平台和机器人新保存的图片，文字追加到原笔记"
            };
            automatic.Click += delegate
            {
                settings.AutoOcr = !automatic.Checked;
                try { PersistSettings(); }
                catch (Exception)
                {
                    settings.AutoOcr = automatic.Checked;
                    SetBrowserStatus("未能保存图片识别设置，请检查目录权限。", ErrorColor);
                    return;
                }
                automatic.Checked = settings.AutoOcr;
                SetBrowserStatus(automatic.Checked ? "正在检查本机文字识别组件…" : "已关闭自动识别，已写入的文字保留。", Muted);
                SendOcr(automatic.Checked ? "enable" : "disable");
            };
            panel.Items.Add(automatic);
            ocrHistory = new ToolStripMenuItem("补识别历史图片…") {
                ToolTipText = "扫描当前笔记库的归仓图片，跳过已识别的图片和受保护的文件夹"
            };
            ocrHistory.Click += delegate
            {
                if (recognizingHistory)
                {
                    ocrHistory.Enabled = false;
                    SetBrowserStatus("正在停止补识别…", Muted);
                    SendOcr("cancel");
                    return;
                }
                if (!Directory.Exists(settings.Vault))
                {
                    SetBrowserStatus("请先选择笔记库。", ErrorColor);
                    return;
                }
                if (MessageBox.Show(this,
                    "将用本机 OCR 识别当前笔记库中归仓已保存的图片，把文字追加到对应笔记，供搜索和机器人查询。\n\n" +
                    "跳过受保护的文件夹和已有识别结果的图片。可随时在设置里停止，已写入的文字会保留。\n\n开始补识别吗？",
                    "补识别历史图片", MessageBoxButtons.OKCancel, MessageBoxIcon.Information,
                    MessageBoxDefaultButton.Button2) != DialogResult.OK) return;
                recognizingHistory = true;
                ocrHistory.Text = "停止补识别";
                SetBrowserStatus("正在检查历史图片…", Muted);
                SendOcr("history");
            };
            panel.Items.Add(ocrHistory);
        }

        private void FinishOcrHistory()
        {
            recognizingHistory = false;
            ocrHistory.Enabled = true;
            ocrHistory.Text = "补识别历史图片…";
        }

        private void QueueOcr(string file)
        {
            if (settings.AutoOcr && !String.IsNullOrEmpty(file)) SendOcr("saved", file);
        }

        private void SendOcr(string type, string file = null)
        {
            if (exiting) return;
            try
            {
                if (ocrWorker == null || ocrWorker.HasExited)
                {
                    var worker = desktop.CreateWorker("ocr-worker.mjs");
                    worker.OutputDataReceived += (sender, args) =>
                    {
                        if (args.Data == null) return;
                        OnUi(() =>
                        {
                            if (worker != ocrWorker) return;
                            Dictionary<string, string> data;
                            try { data = new JavaScriptSerializer().Deserialize<Dictionary<string, string>>(args.Data); }
                            catch (ArgumentException) { return; }
                            string kind, message;
                            if (data == null || !data.TryGetValue("type", out kind) || !data.TryGetValue("message", out message)) return;
                            if (kind == "done" || kind == "error") FinishOcrHistory();
                            SetBrowserStatus(message, kind == "progress" ? Muted : kind == "error" || kind == "warning" ? ErrorColor : Success);
                        });
                    };
                    worker.Exited += delegate
                    {
                        OnUi(() =>
                        {
                            if (worker != ocrWorker) return;
                            ocrWorker = null;
                            worker.Dispose();
                            FinishOcrHistory();
                            SetBrowserStatus("图片识别工具已退出，可稍后重试。", ErrorColor);
                        });
                    };
                    ocrWorker = worker;
                    worker.Start();
                    worker.BeginOutputReadLine();
                    worker.BeginErrorReadLine();
                }
                var json = new JavaScriptSerializer().Serialize(new { type, file, vault = settings.Vault });
                ocrWorker.StandardInput.WriteLine(Convert.ToBase64String(Encoding.UTF8.GetBytes(json)));
                ocrWorker.StandardInput.Flush();
            }
            catch (Exception)
            {
                StopOcr();
                FinishOcrHistory();
                SetBrowserStatus("无法启动图片识别工具，请检查归仓安装目录。", ErrorColor);
            }
        }

        private void StopOcr()
        {
            var worker = ocrWorker;
            ocrWorker = null;
            if (worker == null) return;
            try { worker.StandardInput.Close(); } catch (Exception) { }
            worker.Dispose();
        }
    }
}
