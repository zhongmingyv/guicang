using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Web.Script.Serialization;

[assembly: AssemblyTitle("归仓")]
[assembly: AssemblyProduct("归仓")]
[assembly: AssemblyVersion(EdgeObsidian.Updater.Current + ".0")]
[assembly: AssemblyFileVersion(EdgeObsidian.Updater.Current + ".0")]

namespace EdgeObsidian
{
    // 自动升级：读取固定地址的 update.json，发现更高版本时下载安装包、校验 SHA-256 后静默安装。
    // update.json 格式：{ "version": "1.2.0", "url": "https://echoshorts.win/guicang/guicang-setup-1.2.0.exe",
    //                    "sha256": "…", "size": 12345678, "notes": "更新内容" }
    internal sealed class UpdateInfo
    {
        public string Version, Url, Sha256, Notes;
        public long Size;
    }

    internal static class Updater
    {
        // 发布新版本时只改这里（release.ps1 从这一行读取版本号）。
        internal const string Current = "1.0.6";
        internal const string Manifest = "https://echoshorts.win/guicang/update.json";
        private const string AllowedPrefix = "https://echoshorts.win/guicang/";

        static Updater()
        {
            // .NET Framework 4 默认不启用 TLS 1.2。
            ServicePointManager.SecurityProtocol |= (SecurityProtocolType)3072;
        }

        // 由安装程序安装的副本旁边有卸载程序；开发目录里运行时不自动升级。
        internal static bool Installed(string root)
        {
            return File.Exists(Path.Combine(root, "unins000.exe"));
        }

        internal static bool Newer(string candidate)
        {
            Version remote, local;
            return System.Version.TryParse(candidate ?? "", out remote) && System.Version.TryParse(Current, out local) && remote > local;
        }

        // 在后台线程调用。
        internal static UpdateInfo Check()
        {
            using (var client = new WebClient { Encoding = Encoding.UTF8 })
            {
                client.Headers[HttpRequestHeader.UserAgent] = "Guicang/" + Current;
                client.Headers[HttpRequestHeader.CacheControl] = "no-cache";
                // 加时间参数绕过 CDN 缓存，避免发布后很久才看到新版本。
                var json = client.DownloadString(Manifest + "?t=" + DateTime.UtcNow.Ticks);
                var data = new JavaScriptSerializer().DeserializeObject(json) as Dictionary<string, object>;
                if (data == null) throw new InvalidDataException("升级信息格式不正确。");
                var info = new UpdateInfo {
                    Version = Text(data, "version"), Url = Text(data, "url"), Sha256 = Text(data, "sha256").ToLowerInvariant(),
                    Notes = Text(data, "notes")
                };
                object size;
                if (data.TryGetValue("size", out size) && size != null) Int64.TryParse(size.ToString(), out info.Size);
                if (!Newer(info.Version)) return null;
                if (!info.Url.StartsWith(AllowedPrefix, StringComparison.OrdinalIgnoreCase) || !info.Url.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("升级包地址不正确。");
                if (info.Sha256.Length != 64) throw new InvalidDataException("升级信息缺少校验值。");
                return info;
            }
        }

        // 下载到临时目录并校验；返回安装包路径。在后台线程调用。
        internal static string Download(UpdateInfo info, Action<int> progress)
        {
            var directory = Path.Combine(Path.GetTempPath(), "guicang-update");
            Directory.CreateDirectory(directory);
            var file = Path.Combine(directory, "guicang-setup-" + info.Version + ".exe");
            if (File.Exists(file) && Hash(file) == info.Sha256) return file;
            var partial = file + ".part";
            var request = (HttpWebRequest)WebRequest.Create(info.Url);
            request.UserAgent = "Guicang/" + Current;
            request.Timeout = 30000;
            request.ReadWriteTimeout = 60000;
            using (var response = request.GetResponse())
            using (var input = response.GetResponseStream())
            using (var output = File.Create(partial))
            {
                long total = info.Size > 0 ? info.Size : response.ContentLength, done = 0;
                var buffer = new byte[81920];
                int read, last = -1;
                while ((read = input.Read(buffer, 0, buffer.Length)) > 0)
                {
                    output.Write(buffer, 0, read);
                    done += read;
                    if (total > 0)
                    {
                        int percent = (int)Math.Min(100, done * 100 / total);
                        if (percent != last) { last = percent; progress(percent); }
                    }
                }
            }
            if (Hash(partial) != info.Sha256)
            {
                File.Delete(partial);
                throw new InvalidDataException("安装包校验失败，可能下载不完整，请稍后重试。");
            }
            if (File.Exists(file)) File.Delete(file);
            File.Move(partial, file);
            return file;
        }

        private static string Hash(string file)
        {
            using (var sha = SHA256.Create())
            using (var stream = File.OpenRead(file))
                return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
        }

        private static string Text(Dictionary<string, object> data, string key)
        {
            object value;
            return data.TryGetValue(key, out value) && value != null ? value.ToString().Trim() : "";
        }

        // 记录上次检查时间，保存在 state/update-check.txt（与 settings.json 分开，归档服务不会改写它）。
        internal static DateTime LastCheck(string root)
        {
            try
            {
                DateTime value;
                var file = Path.Combine(root, "state", "update-check.txt");
                if (File.Exists(file) && DateTime.TryParse(File.ReadAllText(file).Trim(), null,
                    System.Globalization.DateTimeStyles.RoundtripKind, out value)) return value;
            }
            catch (Exception) { /* 视为从未检查 */ }
            return DateTime.MinValue;
        }

        internal static void MarkChecked(string root)
        {
            try
            {
                Directory.CreateDirectory(Path.Combine(root, "state"));
                File.WriteAllText(Path.Combine(root, "state", "update-check.txt"), DateTime.UtcNow.ToString("o"));
            }
            catch (Exception) { /* 下次再记 */ }
        }
    }
}
