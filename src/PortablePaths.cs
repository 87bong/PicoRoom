using System;
using System.IO;

namespace PicoRoom
{
    internal static class PortablePaths
    {
        public static readonly string BaseDir;
        public static readonly string DataDir;
        public static readonly string PresetsDir;
        public static readonly string SettingsPath;
        public static readonly string ErrorLogPath;
        public static readonly string WwwDir;
        public static readonly string ModelsDir;
        public static readonly string LicensesDir;
        public static readonly string WebViewCacheDir;
        public static readonly bool IsPortable;

        static PortablePaths()
        {
            BaseDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            WwwDir = Path.Combine(BaseDir, "www");
            ModelsDir = Path.Combine(BaseDir, "models");
            LicensesDir = Path.Combine(BaseDir, "licenses");

            // Check write permission next to exe for true portable storage
            IsPortable = CanWriteTo(BaseDir);
            if (IsPortable)
            {
                DataDir = BaseDir;
            }
            else
            {
                DataDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), AppInfo.Name);
            }

            PresetsDir = Path.Combine(DataDir, "presets");
            SettingsPath = Path.Combine(DataDir, "settings.json");
            ErrorLogPath = Path.Combine(DataDir, AppInfo.Name + "_error.log");
            WebViewCacheDir = Path.Combine(Path.GetTempPath(), AppInfo.Name + "_WebView2");

            EnsureDir(PresetsDir);
            EnsureDir(Path.Combine(PresetsDir, "myfilters"));
            EnsureDir(Path.Combine(PresetsDir, "develop"));
            EnsureDir(Path.Combine(PresetsDir, "sets"));
            EnsureDir(Path.Combine(PresetsDir, "watermarks"));
            EnsureDir(WebViewCacheDir);
        }

        private static bool CanWriteTo(string dir)
        {
            try
            {
                string probe = Path.Combine(dir, ".picoroom_write_test_" + Guid.NewGuid().ToString("N"));
                File.WriteAllText(probe, "ok");
                File.Delete(probe);
                return true;
            }
            catch
            {
                return false;
            }
        }

        public static void EnsureDir(string dir)
        {
            try
            {
                if (!Directory.Exists(dir)) Directory.CreateDirectory(dir);
            }
            catch { }
        }

        public static void LogError(string context, Exception ex)
        {
            try
            {
                string msg = string.Format("[{0:yyyy-MM-dd HH:mm:ss}] {1}: {2}\r\n{3}\r\n\r\n",
                    DateTime.Now, context, ex != null ? ex.Message : "(null)", ex != null ? ex.StackTrace : "");
                File.AppendAllText(ErrorLogPath, msg);
            }
            catch { }
        }
    }
}
