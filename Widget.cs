using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: System.Runtime.Versioning.TargetFramework(".NETFramework,Version=v4.8")]

internal sealed class Widget : Form
{
    private const string Caption = "MarketApp · Подарки Black";
    private const string Market = "https://marketapp.org/rent/?tab=market&sort_by=recently_touch&subtab=gifts&view=grid&attrs=Backdrop~Black&max_price=0.15";
    private const string PanelOrigin = "https://widget.marketapp.local";
    private static readonly Regex GiftId = new Regex(@"^[A-Za-z0-9_-]{48}$");
    private static readonly Regex GiftPath = new Regex(@"^/nft/[A-Za-z0-9_-]{48}/$");
    private static readonly Regex TelegramGiftPath = new Regex(@"^/nft/[A-Za-z0-9]+-\d+$");
    private readonly string files = AppDomain.CurrentDomain.BaseDirectory;
    private readonly WebView2 source;
    private readonly WebView2 panel;
    private readonly System.Windows.Forms.Timer tick = new System.Windows.Forms.Timer { Interval = 1000 };
    private readonly HttpClient media = new HttpClient(new HttpClientHandler
    {
        AllowAutoRedirect = false,
        UseCookies = false,
        AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate
    }) { Timeout = TimeSpan.FromSeconds(6), MaxResponseContentBufferSize = 2500000 };
    private bool ready;
    private bool panelReady;
    private bool executingFeed;
    private int startupTicks;
    private string feedScript;
    private string pendingStatus;
    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int enabled, int size);

    [STAThread]
    private static void Main(string[] args)
    {
        ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
        var verify = Array.IndexOf(args, "--verify") >= 0;
        if (verify && string.IsNullOrEmpty(Environment.GetEnvironmentVariable("WEBVIEW2_USER_DATA_FOLDER"))) return;
        var mutexName = "Local\\MarketAppBlackGiftWidget" + (verify ? ".QA" : "");
        using (var instance = new Mutex(true, mutexName, out bool first))
        {
            if (!first)
            {
                if (verify) return;
                var existing = System.Windows.Automation.AutomationElement.RootElement.FindFirst(
                    System.Windows.Automation.TreeScope.Children,
                    new System.Windows.Automation.PropertyCondition(System.Windows.Automation.AutomationElement.NameProperty, Caption));
                if (existing != null && existing.TryGetCurrentPattern(System.Windows.Automation.WindowPattern.Pattern, out object pattern))
                    ((System.Windows.Automation.WindowPattern)pattern).SetWindowVisualState(System.Windows.Automation.WindowVisualState.Normal);
                return;
            }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new Widget());
        }
    }

    private Widget()
    {
        Text = Caption;
        StartPosition = FormStartPosition.Manual;
        BackColor = Color.FromArgb(16, 17, 19);
        AutoScaleMode = AutoScaleMode.Dpi;
        var desktop = Screen.PrimaryScreen.WorkingArea;
        MinimumSize = new Size(322, 330);
        Size = new Size(638, 606);
        Location = new Point(desktop.Right - Width - 24, desktop.Bottom - Height - 24);
        source = new WebView2 { Size = new Size(1, 1), TabStop = false };
        panel = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = BackColor };
        Controls.Add(source);
        Controls.Add(panel);
        panel.BringToFront();
        Shown += Initialize;
        tick.Tick += Poll;
    }

    private async void Initialize(object sender, EventArgs args)
    {
        try
        {
            int dark = 1;
            DwmSetWindowAttribute(Handle, 20, ref dark, sizeof(int));
            var profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MarketAppGiftWidget", "WebView");
            var environment = await CoreWebView2Environment.CreateAsync(null, profile);
            if (IsDisposed) return;
            await panel.EnsureCoreWebView2Async(environment);
            if (IsDisposed) return;
            panel.CoreWebView2.NavigationStarting += (o, e) =>
            {
                if (!IsPanel(e.Uri)) e.Cancel = true;
                else panelReady = false;
            };
            panel.CoreWebView2.NewWindowRequested += (o, e) => e.Handled = true;
            panel.CoreWebView2.WebMessageReceived += PanelMessage;
            panel.CoreWebView2.AddWebResourceRequestedFilter(PanelOrigin + "/*", CoreWebView2WebResourceContext.All,
                CoreWebView2WebResourceRequestSourceKinds.Document);
            panel.CoreWebView2.WebResourceRequested += PanelResource;
            panel.CoreWebView2.Navigate(PanelOrigin + "/index.html");

            feedScript = File.ReadAllText(Path.Combine(files, "source", "feed.js"));
            await source.EnsureCoreWebView2Async(environment);
            if (IsDisposed) return;
            var sourceCore = source.CoreWebView2;
            foreach (var context in new[] { CoreWebView2WebResourceContext.Image, CoreWebView2WebResourceContext.Media,
                CoreWebView2WebResourceContext.Font, CoreWebView2WebResourceContext.Stylesheet, CoreWebView2WebResourceContext.Script })
                sourceCore.AddWebResourceRequestedFilter("*", context);
            sourceCore.WebResourceRequested += (o, e) =>
            {
                e.Response = environment.CreateWebResourceResponse(null, 204, "No Content", "");
            };
            source.CoreWebView2.NavigationStarting += (o, e) =>
            {
                if (!IsMarketPage(e.Uri)) e.Cancel = true;
                else ready = false;
            };
            source.CoreWebView2.NewWindowRequested += (o, e) => e.Handled = true;
            source.CoreWebView2.WebMessageReceived += (o, e) => { if (IsMarketPage(e.Source)) Publish(e.WebMessageAsJson); };
            source.CoreWebView2.NavigationCompleted += PrepareFeed;
            source.CoreWebView2.Navigate(Market);
            tick.Start();
        }
        catch (Exception error)
        {
            if (IsDisposed) return;
            var detail = "Ошибка запуска WebView2. " + error.Message;
            if (panel.CoreWebView2 == null) MessageBox.Show(this, detail, Caption);
            else Publish("{\"type\":\"startup-error\",\"detail\":" + new System.Web.Script.Serialization.JavaScriptSerializer().Serialize(detail) + "}");
        }
    }

    private async void PrepareFeed(object sender, CoreWebView2NavigationCompletedEventArgs args)
    {
        if (!args.IsSuccess || IsDisposed || !IsMarketPage(source.CoreWebView2.Source)) return;
        try
        {
            var realPage = await source.ExecuteScriptAsync("Boolean(document.querySelector('.tm-catalog-grid, .js-table-tbody, .tm-section-header') || typeof window.Main === 'object')");
            if (IsDisposed || realPage != "true") return;
            var loaded = await source.ExecuteScriptAsync(feedScript + "\nBoolean(window.marketWidgetFeed)");
            if (IsDisposed || loaded != "true") return;
            startupTicks = 0;
            ready = true;
            Poll(null, EventArgs.Empty);
        }
        catch (InvalidOperationException) { }
    }

    private async void Poll(object sender, EventArgs args)
    {
        if (!ready)
        {
            startupTicks++;
            if (startupTicks == 9) Publish("{\"type\":\"offline\"}");
            if (startupTicks % 30 == 0) source.CoreWebView2?.Navigate(Market);
            return;
        }
        if (executingFeed) return;
        executingFeed = true;
        try { await source.ExecuteScriptAsync("void window.marketWidgetFeed?.poll()"); }
        catch (InvalidOperationException) { }
        finally { executingFeed = false; }
    }

    private async void PanelMessage(object sender, CoreWebView2WebMessageReceivedEventArgs args)
    {
        if (!IsPanel(args.Source)) return;
        string message = args.TryGetWebMessageAsString();
        if (message == "ready")
        {
            panelReady = true;
            if (pendingStatus != null)
            {
                Publish(pendingStatus);
                pendingStatus = null;
            }
            Publish(TopMost ? "{\"type\":\"pin\",\"active\":true}" : "{\"type\":\"pin\",\"active\":false}");
            // The normal one-second feed only sends changed cards. Rehydrate on F5 as well.
            if (ready)
            {
                try { await source.ExecuteScriptAsync("window.marketWidgetFeed?.replay()"); }
                catch (InvalidOperationException) { }
            }
        }
        else if (message == "pin")
        {
            TopMost = !TopMost;
            Publish(TopMost ? "{\"type\":\"pin\",\"active\":true}" : "{\"type\":\"pin\",\"active\":false}");
        }
        else if (message.StartsWith("open ", StringComparison.Ordinal))
        {
            if (Uri.TryCreate(message.Substring(5), UriKind.Absolute, out Uri uri) && IsGiftLink(uri))
            {
                try { Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true }); }
                catch (System.ComponentModel.Win32Exception) { }
            }
        }
        else if (ready)
        {
            try
            {
                if (message.StartsWith("animation ", StringComparison.Ordinal))
                {
                    string id = message.Substring(10);
                    if (GiftId.IsMatch(id)) await source.ExecuteScriptAsync("void window.marketWidgetFeed?.animation('" + id + "')");
                }
            }
            catch (InvalidOperationException) { }
        }
    }

    private void PanelResource(object sender, CoreWebView2WebResourceRequestedEventArgs args)
    {
        var uri = new Uri(args.Request.Uri);
        if (uri.AbsolutePath == "/animation")
        {
            LoadAnimation(args);
            return;
        }
        string type;
        switch (uri.AbsolutePath)
        {
            case "/index.html": type = "text/html"; break;
            case "/widget.css": type = "text/css"; break;
            case "/crystal.svg": type = "image/svg+xml"; break;
            case "/google-sans-latin.woff2":
            case "/google-sans-cyrillic.woff2": type = "font/woff2"; break;
            case "/widget.js":
            case "/lottie_light.min.js": type = "text/javascript"; break;
            default:
                args.Response = MediaResponse(null, 404, "Not Found");
                return;
        }
        string path = Path.Combine(files, "ui", uri.AbsolutePath.Substring(1));
        if (!File.Exists(path))
        {
            args.Response = MediaResponse(null, 404, "Not Found");
            return;
        }
        args.Response = panel.CoreWebView2.Environment.CreateWebResourceResponse(
            File.OpenRead(path), 200, "OK", "Content-Type: " + type + "; charset=utf-8");
    }

    private async void LoadAnimation(CoreWebView2WebResourceRequestedEventArgs args)
    {
        var deferral = args.GetDeferral();
        try
        {
            var request = new Uri(args.Request.Uri);
            var asset = request.Query.StartsWith("?u=", StringComparison.Ordinal)
                ? Uri.UnescapeDataString(request.Query.Substring(3))
                : "";
            if (!Uri.TryCreate(asset, UriKind.Absolute, out Uri target) ||
                target.Scheme != "https" || !target.IsDefaultPort || target.UserInfo.Length != 0 ||
                (target.Host != "i2.anton.market" && target.Host != "i.anton.market") ||
                !target.AbsolutePath.Contains("/raw:1/"))
            {
                args.Response = MediaResponse(null, 400, "Bad Request");
                return;
            }
            using (var response = await media.GetAsync(target))
            {
                if (!response.IsSuccessStatusCode)
                {
                    args.Response = MediaResponse(null, 404, "Not Found");
                    return;
                }
                var bytes = await response.Content.ReadAsByteArrayAsync();
                args.Response = MediaResponse(new MemoryStream(bytes, false), 200, "OK");
            }
        }
        catch (Exception)
        {
            if (!IsDisposed) args.Response = MediaResponse(null, 502, "Bad Gateway");
        }
        finally { deferral.Complete(); }
    }

    private CoreWebView2WebResourceResponse MediaResponse(Stream contents, int code, string reason)
    {
        return panel.CoreWebView2.Environment.CreateWebResourceResponse(contents, code, reason, "Content-Type: application/json");
    }

    private void Publish(string json)
    {
        if (IsDisposed) return;
        if (panelReady) panel.CoreWebView2.PostWebMessageAsJson(json);
        else pendingStatus = json;
    }

    private static bool IsMarketPage(string target)
    {
        return Uri.TryCreate(target, UriKind.Absolute, out Uri uri) && IsMarketHost(uri) && uri.AbsolutePath == "/rent/";
    }

    private static bool IsMarketHost(Uri uri)
    {
        return uri.Scheme == "https" && uri.Host == "marketapp.org" && uri.IsDefaultPort && uri.UserInfo.Length == 0;
    }

    private static bool IsGiftLink(Uri uri)
    {
        return (IsMarketHost(uri) && (uri.AbsolutePath == "/rent/" || GiftPath.IsMatch(uri.AbsolutePath))) ||
            (uri.Scheme == "https" && uri.Host == "t.me" && uri.IsDefaultPort && uri.UserInfo.Length == 0 &&
                TelegramGiftPath.IsMatch(uri.AbsolutePath));
    }

    private static bool IsPanel(string target)
    {
        return Uri.TryCreate(target, UriKind.Absolute, out Uri uri) && uri.Scheme == "https" && uri.Host == "widget.marketapp.local" && uri.IsDefaultPort;
    }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        tick.Dispose();
        media.Dispose();
        base.OnFormClosed(e);
    }
}
