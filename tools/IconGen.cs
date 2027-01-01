using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;

class IconGen
{
    static void Main(string[] args)
    {
        if (args.Length < 1) { Console.Error.WriteLine("Usage: IconGen <out.ico>"); Environment.Exit(1); }
        int[] sizes = { 16, 24, 32, 48, 64, 128, 256 };
        var pngs = new List<byte[]>();

        foreach (int sz in sizes)
        {
            using (var bmp = RenderIcon(sz))
            using (var ms = new MemoryStream())
            {
                bmp.Save(ms, ImageFormat.Png);
                pngs.Add(ms.ToArray());
            }
        }

        string outPath = args[0];
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(outPath)));
        using (var fs = new FileStream(outPath, FileMode.Create, FileAccess.Write))
        using (var bw = new BinaryWriter(fs))
        {
            bw.Write((ushort)0);
            bw.Write((ushort)1);
            bw.Write((ushort)sizes.Length);

            int offset = 6 + 16 * sizes.Length;
            for (int i = 0; i < sizes.Length; i++)
            {
                int sz = sizes[i];
                bw.Write((byte)(sz >= 256 ? 0 : sz));
                bw.Write((byte)(sz >= 256 ? 0 : sz));
                bw.Write((byte)0);
                bw.Write((byte)0);
                bw.Write((ushort)1);
                bw.Write((ushort)32);
                bw.Write((uint)pngs[i].Length);
                bw.Write((uint)offset);
                offset += pngs[i].Length;
            }
            for (int i = 0; i < pngs.Count; i++) bw.Write(pngs[i]);
        }
    }

    static Bitmap RenderIcon(int size)
    {
        var bmp = new Bitmap(size, size, PixelFormat.Format32bppArgb);
        using (var g = Graphics.FromImage(bmp))
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            g.Clear(Color.Transparent);

            float s = size;
            float pad = s * 0.06f;
            float rad = s * 0.22f;
            var rect = new RectangleF(pad, pad, s - pad * 2, s - pad * 2);

            // Dark slate rounded squircle background
            using (var bgPath = RoundRect(rect, rad))
            using (var bgGrad = new LinearGradientBrush(rect,
                Color.FromArgb(255, 28, 34, 44),
                Color.FromArgb(255, 13, 17, 23), 45f))
            {
                g.FillPath(bgGrad, bgPath);
                // Subtle teal-to-amber rim highlight
                using (var rimGrad = new LinearGradientBrush(rect,
                    Color.FromArgb(200, 45, 212, 191),
                    Color.FromArgb(160, 245, 158, 11), 135f))
                using (var rimPen = new Pen(rimGrad, Math.Max(1.0f, s * 0.032f)))
                {
                    g.DrawPath(rimPen, bgPath);
                }
            }

            float cx = s * 0.5f, cy = s * 0.5f;
            float outerR = s * 0.30f;

            // Soft prism glow behind aperture
            using (var glowPath = new GraphicsPath())
            {
                glowPath.AddEllipse(cx - outerR * 1.15f, cy - outerR * 1.15f, outerR * 2.3f, outerR * 2.3f);
                using (var pgb = new PathGradientBrush(glowPath))
                {
                    pgb.CenterColor = Color.FromArgb(95, 56, 189, 248);
                    pgb.SurroundColors = new[] { Color.FromArgb(0, 56, 189, 248) };
                    g.FillPath(pgb, glowPath);
                }
            }

            // Outer lens ring
            using (var ringPen = new Pen(Color.FromArgb(220, 226, 232, 240), Math.Max(1f, s * 0.025f)))
            {
                g.DrawEllipse(ringPen, cx - outerR, cy - outerR, outerR * 2, outerR * 2);
            }

            // 6 stylized aperture blades in teal-cyan -> amber gradient tones
            Color[] bladeColors = {
                Color.FromArgb(240, 45, 212, 191),
                Color.FromArgb(240, 56, 189, 248),
                Color.FromArgb(240, 99, 102, 241),
                Color.FromArgb(240, 168, 85, 247),
                Color.FromArgb(240, 251, 146, 60),
                Color.FromArgb(240, 250, 204, 21)
            };

            float innerR = s * 0.115f;
            using (var clipPath = new GraphicsPath())
            {
                clipPath.AddEllipse(cx - outerR * 0.94f, cy - outerR * 0.94f, outerR * 1.88f, outerR * 1.88f);
                var st = g.Save();
                g.SetClip(clipPath);
                for (int i = 0; i < 6; i++)
                {
                    double a0 = i * Math.PI / 3.0 - Math.PI / 2.0;
                    double a1 = a0 + Math.PI / 3.0;
                    double a2 = a0 + 0.58;
                    double a3 = a1 + 0.58;

                    PointF p0 = new PointF(cx + (float)(Math.Cos(a0) * innerR), cy + (float)(Math.Sin(a0) * innerR));
                    PointF p1 = new PointF(cx + (float)(Math.Cos(a1) * innerR), cy + (float)(Math.Sin(a1) * innerR));
                    PointF p2 = new PointF(cx + (float)(Math.Cos(a3) * outerR * 1.12), cy + (float)(Math.Sin(a3) * outerR * 1.12));
                    PointF p3 = new PointF(cx + (float)(Math.Cos(a2) * outerR * 1.12), cy + (float)(Math.Sin(a2) * outerR * 1.12));

                    using (var br = new SolidBrush(bladeColors[i]))
                    {
                        g.FillPolygon(br, new[] { p0, p1, p2, p3 });
                    }
                    using (var sep = new Pen(Color.FromArgb(220, 15, 20, 28), Math.Max(0.8f, s * 0.022f)))
                    {
                        g.DrawLine(sep, p0, p3);
                    }
                }
                g.Restore(st);
            }

            // Center dark pupil + crisp specular dot
            using (var pupilBr = new SolidBrush(Color.FromArgb(255, 16, 20, 28)))
            {
                g.FillEllipse(pupilBr, cx - innerR * 0.96f, cy - innerR * 0.96f, innerR * 1.92f, innerR * 1.92f);
            }
            if (size >= 24)
            {
                float dr = s * 0.036f;
                using (var dotBr = new SolidBrush(Color.FromArgb(215, 240, 249, 255)))
                {
                    g.FillEllipse(dotBr, cx - innerR * 0.42f - dr, cy - innerR * 0.42f - dr, dr * 2, dr * 2);
                }
            }
        }
        return bmp;
    }

    static GraphicsPath RoundRect(RectangleF r, float radius)
    {
        var path = new GraphicsPath();
        float d = radius * 2;
        path.AddArc(r.X, r.Y, d, d, 180, 90);
        path.AddArc(r.Right - d, r.Y, d, d, 270, 90);
        path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
        path.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
        path.CloseFigure();
        return path;
    }
}
