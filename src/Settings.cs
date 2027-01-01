using System;
using System.IO;
using System.Text;
using System.Web.Script.Serialization;

namespace PicoRoom
{
    public class AppSettings
    {
        public bool AutoCheckUpdates = true;
        public string SkipVersion = "";
        public string LastOpenFolder = "";
        public string LastExportFolder = "";
        public int WindowWidth = 1440;
        public int WindowHeight = 900;
        public bool WindowMaximized = false;

        // Default watermark & export preferences
        public string WatermarkText = "blog.naver.com/10hsb04";
        public string ExportFormat = "jpg";
        public int ExportQuality = 90;
        public string ExportResizeMode = "width"; // none | width | long | scale
        public int ExportResizeValue = 1080;
        public int ExportMaxKb = 0;
        public bool ExportStripExif = true;
        public string ExportSuffix = "_pico";

        public static AppSettings Load()
        {
            try
            {
                if (File.Exists(PortablePaths.SettingsPath))
                {
                    string json = File.ReadAllText(PortablePaths.SettingsPath, Encoding.UTF8);
                    var s = new JavaScriptSerializer().Deserialize<AppSettings>(json);
                    if (s != null) return s;
                }
            }
            catch (Exception ex)
            {
                PortablePaths.LogError("AppSettings.Load", ex);
            }
            return new AppSettings();
        }

        public void Save()
        {
            try
            {
                string dir = Path.GetDirectoryName(PortablePaths.SettingsPath);
                if (!string.IsNullOrEmpty(dir)) PortablePaths.EnsureDir(dir);
                string json = new JavaScriptSerializer().Serialize(this);
                File.WriteAllText(PortablePaths.SettingsPath, json, Encoding.UTF8);
            }
            catch (Exception ex)
            {
                PortablePaths.LogError("AppSettings.Save", ex);
            }
        }
    }
}
