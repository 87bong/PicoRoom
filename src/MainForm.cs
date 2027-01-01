using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace PicoRoom
{
    internal class MainForm : Form
    {
        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

        private readonly AppSettings _settings;
        private readonly string[] _initialPaths;
        private readonly string _screenshotPath;
        private readonly bool _runSelfTest;
        private readonly string _selfTestOut;
        private readonly string _showcaseScene;
        private readonly WebView2 _webView;
        private readonly System.Windows.Forms.Timer _updateTimer;
        private ImageBridge _bridge;
        private bool _screenshotPending;

        public MainForm(string[] initialPaths, string screenshotPath, bool runSelfTest, string selfTestOut, string showcaseScene = null)
        {
            _settings = AppSettings.Load();
            _initialPaths = initialPaths ?? new string[0];
            _screenshotPath = screenshotPath;
            _runSelfTest = runSelfTest;
            _selfTestOut = selfTestOut;
            _showcaseScene = showcaseScene;
            _screenshotPending = !string.IsNullOrEmpty(_screenshotPath);

            Text = AppInfo.Name + " v" + AppInfo.Version;
            Icon = LoadAppIcon();
            BackColor = Color.FromArgb(20, 22, 26);
            MinimumSize = new Size(1024, 680);
            StartPosition = FormStartPosition.CenterScreen;

            var wa = Screen.PrimaryScreen.WorkingArea;
            int w = Math.Max(1024, Math.Min(_settings.WindowWidth, wa.Width - 20));
            int h = Math.Max(680, Math.Min(_settings.WindowHeight, wa.Height - 20));
            Size = new Size(w, h);
            if (_settings.WindowMaximized && !_screenshotPending) WindowState = FormWindowState.Maximized;

            AllowDrop = true;

            _webView = new WebView2
            {
                Dock = DockStyle.Fill,
                DefaultBackgroundColor = Color.FromArgb(255, 20, 22, 26)
            };
            Controls.Add(_webView);

            _updateTimer = new System.Windows.Forms.Timer { Interval = 6 * 60 * 60 * 1000 };
            _updateTimer.Tick += async (s, e) => await CheckUpdateSilentAsync();

            Load += MainForm_Load;
            FormClosing += MainForm_FormClosing;
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            try
            {
                int dark = 1;
                DwmSetWindowAttribute(Handle, 20, ref dark, sizeof(int));
            }
            catch { }
        }

        private async void MainForm_Load(object sender, EventArgs e)
        {
            try
            {
                var envOptions = new CoreWebView2EnvironmentOptions("--enable-webgl --ignore-gpu-blocklist");
                var env = await CoreWebView2Environment.CreateAsync(null, PortablePaths.WebViewCacheDir, envOptions);
                await _webView.EnsureCoreWebView2Async(env);

                var core = _webView.CoreWebView2;
                core.Settings.AreDefaultContextMenusEnabled = false;
                core.Settings.IsStatusBarEnabled = false;
                core.Settings.AreDevToolsEnabled = false;
                core.Settings.IsZoomControlEnabled = false;

                core.SetVirtualHostNameToFolderMapping("app.picoroom.local", PortablePaths.WwwDir, CoreWebView2HostResourceAccessKind.Allow);
                core.SetVirtualHostNameToFolderMapping("models.picoroom.local", PortablePaths.ModelsDir, CoreWebView2HostResourceAccessKind.Allow);

                _bridge = new ImageBridge(
                    this,
                    _settings,
                    _initialPaths,
                    CheckUpdateInteractiveAsync,
                    OnReadyForScreenshot,
                    _runSelfTest,
                    _selfTestOut,
                    _showcaseScene);

                core.AddWebResourceRequestedFilter("https://photo.picoroom.local/*", CoreWebView2WebResourceContext.All);
                core.WebResourceRequested += (s, args) => _bridge.HandlePhotoRequest(env, args);

                core.WebMessageReceived += async (s, args) =>
                {
                    try
                    {
                        string raw = args.TryGetWebMessageAsString();
                        if (string.IsNullOrEmpty(raw))
                        {
                            raw = args.WebMessageAsJson;
                        }

                        // Handle native drag-drop files sent via postMessageWithAdditionalObjects
                        if (args.AdditionalObjects != null && args.AdditionalObjects.Count > 0)
                        {
                            var paths = new List<string>();
                            foreach (var obj in args.AdditionalObjects)
                            {
                                var f = obj as CoreWebView2File;
                                if (f != null && !string.IsNullOrEmpty(f.Path))
                                    paths.Add(f.Path);
                            }
                            if (paths.Count > 0)
                            {
                                var added = _bridge.RegisterPaths(paths);
                                var msg = new System.Web.Script.Serialization.JavaScriptSerializer().Serialize(new { @event = "photosDropped", photos = added });
                                core.PostWebMessageAsJson(msg);
                                return;
                            }
                        }

                        string reply = await _bridge.HandleRpcAsync(raw);
                        core.PostWebMessageAsJson(reply);
                    }
                    catch (Exception ex)
                    {
                        PortablePaths.LogError("WebMessageReceived", ex);
                    }
                };

                core.Navigate("https://app.picoroom.local/index.html");

                if (!_screenshotPending && !_runSelfTest && _settings.AutoCheckUpdates)
                {
                    _updateTimer.Start();
                    _ = Task.Run(async () =>
                    {
                        await Task.Delay(3500);
                        if (!IsDisposed)
                        {
                            try { BeginInvoke((Action)(async () => await CheckUpdateSilentAsync())); } catch { }
                        }
                    });
                }
            }
            catch (WebView2RuntimeNotFoundException)
            {
                var r = MessageBox.Show(
                    "이 PC에 Microsoft Edge WebView2 런타임이 설치되어 있지 않습니다.\n" +
                    "다운로드 페이지를 열까요?",
                    AppInfo.Name,
                    MessageBoxButtons.YesNo,
                    MessageBoxIcon.Warning);
                if (r == DialogResult.Yes)
                {
                    try { Process.Start("https://developer.microsoft.com/en-us/microsoft-edge/webview2/#download-section"); } catch { }
                }
                Close();
            }
            catch (Exception ex)
            {
                PortablePaths.LogError("MainForm_Load", ex);
                MessageBox.Show("초기화 중 오류가 발생했습니다:\n" + ex.Message, AppInfo.Name, MessageBoxButtons.OK, MessageBoxIcon.Error);
                Close();
            }
        }

        private async void OnReadyForScreenshot()
        {
            if (!_screenshotPending) return;
            _screenshotPending = false;
            try
            {
                await Task.Delay(450);
                PortablePaths.EnsureDir(Path.GetDirectoryName(_screenshotPath));
                using (var fs = new FileStream(_screenshotPath, FileMode.Create, FileAccess.Write))
                {
                    await _webView.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, fs);
                }
            }
            catch (Exception ex)
            {
                PortablePaths.LogError("CapturePreviewAsync", ex);
            }
            finally
            {
                BeginInvoke((Action)Close);
            }
        }

        private async Task CheckUpdateSilentAsync()
        {
            if (!AppInfo.UpdateConfigured || !_settings.AutoCheckUpdates) return;
            try
            {
                var info = await Updater.FetchAsync();
                if (Updater.IsNewer(info.Version) && info.Version != _settings.SkipVersion)
                {
                    using (var f = new UpdateForm(info, Icon))
                    {
                        f.ShowDialog(this);
                        if (f.Choice == UpdateForm.Result.Skip)
                        {
                            _settings.SkipVersion = info.Version;
                            _settings.Save();
                        }
                    }
                }
            }
            catch { /* silent when offline */ }
        }

        private async Task<object> CheckUpdateInteractiveAsync()
        {
            if (!AppInfo.UpdateConfigured)
                return new { status = "unconfigured", current = AppInfo.Version };

            var info = await Updater.FetchAsync();
            if (Updater.IsNewer(info.Version))
            {
                using (var f = new UpdateForm(info, Icon))
                {
                    f.ShowDialog(this);
                    if (f.Choice == UpdateForm.Result.Skip)
                    {
                        _settings.SkipVersion = info.Version;
                        _settings.Save();
                    }
                }
                return new { status = "updateAvailable", current = AppInfo.Version, latest = info.Version };
            }
            return new { status = "latest", current = AppInfo.Version, latest = info.Version };
        }

        private void MainForm_FormClosing(object sender, FormClosingEventArgs e)
        {
            _updateTimer.Stop();
            if (!_screenshotPending && WindowState == FormWindowState.Normal)
            {
                _settings.WindowWidth = Width;
                _settings.WindowHeight = Height;
                _settings.WindowMaximized = false;
                _settings.Save();
            }
            else if (!_screenshotPending && WindowState == FormWindowState.Maximized)
            {
                _settings.WindowMaximized = true;
                _settings.Save();
            }
        }

        private static Icon LoadAppIcon()
        {
            try
            {
                var asm = Assembly.GetExecutingAssembly();
                using (var s = asm.GetManifestResourceStream("PicoRoom.app.ico"))
                {
                    if (s != null) return new Icon(s);
                }
            }
            catch { }
            return SystemIcons.Application;
        }
    }
}
