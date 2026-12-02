using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace EdgeObsidian
{
    internal sealed class ArchiveClient
    {
        public string id { get; set; }
        public string name { get; set; }
    }

    internal sealed class ClientDialog : Form
    {
        private readonly string file;
        private readonly TextBox id = new TextBox { Dock = DockStyle.Fill, MaxLength = 32 };
        private readonly TextBox name = new TextBox { Dock = DockStyle.Fill, MaxLength = 32 };
        private readonly Label feedback = new Label { Dock = DockStyle.Fill, ForeColor = Color.Firebrick };

        internal ClientDialog(string file)
        {
            this.file = file;
            Text = "接入扩展";
            Font = new Font("Microsoft YaHei UI", 9F);
            StartPosition = FormStartPosition.CenterParent;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            ClientSize = new Size(515, 218);

            var panel = new TableLayoutPanel { ColumnCount = 2, RowCount = 5, Dock = DockStyle.Fill, Padding = new Padding(16) };
            panel.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 118));
            panel.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            foreach (var height in new[] { 44, 34, 34, 34 }) panel.RowStyles.Add(new RowStyle(SizeType.Absolute, height));
            Controls.Add(panel);
            var hint = new Label { Text = "在 Edge 的扩展管理页复制扩展 ID。接入后，扩展即可按归档接口向当前笔记库保存内容。", Dock = DockStyle.Fill };
            panel.Controls.Add(hint, 0, 0);
            panel.SetColumnSpan(hint, 2);
            panel.Controls.Add(new Label { Text = "Edge 扩展 ID", TextAlign = ContentAlignment.MiddleLeft, Dock = DockStyle.Fill }, 0, 1);
            panel.Controls.Add(id, 1, 1);
            panel.Controls.Add(new Label { Text = "来源名称", TextAlign = ContentAlignment.MiddleLeft, Dock = DockStyle.Fill }, 0, 2);
            panel.Controls.Add(name, 1, 2);
            panel.Controls.Add(feedback, 0, 3);
            panel.SetColumnSpan(feedback, 2);
            var buttons = new FlowLayoutPanel { Dock = DockStyle.Fill, FlowDirection = FlowDirection.RightToLeft };
            var save = new Button { Text = "接入", Width = 86 };
            var cancel = new Button { Text = "取消", Width = 86, DialogResult = DialogResult.Cancel };
            buttons.Controls.Add(save);
            buttons.Controls.Add(cancel);
            panel.Controls.Add(buttons, 0, 4);
            panel.SetColumnSpan(buttons, 2);
            AcceptButton = save;
            CancelButton = cancel;
            save.Click += delegate { SaveClient(); };
        }

        private void SaveClient()
        {
            var client = new ArchiveClient { id = id.Text.Trim().ToLowerInvariant(), name = name.Text.Trim() };
            if (!Regex.IsMatch(client.id, @"\A[a-p]{32}\z"))
            {
                feedback.Text = "请填写 32 位 Edge 扩展 ID。";
                return;
            }
            if (client.name.Length == 0 || client.name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 ||
                client.name.EndsWith(".", StringComparison.Ordinal) ||
                Regex.IsMatch(client.name, @"\A(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)", RegexOptions.IgnoreCase) ||
                client.name == "小红书" || client.name == "抖音" || client.name == "哔哩哔哩")
            {
                feedback.Text = "请输入一个可用的来源名称。";
                return;
            }
            try
            {
                var serializer = new JavaScriptSerializer();
                var clients = File.Exists(file)
                    ? serializer.Deserialize<List<ArchiveClient>>(File.ReadAllText(file)) : new List<ArchiveClient>();
                if (clients == null) throw new IOException("无法读取已有扩展接入配置。");
                if (clients.Any(item => item != null && (item.id == client.id ||
                    String.Equals(item.name, client.name, StringComparison.OrdinalIgnoreCase))))
                {
                    feedback.Text = "此扩展 ID 或来源名称已接入。";
                    return;
                }
                clients.Add(client);
                Directory.CreateDirectory(Path.GetDirectoryName(file));
                var pending = file + ".tmp";
                File.WriteAllText(pending, serializer.Serialize(clients), new UTF8Encoding(false));
                if (File.Exists(file)) File.Replace(pending, file, null);
                else File.Move(pending, file);
                DialogResult = DialogResult.OK;
            }
            catch (Exception error) { feedback.Text = error.Message; }
        }
    }
}
