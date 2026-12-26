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
    // 同目录的 update.json.sig 是发布者用私钥对 update.json 原始字节的 RSA-SHA256 签名（Base64），
    // 由 publish-site.ps1 调用 tools/sign-update.mjs 生成。验签不过就不升级：官网被人改了也装不上假的安装包。
    internal sealed class UpdateInfo
    {
        public string Version, Url, Sha256, Notes;
        public long Size;
    }

    internal static class Updater
    {
        // 发布新版本时只改这里（release.ps1 从这一行读取版本号）。
        internal const string Current = "1.0.7";
        private const string AllowedPrefix = "https://echoshorts.win/guicang/";
        // 升级签名公钥（对应私钥只在发布者电脑上，见 tools/sign-update.mjs）。
        private const string PublicKey = "<RSAKeyValue><Modulus>mwhgiA0jQffIih2AhN5ZsmpRdqXLj8JByUG1rD7KiL5TUJ/998HyG994twc0hUU94c7IDCe3Fj0y4/kQhQms2d4yC274xcxwphznUv8DYZc+eWW/3P+zrr+6smx1N0lv/JBuCB7HNSA3jVsC5IL16w4QK0bHabZwg7exOl72mwN2uuh8jyBnlB6qnzWiqB2glP80PFDdZa5RSgd7Q/CjkskrELrosFdknG3LxPOYQoveDrAKM7TCPMFlNFdcYKVYjMWuYK3M4hNtxEGdpe5121o2mBCXIyI3W0NJSGKvGNHvt+UCe/ezD9tw2ejuZTVkxPegHII4NHb9Dy/wWf3gPdyho+rMueLZWhEkGZqevtSImOmmrQgslJgTgvb2bnl+mlv00Br07fmpbqmITvh795ej8Y0eTsoey8dk5pq8ME87mpFhr0swUyYWuooxflD4qRCmIiQUl9oCAAaWlnHbED3g1MkSD1umJNjpUZwe5noOe1e027frhSsE62znsLon</Modulus><Exponent>AQAB</Exponent></RSAKeyValue>";

        static Updater()
        {
            // .NET Framework 4 默认不启用 TLS 1.2。
            ServicePointManager.SecurityProtocol |= (SecurityProtocolType)3072;
        }

        internal static bool Newer(string candidate)
        {
            Version remote, local;
            return System.Version.TryParse(candidate ?? "", out remote) && System.Version.TryParse(Current, out local) && remote > local;
        }

        // 在后台线程调用。
        internal static UpdateInfo Check(IUpdatePlatform updates)
        {
            using (var client = new WebClient { Encoding = Encoding.UTF8 })
            {
                client.Headers[HttpRequestHeader.UserAgent] = "Guicang/" + Current;
                client.Headers[HttpRequestHeader.CacheControl] = "no-cache";
                // 加时间参数绕过 CDN 缓存，避免发布后很久才看到新版本。
                var stamp = "?t=" + DateTime.UtcNow.Ticks;
                var bytes = client.DownloadData(updates.Manifest + stamp);
                var signature = client.DownloadString(updates.Manifest + ".sig" + stamp);
                if (!Verify(bytes, signature)) throw new InvalidDataException("升级信息签名无效，已忽略这次升级。");
                var json = new UTF8Encoding(false).GetString(bytes).TrimStart('\uFEFF');
                var data = new JavaScriptSerializer().DeserializeObject(json) as Dictionary<string, object>;
                if (data == null) throw new InvalidDataException("升级信息格式不正确。");
                var info = new UpdateInfo {
                    Version = Text(data, "version"), Url = Text(data, "url"), Sha256 = Text(data, "sha256").ToLowerInvariant(),
                    Notes = Text(data, "notes")
                };
                object size;
                if (data.TryGetValue("size", out size) && size != null) Int64.TryParse(size.ToString(), out info.Size);
                if (!Newer(info.Version)) return null;
                if (!info.Url.StartsWith(AllowedPrefix, StringComparison.OrdinalIgnoreCase) || !info.Url.EndsWith(updates.PackageExtension, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("升级包地址不正确。");
                if (info.Sha256.Length != 64) throw new InvalidDataException("升级信息缺少校验值。");
                return info;
            }
        }

        // 下载到临时目录并校验；返回安装包路径。在后台线程调用。
        internal static string Download(IUpdatePlatform updates, UpdateInfo info, Action<int> progress)
        {
            var directory = Path.Combine(Path.GetTempPath(), "guicang-update");
            Directory.CreateDirectory(directory);
            var file = Path.Combine(directory, "guicang-setup-" + info.Version + updates.PackageExtension);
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

        internal static bool Verify(byte[] data, string signature)
        {
            try
            {
                using (var rsa = new RSACryptoServiceProvider())
                {
                    rsa.PersistKeyInCsp = false;
                    rsa.FromXmlString(PublicKey);
                    return rsa.VerifyData(data, CryptoConfig.MapNameToOID("SHA256"), Convert.FromBase64String((signature ?? "").Trim()));
                }
            }
            catch (FormatException) { return false; }
            catch (CryptographicException) { return false; }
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
        internal static DateTime LastCheck(string stateDirectory)
        {
            try
            {
                DateTime value;
                var file = Path.Combine(stateDirectory, "update-check.txt");
                if (File.Exists(file) && DateTime.TryParse(File.ReadAllText(file).Trim(), null,
                    System.Globalization.DateTimeStyles.RoundtripKind, out value)) return value;
            }
            catch (Exception) { /* 视为从未检查 */ }
            return DateTime.MinValue;
        }

        internal static void MarkChecked(string stateDirectory)
        {
            try
            {
                Directory.CreateDirectory(stateDirectory);
                File.WriteAllText(Path.Combine(stateDirectory, "update-check.txt"), DateTime.UtcNow.ToString("o"));
            }
            catch (Exception) { /* 下次再记 */ }
        }
    }
}
