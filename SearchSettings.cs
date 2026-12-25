using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Windows.Forms;

namespace EdgeObsidian
{
    internal sealed class ClawBotSearchOptions
    {
        public string[] ProtectedFolders { get; set; }
    }

    internal sealed partial class MainWindow
    {
        private void ShowSearchSettings()
        {
            if (!Directory.Exists(settings.Vault))
            {
                SetBotStatus("请先选择笔记库，再设置搜索访问。", ErrorColor);
                return;
            }
            var vaultPath = Path.GetFullPath(settings.Vault);
            var key = vaultPath.TrimEnd(Path.DirectorySeparatorChar);
            var previous = settings.ClawBotSearch;
            var scopes = previous == null
                ? new Dictionary<string, ClawBotSearchOptions>(StringComparer.OrdinalIgnoreCase)
                : new Dictionary<string, ClawBotSearchOptions>(previous, StringComparer.OrdinalIgnoreCase);
            ClawBotSearchOptions current;
            scopes.TryGetValue(key, out current);
            using (var dialog = new SearchSettingsDialog(vaultPath, current))
            {
                while (dialog.ShowDialog(this) == DialogResult.OK)
                {
                    var options = dialog.Options;
                    scopes[key] = options;
                    settings.ClawBotSearch = scopes;
                    try
                    {
                        PersistSettings();
                        SetBotStatus("机器人搜索访问已保存。已保护 " + options.ProtectedFolders.Length + " 个文件夹及其子文件夹。", Success);
                        return;
                    }
                    catch (Exception error)
                    {
                        settings.ClawBotSearch = previous;
                        MessageBox.Show(this, error.Message, "未能保存保护列表", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    }
                }
            }
        }

        // 这里只列出文件夹名称。右侧保留暂时不存在的路径，避免文件夹恢复后意外解除保护。
        internal sealed class SearchSettingsDialog : Form
        {
            private readonly string vaultPath;
            private readonly TreeView folders;
            private readonly ListBox protectedFolders;
            private readonly Button add, remove;
            private readonly Label count;

            internal ClawBotSearchOptions Options
            {
                get
                {
                    return new ClawBotSearchOptions { ProtectedFolders = protectedFolders.Items.Cast<string>().ToArray() };
                }
            }

            internal SearchSettingsDialog(string vaultPath, ClawBotSearchOptions current)
            {
                this.vaultPath = vaultPath;
                Text = "机器人搜索访问";
                StartPosition = FormStartPosition.CenterParent;
                AutoScaleMode = AutoScaleMode.Dpi;
                Font = new Font("Microsoft YaHei UI", 9F);
                BackColor = Color.White;
                ForeColor = Ink;
                ClientSize = new Size(680, 500);
                MinimumSize = new Size(610, 440);
                MinimizeBox = false;
                ShowInTaskbar = false;

                var layout = Grid(2, 7);
                layout.Padding = new Padding(20, 14, 20, 16);
                layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
                layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
                foreach (int height in new[] { 28, 30, 32, 0, 44, 12, 38 })
                    layout.RowStyles.Add(height == 0 ? new RowStyle(SizeType.Percent, 100) : new RowStyle(SizeType.Absolute, height));
                Controls.Add(layout);
                var path = MainWindow.Label("当前笔记库    " + vaultPath, 9F, FontStyle.Regular, Muted);
                path.UseMnemonic = false;
                layout.Controls.Add(path, 0, 0);
                layout.SetColumnSpan(path, 2);

                var description = MainWindow.Label("所有机器人共用这份保护列表。搜索会跳过受保护的文件夹及其所有子文件夹。", 9F, FontStyle.Regular, Muted);
                layout.Controls.Add(description, 0, 1);
                layout.SetColumnSpan(description, 2);
                layout.Controls.Add(MainWindow.Label("笔记库文件夹", 10F, FontStyle.Bold, Ink), 0, 2);
                count = MainWindow.Label("", 10F, FontStyle.Bold, Ink);
                count.Margin = new Padding(8, 0, 0, 0);
                layout.Controls.Add(count, 1, 2);

                folders = new TreeView { Dock = DockStyle.Fill, Margin = new Padding(0, 0, 8, 0), BorderStyle = BorderStyle.FixedSingle,
                    HideSelection = false, ShowLines = false, ItemHeight = 25, AccessibleName = "笔记库文件夹" };
                protectedFolders = new ListBox { Dock = DockStyle.Fill, Margin = new Padding(8, 0, 0, 0), BorderStyle = BorderStyle.FixedSingle,
                    HorizontalScrollbar = true, IntegralHeight = false, Sorted = true, AccessibleName = "受保护的文件夹" };
                layout.Controls.Add(folders, 0, 3);
                layout.Controls.Add(protectedFolders, 1, 3);
                add = MainWindow.Button("加入保护列表 →", false);
                remove = MainWindow.Button("移除所选保护", false);
                add.Margin = new Padding(0, 8, 8, 2);
                remove.Margin = new Padding(8, 8, 0, 2);
                layout.Controls.Add(add, 0, 4);
                layout.Controls.Add(remove, 1, 4);

                var footer = Grid(3, 1);
                footer.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
                footer.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 90));
                footer.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 100));
                footer.Controls.Add(MainWindow.Label("文件夹改名或移动后，请更新保护路径。", 9F, FontStyle.Regular, Muted), 0, 0);
                var cancel = MainWindow.Button("取消", false);
                var save = MainWindow.Button("保存", true);
                cancel.DialogResult = DialogResult.Cancel;
                save.DialogResult = DialogResult.OK;
                footer.Controls.Add(cancel, 1, 0);
                footer.Controls.Add(save, 2, 0);
                layout.Controls.Add(footer, 0, 6);
                layout.SetColumnSpan(footer, 2);
                CancelButton = cancel;
                // TreeView 首次获得焦点会自动选中第一项。打开时保留空选区。
                ActiveControl = save;

                if (current != null && current.ProtectedFolders != null)
                    protectedFolders.Items.AddRange(current.ProtectedFolders);
                folders.BeforeExpand += delegate(object sender, TreeViewCancelEventArgs e)
                {
                    if (e.Node.Nodes.Count == 1 && e.Node.Nodes[0].Tag == null)
                        LoadFolders(e.Node.Nodes, (string)e.Node.Tag);
                };
                folders.AfterSelect += delegate
                {
                    if (folders.SelectedNode != null) protectedFolders.ClearSelected();
                    UpdateSelection();
                };
                protectedFolders.SelectedIndexChanged += delegate
                {
                    if (protectedFolders.SelectedIndex >= 0) folders.SelectedNode = null;
                    UpdateSelection();
                };
                add.Click += delegate
                {
                    protectedFolders.Items.Add((string)folders.SelectedNode.Tag);
                    ClearSelection();
                };
                remove.Click += delegate
                {
                    protectedFolders.Items.RemoveAt(protectedFolders.SelectedIndex);
                    ClearSelection();
                };
                LoadFolders(folders.Nodes, "");
                ClearSelection();
            }

            private void LoadFolders(TreeNodeCollection nodes, string parent)
            {
                nodes.Clear();
                try
                {
                    var directory = new DirectoryInfo(Path.Combine(vaultPath, parent));
                    foreach (var sub in directory.GetDirectories().OrderBy(item => item.Name))
                    {
                        if (sub.Name.StartsWith(".") || (sub.Attributes & FileAttributes.ReparsePoint) != 0) continue;
                        if (sub.Name == "附件" && parent.Length > 0 && parent.IndexOf(Path.DirectorySeparatorChar) < 0) continue;
                        var relative = Path.Combine(parent, sub.Name);
                        var node = new TreeNode(sub.Name) { Tag = relative };
                        node.Nodes.Add(""); // 展开时才读取下一级，避免打开窗口时扫描整个笔记库。
                        nodes.Add(node);
                    }
                    if (nodes.Count == 0 && parent.Length == 0) nodes.Add("当前笔记库没有可选文件夹");
                }
                catch (Exception)
                {
                    nodes.Add("无法读取文件夹，请检查访问权限。");
                }
            }

            private void ClearSelection()
            {
                folders.SelectedNode = null;
                protectedFolders.ClearSelected();
                UpdateSelection();
            }

            private static void SetActionEnabled(Button button, bool enabled)
            {
                button.Enabled = enabled;
                button.BackColor = enabled ? Accent : Color.FromArgb(236, 238, 243);
                button.ForeColor = enabled ? Color.White : Muted;
                button.Cursor = enabled ? Cursors.Hand : Cursors.Default;
            }

            private void UpdateSelection()
            {
                count.Text = "受保护的文件夹（" + protectedFolders.Items.Count + "）";
                SetActionEnabled(remove, protectedFolders.SelectedIndex >= 0);
                var selected = folders.SelectedNode == null ? null : folders.SelectedNode.Tag as string;
                bool covered = selected != null && protectedFolders.Items.Cast<string>().Any(folder =>
                    (selected + Path.DirectorySeparatorChar).StartsWith(folder + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase));
                SetActionEnabled(add, selected != null && !covered);
                add.Text = covered ? "已受保护" : "加入保护列表 →";
            }
        }
    }
}
