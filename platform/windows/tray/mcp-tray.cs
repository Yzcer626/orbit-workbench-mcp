using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Web.Script.Serialization;
using System.Windows.Forms;

// The tray receives only a per-project status file and PID. It does not need
// the seed, MCP credentials or the console key.
sealed class OrbitTray : ApplicationContext
{
    public sealed class Endpoint
    {
        public string endpoint { get; set; }
        public bool offline { get; set; }
        public bool oauthEnabled { get; set; }
    }

    readonly Process owner;
    readonly string file;
    readonly JavaScriptSerializer json = new JavaScriptSerializer();
    readonly NotifyIcon icon = new NotifyIcon();
    readonly Icon orbit = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
    readonly ContextMenuStrip menu = new ContextMenuStrip();
    readonly ToolStripMenuItem state = new ToolStripMenuItem { Enabled = false };
    readonly Timer timer = new Timer { Interval = 1000 };
    readonly Form window = new Form();
    readonly Label status = new Label { AutoSize = true };
    readonly TextBox address = new TextBox { ReadOnly = true, Dock = DockStyle.Fill };
    readonly Button copy = new Button { Text = "一键复制 MCP 网址", AutoSize = true };
    readonly ToolStripMenuItem copyItem = new ToolStripMenuItem("一键复制 MCP 网址");
    long lastWriteTicks = -1;
    long lastFileLength = -1;
    bool hasRendered = false;

    static string ClipTooltip(string value)
    {
        return value.Length > 63 ? value.Substring(0, 62) + "…" : value;
    }

    OrbitTray(Process parent, string stateFile)
    {
        owner = parent;
        file = stateFile;
        window.Text = "Orbit MCP";
        window.Font = SystemFonts.MessageBoxFont;
        window.AutoScaleMode = AutoScaleMode.Dpi;
        window.StartPosition = FormStartPosition.CenterScreen;
        window.FormBorderStyle = FormBorderStyle.FixedDialog;
        window.MaximizeBox = false;
        window.ClientSize = new Size(600, 144);
        var layout = new TableLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(14), ColumnCount = 1 };
        layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        layout.Controls.Add(status);
        layout.Controls.Add(address);
        layout.Controls.Add(copy);
        window.Controls.Add(layout);
        window.FormClosing += (s, e) => {
            if (e.CloseReason == CloseReason.UserClosing) { e.Cancel = true; window.Hide(); }
        };
        copy.Click += CopyUrl;
        copyItem.Click += CopyUrl;
        menu.Items.Add(state);
        menu.Items.Add("显示网址", null, ShowUrl);
        menu.Items.Add(copyItem);
        menu.Opening += (s, e) => RefreshState(true);
        window.Icon = orbit;
        icon.Icon = orbit;
        icon.ContextMenuStrip = menu;
        icon.DoubleClick += ShowUrl;
        RefreshState();
        icon.Visible = true;
        timer.Tick += (s, e) => {
            bool exited = false;
            try { exited = owner.HasExited; }
            catch (Exception) { exited = true; }
            if (exited) ExitThread();
            else RefreshState();
        };
        timer.Start();
    }

    void RefreshState(bool force = false)
    {
        long writeTicks = -1;
        long fileLength = -1;
        try {
            var info = new FileInfo(file);
            if (info.Exists) {
                writeTicks = info.LastWriteTimeUtc.Ticks;
                fileLength = info.Length;
            }
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
        if (!force && hasRendered && writeTicks == lastWriteTicks && fileLength == lastFileLength) return;
        Endpoint data = null;
        if (writeTicks >= 0) {
            try {
                // Permit the service to atomically replace the file while it is open.
                using (var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                using (var reader = new StreamReader(stream))
                    data = json.Deserialize<Endpoint>(reader.ReadToEnd());
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            catch (ArgumentException) { }
            catch (InvalidOperationException) { }
        }
        if (writeTicks < 0 || data != null) {
            lastWriteTicks = writeTicks;
            lastFileLength = fileLength;
            hasRendered = true;
        }
        var url = data == null || data.offline ? "" : (data.endpoint ?? "");
        copy.Enabled = copyItem.Enabled = !String.IsNullOrEmpty(url);
        if (address.Text != url) address.Text = url;
        var label = data == null ? "状态不可用" : data.offline ? "公网转发未开启" :
            (url.StartsWith("http://127.0.0.1:") ? "仅限本机 · " : "") +
            "OAuth 登录授权：" + (data.oauthEnabled ? "已开启" : "已关闭");
        state.Text = label;
        status.Text = label + "    ·    在控制台「连接客户端」中查看";
        icon.Text = ClipTooltip("Orbit MCP · " + label);
    }

    void ShowUrl(object sender, EventArgs e)
    {
        RefreshState(true);
        window.Show();
        window.WindowState = FormWindowState.Normal;
        window.Activate();
        address.SelectAll();
    }

    void CopyUrl(object sender, EventArgs e)
    {
        RefreshState(true);
        if (!copy.Enabled) return;
        try { Clipboard.SetText(address.Text); }
        catch (System.Runtime.InteropServices.ExternalException) { ShowUrl(sender, e); }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) {
            timer.Dispose();
            icon.Visible = false;
            icon.Dispose();
            menu.Dispose();
            window.Dispose();
            orbit.Dispose();
        }
        base.Dispose(disposing);
    }

    [STAThread]
    static void Main(string[] args)
    {
        int pid;
        if (args.Length != 2 || !Int32.TryParse(args[1], out pid)) return;
        Process parent;
        try { parent = Process.GetProcessById(pid); }
        catch (ArgumentException) { return; }
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using (parent)
        using (var tray = new OrbitTray(parent, args[0])) Application.Run(tray);
    }
}
