using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Media.Imaging;

namespace PicoRoom
{
    public class ExifMeta
    {
        public string camera = "";
        public string lens = "";
        public string iso = "";
        public string aperture = "";
        public string shutter = "";
        public string focalLength = "";
        public string dateTaken = "";
        public int width;
        public int height;
        public long fileSize;
        public bool isRaw;
    }

    internal static class RawDecoder
    {
        private const string DllName = "raw_r.dll";

        private static readonly HashSet<string> RawExts = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            ".cr2", ".cr3", ".nef", ".nrw", ".arw", ".srf", ".sr2",
            ".dng", ".raf", ".orf", ".rw2", ".pef", ".srw", ".3fr",
            ".erf", ".kdc", ".dcr", ".mrw", ".x3f"
        };

        private static readonly HashSet<string> WicExts = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            ".heic", ".heif", ".avif", ".webp", ".tif", ".tiff", ".bmp", ".ico", ".jxr", ".hdp", ".wdp"
        };

        public static readonly HashSet<string> AllSupportedExts = BuildSupportedExts();

        private static HashSet<string> BuildSupportedExts()
        {
            var s = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
            {
                ".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".tif", ".tiff", ".heic", ".heif", ".avif"
            };
            foreach (var r in RawExts) s.Add(r);
            return s;
        }

        public static bool IsRaw(string path)
        {
            return RawExts.Contains(Path.GetExtension(path) ?? "");
        }

        public static bool IsSupported(string path)
        {
            return AllSupportedExts.Contains(Path.GetExtension(path) ?? "");
        }

        #region LibRaw P/Invoke (raw_r.dll, x64 cdecl)

        [StructLayout(LayoutKind.Sequential)]
        private struct libraw_processed_image_t
        {
            public int type;       // offset 0: 1 = BITMAP, 2 = JPEG
            public ushort height;  // offset 4
            public ushort width;   // offset 6
            public ushort colors;  // offset 8
            public ushort bits;    // offset 10
            public uint data_size; // offset 12
            // Pixel payload begins at offset 16
        }

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern IntPtr libraw_init(uint flags);

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern int libraw_open_buffer(IntPtr lr, byte[] data, UIntPtr buffer_size);

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern int libraw_unpack(IntPtr lr);

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern int libraw_unpack_thumb(IntPtr lr);

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern int libraw_dcraw_process(IntPtr lr);

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern IntPtr libraw_dcraw_make_mem_image(IntPtr lr, ref int errcode);

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern IntPtr libraw_dcraw_make_mem_thumb(IntPtr lr, ref int errcode);

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern void libraw_dcraw_clear_mem(IntPtr img);

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern void libraw_close(IntPtr lr);

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern void libraw_set_output_bps(IntPtr lr, int value);

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern void libraw_set_output_color(IntPtr lr, int value);

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern void libraw_set_no_auto_bright(IntPtr lr, int value);

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern void libraw_set_highlight(IntPtr lr, int value);

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern float libraw_get_cam_mul(IntPtr lr, int index);

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern void libraw_set_user_mul(IntPtr lr, int index, float val);

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern void libraw_set_demosaic(IntPtr lr, int value);

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern int libraw_get_iheight(IntPtr lr);

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern int libraw_get_iwidth(IntPtr lr);

        /// <summary>
        /// Smoke-check that raw_r.dll loads cleanly and initializes/closes without error.
        /// </summary>
        public static bool ProbeLibRaw()
        {
            IntPtr lr = IntPtr.Zero;
            try
            {
                lr = libraw_init(0);
                return lr != IntPtr.Zero;
            }
            catch
            {
                return false;
            }
            finally
            {
                if (lr != IntPtr.Zero)
                {
                    try { libraw_close(lr); } catch { }
                }
            }
        }

        private static Bitmap DecodeRawWithLibRaw(string path, bool preferThumb)
        {
            byte[] fileBytes = File.ReadAllBytes(path);
            IntPtr lr = libraw_init(0);
            if (lr == IntPtr.Zero) throw new InvalidOperationException("libraw_init failed");

            try
            {
                int ret = libraw_open_buffer(lr, fileBytes, (UIntPtr)fileBytes.Length);
                if (ret != 0) throw new InvalidOperationException("libraw_open_buffer error " + ret);

                // Try embedded JPEG thumbnail first when requested for instant filmstrip loading
                if (preferThumb)
                {
                    try
                    {
                        if (libraw_unpack_thumb(lr) == 0)
                        {
                            int terr = 0;
                            IntPtr tptr = libraw_dcraw_make_mem_thumb(lr, ref terr);
                            if (tptr != IntPtr.Zero && terr == 0)
                            {
                                try
                                {
                                    var meta = Marshal.PtrToStructure<libraw_processed_image_t>(tptr);
                                    if (meta.type == 2 && meta.data_size > 0) // LIBRAW_IMAGE_JPEG
                                    {
                                        byte[] jpg = new byte[meta.data_size];
                                        Marshal.Copy(IntPtr.Add(tptr, 16), jpg, 0, jpg.Length);
                                        using (var ms = new MemoryStream(jpg))
                                        using (var tmp = new Bitmap(ms))
                                        {
                                            var bmp = new Bitmap(tmp);
                                            ApplyExifOrientation(tmp, bmp);
                                            return bmp;
                                        }
                                    }
                                }
                                finally
                                {
                                    libraw_dcraw_clear_mem(tptr);
                                }
                            }
                        }
                    }
                    catch { /* fall back to full demosaic */ }
                }

                ret = libraw_unpack(lr);
                if (ret != 0) throw new InvalidOperationException("libraw_unpack error " + ret);

                // Apply camera white balance multipliers if available
                float m0 = libraw_get_cam_mul(lr, 0);
                float m1 = libraw_get_cam_mul(lr, 1);
                float m2 = libraw_get_cam_mul(lr, 2);
                float m3 = libraw_get_cam_mul(lr, 3);
                if (m0 > 0 && m1 > 0 && m2 > 0)
                {
                    libraw_set_user_mul(lr, 0, m0);
                    libraw_set_user_mul(lr, 1, m1);
                    libraw_set_user_mul(lr, 2, m2);
                    libraw_set_user_mul(lr, 3, m3 > 0 ? m3 : m1);
                }

                libraw_set_output_bps(lr, 8);
                libraw_set_output_color(lr, 1); // sRGB
                libraw_set_no_auto_bright(lr, 0); // gentle auto-bright for natural RAW start
                libraw_set_highlight(lr, 0);
                if (preferThumb) libraw_set_demosaic(lr, 0); // fast linear demosaic for thumb

                ret = libraw_dcraw_process(lr);
                if (ret != 0) throw new InvalidOperationException("libraw_dcraw_process error " + ret);

                int err = 0;
                IntPtr pImg = libraw_dcraw_make_mem_image(lr, ref err);
                if (pImg == IntPtr.Zero || err != 0)
                    throw new InvalidOperationException("libraw_dcraw_make_mem_image error " + err);

                try
                {
                    var imgMeta = Marshal.PtrToStructure<libraw_processed_image_t>(pImg);
                    int w = imgMeta.width;
                    int h = imgMeta.height;
                    int c = imgMeta.colors;
                    if (imgMeta.type != 1 || w <= 0 || h <= 0 || c < 3)
                        throw new InvalidOperationException("Unexpected LibRaw image format: " + imgMeta.type);

                    int totalBytes = checked((int)imgMeta.data_size);
                    byte[] rgb = new byte[totalBytes];
                    Marshal.Copy(IntPtr.Add(pImg, 16), rgb, 0, totalBytes);

                    var bmp = new Bitmap(w, h, PixelFormat.Format24bppRgb);
                    var bd = bmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.WriteOnly, PixelFormat.Format24bppRgb);
                    try
                    {
                        byte[] rowBuf = new byte[Math.Abs(bd.Stride)];
                        int srcStride = w * c;
                        for (int y = 0; y < h; y++)
                        {
                            int sOff = y * srcStride;
                            for (int x = 0; x < w; x++)
                            {
                                int si = sOff + x * c;
                                int di = x * 3;
                                rowBuf[di] = rgb[si + 2];     // B
                                rowBuf[di + 1] = rgb[si + 1]; // G
                                rowBuf[di + 2] = rgb[si];     // R
                            }
                            Marshal.Copy(rowBuf, 0, IntPtr.Add(bd.Scan0, y * bd.Stride), rowBuf.Length);
                        }
                    }
                    finally
                    {
                        bmp.UnlockBits(bd);
                    }
                    return bmp;
                }
                finally
                {
                    libraw_dcraw_clear_mem(pImg);
                }
            }
            finally
            {
                libraw_close(lr);
            }
        }

        #endregion

        public static Bitmap LoadBitmapUpright(string path, bool preferThumb = false)
        {
            string ext = Path.GetExtension(path) ?? "";
            if (IsRaw(path))
            {
                try
                {
                    return DecodeRawWithLibRaw(path, preferThumb);
                }
                catch (Exception ex)
                {
                    PortablePaths.LogError("LibRaw fallback to WIC for " + path, ex);
                    return DecodeWithWic(path);
                }
            }

            if (WicExts.Contains(ext))
            {
                try
                {
                    return DecodeWithWic(path);
                }
                catch
                {
                    // Fallback to GDI+
                }
            }

            // Standard JPG / PNG / GIF
            using (var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
            using (var raw = Image.FromStream(fs, false, true))
            {
                bool hasAlpha = Image.IsAlphaPixelFormat(raw.PixelFormat);
                var pf = hasAlpha ? PixelFormat.Format32bppArgb : PixelFormat.Format24bppRgb;
                var bmp = new Bitmap(raw.Width, raw.Height, pf);
                using (var g = Graphics.FromImage(bmp))
                {
                    g.CompositingMode = CompositingMode.SourceCopy;
                    g.DrawImage(raw, 0, 0, raw.Width, raw.Height);
                }
                ApplyExifOrientation(raw, bmp);
                return bmp;
            }
        }

        private static Bitmap DecodeWithWic(string path)
        {
            using (var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
            {
                var decoder = BitmapDecoder.Create(fs, BitmapCreateOptions.IgnoreColorProfile, BitmapCacheOption.OnLoad);
                var frame = decoder.Frames[0];
                BitmapSource src = frame;

                // Apply EXIF orientation if present in WIC metadata
                try
                {
                    var meta = frame.Metadata as BitmapMetadata;
                    if (meta != null && meta.ContainsQuery("/app1/ifd/{ushort=274}"))
                    {
                        object o = meta.GetQuery("/app1/ifd/{ushort=274}");
                        if (o != null)
                        {
                            int orient = Convert.ToInt32(o);
                            double angle = 0;
                            if (orient == 6) angle = 90;
                            else if (orient == 3) angle = 180;
                            else if (orient == 8) angle = 270;
                            if (angle != 0)
                            {
                                var tb = new TransformedBitmap(src, new System.Windows.Media.RotateTransform(angle));
                                tb.Freeze();
                                src = tb;
                            }
                        }
                    }
                }
                catch { }

                var conv = new FormatConvertedBitmap(src, System.Windows.Media.PixelFormats.Bgra32, null, 0);
                int w = conv.PixelWidth;
                int h = conv.PixelHeight;
                var bmp = new Bitmap(w, h, PixelFormat.Format32bppArgb);
                var bd = bmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
                try
                {
                    conv.CopyPixels(System.Windows.Int32Rect.Empty, bd.Scan0, bd.Stride * h, bd.Stride);
                }
                finally
                {
                    bmp.UnlockBits(bd);
                }
                return bmp;
            }
        }

        private static void ApplyExifOrientation(Image source, Bitmap target)
        {
            try
            {
                const int OrientationId = 0x0112;
                if (Array.IndexOf(source.PropertyIdList, OrientationId) < 0) return;
                var prop = source.GetPropertyItem(OrientationId);
                if (prop == null || prop.Value == null || prop.Value.Length < 2) return;
                ushort orient = BitConverter.ToUInt16(prop.Value, 0);
                switch (orient)
                {
                    case 2: target.RotateFlip(RotateFlipType.RotateNoneFlipX); break;
                    case 3: target.RotateFlip(RotateFlipType.Rotate180FlipNone); break;
                    case 4: target.RotateFlip(RotateFlipType.Rotate180FlipX); break;
                    case 5: target.RotateFlip(RotateFlipType.Rotate90FlipX); break;
                    case 6: target.RotateFlip(RotateFlipType.Rotate90FlipNone); break;
                    case 7: target.RotateFlip(RotateFlipType.Rotate270FlipX); break;
                    case 8: target.RotateFlip(RotateFlipType.Rotate270FlipNone); break;
                }
            }
            catch { }
        }

        public static Bitmap ResizeMaxEdge(Bitmap src, int maxEdge)
        {
            if (maxEdge <= 0) return new Bitmap(src);
            int w = src.Width, h = src.Height;
            int maxDim = Math.Max(w, h);
            if (maxDim <= maxEdge) return new Bitmap(src);
            double scale = (double)maxEdge / maxDim;
            int nw = Math.Max(1, (int)Math.Round(w * scale));
            int nh = Math.Max(1, (int)Math.Round(h * scale));
            bool hasAlpha = Image.IsAlphaPixelFormat(src.PixelFormat);
            var dst = new Bitmap(nw, nh, hasAlpha ? PixelFormat.Format32bppArgb : PixelFormat.Format24bppRgb);
            using (var g = Graphics.FromImage(dst))
            {
                g.CompositingQuality = CompositingQuality.HighQuality;
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.SmoothingMode = SmoothingMode.HighQuality;
                g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                g.DrawImage(src, 0, 0, nw, nh);
            }
            return dst;
        }

        public static byte[] EncodeJpeg(Bitmap bmp, int quality)
        {
            quality = Math.Max(10, Math.Min(100, quality));
            var codec = GetEncoder(ImageFormat.Jpeg);
            using (var ms = new MemoryStream())
            using (var ep = new EncoderParameters(1))
            {
                ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)quality);
                bmp.Save(ms, codec, ep);
                return ms.ToArray();
            }
        }

        public static byte[] EncodePng(Bitmap bmp)
        {
            using (var ms = new MemoryStream())
            {
                bmp.Save(ms, ImageFormat.Png);
                return ms.ToArray();
            }
        }

        private static ImageCodecInfo GetEncoder(ImageFormat fmt)
        {
            foreach (var c in ImageCodecInfo.GetImageEncoders())
            {
                if (c.FormatID == fmt.Guid) return c;
            }
            return null;
        }

        public static bool HasMeaningfulAlpha(Bitmap bmp)
        {
            if (!Image.IsAlphaPixelFormat(bmp.PixelFormat)) return false;
            int stepX = Math.Max(1, bmp.Width / 64);
            int stepY = Math.Max(1, bmp.Height / 64);
            for (int y = 0; y < bmp.Height; y += stepY)
            {
                for (int x = 0; x < bmp.Width; x += stepX)
                {
                    if (bmp.GetPixel(x, y).A < 250) return true;
                }
            }
            return false;
        }

        public static ExifMeta ReadExifMeta(string path)
        {
            var meta = new ExifMeta { isRaw = IsRaw(path) };
            try
            {
                var fi = new FileInfo(path);
                if (fi.Exists) meta.fileSize = fi.Length;
            }
            catch { }

            try
            {
                if (meta.isRaw)
                {
                    // Quick header metadata via WIC if Windows Raw codec exists; otherwise LibRaw dims
                    try
                    {
                        using (var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
                        {
                            var dec = BitmapDecoder.Create(fs, BitmapCreateOptions.IgnoreColorProfile, BitmapCacheOption.None);
                            var frame = dec.Frames[0];
                            meta.width = frame.PixelWidth;
                            meta.height = frame.PixelHeight;
                            PopulateFromWicMeta(frame.Metadata as BitmapMetadata, meta);
                        }
                    }
                    catch { }
                    return meta;
                }

                if (WicExts.Contains(Path.GetExtension(path) ?? ""))
                {
                    using (var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
                    {
                        var dec = BitmapDecoder.Create(fs, BitmapCreateOptions.IgnoreColorProfile, BitmapCacheOption.None);
                        var frame = dec.Frames[0];
                        meta.width = frame.PixelWidth;
                        meta.height = frame.PixelHeight;
                        PopulateFromWicMeta(frame.Metadata as BitmapMetadata, meta);
                    }
                    return meta;
                }

                using (var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
                using (var img = Image.FromStream(fs, false, false))
                {
                    meta.width = img.Width;
                    meta.height = img.Height;
                    int orient = GetUShort(img, 0x0112);
                    if (orient >= 5 && orient <= 8)
                    {
                        int tmp = meta.width; meta.width = meta.height; meta.height = tmp;
                    }
                    string make = GetAscii(img, 0x010F);
                    string model = GetAscii(img, 0x0110);
                    meta.camera = CombineCamera(make, model);
                    meta.lens = GetAscii(img, 0xA434);
                    int iso = GetUShort(img, 0x8827);
                    if (iso > 0) meta.iso = "ISO " + iso;
                    double fnum = GetRational(img, 0x829D);
                    if (fnum > 0) meta.aperture = "f/" + fnum.ToString("0.#");
                    double exp = GetRational(img, 0x829A);
                    if (exp > 0) meta.shutter = exp >= 1.0 ? exp.ToString("0.#") + "s" : "1/" + Math.Round(1.0 / exp) + "s";
                    double fl = GetRational(img, 0x920A);
                    if (fl > 0) meta.focalLength = fl.ToString("0.#") + "mm";
                    meta.dateTaken = GetAscii(img, 0x9003);
                }
            }
            catch { }
            return meta;
        }

        private static void PopulateFromWicMeta(BitmapMetadata m, ExifMeta meta)
        {
            if (m == null) return;
            try
            {
                string make = (m.CameraManufacturer ?? "").Trim();
                string model = (m.CameraModel ?? "").Trim();
                meta.camera = CombineCamera(make, model);
                meta.dateTaken = (m.DateTaken ?? "").Trim();
            }
            catch { }
        }

        private static string CombineCamera(string make, string model)
        {
            make = (make ?? "").Trim();
            model = (model ?? "").Trim();
            if (string.IsNullOrEmpty(model)) return make;
            if (string.IsNullOrEmpty(make)) return model;
            if (model.StartsWith(make, StringComparison.OrdinalIgnoreCase)) return model;
            return make + " " + model;
        }

        private static string GetAscii(Image img, int id)
        {
            if (Array.IndexOf(img.PropertyIdList, id) < 0) return "";
            try
            {
                var p = img.GetPropertyItem(id);
                if (p == null || p.Value == null) return "";
                return Encoding.UTF8.GetString(p.Value).Trim('\0', ' ', '\r', '\n');
            }
            catch { return ""; }
        }

        private static int GetUShort(Image img, int id)
        {
            if (Array.IndexOf(img.PropertyIdList, id) < 0) return 0;
            try
            {
                var p = img.GetPropertyItem(id);
                if (p == null || p.Value == null || p.Value.Length < 2) return 0;
                return BitConverter.ToUInt16(p.Value, 0);
            }
            catch { return 0; }
        }

        private static double GetRational(Image img, int id)
        {
            if (Array.IndexOf(img.PropertyIdList, id) < 0) return 0;
            try
            {
                var p = img.GetPropertyItem(id);
                if (p == null || p.Value == null || p.Value.Length < 8) return 0;
                uint num = BitConverter.ToUInt32(p.Value, 0);
                uint den = BitConverter.ToUInt32(p.Value, 4);
                return den == 0 ? 0 : (double)num / den;
            }
            catch { return 0; }
        }
    }
}
