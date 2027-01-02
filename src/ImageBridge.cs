using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

namespace PicoRoom
{
    internal class PhotoEntry
    {
        public string Id;
        public string Path;
        public string Name;
        public ExifMeta Meta;
        public byte[] CachedThumb;
        public string CachedThumbMime;
        public byte[] CachedPreview;
        public string CachedPreviewMime;
    }

    internal class ImageBridge
    {
        private readonly object _lock = new object();
        private readonly Dictionary<string, PhotoEntry> _photos = new Dictionary<string, PhotoEntry>();
        private readonly Dictionary<string, byte[]> _auxImages = new Dictionary<string, byte[]>();
        private readonly Dictionary<string, string> _auxMimes = new Dictionary<string, string>();
        private int _nextId = 1;
        private readonly JavaScriptSerializer _json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
        private readonly Form _owner;
        private readonly AppSettings _settings;
        private readonly Func<Task<object>> _checkUpdateCallback;
        private readonly Action _readyForScreenshotCallback;
        private readonly string[] _initialPaths;
        private readonly bool _runSelfTest;
        private readonly string _selfTestOut;
        private readonly string _showcaseScene;

        public ImageBridge(Form owner, AppSettings settings, string[] initialPaths,
            Func<Task<object>> checkUpdateCallback,
            Action readyForScreenshotCallback,
            bool runSelfTest, string selfTestOut, string showcaseScene = null)
        {
            _owner = owner;
            _settings = settings;
            _initialPaths = initialPaths ?? new string[0];
            _checkUpdateCallback = checkUpdateCallback;
            _readyForScreenshotCallback = readyForScreenshotCallback;
            _runSelfTest = runSelfTest;
            _selfTestOut = selfTestOut;
            _showcaseScene = showcaseScene ?? "";
        }

        public List<object> RegisterPaths(IEnumerable<string> paths)
        {
            var expanded = new List<string>();
            foreach (var raw in paths)
            {
                if (string.IsNullOrWhiteSpace(raw)) continue;
                try
                {
                    if (Directory.Exists(raw))
                    {
                        foreach (var f in Directory.EnumerateFiles(raw, "*.*", SearchOption.TopDirectoryOnly))
                        {
                            if (RawDecoder.IsSupported(f)) expanded.Add(f);
                        }
                    }
                    else if (File.Exists(raw) && RawDecoder.IsSupported(raw))
                    {
                        expanded.Add(raw);
                    }
                }
                catch { }
            }

            expanded.Sort(StringComparer.OrdinalIgnoreCase);

            var added = new List<object>();
            lock (_lock)
            {
                foreach (var p in expanded)
                {
                    var existing = _photos.Values.FirstOrDefault(x => string.Equals(x.Path, p, StringComparison.OrdinalIgnoreCase));
                    if (existing != null)
                    {
                        added.Add(ToDto(existing));
                        continue;
                    }
                    string id = "p" + (_nextId++);
                    var entry = new PhotoEntry
                    {
                        Id = id,
                        Path = p,
                        Name = Path.GetFileName(p),
                        Meta = RawDecoder.ReadExifMeta(p)
                    };
                    _photos[id] = entry;
                    added.Add(ToDto(entry));
                }
            }
            return added;
        }

        private object ToDto(PhotoEntry e)
        {
            return new
            {
                id = e.Id,
                name = e.Name,
                dir = Path.GetDirectoryName(e.Path) ?? "",
                ext = (Path.GetExtension(e.Name) ?? "").TrimStart('.').ToUpperInvariant(),
                isRaw = e.Meta != null && e.Meta.isRaw,
                width = e.Meta != null ? e.Meta.width : 0,
                height = e.Meta != null ? e.Meta.height : 0,
                fileSize = e.Meta != null ? e.Meta.fileSize : 0,
                exif = e.Meta,
                thumbUrl = "https://photo.picoroom.local/thumb?id=" + e.Id,
                previewUrl = "https://photo.picoroom.local/preview?id=" + e.Id,
                fullUrl = "https://photo.picoroom.local/full?id=" + e.Id
            };
        }

        public void HandlePhotoRequest(CoreWebView2Environment env, CoreWebView2WebResourceRequestedEventArgs e)
        {
            try
            {
                var uri = new Uri(e.Request.Uri);
                var query = ParseQuery(uri.Query);
                string id = query.ContainsKey("id") ? query["id"] : "";
                string route = uri.AbsolutePath.ToLowerInvariant();

                if (route == "/ref" || route == "/wm")
                {
                    byte[] aux;
                    string mime = "image/png";
                    lock (_lock)
                    {
                        if (!_auxImages.TryGetValue(id, out aux))
                        {
                            e.Response = env.CreateWebResourceResponse(null, 404, "Not Found", "Access-Control-Allow-Origin: *");
                            return;
                        }
                        if (_auxMimes.ContainsKey(id)) mime = _auxMimes[id];
                    }
                    e.Response = env.CreateWebResourceResponse(new MemoryStream(aux), 200, "OK",
                        "Content-Type: " + mime + "\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: no-cache");
                    return;
                }

                PhotoEntry entry;
                lock (_lock)
                {
                    if (!_photos.TryGetValue(id, out entry))
                    {
                        e.Response = env.CreateWebResourceResponse(null, 404, "Not Found", "Access-Control-Allow-Origin: *");
                        return;
                    }
                }

                byte[] bytes;
                string contentType;
                if (route == "/thumb")
                {
                    if (entry.CachedThumb == null)
                    {
                        using (var bmp = RawDecoder.LoadBitmapUpright(entry.Path, true))
                        using (var resized = RawDecoder.ResizeMaxEdge(bmp, 260))
                        {
                            if (RawDecoder.HasMeaningfulAlpha(resized))
                            {
                                entry.CachedThumb = RawDecoder.EncodePng(resized);
                                entry.CachedThumbMime = "image/png";
                            }
                            else
                            {
                                entry.CachedThumb = RawDecoder.EncodeJpeg(resized, 82);
                                entry.CachedThumbMime = "image/jpeg";
                            }
                        }
                    }
                    bytes = entry.CachedThumb;
                    contentType = entry.CachedThumbMime;
                }
                else if (route == "/preview")
                {
                    if (entry.CachedPreview == null)
                    {
                        using (var bmp = RawDecoder.LoadBitmapUpright(entry.Path, false))
                        {
                            if (entry.Meta != null)
                            {
                                entry.Meta.width = bmp.Width;
                                entry.Meta.height = bmp.Height;
                            }
                            using (var resized = RawDecoder.ResizeMaxEdge(bmp, 2048))
                            {
                                if (RawDecoder.HasMeaningfulAlpha(resized))
                                {
                                    entry.CachedPreview = RawDecoder.EncodePng(resized);
                                    entry.CachedPreviewMime = "image/png";
                                }
                                else
                                {
                                    entry.CachedPreview = RawDecoder.EncodeJpeg(resized, 92);
                                    entry.CachedPreviewMime = "image/jpeg";
                                }
                            }
                        }
                    }
                    bytes = entry.CachedPreview;
                    contentType = entry.CachedPreviewMime;
                }
                else if (route == "/full")
                {
                    using (var bmp = RawDecoder.LoadBitmapUpright(entry.Path, false))
                    {
                        if (entry.Meta != null)
                        {
                            entry.Meta.width = bmp.Width;
                            entry.Meta.height = bmp.Height;
                        }
                        if (RawDecoder.HasMeaningfulAlpha(bmp))
                        {
                            bytes = RawDecoder.EncodePng(bmp);
                            contentType = "image/png";
                        }
                        else
                        {
                            bytes = RawDecoder.EncodeJpeg(bmp, 96);
                            contentType = "image/jpeg";
                        }
                    }
                }
                else
                {
                    e.Response = env.CreateWebResourceResponse(null, 404, "Not Found", "Access-Control-Allow-Origin: *");
                    return;
                }

                e.Response = env.CreateWebResourceResponse(new MemoryStream(bytes), 200, "OK",
                    "Content-Type: " + contentType + "\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: private, max-age=3600");
            }
            catch (Exception ex)
            {
                PortablePaths.LogError("HandlePhotoRequest " + e.Request.Uri, ex);
                e.Response = env.CreateWebResourceResponse(null, 500, "Internal Server Error", "Access-Control-Allow-Origin: *");
            }
        }

        public async Task<string> HandleRpcAsync(string rawJson)
        {
            string reqId = "";
            try
            {
                var req = _json.Deserialize<Dictionary<string, object>>(rawJson);
                reqId = GetStr(req, "reqId");
                string action = GetStr(req, "action");
                Dictionary<string, object> p = null;
                object pv;
                if (req.TryGetValue("payload", out pv) && pv is Dictionary<string, object>)
                    p = (Dictionary<string, object>)pv;
                else
                    p = new Dictionary<string, object>();

                object data = await DispatchAsync(action, p);
                return _json.Serialize(new { reqId, ok = true, data });
            }
            catch (Exception ex)
            {
                PortablePaths.LogError("HandleRpcAsync", ex);
                return _json.Serialize(new { reqId, ok = false, error = ex.Message });
            }
        }

        private async Task<object> DispatchAsync(string action, Dictionary<string, object> p)
        {
            switch (action)
            {
                case "getAppInfo":
                {
                    if (!string.IsNullOrEmpty(_settings.LastExportFolder) && !Directory.Exists(_settings.LastExportFolder))
                    {
                        _settings.LastExportFolder = "";
                    }
                    var initialDtos = _initialPaths.Length > 0 ? RegisterPaths(_initialPaths) : new List<object>();
                    return new
                    {
                        name = AppInfo.Name,
                        version = AppInfo.Version,
                        author = AppInfo.Author,
                        blogUrl = AppInfo.BlogUrl,
                        blogDisplay = AppInfo.BlogDisplay,
                        postUrl = AppInfo.PostUrl,
                        gitHubUrl = AppInfo.GitHubUrl,
                        isPortable = PortablePaths.IsPortable,
                        presetsDir = PortablePaths.PresetsDir,
                        settings = _settings,
                        initialPhotos = initialDtos,
                        runSelfTest = _runSelfTest,
                        showcaseScene = _showcaseScene,
                        hasModel = File.Exists(Path.Combine(PortablePaths.ModelsDir, "u2netp.onnx"))
                    };
                }

                case "openFiles":
                {
                    var selected = PickImageFiles(true);
                    if (selected == null || selected.Length == 0) return new List<object>();
                    _settings.LastOpenFolder = Path.GetDirectoryName(selected[0]);
                    _settings.Save();
                    return RegisterPaths(selected);
                }

                case "openFolder":
                {
                    string folder = PickFolder("사진 폴더 선택", _settings.LastOpenFolder);
                    if (string.IsNullOrEmpty(folder)) return new List<object>();
                    _settings.LastOpenFolder = folder;
                    _settings.Save();
                    return RegisterPaths(new[] { folder });
                }

                case "addPaths":
                {
                    var list = new List<string>();
                    object arr;
                    if (p.TryGetValue("paths", out arr) && arr is System.Collections.IEnumerable en)
                    {
                        foreach (var item in en)
                        {
                            if (item != null) list.Add(Convert.ToString(item));
                        }
                    }
                    return RegisterPaths(list);
                }

                case "removePhoto":
                {
                    string id = GetStr(p, "id");
                    lock (_lock) { _photos.Remove(id); }
                    return true;
                }

                case "openRefImage":
                {
                    var files = PickImageFiles(false, "마이필터 레퍼런스 사진 선택");
                    if (files == null || files.Length == 0) return null;
                    string id = "r" + (_nextId++);
                    byte[] bytes;
                    string mime = "image/jpeg";
                    using (var bmp = RawDecoder.LoadBitmapUpright(files[0], false))
                    using (var small = RawDecoder.ResizeMaxEdge(bmp, 512))
                    {
                        bytes = RawDecoder.EncodeJpeg(small, 88);
                    }
                    lock (_lock) { _auxImages[id] = bytes; _auxMimes[id] = mime; }
                    return new
                    {
                        id,
                        name = Path.GetFileNameWithoutExtension(files[0]),
                        url = "https://photo.picoroom.local/ref?id=" + id
                    };
                }

                case "openWatermarkImage":
                {
                    using (var dlg = new OpenFileDialog
                    {
                        Title = "워터마크 PNG 로고 선택",
                        Filter = "이미지 파일|*.png;*.jpg;*.jpeg;*.webp|PNG 파일|*.png|모든 파일|*.*"
                    })
                    {
                        if (dlg.ShowDialog(_owner) != DialogResult.OK) return null;
                        string id = "w" + (_nextId++);
                        byte[] bytes;
                        using (var bmp = RawDecoder.LoadBitmapUpright(dlg.FileName, false))
                        using (var small = RawDecoder.ResizeMaxEdge(bmp, 1024))
                        {
                            bytes = RawDecoder.EncodePng(small);
                        }
                        lock (_lock) { _auxImages[id] = bytes; _auxMimes[id] = "image/png"; }
                        return new
                        {
                            id,
                            name = Path.GetFileName(dlg.FileName),
                            url = "https://photo.picoroom.local/wm?id=" + id,
                            dataUrl = "data:image/png;base64," + Convert.ToBase64String(bytes)
                        };
                    }
                }

                case "openCubeLut":
                {
                    using (var dlg = new OpenFileDialog
                    {
                        Title = ".cube 3D LUT 파일 선택",
                        Filter = "CUBE LUT (*.cube)|*.cube|모든 파일|*.*"
                    })
                    {
                        if (dlg.ShowDialog(_owner) != DialogResult.OK) return null;
                        string text = File.ReadAllText(dlg.FileName, Encoding.UTF8);
                        return new
                        {
                            name = Path.GetFileNameWithoutExtension(dlg.FileName),
                            content = text
                        };
                    }
                }

                case "chooseExportFolder":
                {
                    string f = PickFolder("내보내기 저장 폴더 선택", _settings.LastExportFolder);
                    if (!string.IsNullOrEmpty(f))
                    {
                        _settings.LastExportFolder = f;
                        _settings.Save();
                    }
                    return f;
                }

                case "clearExportFolder":
                {
                    _settings.LastExportFolder = "";
                    _settings.Save();
                    return true;
                }

                case "saveExportedImage":
                {
                    string folder = GetStr(p, "folder");
                    string fileName = GetStr(p, "fileName");
                    string format = (GetStr(p, "format") ?? "jpg").ToLowerInvariant();
                    int quality = GetInt(p, "quality", 90);
                    int maxKb = GetInt(p, "maxKb", 0);
                    bool stripExif = GetBool(p, "stripExif", true);
                    string dataUrl = GetStr(p, "dataUrl");
                    string photoId = GetStr(p, "photoId");
                    bool deleteOriginal = GetBool(p, "deleteOriginal", false);

                    PhotoEntry origEntry = null;
                    if (!string.IsNullOrEmpty(photoId))
                    {
                        lock (_lock) { _photos.TryGetValue(photoId, out origEntry); }
                    }

                    if (string.IsNullOrEmpty(folder))
                    {
                        if (!string.IsNullOrEmpty(_settings.LastExportFolder) && Directory.Exists(_settings.LastExportFolder))
                            folder = _settings.LastExportFolder;
                        else if (origEntry != null && !string.IsNullOrEmpty(origEntry.Path))
                            folder = Path.GetDirectoryName(origEntry.Path);
                        else
                            folder = Environment.GetFolderPath(Environment.SpecialFolder.MyPictures);
                    }
                    PortablePaths.EnsureDir(folder);
                    fileName = SanitizeFileName(fileName);
                    string outPath = Path.Combine(folder, fileName);

                    byte[] rawBytes = DecodeDataUrl(dataUrl);
                    byte[] finalBytes = EncodeForExport(rawBytes, format, quality, maxKb, stripExif);
                    File.WriteAllBytes(outPath, finalBytes);

                    bool deletedOriginal = false;
                    bool overwroteOriginal = false;
                    if (deleteOriginal && origEntry != null && !string.IsNullOrEmpty(origEntry.Path) &&
                        File.Exists(outPath) && new FileInfo(outPath).Length > 0 && File.Exists(origEntry.Path))
                    {
                        string fullOut = Path.GetFullPath(outPath);
                        string fullOrig = Path.GetFullPath(origEntry.Path);
                        if (string.Equals(fullOut, fullOrig, StringComparison.OrdinalIgnoreCase))
                        {
                            overwroteOriginal = true;
                        }
                        else
                        {
                            if (MoveFileToRecycleBin(origEntry.Path))
                            {
                                deletedOriginal = true;
                                lock (_lock) { _photos.Remove(photoId); }
                            }
                        }
                    }

                    return new { path = outPath, sizeBytes = finalBytes.Length, deletedOriginal, overwroteOriginal };
                }

                case "copyImageToClipboard":
                {
                    string dataUrl = GetStr(p, "dataUrl");
                    byte[] pngBytes = DecodeDataUrl(dataUrl);
                    using (var ms = new MemoryStream(pngBytes))
                    using (var bmp = new Bitmap(ms))
                    {
                        var copy = new Bitmap(bmp);
                        var dob = new DataObject();
                        dob.SetData(DataFormats.Bitmap, true, copy);
                        var pngStream = new MemoryStream(pngBytes);
                        dob.SetData("PNG", false, pngStream);
                        Clipboard.SetDataObject(dob, true);
                    }
                    return true;
                }

                case "listPresets":
                {
                    string cat = SafeCategory(GetStr(p, "category"));
                    string dir = Path.Combine(PortablePaths.PresetsDir, cat);
                    PortablePaths.EnsureDir(dir);
                    var items = new List<object>();
                    foreach (var f in Directory.GetFiles(dir, "*.json").OrderByDescending(File.GetLastWriteTimeUtc))
                    {
                        try
                        {
                            string content = File.ReadAllText(f, Encoding.UTF8);
                            var obj = _json.Deserialize<Dictionary<string, object>>(content);
                            if (obj != null) items.Add(obj);
                        }
                        catch { }
                    }
                    return items;
                }

                case "savePreset":
                {
                    string cat = SafeCategory(GetStr(p, "category"));
                    string id = SanitizeFileName(GetStr(p, "id"));
                    if (string.IsNullOrEmpty(id)) id = Guid.NewGuid().ToString("N");
                    object presetObj = p.ContainsKey("preset") ? p["preset"] : null;
                    string dir = Path.Combine(PortablePaths.PresetsDir, cat);
                    PortablePaths.EnsureDir(dir);
                    string path = Path.Combine(dir, id + ".json");
                    File.WriteAllText(path, _json.Serialize(presetObj), Encoding.UTF8);
                    return true;
                }

                case "deletePreset":
                {
                    string cat = SafeCategory(GetStr(p, "category"));
                    string id = SanitizeFileName(GetStr(p, "id"));
                    string path = Path.Combine(PortablePaths.PresetsDir, cat, id + ".json");
                    if (File.Exists(path)) File.Delete(path);
                    return true;
                }

                case "saveSettings":
                {
                    if (p.ContainsKey("watermarkText")) _settings.WatermarkText = GetStr(p, "watermarkText");
                    if (p.ContainsKey("exportFormat")) _settings.ExportFormat = GetStr(p, "exportFormat");
                    if (p.ContainsKey("exportQuality")) _settings.ExportQuality = GetInt(p, "exportQuality", 90);
                    if (p.ContainsKey("exportResizeMode")) _settings.ExportResizeMode = GetStr(p, "exportResizeMode");
                    if (p.ContainsKey("exportResizeValue")) _settings.ExportResizeValue = GetInt(p, "exportResizeValue", 1080);
                    if (p.ContainsKey("exportMaxKb")) _settings.ExportMaxKb = GetInt(p, "exportMaxKb", 0);
                    if (p.ContainsKey("exportStripExif")) _settings.ExportStripExif = GetBool(p, "exportStripExif", true);
                    if (p.ContainsKey("exportSuffix")) _settings.ExportSuffix = GetStr(p, "exportSuffix");
                    if (p.ContainsKey("autoCheckUpdates")) _settings.AutoCheckUpdates = GetBool(p, "autoCheckUpdates", true);
                    _settings.Save();
                    return true;
                }

                case "openExternal":
                {
                    string url = GetStr(p, "url");
                    if (url.StartsWith("https://", StringComparison.OrdinalIgnoreCase) ||
                        url.StartsWith("http://", StringComparison.OrdinalIgnoreCase))
                    {
                        Process.Start(url);
                    }
                    return true;
                }

                case "openInExplorer":
                {
                    string path = GetStr(p, "path");
                    if (string.IsNullOrEmpty(path)) path = PortablePaths.PresetsDir;
                    if (File.Exists(path))
                        Process.Start("explorer.exe", "/select,\"" + path + "\"");
                    else if (Directory.Exists(path))
                        Process.Start("explorer.exe", "\"" + path + "\"");
                    return true;
                }

                case "checkUpdate":
                {
                    if (_checkUpdateCallback != null)
                        return await _checkUpdateCallback();
                    return new { status = "unavailable" };
                }

                case "reportSelfTest":
                {
                    string report = GetStr(p, "report");
                    if (!string.IsNullOrEmpty(_selfTestOut))
                    {
                        PortablePaths.EnsureDir(Path.GetDirectoryName(_selfTestOut));
                        File.WriteAllText(_selfTestOut, report, Encoding.UTF8);
                    }
                    return true;
                }

                case "readyForScreenshot":
                {
                    if (_readyForScreenshotCallback != null)
                        _readyForScreenshotCallback();
                    return true;
                }

                default:
                    throw new InvalidOperationException("Unknown action: " + action);
            }
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct SHFILEOPSTRUCT
        {
            public IntPtr hwnd;
            public uint wFunc;
            [MarshalAs(UnmanagedType.LPWStr)]
            public string pFrom;
            [MarshalAs(UnmanagedType.LPWStr)]
            public string pTo;
            public ushort fFlags;
            [MarshalAs(UnmanagedType.Bool)]
            public bool fAnyOperationsAborted;
            public IntPtr hNameMappings;
            [MarshalAs(UnmanagedType.LPWStr)]
            public string lpszProgressTitle;
        }

        private const uint FO_DELETE = 0x0003;
        private const ushort FOF_SILENT = 0x0004;
        private const ushort FOF_NOCONFIRMATION = 0x0010;
        private const ushort FOF_ALLOWUNDO = 0x0040;
        private const ushort FOF_NOERRORUI = 0x0400;

        [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
        private static extern int SHFileOperation(ref SHFILEOPSTRUCT lpFileOp);

        /// <summary>
        /// Moves an existing file to the Windows Recycle Bin safely.
        /// </summary>
        public static bool MoveFileToRecycleBin(string path)
        {
            try
            {
                if (string.IsNullOrWhiteSpace(path) || !File.Exists(path)) return false;
                var op = new SHFILEOPSTRUCT
                {
                    wFunc = FO_DELETE,
                    pFrom = Path.GetFullPath(path) + "\0\0",
                    pTo = null,
                    fFlags = (ushort)(FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI)
                };
                int rc = SHFileOperation(ref op);
                return rc == 0 && !op.fAnyOperationsAborted && !File.Exists(path);
            }
            catch (Exception ex)
            {
                PortablePaths.LogError("MoveFileToRecycleBin", ex);
                return false;
            }
        }

        /// <summary>
        /// Re-encodes exported bytes with JPEG quality / optional maxKb binary search and EXIF stripping.
        /// </summary>
        public static byte[] EncodeForExport(byte[] inputBytes, string format, int quality, int maxKb, bool stripExif)
        {
            format = (format ?? "jpg").ToLowerInvariant();
            if (format == "webp")
            {
                // Chromium canvas.toDataURL('image/webp') already produces clean WebP without EXIF
                return inputBytes;
            }
            if (format == "png")
            {
                if (!stripExif) return inputBytes;
                using (var ms = new MemoryStream(inputBytes))
                using (var bmp = new Bitmap(ms))
                {
                    return RawDecoder.EncodePng(bmp);
                }
            }

            // JPEG path: decode & re-encode (naturally strips EXIF) + optional maxKb constraint
            using (var ms = new MemoryStream(inputBytes))
            using (var srcBmp = new Bitmap(ms))
            {
                // Flatten any alpha onto white for JPEG
                using (var flat = new Bitmap(srcBmp.Width, srcBmp.Height, PixelFormat.Format24bppRgb))
                {
                    using (var g = Graphics.FromImage(flat))
                    {
                        g.Clear(Color.White);
                        g.DrawImage(srcBmp, 0, 0, srcBmp.Width, srcBmp.Height);
                    }

                    byte[] encoded = RawDecoder.EncodeJpeg(flat, quality);
                    if (maxKb <= 0) return encoded;

                    int maxBytes = maxKb * 1024;
                    if (encoded.Length <= maxBytes) return encoded;

                    // Binary search JPEG quality between 22 and quality
                    int lo = 22, hi = Math.Max(22, quality - 1);
                    byte[] best = encoded;
                    while (lo <= hi)
                    {
                        int mid = (lo + hi) / 2;
                        byte[] candidate = RawDecoder.EncodeJpeg(flat, mid);
                        if (candidate.Length <= maxBytes)
                        {
                            best = candidate;
                            lo = mid + 1;
                        }
                        else
                        {
                            hi = mid - 1;
                        }
                    }

                    if (best.Length <= maxBytes) return best;

                    // Still over budget: gently downscale until it fits
                    double scale = 0.88;
                    for (int attempt = 0; attempt < 6; attempt++)
                    {
                        int nw = Math.Max(64, (int)Math.Round(flat.Width * scale));
                        int nh = Math.Max(64, (int)Math.Round(flat.Height * scale));
                        using (var small = RawDecoder.ResizeMaxEdge(flat, Math.Max(nw, nh)))
                        {
                            byte[] cand = RawDecoder.EncodeJpeg(small, 65);
                            if (cand.Length <= maxBytes) return cand;
                            best = cand;
                        }
                        scale *= 0.82;
                    }
                    return best;
                }
            }
        }

        private string[] PickImageFiles(bool multi, string title = "사진 열기")
        {
            using (var dlg = new OpenFileDialog
            {
                Title = title,
                Multiselect = multi,
                InitialDirectory = Directory.Exists(_settings.LastOpenFolder) ? _settings.LastOpenFolder : "",
                Filter = "모든 지원 사진|*.jpg;*.jpeg;*.png;*.webp;*.heic;*.heif;*.bmp;*.tif;*.tiff;*.cr2;*.cr3;*.nef;*.nrw;*.arw;*.dng;*.raf;*.orf;*.rw2;*.pef;*.srw|" +
                         "일반 이미지|*.jpg;*.jpeg;*.png;*.webp;*.heic;*.heif;*.bmp;*.tif;*.tiff|" +
                         "카메라 RAW|*.cr2;*.cr3;*.nef;*.nrw;*.arw;*.srf;*.sr2;*.dng;*.raf;*.orf;*.rw2;*.pef;*.srw;*.3fr;*.erf;*.kdc;*.dcr;*.mrw;*.x3f|" +
                         "모든 파일|*.*"
            })
            {
                return dlg.ShowDialog(_owner) == DialogResult.OK ? dlg.FileNames : null;
            }
        }

        private string PickFolder(string description, string initial)
        {
            using (var dlg = new FolderBrowserDialog
            {
                Description = description,
                ShowNewFolderButton = true,
                SelectedPath = Directory.Exists(initial) ? initial : ""
            })
            {
                return dlg.ShowDialog(_owner) == DialogResult.OK ? dlg.SelectedPath : "";
            }
        }

        private static Dictionary<string, string> ParseQuery(string query)
        {
            var d = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            if (string.IsNullOrEmpty(query)) return d;
            foreach (var part in query.TrimStart('?').Split('&'))
            {
                if (string.IsNullOrEmpty(part)) continue;
                int eq = part.IndexOf('=');
                if (eq > 0)
                    d[Uri.UnescapeDataString(part.Substring(0, eq))] = Uri.UnescapeDataString(part.Substring(eq + 1));
            }
            return d;
        }

        private static byte[] DecodeDataUrl(string dataUrl)
        {
            int comma = dataUrl.IndexOf(',');
            string b64 = comma >= 0 ? dataUrl.Substring(comma + 1) : dataUrl;
            return Convert.FromBase64String(b64);
        }

        private static string SafeCategory(string cat)
        {
            switch ((cat ?? "").ToLowerInvariant())
            {
                case "myfilters":
                case "develop":
                case "sets":
                case "watermarks":
                    return cat.ToLowerInvariant();
                default:
                    return "develop";
            }
        }

        private static string SanitizeFileName(string name)
        {
            foreach (char c in Path.GetInvalidFileNameChars())
                name = (name ?? "").Replace(c, '_');
            return name.Trim();
        }

        private static string GetStr(Dictionary<string, object> d, string k)
        {
            object v;
            return d != null && d.TryGetValue(k, out v) && v != null ? Convert.ToString(v) : "";
        }

        private static int GetInt(Dictionary<string, object> d, string k, int def)
        {
            object v;
            if (d != null && d.TryGetValue(k, out v) && v != null)
            {
                int r;
                if (int.TryParse(Convert.ToString(v), out r)) return r;
            }
            return def;
        }

        private static bool GetBool(Dictionary<string, object> d, string k, bool def)
        {
            object v;
            if (d != null && d.TryGetValue(k, out v) && v != null)
            {
                bool r;
                if (bool.TryParse(Convert.ToString(v), out r)) return r;
            }
            return def;
        }
    }
}
