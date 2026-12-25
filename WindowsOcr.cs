// 只做本机文字识别，不接收文件名，也不加载或修改笔记。协议见 ocr-engine.mjs。
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Windows.Foundation;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;
using Windows.Storage.Streams;

internal static class WindowsOcr
{
    // 系统 WinMetadata 可以直接用 Framework 的 csc 编译，无需另外安装 Windows SDK。
    private static T Finish<T>(IAsyncOperation<T> operation)
    {
        var ready = new TaskCompletionSource<bool>();
        operation.Completed = delegate { ready.TrySetResult(true); };
        if (!ready.Task.Wait(45000)) { operation.Cancel(); throw new TimeoutException(); }
        return operation.GetResults();
    }

    private static OcrEngine CreateEngine()
    {
        var languages = OcrEngine.AvailableRecognizerLanguages;
        foreach (var language in languages.OrderBy(l => l.LanguageTag.StartsWith("zh-Hans") ? 0 :
            l.LanguageTag.StartsWith("zh") ? 1 : l.LanguageTag.StartsWith("en") ? 2 : 3))
        {
            var engine = OcrEngine.TryCreateFromLanguage(language);
            if (engine != null) return engine;
        }
        return null;
    }

    private static string Recognize(OcrEngine engine, byte[] bytes)
    {
        using (var stream = new InMemoryRandomAccessStream())
        {
            using (var writer = new DataWriter(stream))
            {
                writer.WriteBytes(bytes);
                Finish(writer.StoreAsync());
                writer.DetachStream();
            }
            stream.Seek(0);
            var decoder = Finish(BitmapDecoder.CreateAsync(stream));
            uint width = decoder.OrientedPixelWidth, height = decoder.OrientedPixelHeight;
            if (Math.Min(width, height) < 16 || Math.Max(width, height) < 64) return "";
            if ((long)width * height > 150000000L) throw new InvalidDataException();
            // 长图保持原有字高分段。相邻两片交叠，按文字行中心归属保留一次。
            uint limit = Math.Min(4096u, OcrEngine.MaxImageDimension);
            uint scaledWidth = Math.Min(width, limit);
            uint scaledHeight = (uint)Math.Max(1L, (long)height * scaledWidth / width);
            uint step = limit - 192;
            var lines = new List<string>();
            for (uint start = 0; start < scaledHeight; start += step)
            {
                uint top = start > 0 ? start - 96 : 0;
                uint bottom = Math.Min(start + step + 96, scaledHeight);
                var transform = new BitmapTransform {
                    ScaledWidth = scaledWidth, ScaledHeight = scaledHeight,
                    Bounds = new BitmapBounds { X = 0, Y = top, Width = scaledWidth, Height = bottom - top }
                };
                using (var bitmap = Finish(decoder.GetSoftwareBitmapAsync(BitmapPixelFormat.Bgra8, BitmapAlphaMode.Premultiplied,
                    transform, ExifOrientationMode.RespectExifOrientation, ColorManagementMode.DoNotColorManage)))
                {
                    var result = Finish(engine.RecognizeAsync(bitmap));
                    foreach (var line in result.Lines)
                    {
                        if (line.Words.Count == 0) continue;
                        var box = line.Words[0].BoundingRect;
                        double center = top + box.Y + box.Height / 2;
                        if (center >= start && center < start + step) lines.Add(line.Text);
                    }
                }
            }
            return String.Join("\n", lines);
        }
    }

    [MTAThread]
    public static void Main()
    {
        var json = new JavaScriptSerializer { MaxJsonLength = 4194304 };
        var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
        using (var input = new BinaryReader(Console.OpenStandardInput()))
        {
            OcrEngine engine = null;
            try { engine = CreateEngine(); } catch (Exception) { /* 未安装识别组件 */ }
            while (true)
            {
                int size;
                try { size = input.ReadInt32(); } catch (EndOfStreamException) { return; }
                if (size < 0 || size > 32 * 1024 * 1024) return;
                var bytes = input.ReadBytes(size);
                if (bytes.Length != size) return;
                if (engine == null) { output.WriteLine("{\"error\":\"unavailable\"}"); return; }
                try
                {
                    var text = size == 0 ? "" : Recognize(engine, bytes);
                    output.WriteLine(json.Serialize(new { text, language = engine.RecognizerLanguage.LanguageTag }));
                }
                catch (Exception) { output.WriteLine("{\"error\":\"image\"}"); }
            }
        }
    }
}
