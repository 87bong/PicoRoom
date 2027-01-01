using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace PicoRoom
{
    static class Program
    {
        [DllImport("user32.dll")]
        private static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);

        [STAThread]
        static void Main(string[] args)
        {
            try
            {
                // Per-Monitor V2 DPI awareness on Windows 10 1703+
                SetProcessDpiAwarenessContext(new IntPtr(-4));
            }
            catch { }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            Application.ThreadException += (s, e) => PortablePaths.LogError("ThreadException", e.Exception);
            AppDomain.CurrentDomain.UnhandledException += (s, e) =>
                PortablePaths.LogError("UnhandledException", e.ExceptionObject as Exception);

            var openPaths = new List<string>();
            string screenshotPath = null;
            bool runSelfTest = false;
            string selfTestOut = null;
            string showcaseScene = null;

            for (int i = 0; i < args.Length; i++)
            {
                string a = args[i];
                if (string.Equals(a, "--open", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                {
                    openPaths.Add(args[++i]);
                }
                else if (string.Equals(a, "--screenshot", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                {
                    screenshotPath = args[++i];
                }
                else if (string.Equals(a, "--scene", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                {
                    showcaseScene = args[++i];
                }
                else if (string.Equals(a, "--run-selftest", StringComparison.OrdinalIgnoreCase))
                {
                    runSelfTest = true;
                }
                else if (string.Equals(a, "--selftest-out", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                {
                    selfTestOut = args[++i];
                }
                else if (File.Exists(a) || Directory.Exists(a))
                {
                    openPaths.Add(a);
                }
            }

            Application.Run(new MainForm(openPaths.ToArray(), screenshotPath, runSelfTest, selfTestOut, showcaseScene));
        }
    }
}
